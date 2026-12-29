<script lang="ts">
	import { UTCDate } from '@date-fns/utc';
	import { endOfDay, startOfDay, startOfYear, sub } from 'date-fns';

	import { formatCurrency } from '$lib/components/currency';
	import Empty from '$lib/components/empty.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton/index';
	import * as Table from '$lib/components/ui/table/index';
	import * as Tooltip from '$lib/components/ui/tooltip/index.js';
	import { getFormattingLocale } from '$lib/interface-preferences.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { AccountsResponse, AssetsResponse } from '$lib/pocketbase.schema';

	import { createTrendReader, type TrendGroupKey as GroupKey, type TrendSource } from './trends';

	let {
		isLoading,
		sources,
		rawAccounts,
		rawAssets
	}: {
		isLoading: boolean;
		sources: TrendSource[];
		rawAccounts: AccountsResponse[];
		rawAssets: AssetsResponse[];
	} = $props();

	const isEmpty = $derived(!rawAccounts.length && !rawAssets.length);

	// Returns a function giving the totals at a moment. Call it with ascending times.
	function createTotalsReader() {
		const readTrends = createTrendReader(sources);
		return (time: number) => readTrends(time, time, endOfDay(new UTCDate(time)).getTime()).totals;
	}

	type PeriodOffset = {
		days?: number;
		months?: number;
		years?: number;
		ytd?: boolean;
		max?: boolean;
	};
	type PeriodDef = { key: string; label: string; offset: PeriodOffset };
	const periods: PeriodDef[] = [
		{ key: '1w', label: m.trends_performance_period_1w_label(), offset: { days: 7 } },
		{ key: '1m', label: m.trends_performance_period_1m_label(), offset: { months: 1 } },
		{ key: '6m', label: m.period_6m_label(), offset: { months: 6 } },
		{ key: 'ytd', label: m.period_ytd_label(), offset: { ytd: true } },
		{ key: '1y', label: m.period_1y_label(), offset: { years: 1 } },
		{ key: '2y', label: m.period_2y_label(), offset: { years: 2 } },
		{ key: '5y', label: m.period_5y_label(), offset: { years: 5 } },
		{ key: 'max', label: m.period_max_label(), offset: { max: true } }
	];

	function percentChange(currentValue: number, previousValue: number) {
		if (!previousValue || previousValue === 0) return null;
		return (currentValue - previousValue) / Math.abs(previousValue);
	}

	function percentChangeDebtMagnitude(currentValue: number, previousValue: number) {
		if (!previousValue || previousValue === 0) return null;
		const currentAbs = Math.abs(currentValue);
		const previousAbs = Math.abs(previousValue);
		return (currentAbs - previousAbs) / previousAbs;
	}

	const rowLabels = {
		net: m.trends_series_net_label(),
		cash: m.trends_series_cash_label(),
		debt: m.trends_series_debt_label(),
		investment: m.trends_series_investment_label(),
		other: m.trends_series_other_label()
	};

	const table = $derived.by(() => {
		const END_OF_TIME = new Date('9999-12-31T23:59:59.999Z').getTime();
		const totalsAt = createTotalsReader();
		// Year to date can fall on either side of six months, so the anchors are sorted first
		const totalsByPeriod = new Map(
			periods
				.filter((period) => !period.offset.max)
				.map((period) => {
					const anchor = period.offset.ytd
						? startOfYear(new UTCDate())
						: sub(new UTCDate(), period.offset);
					return [period.key, endOfDay(anchor).getTime()] as const;
				})
				.sort(([, a], [, b]) => a - b)
				.map(([key, time]) => [key, totalsAt(time)] as const)
		);
		const current = totalsAt(END_OF_TIME);

		// MAX compares each group with its first total that is not zero. The search skips to the first
		// day with an amount to add, and stops as soon as every group has its total.
		const uniqueAscendingTimes = Array.from(
			new Set(sources.flatMap((source) => source.steps.map((step) => step.time)))
		).sort((a, b) => a - b);
		const baselineTotalsAt = createTotalsReader();
		// All zeros, which is where a group that never has a value stays
		const baseline = createTrendReader([])(0, 0, 0).totals;
		let pending = (['net', 'cash', 'debt', 'investment', 'other'] as const).map((key) => ({
			key,
			start: Math.min(
				...sources
					.filter((source) => key === 'net' || source.group === key)
					.map((source) => {
						const first = source.steps.find((step) => step.value && !step.isUnconverted);
						// A position counts for the whole of its day
						return first ? startOfDay(new UTCDate(first.time)).getTime() : Number.POSITIVE_INFINITY;
					})
			)
		}));
		for (const time of uniqueAscendingTimes) {
			if (pending.every(({ start }) => time < start)) continue;
			const row = baselineTotalsAt(time);
			pending = pending.filter(({ key }) => {
				if (row[key] === 0) return true;
				baseline[key] = row[key];
				baseline.isUnconverted[key] = row.isUnconverted[key];
				return false;
			});
			if (!pending.length) break;
		}

		const columns = periods.map((period) => {
			// Only MAX has no anchor date
			const previous = totalsByPeriod.get(period.key) ?? baseline;
			function compare(group: GroupKey) {
				return {
					pct:
						group === 'debt'
							? percentChangeDebtMagnitude(current.debt, previous.debt)
							: percentChange(current[group], previous[group]),
					cur: current[group],
					prev: previous[group],
					// NOTE: trends hides the converted-amount indicator (page-scoped FX rule), so only the
					// unconvertible warning is shown; the converted values themselves are unchanged.
					isUnconverted: current.isUnconverted[group] || previous.isUnconverted[group]
				};
			}
			return {
				key: period.key,
				label: period.label,
				values: {
					net: compare('net'),
					cash: compare('cash'),
					debt: compare('debt'),
					investment: compare('investment'),
					other: compare('other')
				}
			};
		});

		const allocation = {
			net: 1,
			cash: current.net !== 0 ? current.cash / current.net : 0,
			debt: current.net !== 0 ? current.debt / current.net : 0,
			investment: current.net !== 0 ? current.investment / current.net : 0,
			other: current.net !== 0 ? current.other / current.net : 0
		};

		return { columns, current, allocation };
	});

	function formatPercent(v: number | null) {
		if (v === null) return '~';
		return new Intl.NumberFormat(getFormattingLocale(), {
			style: 'percent',
			maximumFractionDigits: 1,
			signDisplay: 'exceptZero'
		}).format(v);
	}

	function percentClassName(v: number | null, group: GroupKey) {
		if (v === null) return 'text-muted-foreground';
		if (v === 0) return '';
		const reversed = group === 'debt';
		const positive = v > 0;
		if (reversed) return positive ? 'text-debt' : 'text-cash';
		return positive ? 'text-cash' : 'text-debt';
	}
