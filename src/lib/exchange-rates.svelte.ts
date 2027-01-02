import { getContext, setContext } from 'svelte';

import { getAuthContext } from './auth.svelte';
import type { setCurrenciesContext } from './currencies.svelte';
import { interfacePreferences } from './interface-preferences.svelte';
import { logError } from './logger';
import type { ExchangeRatesResponse } from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

export type CurrencyConversion = {
	value: number;
	isConverted: boolean;
	isUnconverted: boolean;
	missingCurrency: string | null;
};

type RatePoint = { time: number; rate: number };

class ExchangeRatesContext {
	// Raw state: the full history is thousands of rows, always replaced whole and never mutated.
	private _records: ExchangeRatesResponse[] = $state.raw([]);
	// True while the store holds only the newest rates and older ones are still on their way.
	private _isPartial = $state(false);
	isLoading = $state(true);
	private _isLoaded = $state(false);
	private _visibleRecords: ExchangeRatesResponse[] = $derived.by(() => {
		const byCurrencyDate: Record<string, ExchangeRatesResponse> = {};
		for (const row of this._records) {
			const registryRow = this._currencies.getCurrency(row.currency);
			if (!registryRow) continue;

			const isOwnManual = row.owner === this._activeUserId;
			const isGlobalFetched = !row.owner;
			if (!isOwnManual && !isGlobalFetched) continue;
			if (!registryRow.autoUpdate && !isOwnManual) continue;

			const key = `${row.currency}\u0000${row.date}`;
			const existing = byCurrencyDate[key];
			if (!existing || (existing.owner !== this._activeUserId && isOwnManual)) {
				byCurrencyDate[key] = row;
			}
		}
		return Object.values(byCurrencyDate);
	});

	private _byCurrency: Record<string, RatePoint[]> = $derived.by(() => {
		const byCurrency: Record<string, RatePoint[]> = {};
		for (const row of this._visibleRecords) {
			const point = { time: new Date(row.date).getTime(), rate: row.rate };
			const points = byCurrency[row.currency];
			if (points) points.push(point);
			else byCurrency[row.currency] = [point];
		}
		for (const points of Object.values(byCurrency)) points.sort((a, b) => a.time - b.time);
		return byCurrency;
	});

	private _pb: PocketBaseContext;
	private _auth: ReturnType<typeof getAuthContext>;
	private _currencies: ReturnType<typeof setCurrenciesContext>;
	private sync: StaleSync;
	private _activeUserId = '';
	private _isSubscribed = false;
	private _teardownCallback = () => this.unsubscribeRealtime();

	constructor(pb: PocketBaseContext, currencies: ReturnType<typeof setCurrenciesContext>) {
		this._pb = pb;
		this._auth = getAuthContext();
		this._currencies = currencies;
		this._auth.registerRealtimeTeardown(this._teardownCallback);
		this.sync = new StaleSync(pb, 'exchange_rates', 'refresh', (token) => this.refreshAll(token));
		this._pb.registerRealtimeSync(this.sync);
		this.init();
	}

	private init() {
		$effect(() => {
			const userId = this._auth.currentUserId;
			if (userId === this._activeUserId) return;
			this.unsubscribeRealtime();
			this.sync.cancel();
			this._activeUserId = userId;
			this._records = [];
			if (!userId) {
				this._isLoaded = false;
				this.isLoading = false;
				return;
			}
			this._isLoaded = false;
			this.isLoading = true;
			this.realtimeSubscribe(userId);
			void this.sync.refreshNow();
		});
	}

