<script lang="ts">
	import { UTCDate } from '@date-fns/utc';
	import { startOfDay } from 'date-fns';
	import { untrack } from 'svelte';

	import { getAccountsContext } from '$lib/accounts.svelte';
	import { getAssetsContext } from '$lib/assets.svelte';
	import { type TrendSecurityBalance } from '$lib/balance-series';
	import { formatCurrency } from '$lib/components/currency';
	import Page from '$lib/components/page.svelte';
	import { slicePeriodRows, type PeriodKey } from '$lib/components/period-tabs.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import TimeSeriesChart from '$lib/components/time-series-chart.svelte';
	import { logError } from '$lib/logger';
	import { m } from '$lib/paraglide/messages';
	import type {
		AccountBalancesResponse,
		AccountsResponse,
		AssetBalancesResponse,
		AssetsResponse,
		SecurityBalancesResponse
	} from '$lib/pocketbase.schema';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { StaleSync } from '$lib/realtime-sync';
	import { getSecuritiesContext } from '$lib/securities.svelte';
	import { projectSignedValue } from '$lib/sharing';
	import { toNumber } from '$lib/utils';

	import ChartNetWorth from './growth.svelte';
	import Performance from './performance.svelte';
	import {
		buildPreparedMaps,
		findEarliestBalanceDate,
		type TrendMemberRow,
		type TrendMemberSeries
	} from './trends';

	const pb = getPocketBaseContext();
	const accountsCtx = getAccountsContext();
	const assetsCtx = getAssetsContext();
	const securitiesCtx = getSecuritiesContext();

	let bootstrapped = $state(false);
	const isLoading = $derived(!bootstrapped);

	// Raw state: the balance collections and derived series are large (thousands of rows),
	// always replaced wholesale, and never mutated in place - deep proxies would only add
	// per-property traps to the recompute loops and charts that read them.
	let memberSeries: TrendMemberSeries = $state.raw({ members: [], rows: [] });
	let rawAccounts: AccountsResponse[] = $state.raw([]);
	let rawAssets: AssetsResponse[] = $state.raw([]);
	let rawFullHistoryAccountBalances: AccountBalancesResponse[] = $state.raw([]);
	let rawFullHistorySecurityBalances: TrendSecurityBalance[] = $state.raw([]);
	let rawFullHistoryAssetBalances: AssetBalancesResponse[] = $state.raw([]);

	const includedAccounts = $derived.by(
		() =>
			new Map(
				(accountsCtx?.accounts ?? [])
					.filter((account) => !account.participantExcluded)
					.map((account) => [account.id, account] as const)
			)
	);
	const includedAssets = $derived.by(
		() =>
			new Map(
				(assetsCtx?.assets ?? [])
					.filter((asset) => !asset.participantExcluded)
					.map((asset) => [asset.id, asset] as const)
			)
	);
	const includedSignature = $derived.by(() =>
		JSON.stringify({
			accounts: (accountsCtx?.accounts ?? []).map((account) => [
				account.id,
				account.participantExcluded,
				account.perspective,
				account.closed,
				account.balanceGroup,
				account.name,
				account.currency
			]),
			assets: (assetsCtx?.assets ?? []).map((asset) => [
				asset.id,
				asset.participantExcluded,
				asset.perspective,
				asset.sold,
				asset.balanceGroup,
				asset.name,
				asset.currency
			])
		})
	);
	const prepared = $derived.by(() =>
		buildPreparedMaps(
			rawAccounts,
			rawAssets,
			securitiesCtx?.securities ?? [],
			rawFullHistoryAccountBalances,
			rawFullHistorySecurityBalances,
			rawFullHistoryAssetBalances
		)
	);

	function isDefined<T>(value: T | null | undefined): value is T {
		return value !== null && value !== undefined;
	}

	function compareBalances<T extends { asOf: string; created: string }>(a: T, b: T) {
		if (a.asOf !== b.asOf) return a.asOf < b.asOf ? -1 : 1;
		if (a.created !== b.created) return a.created < b.created ? -1 : 1;
		return 0;
	}

	function projectAccountBalance(balance: AccountBalancesResponse) {
		const account = includedAccounts.get(balance.account);
		if (!account) return null;
		return {
			...balance,
			value:
				account.closed && new Date(balance.asOf) >= new Date(account.closed)
					? 0
					: projectSignedValue(balance.value, account.perspective)
		};
	}

	function projectSecurityBalance(
		balance: SecurityBalancesResponse<number, number, number, number>
	) {
		const account = includedAccounts.get(balance.account);
		if (!account) return null;
		const value = toNumber(balance.value);
		return {
			...balance,
			value:
				account.closed && new Date(balance.asOf) >= new Date(account.closed)
					? 0
					: value === null
						? null
						: projectSignedValue(value, account.perspective),
			quantity:
				account.closed && new Date(balance.asOf) >= new Date(account.closed) ? 0 : balance.quantity
		};
	}

	function projectAssetBalance(balance: AssetBalancesResponse) {
		const asset = includedAssets.get(balance.asset);
		if (!asset) return null;
		return {
			...balance,
			marketValue:
				asset.sold && new Date(balance.asOf) >= new Date(asset.sold)
					? 0
					: projectSignedValue(balance.marketValue, asset.perspective)
		};
	}

	const sync = new StaleSync(pb, 'trends', 'refresh_balances', (token) => refresh(token));
	let disposed = false;
	let lastIncludedSignature = '';

	async function refresh(token: number) {
		// Claim the signature this refresh reads before issuing it, so the signature effect treats the
		// set as already covered instead of scheduling a duplicate refresh on top of the bootstrap one.
		// A refresh that fails does not have to give the claim back: the sync keeps the page stale and
		// its retry re-reads `includedSignature`, so recovery never depends on this value.
		lastIncludedSignature = includedSignature;
		// The filters name only what is excluded, and the sort is by id, so the server reads each page
		// straight off the id index. Naming every account or sorting by date makes it gather and sort
		// the whole history again for each page. Balances that tie on date keep this id order below.
		const accountFilter = (accountsCtx?.accounts ?? [])
			.filter((account) => account.participantExcluded)
			.map((account) => `account!='${account.id}'`)
			.join(' && ');
		const assetFilter = (assetsCtx?.assets ?? [])
			.filter((asset) => asset.participantExcluded)
			.map((asset) => `asset!='${asset.id}'`)
			.join(' && ');
		const [accountBalances, securityBalances, assetBalances] = await Promise.all([
			pb.authedClient.collection('accountBalances').getFullList<AccountBalancesResponse>({
				sort: 'id',
				filter: accountFilter,
				fields: 'account,value,asOf,created',
				requestKey: null
			}),
			pb.authedClient
				.collection('securityBalances')
				.getFullList<SecurityBalancesResponse<number, number, number, number>>({
					sort: 'id',
					filter: accountFilter,
					fields: 'account,security,value,quantity,asOf,created',
					requestKey: null
				}),
			pb.authedClient.collection('assetBalances').getFullList<AssetBalancesResponse>({
				sort: 'id',
				filter: assetFilter,
				fields: 'asset,marketValue,asOf,created',
				requestKey: null
			})
		]);

		if (disposed || !sync.isCurrent(token)) return;

		rawAccounts = Array.from(includedAccounts.values());
		rawAssets = Array.from(includedAssets.values());
		rawFullHistoryAccountBalances = accountBalances
			.map(projectAccountBalance)
			.filter(isDefined)
			.sort(compareBalances);
		rawFullHistorySecurityBalances = securityBalances
			.map(projectSecurityBalance)
			.filter(isDefined)
			.sort(compareBalances);
		rawFullHistoryAssetBalances = assetBalances
			.map(projectAssetBalance)
			.filter(isDefined)
			.sort(compareBalances);
		// Only a committed refresh clears the loading state: a failed bootstrap must not render empty
		// charts as if they were the answer while the sync is still retrying.
		bootstrapped = true;
	}

	function invalidate() {
		if (disposed) return;
		sync.invalidate();
	}

	$effect(() => {
		const unsubscribes: Array<() => void> = [];
		pb.registerRealtimeSync(sync);
		function addSubscription(subscription: Promise<() => void>) {
			subscription
				.then((unsubscribe) => {
					if (disposed) {
						unsubscribe();
						return;
					}
					unsubscribes.push(unsubscribe);
				})
				.catch((error) => {
					if (disposed) logError('trends', 'stale_subscription', error);
					else pb.handleSubscriptionError(error, 'trends', 'subscribe_balances');
				});
		}

		addSubscription(pb.authedClient.collection('accountBalances').subscribe('*', invalidate));
		addSubscription(pb.authedClient.collection('securityBalances').subscribe('*', invalidate));
		addSubscription(pb.authedClient.collection('assetBalances').subscribe('*', invalidate));

		return () => {
			disposed = true;
			sync.cancel();
			pb.unregisterRealtimeSync(sync);
			for (const unsubscribe of unsubscribes) unsubscribe();
		};
	});

	// Defer the bootstrap refresh until the accounts and assets contexts have finished their
	// initial load - refreshing earlier would query with empty inclusion maps and resolve to a
	// false empty state before the contexts ever land.
	$effect(() => {
		if (bootstrapped) return;
		if (accountsCtx?.isLoading || assetsCtx?.isLoading) return;
		untrack(() => {
			void sync.refreshNow();
		});
	});

	$effect(() => {
		const signature = includedSignature;
		if (signature === lastIncludedSignature) return;
		const refreshStarted = sync.current > 0;
		lastIncludedSignature = signature;
		if (!bootstrapped && !refreshStarted) return;
		invalidate();
	});

	const isEmpty = $derived(!rawAccounts.length && !rawAssets.length);
	// NOTE: reference the raw tokens (--cash, not --color-cash): ChartStyle re-emits each config
	// color as --color-<key> per chart, so var(--color-cash) would be a circular reference.
	const groupCharts = [
		{ key: 'cash', label: m.trends_series_cash_label(), color: 'var(--cash)' },
		{ key: 'debt', label: m.trends_series_debt_label(), color: 'var(--debt)' },
		{ key: 'investment', label: m.trends_series_investment_label(), color: 'var(--investment)' },
		{ key: 'other', label: m.trends_series_other_label(), color: 'var(--other-assets)' }
	] as const;
	const membersByGroup = $derived(
		Map.groupBy(
			memberSeries.members.toSorted((a, b) => a.label.localeCompare(b.label)),
			(member) => member.group
		)
	);
	// Shades of the group color, stepping toward the background so the chart reads as its group
	function memberColor(color: string, index: number, count: number) {
		return `color-mix(in oklab, ${color}, var(--background) ${Math.round((index * 60) / count)}%)`;
	}
	const groupPeriods = $state<Record<(typeof groupCharts)[number]['key'], PeriodKey>>({
		cash: '1y',
		debt: '1y',
		investment: '1y',
		other: '1y'
	});
	// Anchors every chart's MAX window at the earliest balance instead of the base range start,
	// so MAX never pads a zero lead-in when history is shorter than five years
	const maxStartTime = $derived.by(() => {
		const earliest = findEarliestBalanceDate(
			rawFullHistoryAccountBalances,
			rawFullHistorySecurityBalances,
			rawFullHistoryAssetBalances
		);
		return earliest ? startOfDay(new UTCDate(earliest.getTime())).getTime() : null;
	});
	const maxStart = $derived(maxStartTime === null ? null : new UTCDate(maxStartTime));
