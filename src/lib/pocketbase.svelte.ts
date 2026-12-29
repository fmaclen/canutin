import PocketBase, { ClientResponseError, getTokenPayload, type SendOptions } from 'pocketbase';
import { getContext, setContext, untrack } from 'svelte';
import { toast } from 'svelte-sonner';
import { SvelteSet } from 'svelte/reactivity';

import { browser } from '$app/environment';

import { logError } from './logger';
import { m } from './paraglide/messages';
import type { TypedPocketBase } from './pocketbase.schema';
import type { StaleSync } from './realtime-sync';

enum ToastId {
	CONNECTION_ERROR = 'connection-error',
	SUBSCRIPTION_ERROR = 'subscription-error',
	AUTH_ERROR = 'auth-error'
}

const REALTIME_RETRY_MS = 2000;

export class PocketBaseContext {
	authedClient: TypedPocketBase;

	private _syncs = new SvelteSet<StaleSync>();
	private _realtimeDropped = false;
	private _realtimeRetry: ReturnType<typeof setTimeout> | undefined;
	private _probe: Promise<boolean> | null = null;
	// Fires on the two browser signals that a dead connection may be usable again: the network
	// coming back, and the tab becoming visible after a sleep/wake or a backgrounded stretch. While
	// hidden it does nothing - whatever is stale stays stale, and the tab converges the moment it is
	// looked at again.
	private _retryTrigger = () => {
		if (document.visibilityState !== 'visible') return;
		// A suspended connection can miss events without reporting a disconnect, so even stores
		// whose last fetch succeeded need a fresh snapshot when the user returns.
		for (const sync of this._syncs) {
			sync.markStale();
			sync.retryNow();
		}
	};