	// NOTE: the ensure-rates worker writes many rows per entity, so coalesce the burst into a single
	// refetch rather than maintaining the sorted index incrementally on each event. Reconnects route
	// here too, converging on any events missed while the socket was disconnected.
	private async refreshAll(token: number) {
		const userId = this._activeUserId;
		try {
			const rates = this._pb.authedClient.collection('exchangeRates');
			const options = { fields: 'id,currency,date,owner,rate,source', requestKey: null };
			// The latest balances usually need only recent rates, so a first load commits the newest
			// ones ahead of the full history. A manual rate sorts before the fetched one it overrides,
			// so the cut can never separate them in the fetched rate's favor.
			if (!this._isLoaded) {
				const newest = await rates.getList<ExchangeRatesResponse>(1, 1000, {
					...options,
					sort: '-date,-owner'
				});
				if (userId !== this._activeUserId || !this.sync.isCurrent(token)) return;

				this._records = newest.items;
				this._isPartial = newest.totalPages > 1;
			}

			const list = await rates.getFullList<ExchangeRatesResponse>(options);
			if (userId !== this._activeUserId || !this.sync.isCurrent(token)) return;

			this._records = list;
			this._isPartial = false;
			this._isLoaded = true;
		} finally {
			// A failed first load still ends isLoading, so totals show unconverted amounts instead of
			// waiting out the retry backoff. isLoaded stays false until a fetch actually succeeds.
			if (userId === this._activeUserId && this.sync.isCurrent(token)) this.isLoading = false;
		}
	}

	private realtimeSubscribe(userId: string) {
		if (this._isSubscribed || !userId || userId !== this._activeUserId) return;
		this._isSubscribed = true;
		this._pb.authedClient
			.collection('exchangeRates')
			.subscribe('*', () => this.sync.invalidate())
			.catch((error) => {
				if (userId === this._activeUserId) {
					this._pb.handleSubscriptionError(error, 'exchange_rates', 'subscribe');
				} else {
					logError('exchangeRatesStore', 'stale_subscription', error);
				}
			});
	}

	private unsubscribeRealtime() {
		if (!this._isSubscribed) return;
		this._isSubscribed = false;
		this._pb.authedClient.collection('exchangeRates').unsubscribe('*');
	}

	get records() {
		return this._visibleRecords;
	}

	get isLoaded() {
		return this._isLoaded;
	}

	rate(currency: string, date: string) {
		if (currency === 'USD') return 1;
		const points = this._byCurrency[currency];
		if (!points || points.length === 0) return null;

		const time = new Date(date).getTime();
		// A closer rate may still be loading for dates before the oldest one held.
		if (this._isPartial && time < points[0].time) return null;

		let low = 0;
		let high = points.length - 1;
		while (low < high) {
			const mid = (low + high) >> 1;
			if (points[mid].time < time) low = mid + 1;
			else high = mid;
		}

		const candidate = points[low];
		const previous = points[low - 1];
		if (previous && time - previous.time <= candidate.time - time) return previous.rate;
		return candidate.rate;
	}

	convert(value: number, fromCurrency: string, date: string) {
		const displayCurrency = interfacePreferences.displayCurrency;
		if (fromCurrency === displayCurrency) {
			return { value, isConverted: false, isUnconverted: false, missingCurrency: null };
		}

		const fromRate = this.rate(fromCurrency, date);
		if (fromRate === null) {
			return {
				value,
				isConverted: false,
				isUnconverted: true,
				missingCurrency: fromCurrency
			};
		}
		const displayRate = this.rate(displayCurrency, date);
		if (displayRate === null) {
			return {
				value,
				isConverted: false,
				isUnconverted: true,
				missingCurrency: displayCurrency
			};
		}

		return {
			value: (value / fromRate) * displayRate,
			isConverted: true,
			isUnconverted: false,
			missingCurrency: null
		};
	}

	dispose() {
		this.sync.cancel();
		this._auth.unregisterRealtimeTeardown(this._teardownCallback);
		this._pb.unregisterRealtimeSync(this.sync);
		this.unsubscribeRealtime();
	}
}

export function setExchangeRatesContext(
	pb: PocketBaseContext,
	currencies: ReturnType<typeof setCurrenciesContext>
) {
	return setContext('exchange-rates', new ExchangeRatesContext(pb, currencies));
}

export function getExchangeRatesContext() {
	return getContext<ReturnType<typeof setExchangeRatesContext>>('exchange-rates');
}