</script>

<Page pageTitle={m.trends_page_title()}>
	<Section>
		<ChartNetWorth {maxStart} bind:memberSeries {isLoading} {prepared} {rawAccounts} {rawAssets} />
	</Section>

	<Section>
		<SectionTitle title={m.trends_performance_section_title()} />
		<Performance
			{isLoading}
			{prepared}
			{rawAccounts}
			{rawAssets}
			{rawFullHistoryAccountBalances}
			{rawFullHistorySecurityBalances}
			{rawFullHistoryAssetBalances}
		/>
	</Section>

	{#if isLoading || !isEmpty}
		<div class="grid grid-cols-1 gap-8 xl:grid-cols-2">
			{#each groupCharts as group (group.key)}
				{@const members = membersByGroup.get(group.key) ?? []}
				{#if isLoading || members.length}
					<Section>
						<!-- The window is sliced here as well as inside the chart so members with no
						data in the chosen period drop out of the series entirely (null means "no
						data in this window", not a contributed zero) -->
						{@const windowedRows = slicePeriodRows(
							memberSeries.rows,
							groupPeriods[group.key],
							maxStart
						)}
						{@const windowedMembers = members.filter((member) =>
							windowedRows.some((row) => row.values[member.key] !== null)
						)}
						<TimeSeriesChart
							title={group.label}
							{isLoading}
							rows={memberSeries.rows}
							bind:period={groupPeriods[group.key]}
							{maxStart}
							series={windowedMembers.map((member, index) => ({
								key: member.key,
								label: member.label,
								color: memberColor(group.color, index, windowedMembers.length),
								value: (row: TrendMemberRow) => row.values[member.key] ?? 0,
								isLiability: group.key === 'debt'
							}))}
							emptyMessage={m.trends_empty()}
							formatAxisValue={(value) => formatCurrency(Math.round(value))}
							formatTooltipValue={(value) => formatCurrency(value)}
							showLegend
							data-group-chart={group.key}
						/>
					</Section>
				{/if}
			{/each}
		</div>
	{/if}
</Page>