	constructor() {
		this.authedClient = new PocketBase('/');
		// The SDK acts on every response, however late: a renewal saves its session and a 401 clears
		// the current one, even after a logout or a login as someone else, in this tab or another.
		this.authedClient.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
			const token = options?.headers?.Authorization;
			if (!token) return data;
			if (getTokenPayload(token).id !== this.authedClient.authStore.record?.id) {
				throw new DOMException('The session that sent this request has ended', 'AbortError');
			}
			if (response.status === 401) toast.error(m.error_auth_failed(), { id: ToastId.AUTH_ERROR });
			return data;
		};
		this.authedClient.realtime.onDisconnect = (activeSubscriptions) => {
			// Only a drop that had live subscriptions can have missed events; the SDK also reports this
			// while negotiating the very first connection, which has nothing to miss yet.
			if (activeSubscriptions.length === 0) return;
			this._realtimeDropped = true;
			for (const sync of this._syncs) sync.markStale();
			// Deferred until the SDK has queued its own reconnect, so this joins it
			queueMicrotask(() => this.connectRealtime());
		};
		if (!browser) return;
		window.addEventListener('online', this._retryTrigger);
		document.addEventListener('visibilitychange', this._retryTrigger);
	}

	// NOTE: the SDK resubmits subscriptions on realtime reconnect but never replays events emitted
	// while disconnected, so records shared to the user during that gap (e.g. a laptop wake or
	// network blip) stay invisible until a full re-init. The registry marks every store stale the
	// moment the socket drops, and the store stays stale until a refresh actually commits - so a
	// session converges without a logout/login even if the first few attempts fail.
	//
	// The SDK only reconnects when the saved session changes or the EventSource reports a transport
	// error, and EventSource has no liveness detection: an offline network or a slept laptop
	// routinely leaves the socket in an OPEN state that never errors, so `onDisconnect` never fires
	// and nothing would mark the stores stale.
	// The browser's `online` and `visibilitychange` signals are therefore part of the recovery
	// contract, not a nicety - they are the only trigger in the failing case.
	registerRealtimeSync(sync: StaleSync) {
		const isFirst = untrack(() => this._syncs.size === 0);
		this._syncs.add(sync);
		if (isFirst) this.connectRealtime();
	}

	unregisterRealtimeSync(sync: StaleSync) {
		this._syncs.delete(sync);
	}

	// The SDK reconnects whenever the saved session changes, renewals included, and gives up if that
	// attempt fails. After a transport error it retries by itself and this resolves immediately.
	//
	// HACK: PB_CONNECT stays subscribed for the life of the page, signed out included. With no
	// subscriptions left, the reconnect the SDK queues on a session change never settles and blocks
	// every later connection (pocketbase 0.30.0).
	private connectRealtime() {
		// No stores means nobody is signed in
		if (this._syncs.size === 0) return;
		const { realtime } = this.authedClient;
		Promise.all([
			// Replaces the listener left by a failed attempt
			realtime.unsubscribe('PB_CONNECT'),
			realtime.subscribe('PB_CONNECT', () => {
				// A refetch that committed while the socket was down cleared the flag, but missed
				// whatever changed between that refetch and this connection.
				if (this._realtimeDropped) for (const sync of this._syncs) sync.markStale();
				this._realtimeDropped = false;
				// Only stale stores refetch, so the first connection costs nothing
				for (const sync of this._syncs) sync.retryNow();
			})
		]).catch((error) => {
			logError('pocketbase', 'realtime_connect', error);
			// Stores may have loaded already, so whatever changes before a retry connects is missed
			this._realtimeDropped = true;
			clearTimeout(this._realtimeRetry);
			this._realtimeRetry = setTimeout(() => {
				if (!realtime.isConnected) this.connectRealtime();
			}, REALTIME_RETRY_MS);
		});
	}

	// Shared reachability gate for stale-store retries. An `online` event precedes real connectivity
	// and a slept laptop's socket lies about being open, so a retry round asks this first: one small
	// request answers for every store, instead of a dozen doomed refetches per tick. It is a gate the
	// retries await, not a latch - marking a store stale is idempotent and the flag outlives any
	// round, so a trigger landing mid-round is coalesced rather than dropped.
	probeBackend() {
		this._probe ??= this.authedClient.health
			.check({ requestKey: null })
			.then(
				() => true,
				() => false
			)
			.finally(() => {
				this._probe = null;
			});
		return this._probe;
	}

	async findOrCreateLabel(name: string, ownerId: string) {
		const existing = await this.authedClient.collection('transactionLabels').getList(1, 1, {
			filter: `name = "${name}" && owner = "${ownerId}"`
		});

		if (existing.items.length > 0) {
			return existing.items[0].id;
		}

		const label = await this.authedClient.collection('transactionLabels').create({
			name,
			owner: ownerId
		});
		return label.id;
	}

	handleConnectionError(error: unknown, context: string, operation: string) {
		if (this.isExpected(error)) return;
		logError(context, operation, error);
		toast.error(m.error_connection_failed(), { id: ToastId.CONNECTION_ERROR });
	}

	handleSubscriptionError(error: unknown, context: string, operation: string) {
		if (this.isExpected(error)) return;
		logError(context, operation, error);
		toast.error(m.error_subscription_failed(), { id: ToastId.SUBSCRIPTION_ERROR });
	}

	// A 401 has already ended the session and said so by the time it reaches a caller. A 403 is not a
	// session problem: the user is signed in but not allowed to do that.
	private isExpected(error: unknown) {
		return error instanceof ClientResponseError && (error.isAbort || error.status === 401);
	}
}

const CONTEXT_KEY = 'pocketbase-client';

export function setPocketBaseContext() {
	const store = new PocketBaseContext();
	setContext(CONTEXT_KEY, store);
	return store;
}

export function getPocketBaseContext() {
	const store = getContext<PocketBaseContext>(CONTEXT_KEY);
	if (!store)
		throw new Error('PocketBase client context not found. Call setPocketBaseContext() first.');
	return store;
}
