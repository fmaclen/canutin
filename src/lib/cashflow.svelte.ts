import { getContext, setContext, untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import { getAccountsContext, type AccountWithBalance } from './accounts.svelte';
import {
	computeAveragesFromTransactions,
	computeCashflowWindow,
	type CashflowAverages,
	type CashflowPeriod,
	type CashflowWindow
} from './cashflow-utils';
import { getExchangeRatesContext } from './exchange-rates.svelte';
import { AccountSharesPerspectiveOptions, type TransactionsResponse } from './pocketbase.schema';
import type { PocketBaseContext } from './pocketbase.svelte';
import { StaleSync } from './realtime-sync';

class CashflowContext {
	avg3m: CashflowAverages = $state({
		income: 0,
		expenses: 0,
		surplus: 0,
		isUnconverted: false
	});
	avg6m: CashflowAverages = $state({
		income: 0,
		expenses: 0,
		surplus: 0,
		isUnconverted: false
	});
	avgYtd: CashflowAverages = $state({
		income: 0,
		expenses: 0,
		surplus: 0,
		isUnconverted: false
	});
	avg1y: CashflowAverages = $state({
		income: 0,
		expenses: 0,
		surplus: 0,
		isUnconverted: false
	});

	periods: CashflowPeriod[] = $state([]);
	isLoading: boolean = $state(true);

	private _pb: PocketBaseContext;
	private _fx: ReturnType<typeof getExchangeRatesContext>;
	private _accountsContext: ReturnType<typeof getAccountsContext>;
	private sync: StaleSync;
	private _unsubscribe: (() => void) | null = null;
	private _disposed = false;
	private _recomputeAllInFlight = 0;
	private _transactionsById = new SvelteMap<string, TransactionsResponse>();
	private _activeWindow: CashflowWindow | null = null;
	private _hasTransactionSnapshot = false;
	private _watchedAccountsKey: string | null = null;

	constructor(pb: PocketBaseContext) {
		this._pb = pb;
		this.sync = new StaleSync(pb, 'cashflow', 'refresh', (token) => this.recomputeAll(token));
		this._pb.registerRealtimeSync(this.sync);
		this._fx = getExchangeRatesContext();
		this._accountsContext = getAccountsContext();
		this.init();
	}

	private init() {
		this.realtimeSubscribe();

		// Perf-critical: `accounts` is a $derived that gets a new identity on every
		// balance tick, so this effect re-runs constantly. It must NOT refetch all
		// transactions each time. We gate on `watchedAccountsKey` (account ids +
		// perspectives): a balance-only change recomputes from the in-memory
		// transaction map (no network); only a change to the watched accounts or a
		// roll-over of the cashflow window triggers a full recomputeAll() fetch.
		// Reverting this to recomputeAll(accounts) on every run reintroduces a full
		// transactions getFullList on every balance event (the regression this fixes).
		$effect(() => {
			const accounts = this._accountsContext.accounts;
			// Wait for the accounts to land, or the empty list fetches once and the loaded list again.
			if (this._accountsContext.isLoading) return;
			const watchedAccountsKey = this.getWatchedAccountsKey(accounts);
			const activeWindow = this._activeWindow;
			const cashflowWindow = this.getCashflowWindow();

			if (watchedAccountsKey === this._watchedAccountsKey) {
				if (!activeWindow) {
					if (this._recomputeAllInFlight > 0) return;
				} else if (
					activeWindow.earliestKey === cashflowWindow.earliestKey &&
					activeWindow.startNextMonthKey === cashflowWindow.startNextMonthKey &&
					this._hasTransactionSnapshot
				) {
					untrack(() => {
						if (this._recomputeAllInFlight === 0) {
							this.recomputeFromTransactionMap(accounts, activeWindow);
						}
					});
					return;
				}
			}

			// The key is recorded before the fetch so a balance-only tick can't re-trigger it; if the
			// fetch fails the sync keeps the store stale and owns the retry, so the key stays put.
			this._watchedAccountsKey = watchedAccountsKey;
			void this.sync.refreshNow();
		});
	}

	private getWatchedAccountsKey(accounts: AccountWithBalance[]) {
		return accounts
			.map((account) => `${account.id}:${account.perspective}`)
			.sort()
			.join('|');
	}

	private realtimeSubscribe() {
		this._pb.authedClient
			.collection('transactions')
			.subscribe('*', () => this.sync.invalidate())
			.then((unsubscribe) => {
				if (this._disposed) {
					unsubscribe();
					return;
				}

				this._unsubscribe = unsubscribe;
			})
			.catch((error) => {
				if (!this._disposed) this._pb.handleSubscriptionError(error, 'cashflow', 'subscribe');
			});
	}

	private unsubscribeRealtime() {
		this._unsubscribe?.();
		this._unsubscribe = null;
	}

	// A transaction event (or a reconnect) is a pure invalidation signal: instead of patching the
	// in-memory transaction map from the event payload, it marks the store stale and schedules a full
	// refetch of the windowed transactions. Projection (recomputeFromTransactionMap driven by the
	// accounts effect) stays incremental and network-free; only this sync path was ever a refetch.
	private async recomputeAll(token: number) {
		const accounts = this._accountsContext.accounts;
		const cashflowWindow = this.getCashflowWindow();

		this._recomputeAllInFlight++;
		try {
			const txns = await this._pb.authedClient
				.collection('transactions')
				.getFullList<TransactionsResponse>({
					filter: `date >= '${cashflowWindow.earliestKey}' && date < '${cashflowWindow.startNextMonthKey}' && excluded = ''`,
					fields: 'id,date,account,value',
					requestKey: null
				});

			if (!this.sync.isCurrent(token)) return;

			this._transactionsById = new SvelteMap(
				txns.map((transaction) => [transaction.id, transaction])
			);
			this._activeWindow = cashflowWindow;
			this._hasTransactionSnapshot = true;
			this._watchedAccountsKey = this.getWatchedAccountsKey(accounts);
			this.recomputeFromTransactionMap(accounts, cashflowWindow);
		} finally {
			this._recomputeAllInFlight--;
			if (!this._disposed && this.sync.isCurrent(token)) this.isLoading = false;
		}
	}

	private getCashflowWindow() {
		return computeCashflowWindow();
	}

	private recomputeFromTransactionMap(
		accounts: AccountWithBalance[],
		cashflowWindow: CashflowWindow
	) {
		const accountPerspectiveById = new SvelteMap(
			accounts.map((account) => [account.id, account.perspective])
		);
		const accountCurrencyById = new SvelteMap(
			accounts.map((account) => [account.id, account.currency])
		);

		const { avg3m, avg6m, avgYtd, avg1y, periods } = computeAveragesFromTransactions(
			this._transactionsById.values(),
			{
				window: cashflowWindow,
				perspectiveOf: (accountId) =>
					accountPerspectiveById.get(accountId) ?? AccountSharesPerspectiveOptions.NORMAL,
				currencyOf: (accountId) => accountCurrencyById.get(accountId) ?? 'USD',
				convert: (value, currency, date) => this._fx.convert(value, currency, date)
			}
		);

		this.avg3m = avg3m;
		this.avg6m = avg6m;
		this.avgYtd = avgYtd;
		this.avg1y = avg1y;
		this.periods = periods;
	}

	dispose() {
		this._disposed = true;
		this.sync.cancel();
		this._pb.unregisterRealtimeSync(this.sync);
		this.unsubscribeRealtime();
	}
}

export function setCashflowContext(pb: PocketBaseContext) {
	return setContext('cashflow', new CashflowContext(pb));
}

export function getCashflowContext() {
	return getContext<ReturnType<typeof setCashflowContext>>('cashflow');
}
