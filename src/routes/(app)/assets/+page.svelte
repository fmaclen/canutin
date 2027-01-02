<script lang="ts">
	import { SvelteMap } from 'svelte/reactivity';

	import { resolve } from '$app/paths';
	import { getAssetsContext } from '$lib/assets.svelte';
	import Currency, { getCurrencyFxLabel } from '$lib/components/currency.svelte';
	import Empty from '$lib/components/empty.svelte';
	import KeyValue from '$lib/components/key-value.svelte';
	import Link from '$lib/components/link.svelte';
	import Number from '$lib/components/number.svelte';
	import Page from '$lib/components/page.svelte';
	import RecordLink from '$lib/components/record-link.svelte';
	import SectionTitle from '$lib/components/section-title.svelte';
	import Section from '$lib/components/section.svelte';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Skeleton } from '$lib/components/ui/skeleton/index';
	import * as Table from '$lib/components/ui/table/index';
	import * as Tabs from '$lib/components/ui/tabs/index';
	import * as Tooltip from '$lib/components/ui/tooltip/index.js';
	import { getExchangeRatesContext } from '$lib/exchange-rates.svelte';
	import { m } from '$lib/paraglide/messages';
	import { TableSort } from '$lib/sorting.svelte';
	import { createSortComparator, formatPercent, sumPartial, type SortState } from '$lib/utils';

	type BalanceGroup = 'CASH' | 'DEBT' | 'INVESTMENT' | 'OTHER';

	const assetsContext = getAssetsContext();
	const fx = getExchangeRatesContext();

	const groupMeta: Record<
		BalanceGroup,
		{ label: string; badge: 'cash' | 'debt' | 'investment' | 'other' }
	> = {
		CASH: { label: m.assets_group_cash_label(), badge: 'cash' },
		DEBT: { label: m.assets_group_debt_label(), badge: 'debt' },
		INVESTMENT: { label: m.assets_group_investment_label(), badge: 'investment' },
		OTHER: { label: m.assets_group_other_label(), badge: 'other' }
	};

	type FilterOption = 'all' | 'owned' | 'sold';

	type AssetRow = {
		id: string;
		name: string;
		bookValue: number;
		nativeBookValue: number;
		marketValue: number;
		nativeMarketValue: number;
		typeName: string;
		balanceGroup: BalanceGroup;
		participantExcluded: boolean;
		sold: boolean;
		gain: number;
		nativeGain: number;
		gainPercent: number;
		isShared: boolean;
		isConverted: boolean;
		isUnconverted: boolean;
		missingCurrency: string | null;
		nativeCurrency: string;
	};

	const filters: Array<{
		key: FilterOption;
		label: string;
		empty: string;
		predicate: (row: AssetRow) => boolean;
	}> = [
		{
			key: 'all',
			label: m.assets_filter_all_label(),
			empty: m.assets_filter_all_empty(),
			predicate: () => true
		},
		{
			key: 'owned',
			label: m.assets_filter_owned_label(),
			empty: m.assets_filter_owned_empty(),
			predicate: (row) => !row.sold
		},
		{
			key: 'sold',
			label: m.assets_filter_sold_label(),
			empty: m.assets_filter_sold_empty(),
			predicate: (row) => row.sold
		}
	];

	let filter: FilterOption = $state('owned');

	type AssetSortColumn = 'name' | 'bookValue' | 'gain' | 'gainPercent' | 'marketValue';
	const validSortColumns: AssetSortColumn[] = [
		'name',
		'bookValue',
		'gain',
		'gainPercent',
		'marketValue'
	];

	const defaultSort: SortState<AssetSortColumn> = { column: 'marketValue', direction: 'desc' };
	const sort = new TableSort<AssetSortColumn>(validSortColumns, defaultSort);

	const sortedRows = $derived.by(() => {
		const rows = assetsContext.assets.map((asset) => ({
			id: asset.id,
			name: asset.name,
			bookValue: asset.displayBookValue,
			nativeBookValue: asset.bookValue,
			marketValue: asset.displayMarketValue,
			nativeMarketValue: asset.marketValue,
			typeName: assetsContext.getTypeName(asset.balanceType),
			balanceGroup: asset.balanceGroup as BalanceGroup,
			participantExcluded: asset.participantExcluded,
			sold: Boolean(asset.sold),
			gain: asset.displayGain,
			nativeGain: asset.gain,
			gainPercent: asset.gainPercent ?? 0,
			isShared: asset.isShared,
			isConverted: asset.isConverted,
			isUnconverted: asset.isUnconverted,
			missingCurrency: asset.missingCurrency,
			nativeCurrency: asset.currency
		}));

		const comparator = createSortComparator<AssetRow, AssetSortColumn>(sort.state, {
			name: (r) => r.name,
			bookValue: (r) => r.bookValue,
			gain: (r) => r.gain,
			gainPercent: (r) => r.gainPercent,
			marketValue: (r) => r.marketValue
		});
		return rows.sort(comparator);
	});

	const rowsByFilter = $derived.by(() => {
		const map = new SvelteMap<FilterOption, AssetRow[]>();
		for (const option of filters)
			map.set(
				option.key,
				sortedRows.filter((row) => option.predicate(row))
			);
		return map;
	});

	type AssetsTotal = { value: number | null; isPartial: boolean };

	const totalsByFilter = $derived.by(() => {
		const totals = new SvelteMap<FilterOption, AssetsTotal>();
		for (const option of filters) {
			const rows = rowsByFilter.get(option.key) ?? [];
			// NOTE: on the "owned" tab, excluded assets don't count toward the net market value, so
			// they're dropped before summing/flagging rather than counted as a converted 0.
			const contributing = rows.filter(
				(row) => !(option.key === 'owned' && row.participantExcluded)
			);
			const result = sumPartial(
				contributing.map((row) => (row.isUnconverted ? null : row.marketValue))
			);
			totals.set(option.key, {
				value: result.total,
				isPartial: result.isPartial
			});
		}
		return totals;
	});

	const isLoaded = $derived(assetsContext.lastBalanceEvent !== 0);

	function balanceSentiment(row: AssetRow) {
		if (row.sold || row.participantExcluded) return 'neutral';
		if (row.marketValue === 0) return 'neutral';
		if (row.balanceGroup === 'DEBT') return 'negative';
		return 'positive';
	}

	const statusMeta = {
		excluded: {
			label: m.assets_status_excluded_label(),
			description: m.assets_status_excluded_description()
		},
		sold: {
			label: m.assets_status_sold_label(),
			description: m.assets_status_sold_description()
		}
	} satisfies Record<'excluded' | 'sold', { label: string; description: string }>;

	type StatusBadgeId = keyof typeof statusMeta;
	type StatusBadge = { id: StatusBadgeId; label: string; description: string };

	function statusBadges(row: AssetRow) {
		const statuses: StatusBadge[] = [];
		if (row.participantExcluded) statuses.push({ id: 'excluded', ...statusMeta.excluded });
		if (row.sold) statuses.push({ id: 'sold', ...statusMeta.sold });
		return statuses;
	}
