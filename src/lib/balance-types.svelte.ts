import { getContext, setContext } from 'svelte';

import type { BalanceTypesResponse } from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

class BalanceTypesContext {
	byId: Record<string, BalanceTypesResponse> = $state({});

	private _pb: PocketBaseContext;
	private sync: StaleSync;

	constructor(pb: PocketBaseContext) {
		this._pb = pb;
		this.sync = new StaleSync(pb, 'balance_types', 'refresh', (token) => this.refreshAll(token));
		this._pb.registerRealtimeSync(this.sync);
		this.realtimeSubscribe();
		void this.sync.refreshNow();
	}

	// Realtime events and reconnects are pure invalidation signals: they mark the store stale and
	// schedule a full refetch of the dictionary rather than patching a single record from the payload.
	private async refreshAll(token: number) {
		const list = await this._pb.authedClient
			.collection('balanceTypes')
			.getFullList<BalanceTypesResponse>({ requestKey: null });
		if (!this.sync.isCurrent(token)) return;
		const map: Record<string, BalanceTypesResponse> = {};
		for (const bt of list) map[bt.id] = bt;
		this.byId = map;
	}

	private realtimeSubscribe() {
		this._pb.authedClient
			.collection('balanceTypes')
			.subscribe('*', () => this.sync.invalidate())
			.catch((error) => this._pb.handleSubscriptionError(error, 'balance_types', 'subscribe'));
	}

	private unsubscribeRealtime() {
		this._pb.authedClient.collection('balanceTypes').unsubscribe('*');
	}

	getName(id: string | undefined | null) {
		if (!id) return '(Unknown)';
		return this.byId[id]?.name ?? '(Unknown)';
	}

	// Awaited inside the accounts and assets refresh loops, so a failure here must propagate: a
	// swallowed one would let those stores commit a snapshot whose type names all read "(Unknown)"
	// and clear their stale flag on it.
	async ensureLoaded(id: string) {
		if (!id || this.byId[id]) return;
		const bt = await this._pb.authedClient
			.collection('balanceTypes')
			.getOne<BalanceTypesResponse>(id, { requestKey: null });
		this.byId = { ...this.byId, [bt.id]: bt };
	}

	async getOrCreate(name: string, ownerId: string): Promise<string> {
		const trimmed = name.trim();
		if (!trimmed) throw new Error('Balance type name is required');

		const existing = Object.values(this.byId).find((bt) => bt.name === trimmed);
		if (existing) return existing.id;

		const created = await this._pb.authedClient.collection('balanceTypes').create({
			name: trimmed,
			owner: ownerId
		});
		this.byId = { ...this.byId, [created.id]: created };
		return created.id;
	}

	dispose() {
		this.sync.cancel();
		this._pb.unregisterRealtimeSync(this.sync);
		this.unsubscribeRealtime();
	}
}

export function setBalanceTypesContext(pb: PocketBaseContext) {
	return setContext('balance-types', new BalanceTypesContext(pb));
}

export function getBalanceTypesContext() {
	return getContext<ReturnType<typeof setBalanceTypesContext>>('balance-types');
}
