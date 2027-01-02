<script lang="ts">
	import { page } from '$app/state';
	import { getBalanceGroupMeta } from '$lib/account-utils';
	import { getAssetsContext } from '$lib/assets.svelte';
	import { formatNativeCurrency } from '$lib/components/currency';
	import KeyValue from '$lib/components/key-value.svelte';
	import Number from '$lib/components/number.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import SharedRecordReadonlyBanner from '$lib/components/shared-record-readonly-banner.svelte';
	import TimeSeriesChart from '$lib/components/time-series-chart.svelte';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { m } from '$lib/paraglide/messages';
	import { AssetsBalanceGroupOptions, type AssetBalancesResponse } from '$lib/pocketbase.schema';
	import { getPocketBaseContext } from '$lib/pocketbase.svelte';
	import { projectSignedValue } from '$lib/sharing';
	import { formatDate } from '$lib/utils';

	const assetsContext = getAssetsContext();
	const pb = getPocketBaseContext();

	const assetId = $derived(page.params.id);
	const asset = $derived(assetId ? assetsContext.getAsset(assetId) : null);
	const isLoading = $derived(assetsContext.isLoading);
	const loaded = $derived(!isLoading && !!asset);
	const canWrite = $derived(Boolean(asset?.canWrite));

	const showBanner = $derived(loaded && !canWrite);

	const balanceHistoryAssetId = $derived(asset?.id ?? '');
	const balanceHistoryPerspective = $derived(asset?.perspective);
	let balanceHistory = $state<{ date: Date; value: number }[]>([]);
	let balanceHistoryLoading = $state(true);

	$effect(() => {
		balanceHistory = [];
		balanceHistoryLoading = Boolean(balanceHistoryAssetId);
	});

	$effect(() => {
		const id = balanceHistoryAssetId;
		const perspective = balanceHistoryPerspective;
		const balanceEvent = assetsContext.lastBalanceEvent;
		let cancelled = false;
		if (!id || perspective === undefined || balanceEvent === 0) return;

		void pb.authedClient
			.collection('assetBalances')
			.getFullList<AssetBalancesResponse>({
				filter: `asset='${id}'`,
				sort: 'asOf,created,id',
				fields: 'id,marketValue,asOf',
				requestKey: null
			})
			.then((records) => {
				if (cancelled) return;
				balanceHistory = records.map((record) => ({
					date: new Date(record.asOf),
					value: projectSignedValue(record.marketValue ?? 0, perspective)
				}));
				balanceHistoryLoading = false;
			})
			.catch((error) => {
				if (cancelled) return;
				pb.handleConnectionError(error, 'assets', 'balance_history');
				balanceHistoryLoading = false;
			});

		return () => {
			cancelled = true;
		};
	});
</script>

{#if showBanner}
	<Section>
		<SharedRecordReadonlyBanner title={m.assets_readonly_title()} />
	</Section>
{/if}

<Section>
	<SectionTitle title={m.overview_section_summary()} />
	<div
		role="region"
		aria-label={m.overview_section_summary()}
		class="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4"
	>
		<KeyValue
			title={m.assets_label_market_value()}
			value={asset?.displayMarketValue ?? null}
			variant="outline"
			decimalScale={2}
			isConverted={asset?.isConverted}
			isUnconverted={asset?.isUnconverted}
			missingCurrency={asset?.missingCurrency}
			nativeCurrency={asset?.currency}
			nativeValue={asset?.marketValue}
			isLoading={!loaded}
		/>
		<KeyValue
			title={m.assets_label_book_value()}
			value={asset?.displayBookValue ?? null}
			variant="outline"
			decimalScale={2}
			isConverted={asset?.isConverted}
			isUnconverted={asset?.isUnconverted}
			missingCurrency={asset?.missingCurrency}
			nativeCurrency={asset?.currency}
			nativeValue={asset?.bookValue}
			isLoading={!loaded}
		/>
		<KeyValue title={m.summary_last_updated()} variant="outline" isLoading={!loaded}>
			{#if asset?.balanceAsOf}
				<Number value={formatDate(asset.balanceAsOf)} />
			{:else}
				<span class="text-muted-foreground">~</span>
			{/if}
		</KeyValue>
		<KeyValue title={m.assets_label_balance_group()} variant="outline" isLoading={!loaded}>
			{#if asset}
				{@const group = getBalanceGroupMeta()[asset.balanceGroup]}
				<Badge variant={group.variant} class="-my-1 align-middle">{group.label}</Badge>
			{/if}
		</KeyValue>
	</div>
</Section>

<Section>
	<!-- The USD fallback is never hit: the chart only renders once the asset has loaded -->
	<TimeSeriesChart
		title={m.balance_history_section_title()}
		isLoading={!loaded || balanceHistoryLoading || !asset}
		rows={balanceHistory}
		period="max"
		series={[
			{
				key: 'value',
				label: m.balance_history_series_label(),
				color: 'var(--brand)',
				value: (point) => point.value,
				isLiability: asset?.balanceGroup === AssetsBalanceGroupOptions.DEBT
			}
		]}
		emptyMessage={m.balance_history_empty()}
		formatAxisValue={(value) =>
			formatNativeCurrency(Math.round(value), 0, asset?.currency ?? 'USD')}
		formatTooltipValue={(value) => formatNativeCurrency(value, 2, asset?.currency ?? 'USD')}
	/>
</Section>
