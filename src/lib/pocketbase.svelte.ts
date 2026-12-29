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
// Both come from pocketbase/changes.go: the server's clock, sent with every response, and its word that
// it is sending the events a connection asked for
export const SERVER_TIME_HEADER = 'X-Canutin-Time';
const SUBSCRIBED_TOPIC = 'canutin/subscribed';

type Watch = {
	collections: Array<keyof CollectionResponses>;
	unsubscribe: Array<() => void>;
};

export class PocketBaseContext {
	authedClient: TypedPocketBase;

	private _syncs = new SvelteMap<StaleSync, Watch>();
	// What the server last said it sends events for on the current connection
	private _liveTopics: string[] = [];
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
		for (const sync of this._syncs.keys()) {
			sync.markStale();
			sync.retryNow();
		}
	};

	// `serverTime` is from the last response received, and null when it carried none
	constructor(public serverTime: string | null) {
		this.authedClient = new PocketBase('/');
		// The SDK acts on every response, however late: a renewal saves its session and a 401 clears
		// the current one, even after a logout or a login as someone else, in this tab or another.
		this.authedClient.afterSend = (response: Response, data: unknown, options?: SendOptions) => {
			this.serverTime = response.headers.get(SERVER_TIME_HEADER);
			const token = options?.headers?.Authorization;
			if (!token) return data;
			const { record, token: currentToken } = this.authedClient.authStore;
			// Data survives a renewal; a rejection only counts against the token it was given for
			if (
				getTokenPayload(token).id !== record?.id ||
				(response.status === 401 && token !== currentToken)
			) {
				// The server ties a connection to the user it confirms, and the SDK does not replace one that
				// was still being confirmed when the user changed
				if (response.url.endsWith('/api/realtime')) this.retryRealtime(true);
				throw new DOMException('The session that sent this request has ended', 'AbortError');
			}
			if (response.status === 401) toast.error(m.error_auth_failed(), { id: ToastId.AUTH_ERROR });
			return data;
		};
		this.authedClient.realtime.onDisconnect = () => {
			this._liveTopics = [];
			for (const sync of this._syncs.keys()) sync.connectionLost();
			// The SDK queues its own reconnect right after this, so defer to join that attempt
			queueMicrotask(() => this.connectRealtime());
			// It forgets to when the connection drops before its first subscription is answered
			this.retryRealtime(false);
		};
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

	// Removes only its own listener: when the app is rebuilt for the next user, their stores are
	// already watching the same collections by the time the previous ones go away.
	private subscribe(collection: keyof CollectionResponses, sync: StaleSync) {
		let isActive = true;
		const subscription = this.authedClient.collection(collection).subscribe('*', () => {
			if (isActive) sync.invalidate();
		});
		subscription.catch((error) => {
			if (isActive) this.handleSubscriptionError(error, 'realtime', `subscribe_${collection}`);
			// Even when this store is gone, another may have joined the same request
			this.retryRealtime(true);
		});
		return () => {
			isActive = false;
			// A failed subscription was reported above and has nothing to remove
			subscription.then((unsubscribe) => unsubscribe()).catch(() => {});
		};
	}

	// The SDK reconnects whenever the saved session changes, renewals included, and gives up if that
	// attempt fails. After a transport error it retries by itself and this resolves immediately.
	//
	// HACK: this topic stays subscribed for the life of the page, signed out included. With no
	// subscriptions left, the reconnect the SDK queues on a session change never settles and blocks
	// every later connection (pocketbase 0.30.0).
	private connectRealtime() {
		const { realtime } = this.authedClient;
		// No stores means nobody is signed in, and a connection past its handshake is already listening
		if (this._syncs.size === 0 || realtime.clientId) return;
		Promise.all([
			// Replaces the listener left by a failed attempt
			realtime.unsubscribe(SUBSCRIBED_TOPIC),
			// Only this says that events are coming. The SDK resolves a subscription without asking the
			// server when another one to the same topic is still waiting for its answer. The server's lists
			// arrive in order, so a topic missing from the previous one was not being sent until now.
			realtime.subscribe(SUBSCRIBED_TOPIC, (subscribed) => {
				if (this._syncs.size === 0 || !this.hasSession()) return;
				if (subscribed.user !== this.authedClient.authStore.record?.id) return;
				const topics: string[] = subscribed.topics;
				const added = topics.filter((topic) => !this._liveTopics.includes(topic));
				this._liveTopics = topics;
				for (const [sync, { collections }] of this._syncs)
					if (collections.some((collection) => added.includes(`${collection}/*`)))
						sync.recheck(subscribed.lastChange);
			})
		]).catch((error) => {
			logError('pocketbase', 'realtime_connect', error);
			this.retryRealtime(false);
		});
	}

	// Connects again if the SDK has not by then. A connection that is up is left alone however slow it
	// is, unless `isBroken` says it can never send what some store is still waiting for.
	private retryRealtime(isBroken: boolean) {
		clearTimeout(this._realtimeRetry);
		this._realtimeRetry = setTimeout(() => {
			const { authStore, realtime } = this.authedClient;
			if (!realtime.isConnected) return this.connectRealtime();
			const watched = [...this._syncs.values()].flatMap(({ collections }) => collections);
			// HACK: the SDK takes a refused subscription for sent and never repeats it on the same
			// connection (pocketbase 0.30.0). Saving the session again is the public way to replace it.
			if (isBroken && watched.some((name) => !this._liveTopics.includes(`${name}/*`)))
				authStore.save(authStore.token, authStore.record);
		}, REALTIME_RETRY_MS);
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

export function setPocketBaseContext(serverTime: string | null) {
	const store = new PocketBaseContext(serverTime);
	setContext(CONTEXT_KEY, store);
	return store;
}

export function getPocketBaseContext() {
	const store = getContext<PocketBaseContext>(CONTEXT_KEY);
	if (!store)
		throw new Error('PocketBase client context not found. Call setPocketBaseContext() first.');
	return store;
}
