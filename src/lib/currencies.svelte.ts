import { getContext, setContext } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import type { CurrenciesResponse } from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

type CurrencyRegistryRow = {
	id: string;
	code: string;
	name: string;
	autoUpdate: boolean;
};

class CurrenciesContext {
	private _records: CurrenciesResponse[] = $state([]);
	isLoading = $state(true);
	private _isLoaded = $state(false);
	private _currencies: CurrencyRegistryRow[] = $derived.by(() =>
		this._records.map((currency) => ({
			id: currency.id,
			code: currency.code,
			name: currency.name ?? '',
			autoUpdate: currency.autoUpdate ?? false
		}))
	);
	private _byCode = $derived.by(() => {
		const byCode = new SvelteMap<string, CurrencyRegistryRow>();
		for (const currency of this._currencies) byCode.set(currency.code, currency);
		return byCode;
	});

	private _pb: PocketBaseContext;
	private sync: StaleSync;

	constructor(pb: PocketBaseContext) {
		this._pb = pb;
		this.sync = new StaleSync(pb, 'currencies', 'refresh', (token) => this.refreshAll(token));
		this._pb.registerRealtimeSync(this.sync);
		this.realtimeSubscribe();
		void this.sync.refreshNow();
	}

	// Realtime events and reconnects are pure invalidation signals: both mark the store stale and
	// schedule this full refetch, so a reconnect converges on any events missed while disconnected.
	private async refreshAll(token: number) {
		try {
			const list = await this._pb.authedClient
				.collection('currencies')
				.getFullList<CurrenciesResponse>({
					sort: 'code',
					requestKey: null
				});
			if (!this.sync.isCurrent(token)) return;

			this._records = list;
			this._isLoaded = true;
		} finally {
			// A failed first load still ends isLoading, so totals show unconverted amounts instead of
			// waiting out the retry backoff. isLoaded stays false until a fetch actually succeeds.
			if (this.sync.isCurrent(token)) this.isLoading = false;
		}
	}

	private realtimeSubscribe() {
		this._pb.authedClient
			.collection('currencies')
			.subscribe('*', () => this.sync.invalidate())
			.catch((error) => this._pb.handleSubscriptionError(error, 'currencies', 'subscribe'));
	}

	private unsubscribeRealtime() {
		this._pb.authedClient.collection('currencies').unsubscribe('*');
	}

	get currencies() {
		return this._currencies;
	}

	get currencyOptions() {
		return this._currencies.map((currency) => ({
			...currency,
			value: currency.code,
			label: currency.name ? `${currency.code} - ${currency.name}` : currency.code
		}));
	}

	get isLoaded() {
		return this._isLoaded;
	}

	getCurrency(code: string) {
		return this._byCode.get(code) ?? null;
	}

	hasCurrency(code: string) {
		return this._byCode.has(code);
	}

	dispose() {
		this.sync.cancel();
		this._pb.unregisterRealtimeSync(this.sync);
		this.unsubscribeRealtime();
	}
}

export function setCurrenciesContext(pb: PocketBaseContext) {
	return setContext('currencies', new CurrenciesContext(pb));
}

export function getCurrenciesContext() {
	return getContext<ReturnType<typeof setCurrenciesContext>>('currencies');
}
