<script lang="ts">
	import { addMonths, format } from 'date-fns';

	import { getCashflowContext } from '$lib/cashflow.svelte';
	import { formatCurrency } from '$lib/components/currency';
	import Currency from '$lib/components/currency.svelte';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import * as Tooltip from '$lib/components/ui/tooltip';
	import { getExchangeRatesContext } from '$lib/exchange-rates.svelte';
	import { IsMobile } from '$lib/hooks/is-mobile.svelte.js';
	import { getFormattingLocale } from '$lib/interface-preferences.svelte';
	import { m } from '$lib/paraglide/messages';

	// 552px is everything else on the page, so the chart grows only into space left over
	const chartHeight = 'h-[30vh] max-h-[435px] min-h-[220px] lg:h-[max(30vh,calc(100vh-552px))]';

	const cashflow = getCashflowContext();
	const fx = getExchangeRatesContext();
	const periods = $derived(cashflow.periods);

	// Tracks the `sm` breakpoint, below which the chart runs edge to edge
	const isNarrowViewport = new IsMobile(640);

	let hoveredIndex = $state<number | null>(null);

	const chartData = $derived.by(() => {
		// Twelve columns share the viewport width, so phones get single-letter month names;
		// the full month is still reachable through each column's label and tooltip
		const monthFormatter = new Intl.DateTimeFormat(getFormattingLocale(), {
			month: isNarrowViewport.current ? 'narrow' : 'short',
			timeZone: 'UTC'
		});
		const yearFormatter = new Intl.DateTimeFormat(getFormattingLocale(), {
			year: '2-digit',
			timeZone: 'UTC'
		});

		return periods.map((p) => {
			const isJanuary = p.month.getMonth() === 0;
			const month = monthFormatter.format(p.month);
			const periodFrom = format(p.month, 'yyyy-MM-dd');
			const periodTo = format(addMonths(p.month, 1), 'yyyy-MM-dd');
			const periodLabel = encodeURIComponent(p.periodLabel);
			return {
				...p,
				monthLabel: month,
				yearLabel: isJanuary ? `'${yearFormatter.format(p.month)}` : null,
				transactionsUrl: `/transactions?periodFrom=${periodFrom}&periodTo=${periodTo}&periodLabel=${periodLabel}`
			};
		});
	});

	const chartRatios = $derived.by(() => {
		if (!periods.length) {
			return { positiveRatio: 1, negativeRatio: 1, highestSurplus: 0, lowestSurplus: 0 };
		}

		// Get highest positive surplus
		const positiveSurpluses = periods.filter((p) => p.surplus > 0).map((p) => p.surplus);
		const highestSurplus = positiveSurpluses.length > 0 ? Math.max(...positiveSurpluses) : 0;

		// Get lowest negative surplus
		const negativeSurpluses = periods.filter((p) => p.surplus < 0).map((p) => p.surplus);
		const lowestSurplus = negativeSurpluses.length > 0 ? Math.min(...negativeSurpluses) : 0;

		// Calculate the range and initial ratios
		const surplusRange = highestSurplus + Math.abs(lowestSurplus);

		// proportionBetween: (a * 100) / b, or 0 if either is 0
		const proportionBetween = (num1: number, num2: number) => {
			return num1 !== 0 && num2 !== 0 ? Math.round(((num1 * 100) / num2) * 100) / 100 : 0;
		};

		let positiveRatio = proportionBetween(highestSurplus, surplusRange);
		let negativeRatio = proportionBetween(Math.abs(lowestSurplus), surplusRange);

		// Normalize so the larger ratio is relative to 1
		if (positiveRatio === 0 && negativeRatio === 0) {
			positiveRatio = 1;
			negativeRatio = 1;
		} else if (positiveRatio > negativeRatio) {
			const isNegativeRatioZero = negativeRatio === 0;
			positiveRatio = isNegativeRatioZero ? 1 : positiveRatio / negativeRatio;
			negativeRatio = isNegativeRatioZero ? 0 : 1;
		} else {
			const isPositiveRatioZero = positiveRatio === 0;
			negativeRatio = isPositiveRatioZero ? 1 : negativeRatio / positiveRatio;
			positiveRatio = isPositiveRatioZero ? 0 : 1;
		}
		return { positiveRatio, negativeRatio, highestSurplus, lowestSurplus };
	});

	// Calculate bar height as percentage within its zone
	function getBarHeight(surplus: number) {
		if (surplus === 0) return 0;

		const { highestSurplus, lowestSurplus } = chartRatios;

		if (surplus > 0) {
			return highestSurplus !== 0 ? (surplus / highestSurplus) * 100 : 0;
		} else {
			return lowestSurplus !== 0 ? (Math.abs(surplus) / Math.abs(lowestSurplus)) * 100 : 0;
		}
	}

	const extremeIndices = $derived.by(() => {
		if (!periods.length) return { highestIndex: null, lowestIndex: null };
		const surpluses = periods.map((p) => p.surplus);
		return {
			highestIndex: surpluses.indexOf(Math.max(...surpluses)),
			lowestIndex: surpluses.indexOf(Math.min(...surpluses))
		};
	});

	function shouldShowLabel(index: number): boolean {
		if (hoveredIndex === index) return true;
		if (periods[index].isCurrentPeriod && periods[index].surplus !== 0) return true;
		if (index === extremeIndices.highestIndex && periods[index].surplus > 0) return true;
		if (index === extremeIndices.lowestIndex && periods[index].surplus < 0) return true;
		return false;
	}
