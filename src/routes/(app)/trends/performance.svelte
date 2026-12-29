<script lang="ts">
	import { UTCDate } from '@date-fns/utc';
	import { endOfDay, startOfYear, sub } from 'date-fns';

	import { formatCurrency } from '$lib/components/currency';
	import Empty from '$lib/components/empty.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton/index';
	import * as Table from '$lib/components/ui/table/index';
	import * as Tooltip from '$lib/components/ui/tooltip/index.js';
	import { getFormattingLocale } from '$lib/interface-preferences.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { AccountsResponse, AssetsResponse } from '$lib/pocketbase.schema';

	import { createTrendWalker, type TrendGroupKey as GroupKey, type TrendSource } from './trends';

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

	// NOTE: trends hides the converted-amount indicator (page-scoped FX rule), so only the
	// unconvertible warning is tracked per group; the converted values themselves are unchanged.
	type FxFlags = { isUnconverted: boolean };

	function freshTotals() {
		return {
			net: 0,
			cash: 0,
			debt: 0,
			investment: 0,
			other: 0,
			fx: {
				net: { isUnconverted: false },
				cash: { isUnconverted: false },
				debt: { isUnconverted: false },
				investment: { isUnconverted: false },
				other: { isUnconverted: false }
			}
		};
	}

	// Returns a function giving the totals at a moment. Call it with ascending dates.
	function createTotalsReader() {
		const visitSources = createTrendWalker(sources);
		return (date: Date) => {
			const totals = freshTotals();
			visitSources(
				date.getTime(),
				date.getTime(),
				endOfDay(new UTCDate(date)).getTime(),
				(source, value, isUnconverted) => {
					for (const key of [source.group, 'net'] as const) {
						if (isUnconverted) totals.fx[key].isUnconverted = true;
						else totals[key] += value;
					}
				}
			);
			return totals;
		};
	}

	function combineFx(a: FxFlags, b: FxFlags) {
		return {
			isUnconverted: a.isUnconverted || b.isUnconverted
		};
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
		const END_OF_TIME = new Date('9999-12-31T23:59:59.999Z');
		const now = END_OF_TIME;

		const boundedPeriods = periods.filter((periodDef) => !periodDef.offset.max);
		const anchorDates = boundedPeriods.map((periodDef) => {
			if (periodDef.offset.ytd) return endOfDay(startOfYear(new UTCDate()));
			const anchorDate = sub(new UTCDate(), periodDef.offset);
			return endOfDay(anchorDate);
		});
		// Anchors are not in date order (year to date can fall on either side of six months)
		const totalsAt = createTotalsReader();
		const totalsByTime = new Map(
			[...anchorDates, now]
				.toSorted((a, b) => a.getTime() - b.getTime())
				.map((date) => [date.getTime(), totalsAt(date)] as const)
		);
		const totals = anchorDates.map((date) => totalsByTime.get(date.getTime())!);
		const current = totalsByTime.get(now.getTime())!;

		// MAX compares each group with its first value that is not zero, so the walk stops as soon as
		// every group has one
		const uniqueAscendingTimes = Array.from(
			new Set(sources.flatMap((source) => source.steps.map((step) => step.time)))
		).sort((a, b) => a - b);
		const baselineTotalsAt = createTotalsReader();
		const baseline = freshTotals();
		// Only net and the groups in use have a value to wait for
		let pendingKeys: GroupKey[] = ['net', ...new Set(sources.map((source) => source.group))];
		for (const time of uniqueAscendingTimes) {
			const row = baselineTotalsAt(new Date(time));
			pendingKeys = pendingKeys.filter((key) => {
				if (row[key] === 0) return true;
				baseline[key] = row[key];
				baseline.fx[key] = row.fx[key];
				return false;
			});
			if (!pendingKeys.length) break;
		}

		let boundedColumnIndex = 0;
		const columns = periods.map((periodDef) => {
			if (periodDef.offset.max) {
				return {
					key: periodDef.key,
					label: periodDef.label,
					values: {
						net: {
							pct: percentChange(current.net, baseline.net),
							cur: current.net,
							prev: baseline.net,
							fx: combineFx(current.fx.net, baseline.fx.net)
						},
						cash: {
							pct: percentChange(current.cash, baseline.cash),
							cur: current.cash,
							prev: baseline.cash,
							fx: combineFx(current.fx.cash, baseline.fx.cash)
						},
						debt: {
							pct: percentChangeDebtMagnitude(current.debt, baseline.debt),
							cur: current.debt,
							prev: baseline.debt,
							fx: combineFx(current.fx.debt, baseline.fx.debt)
						},
						investment: {
							pct: percentChange(current.investment, baseline.investment),
							cur: current.investment,
							prev: baseline.investment,
							fx: combineFx(current.fx.investment, baseline.fx.investment)
						},
						other: {
							pct: percentChange(current.other, baseline.other),
							cur: current.other,
							prev: baseline.other,
							fx: combineFx(current.fx.other, baseline.fx.other)
						}
					}
				};
			}

			const previousTotals = totals[boundedColumnIndex];
			boundedColumnIndex++;

			return {
				key: periodDef.key,
				label: periodDef.label,
				values: {
					net: {
						pct: percentChange(current.net, previousTotals.net),
						cur: current.net,
						prev: previousTotals.net,
						fx: combineFx(current.fx.net, previousTotals.fx.net)
					},
					cash: {
						pct: percentChange(current.cash, previousTotals.cash),
						cur: current.cash,
						prev: previousTotals.cash,
						fx: combineFx(current.fx.cash, previousTotals.fx.cash)
					},
					debt: {
						pct: percentChangeDebtMagnitude(current.debt, previousTotals.debt),
						cur: current.debt,
						prev: previousTotals.debt,
						fx: combineFx(current.fx.debt, previousTotals.fx.debt)
					},
					investment: {
						pct: percentChange(current.investment, previousTotals.investment),
						cur: current.investment,
						prev: previousTotals.investment,
						fx: combineFx(current.fx.investment, previousTotals.fx.investment)
					},
					other: {
						pct: percentChange(current.other, previousTotals.other),
						cur: current.other,
						prev: previousTotals.other,
						fx: combineFx(current.fx.other, previousTotals.fx.other)
					}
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

{#snippet pctCell(pct: number | null, prev: number, cur: number, flags: FxFlags)}
	{#if pct === null}
		<span class="text-muted-foreground">~</span>
	{:else if flags.isUnconverted}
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

{#snippet allocationCell(pct: number, currentValue: number, flags: FxFlags, tooltipClass: string)}
	{#if flags.isUnconverted}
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
										c.values.net.fx
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-muted-foreground text-right font-mono">
								{@render allocationCell(
									table.allocation.net,
									table.current.net,
									table.current.fx.net,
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
										c.values.cash.fx
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.cash,
									table.current.cash,
									table.current.fx.cash,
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
										c.values.debt.fx
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.debt,
									table.current.debt,
									table.current.fx.debt,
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
										c.values.investment.fx
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.investment,
									table.current.investment,
									table.current.fx.investment,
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
										c.values.other.fx
									)}
								</Table.Cell>
							{/each}
							<Table.Cell class="text-right font-mono">
								{@render allocationCell(
									table.allocation.other,
									table.current.other,
									table.current.fx.other,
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
