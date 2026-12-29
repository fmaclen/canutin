<script lang="ts">
	import { UTCDate } from '@date-fns/utc';
	import { startOfDay } from 'date-fns';
	import { untrack } from 'svelte';

	import { getAccountsContext, type AccountWithBalance } from '$lib/accounts.svelte';
	import { getAssetsContext, type AssetWithBalance } from '$lib/assets.svelte';
	import { formatCurrency } from '$lib/components/currency';
	import Page from '$lib/components/page.svelte';
	import { slicePeriodRows, type PeriodKey } from '$lib/components/period-tabs.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import TimeSeriesChart from '$lib/components/time-series-chart.svelte';
	import { getExchangeRatesContext } from '$lib/exchange-rates.svelte';
	import { m } from '$lib/paraglide/messages';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { StaleSync } from '$lib/realtime-sync';
	import { getSecuritiesContext } from '$lib/securities.svelte';

	import ChartNetWorth from './growth.svelte';
	import Performance from './performance.svelte';
	import {
		buildTrendSources,
		type AccountHistoryRow,
		type AssetHistoryRow,
		type SecurityHistoryRow,
		type TrendMemberRow,
		type TrendMemberSeries
	} from './trends';

	const pb = getPocketBaseContext();
	const accountsCtx = getAccountsContext();
	const assetsCtx = getAssetsContext();
	const securitiesCtx = getSecuritiesContext();
	const fx = getExchangeRatesContext();

	let bootstrapped = $state(false);
	// Without the rates and the securities' currencies, foreign holdings count at the wrong amount
	const isLoading = $derived(!bootstrapped || fx.isLoading || !!securitiesCtx?.isLoading);

	// Raw state: the balance collections and derived series are large (thousands of rows),
	// always replaced wholesale, and never mutated in place - deep proxies would only add
	// per-property traps to the recompute loops and charts that read them.
	let memberSeries: TrendMemberSeries = $state.raw({ members: [], rows: [] });
	let rawAccounts: AccountWithBalance[] = $state.raw([]);
	let rawAssets: AssetWithBalance[] = $state.raw([]);
	let rawAccountBalances: AccountHistoryRow[] = $state.raw([]);
	let rawSecurityBalances: SecurityHistoryRow[] = $state.raw([]);
	let rawAssetBalances: AssetHistoryRow[] = $state.raw([]);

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
	const sources = $derived(
		buildTrendSources(
			rawAccounts,
			rawAssets,
			securitiesCtx?.securities ?? [],
			rawAccountBalances,
			rawSecurityBalances,
			rawAssetBalances,
			(value, currency, date) => fx.convert(value, currency, date)
		)
	);

	function compareBalances(
		a: { asOf: string; created: string },
		b: { asOf: string; created: string }
	) {
		if (a.asOf !== b.asOf) return a.asOf < b.asOf ? -1 : 1;
		if (a.created !== b.created) return a.created < b.created ? -1 : 1;
		return 0;
	}

	// The SDK's getFullList waits for each page before asking for the next, which on a long history is
	// most of the wait. The first page says how many there are; `remaining` loads the others.
	async function startHistory<T>(collection: string, filter: string, fields: string) {
		const loadPage = (page: number) =>
			pb.authedClient.collection(collection).getList<T>(page, 1000, {
				sort: 'id',
				filter,
				fields,
				skipTotal: page > 1,
				requestKey: null
			});
		const { items, totalPages } = await loadPage(1);
		const pages = [items];
		return {
			pages,
			remaining: Array.from({ length: totalPages - 1 }, (_, index) => async () => {
				pages[index + 1] = (await loadPage(index + 2)).items;
			})
		};
	}

	// PocketBase refuses longer filters. Balances that are downloaded without one are left out later,
	// along with any others whose account or asset does not count.
	const MAX_FILTER_LENGTH = 3500;
	function excludeFilter(
		field: string,
		entities: Array<{ id: string; participantExcluded: boolean }>
	) {
		const filter = entities
			.filter((entity) => entity.participantExcluded)
			.map((entity) => `${field}!='${entity.id}'`)
			.join(' && ');
		return filter.length > MAX_FILTER_LENGTH ? '' : filter;
	}

	// Counts the changes heard about, so a download that one of them interrupted can be recognized
	let changeCount = 0;
	class TrendsSync extends StaleSync {
		invalidate() {
			changeCount++;
			super.invalidate();
		}
	}
	const sync = new TrendsSync(pb, 'trends', 'refresh_balances', (token) => refresh(token));
	let lastIncludedSignature = '';

	async function refresh(token: number) {
		// Claim the signature this refresh reads before issuing it, so the signature effect treats the
		// set as already covered instead of scheduling a duplicate refresh on top of the bootstrap one.
		// A refresh that fails does not have to give the claim back: the sync keeps the page stale and
		// its retry re-reads `includedSignature`, so recovery never depends on this value.
		lastIncludedSignature = includedSignature;
		const changesAtStart = changeCount;
		// The filters name only what is excluded, and the sort is by id, so the server reads each page
		// straight off the id index. Naming every account or sorting by date makes it gather and sort
		// the whole history again for each page. Balances that tie on date keep this id order below.
		const accountFilter = excludeFilter('account', accountsCtx?.accounts ?? []);
		const assetFilter = excludeFilter('asset', assetsCtx?.assets ?? []);
		const [accountHistory, securityHistory, assetHistory] = await Promise.all([
			startHistory<AccountHistoryRow>(
				'accountBalances',
				accountFilter,
				'account,value,asOf,created'
			),
			startHistory<SecurityHistoryRow>(
				'securityBalances',
				accountFilter,
				'account,security,value,quantity,asOf,created'
			),
			startHistory<AssetHistoryRow>('assetBalances', assetFilter, 'asset,marketValue,asOf,created')
		]);
		// Four at a time leaves the browser's six connections room for everything else
		const remaining = [accountHistory, securityHistory, assetHistory].flatMap(
			(history) => history.remaining
		);
		await Promise.all(
			Array.from({ length: 4 }, async () => {
				// A newer refresh, or leaving the page, makes the rest of this one pointless
				while (remaining.length && sync.isCurrent(token)) {
					try {
						await remaining.shift()!();
					} catch (error) {
						// The refresh has failed, so the other three stop too
						remaining.length = 0;
						throw error;
					}
				}
			})
		);

		if (!sync.isCurrent(token)) return;
		// A balance added or deleted between two pages moves the rest along, so one can be missed. The
		// change has already scheduled another refresh, which will have them all.
		if (changeCount !== changesAtStart) return;

		rawAccounts = Array.from(includedAccounts.values());
		rawAssets = Array.from(includedAssets.values());
		rawAccountBalances = accountHistory.pages.flat().sort(compareBalances);
		rawSecurityBalances = securityHistory.pages.flat().sort(compareBalances);
		rawAssetBalances = assetHistory.pages.flat().sort(compareBalances);
		// Only a committed refresh clears the loading state: a failed bootstrap must not render empty
		// charts as if they were the answer while the sync is still retrying.
		bootstrapped = true;
	}

	$effect(() => {
		pb.registerRealtimeSync(sync, ['accountBalances', 'securityBalances', 'assetBalances']);
		return () => pb.unregisterRealtimeSync(sync);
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
		sync.invalidate();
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
	const maxStartTime = $derived(
		sources.length
			? startOfDay(
					new UTCDate(Math.min(...sources.map((source) => source.steps[0].time)))
				).getTime()
			: null
	);
	// Kept apart so a refresh that leaves the start alone hands the charts the same date, not an equal
	// one they would all redraw for
	const maxStart = $derived(maxStartTime === null ? null : new UTCDate(maxStartTime));
</script>

<Page pageTitle={m.trends_page_title()}>
	<Section>
		<ChartNetWorth {maxStart} bind:memberSeries {isLoading} {sources} {rawAccounts} {rawAssets} />
	</Section>

	<Section>
		<SectionTitle title={m.trends_performance_section_title()} />
		<Performance {isLoading} {sources} {rawAccounts} {rawAssets} />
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