</script>

<!-- Label positioned outside the bar -->
{#snippet label(surplus: number, index: number, position: string)}
	<p
		class="pointer-events-none absolute m-0 hidden w-full overflow-hidden px-1 text-center font-mono text-ellipsis sm:block {position} {shouldShowLabel(
			index
		)
			? 'opacity-100'
			: 'opacity-0'}"
	>
		{formatCurrency(surplus)}
	</p>
{/snippet}

{#if chartData.length > 0}
	<div class="full-bleed bg-background {chartHeight} overflow-hidden rounded shadow-md">
		<Tooltip.Provider>
			<!-- Outer grid: one column per period -->
			<div
				class="grid h-full"
				style="grid-template-columns: repeat({chartData.length}, minmax(0, 1fr));"
			>
				{#each chartData as period, i (`${period.id}|${fx.canConvert}`)}
					{@const isHovered = hoveredIndex === i}
					{@const isDecember = period.month.getMonth() === 11}
					{@const isLastColumn = i === chartData.length - 1}
					{@const isPositive = period.surplus > 0}
					{@const isNegative = period.surplus < 0}
					{@const barHeight = getBarHeight(period.surplus)}
					{@const isCurrentPeriod = period.isCurrentPeriod}
					{@const barPattern = isCurrentPeriod
						? 'background-image: url(/chart-current-background.svg);'
						: ''}

					<Tooltip.Root delayDuration={50}>
						<Tooltip.Trigger>
							{#snippet child({ props })}
								<!-- eslint-disable svelte/no-navigation-without-resolve -->
								<a
									{...props}
									href={period.transactionsUrl}
									aria-label="{period.periodLabel}: {formatCurrency(period.surplus)}"
									class="flex h-full flex-col border-r pt-2 {!isLastColumn
										? isDecember
											? 'border-border border-dashed'
											: 'border-border'
										: 'border-transparent'} {isHovered ? 'bg-muted/50' : ''}"
									onmouseenter={() => (hoveredIndex = i)}
									onmouseleave={() => (hoveredIndex = null)}
								>
									<!-- Chart area: bars scale to fill the space above the fixed-height x-axis label -->
									<div
										class="zones box-border grid min-h-0 flex-1 py-7"
										style="grid-template-rows: {chartRatios.positiveRatio}fr 1px {chartRatios.negativeRatio}fr;"
									>
										<div class="text-cash flex flex-col justify-end">
											<div
												class="bar border-t-cash relative box-content {isPositive
													? 'border-t-3'
													: 'border-t-0'} {isCurrentPeriod
													? ''
													: isHovered
														? 'bg-cash'
														: 'bg-cash/10'}"
												style="height: {isPositive ? barHeight : 0}%; {barPattern}"
											>
												{#if isPositive}{@render label(period.surplus, i, 'bottom-full pb-2')}{/if}
											</div>
										</div>
										<hr class="bg-border m-0 h-px border-none" />
										<div class="text-debt flex flex-col">
											<div
												class="bar border-b-debt relative box-content {isNegative
													? 'border-b-3'
													: 'border-b-0'} {isCurrentPeriod
													? ''
													: isHovered
														? 'bg-debt'
														: 'bg-debt/10'}"
												style="height: {isNegative ? barHeight : 0}%; {barPattern}"
											>
												{#if isNegative}{@render label(period.surplus, i, 'top-full pt-2')}{/if}
											</div>
										</div>
									</div>

									<!-- X-axis label -->
									<!-- January carries the year. A phone column is too narrow for "J '26" on one
									     line, so there the year sits above the letter, leaving every month's
									     letter on the same line -->
									<div
										class="text-muted-foreground flex h-8 shrink-0 items-center justify-center text-xs"
									>
										<span class="relative">
											{period.monthLabel}
											{#if period.yearLabel}
												<span
													class={isNarrowViewport.current
														? 'absolute bottom-full left-1/2 -translate-x-1/2 text-[10px] leading-none whitespace-nowrap'
														: 'ml-1'}>{period.yearLabel}</span
												>
											{/if}
										</span>
									</div>
								</a>
							{/snippet}
						</Tooltip.Trigger>
						<Tooltip.Content class="grid min-w-[9rem] items-start gap-1.5">
							<p class="border-border -mx-2.5 border-b px-2.5 pb-1.5 text-sm font-medium">
								{period.periodLabel}
							</p>
							<div class="grid gap-1.5">
								<div class="flex items-center gap-2">
									<span class="border-cash size-2.5 shrink-0 rounded-full border-2"></span>
									<div
										class="flex flex-1 items-center justify-between gap-4 text-base leading-none"
									>
										<span class="text-muted-foreground text-sm">{m.cashflow_income_label()}</span>
										<Currency value={period.income} isUnconverted={period.isUnconverted} />
									</div>
								</div>
								<div class="flex items-center gap-2">
									<span class="border-debt size-2.5 shrink-0 rounded-full border-2"></span>
									<div
										class="flex flex-1 items-center justify-between gap-4 text-base leading-none"
									>
										<span class="text-muted-foreground text-sm">{m.cashflow_expenses_label()}</span>
										<Currency value={period.expenses} isUnconverted={period.isUnconverted} />
									</div>
								</div>
								<div class="flex items-center gap-2">
									<span
										class="size-2.5 shrink-0 rounded-full {period.surplus >= 0
											? 'bg-cash'
											: 'bg-debt'}"
									></span>
									<div
										class="flex flex-1 items-center justify-between gap-4 text-base leading-none"
									>
										<span class="text-muted-foreground text-sm">{m.cashflow_surplus_label()}</span>
										<Currency value={period.surplus} isUnconverted={period.isUnconverted} />
									</div>
								</div>
							</div>
						</Tooltip.Content>
					</Tooltip.Root>
				{/each}
			</div>
		</Tooltip.Provider>
	</div>
{:else if cashflow.isLoading}
	<Skeleton class="full-bleed {chartHeight}" showSpinner />
{/if}

<style>
	.bar {
		transition:
			height 500ms ease-out,
			border-width 500ms ease-out,
			background-color 200ms;
	}

	.zones {
		transition: grid-template-rows 500ms ease-out;
	}

	@media (prefers-reduced-motion: reduce) {
		.bar {
			transition: background-color 200ms;
		}

		.zones {
			transition: none;
		}
	}
</style>
