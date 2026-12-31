<script lang="ts">
	import NumberFlow, { type Format } from '@number-flow/svelte';

	import { getAccountsContext } from '$lib/accounts.svelte';
	import { getCurrenciesContext } from '$lib/currencies.svelte';
	import { getExchangeRatesContext } from '$lib/exchange-rates.svelte';
	import { getFormattingLocale, interfacePreferences } from '$lib/interface-preferences.svelte';
	import { getSecuritiesContext } from '$lib/securities.svelte';

	import { isIntlCurrency } from './currency';

	interface Props {
		value: number;
		decimalScale: number;
		formattedValue: string;
	}

	let { value, decimalScale, formattedValue }: Props = $props();

	const accountsContext = getAccountsContext();
	const securitiesContext = getSecuritiesContext();
	const currenciesContext = getCurrenciesContext();
	const exchangeRatesContext = getExchangeRatesContext();

	// NumberFlow would draw other numerals as 0-9, and right-to-left amounts out of order
	const canAnimate = $derived(
		!accountsContext.isLoading &&
			!securitiesContext.isLoading &&
			!currenciesContext.isLoading &&
			!exchangeRatesContext.isLoading &&
			!/[^\P{Nd}0-9]|\p{Bidi_Control}/u.test(formattedValue)
	);

	const currency = $derived(interfacePreferences.displayCurrency);
	const format: Format = $derived({
		minimumFractionDigits: decimalScale,
		maximumFractionDigits: decimalScale,
		...(isIntlCurrency(currency) && { style: 'currency', currency })
	});
</script>

{#if canAnimate}
	<!-- `|| 0` because NumberFlow draws a negative zero as "-0" -->
	<span class="relative font-mono whitespace-nowrap uppercase"
		><span class="absolute inset-0 [font-family:inherit] text-transparent">{formattedValue}</span
		><NumberFlow
			value={value || 0}
			{format}
			locales={getFormattingLocale()}
			suffix={isIntlCurrency(currency) ? undefined : ` ${currency}`}
			class="pointer-events-none -my-[0.25em] [font-family:inherit] select-none"
			aria-hidden="true"
		/></span
	>
{:else}
	<span class="font-mono uppercase">{formattedValue}</span>
{/if}
