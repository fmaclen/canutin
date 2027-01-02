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
const REALTIME_CONNECT_TIMEOUT_MS = 15000;
const REALTIME_REQUEST_KEY = 'realtime';

// Every collection a store watches. Each connection asks for all of them once, so moving between
// pages never touches it.
const REALTIME_COLLECTIONS = [
	'accountBalances',
	'accountShares',
	'accounts',
	'assetBalances',
	'assetShares',
	'assets',
	'balanceTypes',
	'currencies',
	'exchangeRates',
	'importSessions',
	'securities',
	'securityBalances',
	'securityTransactions',
	'transactionLabels',
	'transactionRules',
	'transactions'
] as const satisfies Array<keyof CollectionResponses>;

type RealtimeCollection = (typeof REALTIME_COLLECTIONS)[number];

export class PocketBaseContext {
	authedClient: TypedPocketBase;

	private _syncs = new SvelteMap<StaleSync, RealtimeCollection[]>();
	private _realtime: EventSource | null = null;
	private _realtimeTimer: ReturnType<typeof setTimeout> | undefined;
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
		if (!browser) return;
		// The server keeps sending a connection the events of the user who subscribed on it, so every
		// login, logout and renewal, in this tab or another, replaces it. Changes to the saved user's
		// own details keep the token, and the connection.
		let realtimeToken = '';
		this.authedClient.authStore.onChange((token) => {
			if (token === realtimeToken) return;
			realtimeToken = token;
			this.connectRealtime(false);
		}, true);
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
	registerRealtimeSync(sync: StaleSync, collections: RealtimeCollection[]) {
		untrack(() => this._syncs.set(sync, collections));
	}

	unregisterRealtimeSync(sync: StaleSync) {
		sync.cancel();
		this._syncs.delete(sync);
	}

	// PocketBase's documented protocol: the server names the connection in its first event, and starts
	// sending changes once a request with that name has listed the topics.
	private connectRealtime(isRetry: boolean) {
		this.closeRealtime();
		if (!this.authedClient.authStore.token) return;

		const source = new EventSource(this.authedClient.buildURL('/api/realtime'));
		this._realtime = source;
		let isAccepted = false;
		// Browsers disagree on which failures they reconnect after, so any failure opens a new connection
		const replace = (error: unknown) => {
			if (source !== this._realtime) return;
			// The server ends quiet connections every few minutes, so losing one that worked is routine
			if (!isAccepted) {
				if (isRetry) logError('realtime', 'connect', error);
				else this.handleSubscriptionError(error, 'realtime', 'connect');
			}
			this.closeRealtime();
			this._realtimeTimer = setTimeout(() => this.connectRealtime(true), REALTIME_RETRY_MS);
		};
		this._realtimeTimer = setTimeout(
			() => replace(new Error('The realtime connection took too long')),
			REALTIME_CONNECT_TIMEOUT_MS
		);
		source.addEventListener('error', () => replace(new Error('The realtime connection failed')));
		source.addEventListener('PB_CONNECT', (event) => {
			this.authedClient
				.send('/api/realtime', {
					method: 'POST',
					body: {
						clientId: event.lastEventId,
						subscriptions: REALTIME_COLLECTIONS.map((collection) => `${collection}/*`)
					},
					requestKey: REALTIME_REQUEST_KEY
				})
				.then(() => {
					if (source !== this._realtime) return;
					isAccepted = true;
					clearTimeout(this._realtimeTimer);
					this.catchUp();
				}, replace);
		});
		for (const collection of REALTIME_COLLECTIONS) {
			source.addEventListener(`${collection}/*`, () => {
				for (const [sync, collections] of this._syncs)
					if (collections.includes(collection)) sync.invalidate();
			});
		}
	}

	private closeRealtime() {
		clearTimeout(this._realtimeTimer);
		this._realtime?.close();
		this._realtime = null;
		// Closing the connection leaves its subscription request waiting for an answer
		this.authedClient.cancelRequest(REALTIME_REQUEST_KEY);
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