</script>

{#snippet pctCell(pct: number | null, prev: number, cur: number, isUnconverted: boolean)}
	{#if pct === null}
		<span class="text-muted-foreground">~</span>
	{:else if isUnconverted}
		<Tooltip.Root>
			<Tooltip.Trigger
				class="border-border text-muted-foreground inline-block border-b border-dashed leading-none hover:border-current"
				>{formatPercent(pct)}</Tooltip.Trigger
			>
			<Tooltip.Content sideOffset={6}>
				<div class="grid gap-1">
					<p class="text-xs leading-snug font-normal">{m.fx_includes_unconverted()}</p>
					<p class="text-sm">
						{m.trends_performance_tooltip_range({
							prev: formatCurrency(prev, 2),
							cur: formatCurrency(cur, 2)
						})}
					</p>
				</div>
			</Tooltip.Content>
		</Tooltip.Root>
	{:else}
		<Tooltip.Root>
			<Tooltip.Trigger
				class="border-border inline-block border-b border-dashed hover:border-current"
				>{formatPercent(pct)}</Tooltip.Trigger
			>
			<Tooltip.Content sideOffset={6}>
				<p class="text-sm">
					{m.trends_performance_tooltip_range({
						prev: formatCurrency(prev, 2),
						cur: formatCurrency(cur, 2)
					})}
				</p>
			</Tooltip.Content>
		</Tooltip.Root>
	{/if}
{/snippet}

{#snippet allocationCell(
	pct: number,
	currentValue: number,
	isUnconverted: boolean,
	tooltipClass: string
)}
	{#if isUnconverted}
		<Tooltip.Root>
			<Tooltip.Trigger
				class="border-border text-muted-foreground inline-block border-b border-dashed leading-none hover:border-current"
				>{formatPercent(pct)}</Tooltip.Trigger
			>
			<Tooltip.Content sideOffset={6}>
				<div class="grid gap-1">
					<p class="text-xs leading-snug font-normal">{m.fx_includes_unconverted()}</p>
					<p class={tooltipClass}>{formatCurrency(currentValue, 2)}</p>
				</div>
			</Tooltip.Content>
		</Tooltip.Root>
	{:else}
		<Tooltip.Root>
			<Tooltip.Trigger
				class="border-border inline-block border-b border-dashed hover:border-current"
				>{formatPercent(pct)}</Tooltip.Trigger
			>
			<Tooltip.Content sideOffset={6}>
				<p class={tooltipClass}>{formatCurrency(currentValue, 2)}</p>
			</Tooltip.Content>
		</Tooltip.Root>
	{/if}
{/snippet}

{#if isLoading}
	<Skeleton class="full-bleed h-64" showSpinner />
{:else if isEmpty}
	<Empty class="full-bleed">{m.trends_empty()}</Empty>
{:else}
	<div class="full-bleed bg-background rounded-sm shadow-md">
		<div class="overflow-x-auto">
			<Tooltip.Provider delayDuration={150}>
				<Table.Root>
					<Table.Header>
						<Table.Row>
							<Table.Head class="text-left">{m.trends_performance_header_group()}</Table.Head>
							{#each table.columns as c (c.key)}
								<Table.Head class="text-right whitespace-nowrap">{c.label}</Table.Head>
							{/each}
							<Table.Head class="text-right whitespace-nowrap"
								>{m.trends_performance_header_allocation()}</Table.Head
							>
						</Table.Row>
					</Table.Header>
					<Table.Body>
						<Table.Row>
							<Table.Cell class="text-sm font-medium">{rowLabels.net}</Table.Cell>
							{#each table.columns as c (c.key)}
								<Table.Cell
									class={'text-right font-mono ' + percentClassName(c.values.net.pct, 'net')}
								>
									{@render pctCell(
										c.values.net.pct,
										c.values.net.prev,
										c.values.net.cur,
										c.values.net.isUnconverted
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-muted-foreground text-right font-mono">
								{@render allocationCell(
									table.allocation.net,
									table.current.net,
									table.current.isUnconverted.net,
									'text-sm'
								)}
							</Table.Cell>
						</Table.Row>
						<Table.Row>
							<Table.Cell class="text-sm font-medium">{rowLabels.cash}</Table.Cell>
							{#each table.columns as c (c.key)}
								<Table.Cell
									class={'text-right font-mono ' + percentClassName(c.values.cash.pct, 'cash')}
								>
									{@render pctCell(
										c.values.cash.pct,
										c.values.cash.prev,
										c.values.cash.cur,
										c.values.cash.isUnconverted
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.cash,
									table.current.cash,
									table.current.isUnconverted.cash,
									'text-sm'
								)}
							</Table.Cell>
						</Table.Row>
						<Table.Row>
							<Table.Cell class="text-sm font-medium">{rowLabels.debt}</Table.Cell>
							{#each table.columns as c (c.key)}
								<Table.Cell
									class={'text-right font-mono ' + percentClassName(c.values.debt.pct, 'debt')}
								>
									{@render pctCell(
										c.values.debt.pct,
										c.values.debt.prev,
										c.values.debt.cur,
										c.values.debt.isUnconverted
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.debt,
									table.current.debt,
									table.current.isUnconverted.debt,
									'font-normal'
								)}
							</Table.Cell>
						</Table.Row>
						<Table.Row>
							<Table.Cell class="text-sm font-medium">{rowLabels.investment}</Table.Cell>
							{#each table.columns as c (c.key)}
								<Table.Cell
									class={'text-right font-mono ' +
										percentClassName(c.values.investment.pct, 'investment')}
								>
									{@render pctCell(
										c.values.investment.pct,
										c.values.investment.prev,
										c.values.investment.cur,
										c.values.investment.isUnconverted
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.investment,
									table.current.investment,
									table.current.isUnconverted.investment,
									'font-normal'
								)}
							</Table.Cell>
						</Table.Row>
						<Table.Row>
							<Table.Cell class="text-sm font-medium">{rowLabels.other}</Table.Cell>
							{#each table.columns as c (c.key)}
								<Table.Cell
									class={'text-right font-mono ' + percentClassName(c.values.other.pct, 'other')}
								>
									{@render pctCell(
										c.values.other.pct,
										c.values.other.prev,
										c.values.other.cur,
										c.values.other.isUnconverted
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.other,
									table.current.other,
									table.current.isUnconverted.other,
									'font-normal'
								)}
							</Table.Cell>
						</Table.Row>
					</Table.Body>
				</Table.Root>
			</Tooltip.Provider>
		</div>
	</div>
{/if}
