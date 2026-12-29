import PocketBase, { ClientResponseError, getTokenPayload, type SendOptions } from 'pocketbase';
import { getContext, setContext, untrack } from 'svelte';
import { toast } from 'svelte-sonner';
import { SvelteMap } from 'svelte/reactivity';

import { browser } from '$app/environment';

import { logError } from './logger';
import { m } from './paraglide/messages';
import type { CollectionResponses, TypedPocketBase } from './pocketbase.schema';
import type { StaleSync } from './realtime-sync';

enum ToastId {
	CONNECTION_ERROR = 'connection-error',
	SUBSCRIPTION_ERROR = 'subscription-error',
	AUTH_ERROR = 'auth-error'
}

const REALTIME_RETRY_MS = 2000;
// Changes whenever a record does (see pocketbase/revision.go)
export const REVISION_HEADER = 'X-Canutin-Revision';

type Subscription = {
	collection: keyof CollectionResponses;
	isConfirmed: boolean;
	unsubscribe: () => void;
};

export class PocketBaseContext {
	authedClient: TypedPocketBase;

	private _syncs = new SvelteMap<StaleSync, Subscription[]>();
	private _realtimeRetry: ReturnType<typeof setTimeout> | undefined;
	private _probe: Promise<{ revision: string | null } | null> | null = null;
	// Fires on the two browser signals that a dead connection may be usable again: the network
	// coming back, and the tab becoming visible after a sleep/wake or a backgrounded stretch. While
	// hidden it does nothing - whatever is stale stays stale, and the tab converges the moment it is
	// looked at again.
	private _retryTrigger = () => {
		if (document.visibilityState !== 'visible') return;
		// A suspended connection can miss events without reporting a disconnect, so even stores
		// whose last fetch succeeded need a fresh snapshot when the user returns.
		for (const sync of this._syncs.keys()) {
			sync.markStale();
			sync.retryNow();
		}
	};

	// `revision` is the data revision from the last response, null when the server sent none
	constructor(public revision: string | null) {
		this.authedClient = new PocketBase('/');
		// The SDK acts on every response, however late: a renewal saves its session and a 401 clears
		// the current one, even after a logout or a login as someone else, in this tab or another.
		this.authedClient.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
			this.revision = response.headers.get(REVISION_HEADER);
			const token = options?.headers?.Authorization;
			if (!token) return data;
			const { record, token: currentToken } = this.authedClient.authStore;
			// Data survives a renewal; a rejection only counts against the token it was given for
			if (
				getTokenPayload(token).id !== record?.id ||
				(response.status === 401 && token !== currentToken)
			) {
				throw new DOMException('The session that sent this request has ended', 'AbortError');
			}
			if (response.status === 401) toast.error(m.error_auth_failed(), { id: ToastId.AUTH_ERROR });
			return data;
		};
		// The SDK queues its own reconnect right after this, so defer to join that attempt
		this.authedClient.realtime.onDisconnect = () => queueMicrotask(() => this.connectRealtime());
		if (!browser) return;
		window.addEventListener('online', this._retryTrigger);
		document.addEventListener('visibilitychange', this._retryTrigger);
	}

	// Keeps a store current until it is unregistered: any change to these collections marks it stale,
	// and it is rechecked whenever the server starts sending their events, because events are never
	// replayed. That includes the first time, as a store loads without waiting for it.
	//
	// EventSource has no liveness detection, so an offline network or a slept laptop routinely leaves
	// the socket in an OPEN state that never errors. The browser's `online` and `visibilitychange`
	// signals are therefore part of the recovery contract - they are the only trigger in that case.
	registerRealtimeSync(sync: StaleSync, collections: Array<keyof CollectionResponses>) {
		untrack(() => {
			this._syncs.set(
				sync,
				collections.map((collection) => this.subscribe(collection, sync))
			);
			if (this._syncs.size === 1) this.connectRealtime();
		});
	}

	unregisterRealtimeSync(sync: StaleSync) {
		sync.cancel();
		for (const { unsubscribe } of this._syncs.get(sync) ?? []) unsubscribe();
		this._syncs.delete(sync);
	}

	private recheck(syncs: Iterable<StaleSync>) {
		// A probe already on its way may have been answered before the events started
		this._probe = null;
		for (const sync of syncs) sync.recheck();
	}

	// Removes only its own listener: when the app is rebuilt for the next user, their stores are
	// already watching the same collections by the time the previous ones go away.
	private subscribe(collection: keyof CollectionResponses, sync: StaleSync) {
		let isActive = true;
		// Joining a collection the server already sends events for leaves no gap to check
		const isAlreadySent =
			this.authedClient.realtime.isConnected &&
			[...this._syncs.values()]
				.flat()
				.some((other) => other.collection === collection && other.isConfirmed);
		const request = this.authedClient.collection(collection).subscribe('*', () => {
			if (isActive) sync.invalidate();
		});
		const subscription: Subscription = {
			collection,
			isConfirmed: false,
			unsubscribe: () => {
				isActive = false;
				// A failed subscription was reported below and has nothing to remove
				request.then((unsubscribe) => unsubscribe()).catch(() => {});
			}
		};
		request.then(
			() => {
				subscription.isConfirmed = true;
				if (isActive && !isAlreadySent) this.recheck([sync]);
			},
			(error) => {
				if (isActive) this.handleSubscriptionError(error, 'realtime', `subscribe_${collection}`);
			}
		);
		return subscription;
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
			realtime.subscribe('PB_CONNECT', () => this.recheck(this._syncs.keys()))
		]).catch((error) => {
			logError('pocketbase', 'realtime_connect', error);
			clearTimeout(this._realtimeRetry);
			this._realtimeRetry = setTimeout(() => {
				if (!realtime.isConnected) this.connectRealtime();
			}, REALTIME_RETRY_MS);
		});
	}

	// Storage wiped wholesale, by clearing site data for instance, takes the token without the SDK
	// noticing. Requests would then go out signed out and come back empty, which reads as a ledger
	// that lost everything, so tell the SDK the session is over.
	hasSession() {
		if (this.authedClient.authStore.token) return true;
		this.authedClient.authStore.clear();
		return false;
	}

	// Shared reachability gate for stale-store retries. An `online` event precedes real connectivity
	// and a slept laptop's socket lies about being open, so a retry round asks this first: one small
	// request answers for every store, instead of a dozen doomed refetches per tick. It is a gate the
	// retries await, not a latch - marking a store stale is idempotent and the flag outlives any
	// round, so a trigger landing mid-round is coalesced rather than dropped. Resolves to null when the
	// backend is out of reach.
	probeBackend() {
		if (this._probe) return this._probe;
		const probe = this.authedClient.health
			.check({ requestKey: null })
			.then(
				// afterSend has just recorded the revision this answer carried
				() => ({ revision: this.revision }),
				() => null
			)
			.finally(() => {
				if (this._probe === probe) this._probe = null;
			});
		this._probe = probe;
		return probe;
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
		const isForbidden = error instanceof ClientResponseError && error.status === 403;
		toast.error(isForbidden ? m.error_forbidden() : m.error_connection_failed(), {
			id: ToastId.CONNECTION_ERROR
		});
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

export function setPocketBaseContext(revision: string | null) {
	const store = new PocketBaseContext(revision);
	setContext(CONTEXT_KEY, store);
	return store;
}

export function getPocketBaseContext() {
	const store = getContext<PocketBaseContext>(CONTEXT_KEY);
	if (!store)
		throw new Error('PocketBase client context not found. Call setPocketBaseContext() first.');
	return store;
}
