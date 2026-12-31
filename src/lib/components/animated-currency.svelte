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

	// Totals climb as these stores first load, which is not the total changing. NumberFlow also only
	// draws the digits 0-9 laid out left to right, so other numerals stay as plain text.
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
	<!-- NumberFlow takes up the space, so a number that gains or loses a character grows from the side it
	     is aligned to. The transparent text over it is what gets read aloud, selected and copied. The
	     negative margin cancels the fade area NumberFlow adds above and below the digits, which would
	     make the line taller. NumberFlow would draw a negative zero as "-0" where the text says "0". Both
	     take the outer font because app.css sets one on every element. -->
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
