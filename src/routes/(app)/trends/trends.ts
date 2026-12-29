import type { AccountWithBalance } from '$lib/accounts.svelte';
import type { AssetWithBalance } from '$lib/assets.svelte';
import { type TrendSecurityBalance } from '$lib/balance-series';
import type {
	AccountBalancesResponse,
	AssetBalancesResponse,
	SecuritiesResponse
} from '$lib/pocketbase.schema';
import { projectSignedValue } from '$lib/sharing';
import { toNumber } from '$lib/utils';

// The fields each history is downloaded with
export type AccountHistoryRow = Pick<
	AccountBalancesResponse,
	'account' | 'value' | 'asOf' | 'created'
>;
export type SecurityHistoryRow = Omit<TrendSecurityBalance, 'id'>;
export type AssetHistoryRow = Pick<
	AssetBalancesResponse,
	'asset' | 'marketValue' | 'asOf' | 'created'
>;

export type TrendGroupKey = 'net' | 'cash' | 'debt' | 'investment' | 'other';
export type TrendSeriesRow = {
	date: Date;
	net: number;
	cash: number;
	debt: number;
	investment: number;
	other: number;
	isUnconverted: Record<TrendGroupKey, boolean>;
};

// Per-entity daily series for the group charts: each member is an account (its balance plus
// its positions) or an asset, mapped into its balance group. A null value means the entity
// contributed nothing that day (no balance yet, or closed/sold), which lets a windowed slice
// drop members with no data in its window; contributed zeros stay numeric.
export type TrendMember = { key: string; label: string; group: Exclude<TrendGroupKey, 'net'> };
export type TrendMemberRow = { date: Date; values: Record<string, number | null> };
export type TrendMemberSeries = { members: TrendMember[]; rows: TrendMemberRow[] };

export const trendGroupByBalanceGroup = {
	CASH: 'cash',
	DEBT: 'debt',
	INVESTMENT: 'investment',
	OTHER: 'other'
} as const;

// What an account, position or asset is worth from one of its balances until the next. A null value
// is a position that is sold out or was never priced, which contributes nothing.
type TrendStep = { time: number; value: number | null; isUnconverted: boolean };

export type TrendSource = {
	// The account or asset whose series this rolls up into
	memberKey: string;
	group: TrendMember['group'];
	isPosition: boolean;
	// When the account closed or the asset sold; Infinity while it is open
	endTime: number;
	steps: TrendStep[];
};

// Balances must be in ascending date order. Dates are parsed and amounts converted once per balance
// here, so the charts and the table can walk years of days without repeating either.
export function buildTrendSources(
	accounts: AccountWithBalance[],
	assets: AssetWithBalance[],
	securities: SecuritiesResponse[],
	accountBalances: AccountHistoryRow[],
	securityBalances: SecurityHistoryRow[],
	assetBalances: AssetHistoryRow[],
	convert: (
		value: number,
		currency: string,
		date: string
	) => { value: number; isUnconverted: boolean }
) {
	const accountById = new Map(accounts.map((account) => [account.id, account] as const));
	const assetById = new Map(assets.map((asset) => [asset.id, asset] as const));
	const securityCurrencyById = new Map(
		securities.map((security) => [security.id, security.currency] as const)
	);
	const sources: TrendSource[] = [];

	function addSource<T extends { asOf: string }>(
		entity: AccountWithBalance | AssetWithBalance,
		endedAt: string | undefined,
		isPosition: boolean,
		currency: string,
		balances: T[],
		valueOf: (balance: T) => number | null
	) {
		const endTime = endedAt ? new Date(endedAt).getTime() : Number.POSITIVE_INFINITY;
		sources.push({
			memberKey: entity.id,
			group: trendGroupByBalanceGroup[entity.balanceGroup],
			isPosition,
			endTime,
			steps: balances.map((balance) => {
				const time = new Date(balance.asOf).getTime();
				// A balance dated after the end can still fall on the last open day
				const value = time >= endTime ? (isPosition ? null : 0) : valueOf(balance);
				if (value === null) return { time, value, isUnconverted: false };
				const conversion = convert(
					projectSignedValue(value, entity.perspective),
					currency,
					balance.asOf
				);
				return { time, value: conversion.value, isUnconverted: conversion.isUnconverted };
			})
		});
	}

	for (const [id, balances] of Map.groupBy(accountBalances, (balance) => balance.account)) {
		const account = accountById.get(id);
		if (!account) continue;
		addSource(
			account,
			account.closed,
			false,
			account.currency,
			balances,
			(balance) => balance.value ?? 0
		);
	}
	for (const balances of Map.groupBy(
		securityBalances,
		(balance) => `${balance.account}:${balance.security}`
	).values()) {
		const account = accountById.get(balances[0].account);
		if (!account) continue;
		// A position keeps its last known value through balances that carry none, until it sells out
		let lastKnownValue: number | null = null;
		addSource(
			account,
			account.closed,
			true,
			// NOTE: securities load from a different context than these balances, so their currency
			// map can briefly lag; fall back to the account's currency so all-USD data stays
			// unconverted instead of flashing an FX indicator during that window.
			securityCurrencyById.get(balances[0].security) ?? account.currency,
			balances,
			(balance) => {
				if (toNumber(balance.quantity) === 0) lastKnownValue = null;
				else lastKnownValue = toNumber(balance.value) ?? lastKnownValue;
				return lastKnownValue;
			}
		);
	}
	for (const [id, balances] of Map.groupBy(assetBalances, (balance) => balance.asset)) {
		const asset = assetById.get(id);
		if (!asset) continue;
		addSource(
			asset,
			asset.sold,
			false,
			asset.currency,
			balances,
			(balance) => balance.marketValue ?? 0
		);
	}
	return sources;
}

