<script lang="ts">
	import { UTCDate } from '@date-fns/utc';
	import { eachDayOfInterval, endOfDay, startOfDay, subYears } from 'date-fns';
	import { untrack } from 'svelte';

	import { formatCurrency } from '$lib/components/currency';
	import TimeSeriesChart from '$lib/components/time-series-chart.svelte';
	import { m } from '$lib/paraglide/messages';
	import type { AccountsResponse, AssetsResponse } from '$lib/pocketbase.schema';

	import {
		createTrendWalker,
		trendGroupByBalanceGroup,
		type TrendSeriesRow as Row,
		type TrendMemberSeries,
		type TrendSource
	} from './trends';

	let {
		maxStart,
		memberSeries = $bindable(),
		isLoading,
		sources,
		rawAccounts,
		rawAssets
	}: {
		maxStart: Date | null;
		memberSeries: TrendMemberSeries;
		isLoading: boolean;
		sources: TrendSource[];
		rawAccounts: AccountsResponse[];
		rawAssets: AssetsResponse[];
	} = $props();

	// Full-range rows computed once per data change; the chart's period chooser only reslices
	// them. Raw state: the rows are replaced wholesale and never mutated, so the charts skip
	// per-property proxy traps over the ~1,800-row series.
	let seriesRows: Row[] = $state.raw([]);

	function recomputeSeries() {
		const [previousSeriesRows, previousMemberSeries] = untrack(() => [seriesRows, memberSeries]);
		if (!rawAccounts.length && !rawAssets.length) {
			if (previousSeriesRows.length) seriesRows = [];
			if (previousMemberSeries.rows.length) memberSeries = { members: [], rows: [] };
			return;
		}
		// The rows always span the widest choosable window - five years, or the earliest balance
		// when it is older - so every period (including MAX) is a slice of the same computation.
		// Days before the first balance sum to zero, matching the bounded windows' zero lead-in.
		const now = startOfDay(new UTCDate());
		const fiveYearsAgo = subYears(now, 5);
		const start = maxStart && maxStart < fiveYearsAgo ? maxStart : fiveYearsAgo;

		const datePoints = eachDayOfInterval({ start: new UTCDate(start), end: new UTCDate(now) });

		// Per-entity daily values for the group charts, keyed by account/asset id. Days without a
		// contribution stay null so a windowed slice can tell "no data in this window" (member
		// dropped) apart from a contributed zero.
		const memberValues: Record<string, Array<number | null>> = {};
		function addMemberValue(id: string, pointIndex: number, value: number) {
			const values = (memberValues[id] ??= new Array<number | null>(datePoints.length).fill(null));
			values[pointIndex] = (values[pointIndex] ?? 0) + value;
		}

		const visitSources = createTrendWalker(sources);
		const rows: Row[] = datePoints.map((date, pointIndex) => {
			const sums = { cash: 0, debt: 0, investment: 0, other: 0 };
			const unconverted = { cash: false, debt: false, investment: false, other: false };
			const dayEnd = endOfDay(new UTCDate(date)).getTime();
			visitSources(date.getTime(), dayEnd, dayEnd, (source, value, isUnconverted) => {
				if (isUnconverted) unconverted[source.group] = true;
				else sums[source.group] += value;
				// Positions roll up into their owning account's series
				addMemberValue(source.memberKey, pointIndex, isUnconverted ? 0 : value);
			});
			return {
				date,
				net: sums.cash + sums.debt + sums.investment + sums.other,
				...sums,
				isUnconverted: {
					net: unconverted.cash || unconverted.debt || unconverted.investment || unconverted.other,
					...unconverted
				}
			};
		});

		if (
			previousSeriesRows.length !== rows.length ||
			rows.some((row, index) => {
				const previous = previousSeriesRows[index];
				return (
					row.date.getTime() !== previous.date.getTime() ||
					row.net !== previous.net ||
					row.cash !== previous.cash ||
					row.debt !== previous.debt ||
					row.investment !== previous.investment ||
					row.other !== previous.other ||
					row.isUnconverted.net !== previous.isUnconverted.net ||
					row.isUnconverted.cash !== previous.isUnconverted.cash ||
					row.isUnconverted.debt !== previous.isUnconverted.debt ||
					row.isUnconverted.investment !== previous.isUnconverted.investment ||
					row.isUnconverted.other !== previous.isUnconverted.other
				);
			})
		)
			seriesRows = rows;

		const nextMemberSeries: TrendMemberSeries = {
			members: [...rawAccounts, ...rawAssets]
				.filter((entity) => entity.id in memberValues)
				.map((entity) => ({
					key: entity.id,
					label: entity.name,
					group: trendGroupByBalanceGroup[entity.balanceGroup]
				})),
			rows: datePoints.map((date, index) => ({
				date,
				values: Object.fromEntries(
					Object.entries(memberValues).map(([id, values]) => [id, values[index]] as const)
				)
			}))
		};
		if (
			previousMemberSeries.members.length !== nextMemberSeries.members.length ||
			previousMemberSeries.rows.length !== nextMemberSeries.rows.length ||
			nextMemberSeries.members.some((member, index) => {
				const previous = previousMemberSeries.members[index];
				return (
					member.key !== previous.key ||
					member.label !== previous.label ||
					member.group !== previous.group
				);
			}) ||
			nextMemberSeries.rows.some((row, index) => {
				const previous = previousMemberSeries.rows[index];
				return (
					row.date.getTime() !== previous.date.getTime() ||
					Object.keys(row.values).some((key) => !Object.is(row.values[key], previous.values[key]))
				);
			})
		)
			memberSeries = nextMemberSeries;
	}

	$effect(() => recomputeSeries());
</script>

<!-- NOTE: reference the raw tokens (--cash, not --color-cash): ChartStyle re-emits each config
color as --color-<key> per chart, so var(--color-cash) would be a circular reference. -->
<TimeSeriesChart
	title={m.trends_growth_section_title()}
	{isLoading}
	rows={seriesRows}
	period="1y"
	{maxStart}
	series={[
		{
			key: 'net',
			label: m.trends_series_net_label(),
			color: 'var(--foreground)',
			value: (row) => row.net,
			isUnconverted: (row) => row.isUnconverted.net
		},
		{
			key: 'cash',
			label: m.trends_series_cash_label(),
			color: 'var(--cash)',
			value: (row) => row.cash,
			isUnconverted: (row) => row.isUnconverted.cash
		},
		{
			key: 'debt',
			label: m.trends_series_debt_label(),
			color: 'var(--debt)',
			value: (row) => row.debt,
			isLiability: true,
			isUnconverted: (row) => row.isUnconverted.debt
		},
		{
			key: 'investment',
			label: m.trends_series_investment_label(),
			color: 'var(--investment)',
			value: (row) => row.investment,
			isUnconverted: (row) => row.isUnconverted.investment
		},
		{
			key: 'other',
			label: m.trends_series_other_label(),
			color: 'var(--other-assets)',
			value: (row) => row.other,
			isUnconverted: (row) => row.isUnconverted.other
		}
	]}
	emptyMessage={m.trends_empty()}
	formatAxisValue={(value) => formatCurrency(Math.round(value))}
	formatTooltipValue={(value) => formatCurrency(value)}
	data-growth-chart=""
/>
