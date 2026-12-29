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

export class PocketBaseContext {
	authedClient: TypedPocketBase;

	private _syncs = new SvelteMap<
		StaleSync,
		{ collections: Array<keyof CollectionResponses>; unsubscribe: Array<() => void> }
	>();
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
		this.catchUp();
	};

	constructor() {
		this.authedClient = new PocketBase('/');
		// The SDK acts on every response, however late: a renewal saves its session and a 401 clears
		// the current one, even after a logout or a login as someone else, in this tab or another.
		this.authedClient.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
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
		const { authStore, realtime } = this.authedClient;
		let userId = authStore.record?.id;
		authStore.onChange((_token, record) => {
			if (record?.id === userId) return;
			userId = record?.id;
			// The server keeps sending a connection the events of the user who subscribed on it.
			//
			// HACK: the SDK only watches for this once a connection is fully set up, and offers no public
			// way to close one before that (pocketbase 0.30.0)
			if (realtime.clientId) realtime['disconnect']();
		});
		// The SDK queues its own reconnect right after this, so defer to join that attempt
		realtime.onDisconnect = () => {
			queueMicrotask(() => this.connectRealtime());
			// It cancels that reconnect when the connection drops before its first subscription is answered
			this.retryRealtime(null);
		};
		if (!browser) return;
		window.addEventListener('online', this._retryTrigger);
		document.addEventListener('visibilitychange', this._retryTrigger);
	}

	// Keeps a store current until it is unregistered: any change to these collections marks it stale,
	// and so does every new connection, because events are never replayed. That includes the first one,
	// as a store loads without waiting for the server to start sending events.
	//
	// EventSource has no liveness detection, so an offline network or a slept laptop routinely leaves
	// the socket in an OPEN state that never errors. The browser's `online` and `visibilitychange`
	// signals are therefore part of the recovery contract - they are the only trigger in that case.
	registerRealtimeSync(sync: StaleSync, collections: Array<keyof CollectionResponses>) {
		untrack(() => {
			this._syncs.set(sync, {
				collections,
				unsubscribe: collections.map((collection) => this.subscribe(collection, sync))
			});
			if (this._syncs.size === 1) this.connectRealtime();
		});
	}

	unregisterRealtimeSync(sync: StaleSync) {
		sync.cancel();
		for (const unsubscribe of this._syncs.get(sync)?.unsubscribe ?? []) unsubscribe();
		this._syncs.delete(sync);
	}

	// Leaves the listeners of other stores alone: when the app is rebuilt for the next user, their
	// stores are already watching the same collections by the time the previous ones go away.
	private subscribe(collection: keyof CollectionResponses, sync: StaleSync) {
		let isActive = true;
		const subscription = this.authedClient.collection(collection).subscribe('*', () => {
			if (isActive) sync.invalidate();
		});
		subscription.catch((error) => {
			if (isActive) this.handleSubscriptionError(error, 'realtime', `subscribe_${collection}`);
			// Even when this store is gone, another may be relying on the same request
			this.retryRealtime(error);
		});
		return () => {
			isActive = false;
			// Waits for the subscription to settle: the SDK does not attach a listener added to a topic that
			// was dropped while the request for it was still out (pocketbase 0.30.0)
			subscription
				.then((unsubscribe) => unsubscribe())
				.catch(() => {})
				.then(() => {
					// The SDK keeps the listener of a failed subscription, and only removes it with the topic
					for (const { collections } of this._syncs.values())
						if (collections.includes(collection)) return;
					return this.authedClient.collection(collection).unsubscribe('*');
				})
				.catch(() => {});
		};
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
			realtime.subscribe('PB_CONNECT', () => this.catchUp())
		]).catch((error) => {
			logError('pocketbase', 'realtime_connect', error);
			this.retryRealtime(error);
		});
	}

	// Called when the current connection was lost, or with the error when it had a subscription refused.
	// Does nothing if another connection is up by then.
	private retryRealtime(error: unknown) {
		const { realtime } = this.authedClient;
		const { clientId } = realtime;
		clearTimeout(this._realtimeRetry);
		this._realtimeRetry = setTimeout(() => {
			if (this._syncs.size === 0) return;
			if (!realtime.isConnected) return this.connectRealtime();
			if (realtime.clientId !== clientId) return;
			// HACK: the SDK takes a refused subscription for sent and has no public way to repeat it on the
			// same connection or to open another (pocketbase 0.30.0)
			if (error instanceof ClientResponseError && [403, 404].includes(error.status)) {
				// The server no longer accepts this connection. `onDisconnect` opens another.
				realtime['disconnect']();
				return;
			}
			// Any other refusal leaves the connection sending everything it was asked for before
			realtime['lastSentSubscriptions'] = [];
			realtime['submitSubscriptions']().then(
				() => this.catchUp(),
				(error: unknown) => {
					logError('pocketbase', 'realtime_resubscribe', error);
					this.retryRealtime(error);
				}
			);
		}, REALTIME_RETRY_MS);
	}

	// Events are never replayed, so once they start again every store may have missed some
	private catchUp() {
		for (const sync of this._syncs.keys()) {
			sync.markStale();
			sync.retryNow();
		}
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