// Amounts that cancel out rarely add up to exactly zero in floating point: 300.30 - 700.70 + 400.40
// leaves -5.7e-14, and a change measured against that reads as quadrillions of percent. A sum no
// larger than the error its own additions can leave is zero. That error is relative to the amounts
// added, so a balance that is genuinely tiny is kept.
class Sum {
	private sum = 0;
	private size = 0;
	private count = 0;

	add(amount: number) {
		this.sum += amount;
		this.size += Math.abs(amount);
		this.count++;
	}

	get total() {
		return Math.abs(this.sum) <= this.size * this.count * Number.EPSILON ? 0 : this.sum;
	}
}

// Returns a function that totals what every open source is worth at `time`, per group and per member.
// Call it with ascending times: it moves forward from where the previous call stopped. Balances count
// up to `cutoff`, and positions up to `positionCutoff`.
export function createTrendReader(sources: TrendSource[]) {
	const indexes = sources.map(() => -1);
	return (time: number, cutoff: number, positionCutoff: number) => {
		const sums: Record<TrendGroupKey, Sum> = {
			net: new Sum(),
			cash: new Sum(),
			debt: new Sum(),
			investment: new Sum(),
			other: new Sum()
		};
		const isUnconverted: Record<TrendGroupKey, boolean> = {
			net: false,
			cash: false,
			debt: false,
			investment: false,
			other: false
		};
		const memberSums: Record<string, Sum> = {};
		for (let i = 0; i < sources.length; i++) {
			const source = sources[i];
			const limit = source.isPosition ? positionCutoff : cutoff;
			let index = indexes[i];
			while (index + 1 < source.steps.length && source.steps[index + 1].time <= limit) index++;
			indexes[i] = index;
			if (index < 0 || time >= source.endTime) continue;
			const step = source.steps[index];
			if (step.value === null) continue;
			if (step.isUnconverted) {
				isUnconverted[source.group] = true;
				isUnconverted.net = true;
			} else {
				sums[source.group].add(step.value);
				sums.net.add(step.value);
			}
			(memberSums[source.memberKey] ??= new Sum()).add(step.isUnconverted ? 0 : step.value);
		}
		const members: Record<string, number> = {};
		for (const key in memberSums) members[key] = memberSums[key].total;
		return {
			totals: {
				net: sums.net.total,
				cash: sums.cash.total,
				debt: sums.debt.total,
				investment: sums.investment.total,
				other: sums.other.total,
				isUnconverted
			},
			members
		};
	};
}