</script>

<Page pageTitle={m.assets_section_title()}>
	{#snippet actions()}
		<Link href={resolve('/assets/add')} class="text-sm">{m.assets_add_page_title()}</Link>
	{/snippet}
	<Section>
		<Tabs.Root bind:value={filter}>
			<SectionTitle title={m.assets_section_title()}>
				<Tabs.List>
					{#each filters as option (option.key)}
						<Tabs.Trigger value={option.key}>{option.label}</Tabs.Trigger>
					{/each}
				</Tabs.List>
			</SectionTitle>

			{#if !isLoaded}
				<Skeleton class="h-64" showSpinner />
			{:else}
				{#each filters as option (option.key)}
					<Tabs.Content value={option.key} class="flex flex-col space-y-2">
						{@const rowsForOption = rowsByFilter.get(option.key) ?? []}
						{@const total = totalsByFilter.get(option.key) ?? {
							value: null,
							isPartial: false
						}}
						<div class="grid grid-cols-1 gap-2 max-sm:mt-1.5 max-sm:mb-4 sm:grid-cols-2">
							<KeyValue
								title={m.sidebar_assets()}
								value={rowsForOption.length}
								variant="outline"
								format="number"
							/>
							<KeyValue
								title={m.summary_net_market_value()}
								value={total.value}
								variant="outline"
								decimalScale={2}
								isPartial={total.isPartial}
							/>
						</div>
						{#if rowsForOption.length === 0}
							<Empty class="full-bleed">
								{option.empty}
							</Empty>
						{:else}
							<div class="full-bleed bg-background overflow-hidden rounded-sm shadow-md">
								<Table.Root class="pin-last-column">
									<Table.Header>
										<Table.Row>
											<Table.SortableHead
												class="text-left whitespace-nowrap"
												column="name"
												sortColumn={sort.column}
												sortDirection={sort.direction}
												onSort={sort.toggle}
											>
												{m.assets_table_header_asset()}
											</Table.SortableHead>
											<Table.Head class="text-left whitespace-nowrap">
												{m.assets_table_header_group()}
											</Table.Head>
											<Table.Head class="text-left whitespace-nowrap">
												{m.assets_table_header_category()}
											</Table.Head>
											<Table.Head class="text-left whitespace-nowrap">
												{m.assets_table_header_status()}
											</Table.Head>
											<Table.SortableHead
												class="text-right whitespace-nowrap"
												column="bookValue"
												sortColumn={sort.column}
												sortDirection={sort.direction}
												onSort={sort.toggle}
											>
												{m.assets_table_header_book_value()}
											</Table.SortableHead>
											<Table.SortableHead
												class="text-right whitespace-nowrap"
												column="gain"
												sortColumn={sort.column}
												sortDirection={sort.direction}
												onSort={sort.toggle}
											>
												{m.assets_table_header_gain_loss()}
											</Table.SortableHead>
											<Table.SortableHead
												class="text-right whitespace-nowrap"
												column="gainPercent"
												sortColumn={sort.column}
												sortDirection={sort.direction}
												onSort={sort.toggle}
											>
												{m.assets_table_header_gain_percent()}
											</Table.SortableHead>
											<Table.SortableHead
												class="text-right whitespace-nowrap"
												column="marketValue"
												sortColumn={sort.column}
												sortDirection={sort.direction}
												onSort={sort.toggle}
											>
												{m.assets_table_header_market_value()}
											</Table.SortableHead>
										</Table.Row>
									</Table.Header>
									<Table.Body>
										<Table.SlidingRows
											isSettled={fx.canConvert}
											rows={rowsForOption}
											rowClass={(row) =>
												row.participantExcluded || row.sold
													? 'from-muted/30 to-muted/30 bg-linear-to-r'
													: ''}
										>
											{#snippet children(row)}
												<Table.Cell>
													<RecordLink
														type="asset"
														id={row.id}
														name={row.name}
														isShared={row.isShared}
														class="cell-truncate text-foreground/90 text-sm font-medium"
													/>
												</Table.Cell>
												<Table.Cell>
													<Badge variant={groupMeta[row.balanceGroup].badge}>
														{groupMeta[row.balanceGroup].label}
													</Badge>
												</Table.Cell>
												<Table.Cell>
													<div class="text-foreground/80 text-sm">{row.typeName}</div>
												</Table.Cell>
												<Table.Cell>
													{@const statuses = statusBadges(row)}
													<div class="flex flex-wrap gap-2">
														{#if statuses.length}
															{#each statuses as status (status.id)}
																<Tooltip.Root>
																	<Tooltip.Trigger class="inline-flex">
																		<Badge
																			variant="outline"
																			class="border-border/60 text-foreground/70 text-xs font-normal"
																		>
																			{status.label}
																		</Badge>
																	</Tooltip.Trigger>
																	<Tooltip.Content sideOffset={6}>
																		<p class="text-xs leading-snug font-normal">
																			{status.description}
																		</p>
																	</Tooltip.Content>
																</Tooltip.Root>
															{/each}
														{:else}
															<span class="text-muted-foreground text-xs">~</span>
														{/if}
													</div>
												</Table.Cell>
												<Table.Cell class="text-muted-foreground text-right tabular-nums">
													<Currency
														value={row.bookValue}
														decimalScale={2}
														sentiment="neutral"
														isConverted={row.isConverted}
														isUnconverted={row.isUnconverted}
														missingCurrency={row.missingCurrency}
														nativeCurrency={row.nativeCurrency}
														nativeValue={row.nativeBookValue}
													/>
												</Table.Cell>
												<Table.Cell class="text-right tabular-nums">
													<Currency
														value={row.gain}
														decimalScale={2}
														sentiment={row.gain > 0
															? 'positive'
															: row.gain < 0
																? 'negative'
																: 'neutral'}
														isConverted={row.isConverted}
														isUnconverted={row.isUnconverted}
														missingCurrency={row.missingCurrency}
														nativeCurrency={row.nativeCurrency}
														nativeValue={row.nativeGain}
													/>
												</Table.Cell>
												<Table.Cell class="text-right tabular-nums">
													{#if row.nativeBookValue === 0}
														<span class="text-muted-foreground">~</span>
													{:else}
														<Number
															value={formatPercent(row.gainPercent)}
															sentiment={row.gainPercent > 0
																? 'positive'
																: row.gainPercent < 0
																	? 'negative'
																	: 'neutral'}
														/>
													{/if}
												</Table.Cell>
												<Table.Cell class="text-right tabular-nums">
													{#if row.participantExcluded || row.sold}
														<Tooltip.Root>
															<Tooltip.Trigger
																class="border-border inline-block border-b border-dashed hover:border-current"
															>
																<Currency
																	value={row.marketValue}
																	decimalScale={2}
																	sentiment={balanceSentiment(row)}
																	isConverted={row.isConverted}
																	isUnconverted={row.isUnconverted}
																	missingCurrency={row.missingCurrency}
																	nativeCurrency={row.nativeCurrency}
																	nativeValue={row.nativeMarketValue}
																	showFxTooltip={false}
																/>
															</Tooltip.Trigger>
															<Tooltip.Content sideOffset={6}>
																<p class="text-xs leading-snug font-normal">
																	{row.sold
																		? m.assets_balance_tooltip_sold()
																		: m.assets_balance_tooltip_excluded()}
																</p>
																{#if row.isConverted || row.isUnconverted}
																	<p class="text-xs leading-snug font-normal">
																		{getCurrencyFxLabel({
																			decimalScale: 2,
																			isUnconverted: row.isUnconverted,
																			missingCurrency: row.missingCurrency,
																			nativeCurrency: row.nativeCurrency,
																			nativeValue: row.nativeMarketValue
																		})}
																	</p>
																{/if}
															</Tooltip.Content>
														</Tooltip.Root>
													{:else}
														<Currency
															value={row.marketValue}
															decimalScale={2}
															sentiment={balanceSentiment(row)}
															isConverted={row.isConverted}
															isUnconverted={row.isUnconverted}
															missingCurrency={row.missingCurrency}
															nativeCurrency={row.nativeCurrency}
															nativeValue={row.nativeMarketValue}
														/>
													{/if}
												</Table.Cell>
											{/snippet}
										</Table.SlidingRows>
									</Table.Body>
								</Table.Root>
							</div>
						{/if}
					</Tabs.Content>
				{/each}
			{/if}
		</Tabs.Root>
	</Section>
</Page>
