import { expect, test } from '@playwright/test';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import { goToPageViaSidebar, signIn } from './playwright.helpers';
import {
	seedAccount,
	seedAccountBalance,
	seedCurrency,
	seedExchangeRate,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

const ARS_PER_USD = 1495;
const EUR_PER_USD = 0.92;

// Dates stay relative to today so the transactions always fall inside the Transactions page's
// default "Last 3 months" period, which starts on the first of the month two months back.
function utcMidnightDaysAgo(days: number) {
	const date = new Date();
	date.setUTCHours(0, 0, 0, 0);
	date.setUTCDate(date.getUTCDate() - days);
	return date.toISOString();
}

test('foreign-currency records render in the display currency with FX indicators and follow the currency preference', async ({
	page
}) => {
	const user = await seedUser('mateo');
	const balanceDate = utcMidnightDaysAgo(0);
	const salaryDate = utcMidnightDaysAgo(10);
	const rentDate = utcMidnightDaysAgo(20);

	await seedCurrency({ owner: user.id, code: 'ARS', name: 'Argentine peso', autoUpdate: false });
	await seedCurrency({ owner: user.id, code: 'EUR', name: 'Euro', autoUpdate: false });
	for (const when of [balanceDate, salaryDate, rentDate]) {
		await seedExchangeRate({
			owner: user.id,
			currency: 'ARS',
			date: when,
			rate: ARS_PER_USD
		});
		await seedExchangeRate({
			owner: user.id,
			currency: 'EUR',
			date: when,
			rate: EUR_PER_USD
		});
	}

	const account = await seedAccount({
		name: 'Cuenta Corriente',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'ARS'
	});
	await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: balanceDate,
		value: 4_500_000
	});
	await seedTransaction({
		account: account.id,
		owner: user.id,
		date: salaryDate,
		description: 'Sueldo',
		value: 1_000_000
	});
	await seedTransaction({
		account: account.id,
		owner: user.id,
		date: rentDate,
		description: 'Alquiler',
		value: -500_000
	});

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Transactions');

	const salaryRow = page.getByRole('row', { name: 'Sueldo' });
	await expect(salaryRow.getByText('$668.90')).toBeVisible();
	await expect(salaryRow.getByLabel('Converted from $ 1.000.000,00 ARS')).toBeVisible();

	const rentRow = page.getByRole('row', { name: 'Alquiler' });
	await expect(rentRow.getByText('-$334.45')).toBeVisible();
	await expect(rentRow.getByLabel('Converted from -$ 500.000,00 ARS')).toBeVisible();

	const summary = page.getByRole('region', { name: 'Transactions summary' });
	const netAmount = summary.getByRole('region', { name: 'Net amount' });
	await expect(netAmount.getByText('$334.45')).toBeVisible();
	await expect(netAmount.getByLabel('Includes converted amounts')).toHaveCount(0);

	await salaryRow.getByRole('link', { name: 'Sueldo' }).click();
	await expect(page).toHaveURL(/\/transactions\//);
	await expect(page.getByLabel('Amount')).toHaveValue(/\$\s1\.000\.000,00/);

	await goToPageViaSidebar(page, 'Accounts');

	const accountRow = page.getByRole('row', { name: 'Cuenta Corriente' });
	await expect(accountRow.getByText('$3,010.03')).toBeVisible();
	await expect(accountRow.getByLabel('Converted from $ 4.500.000,00 ARS')).toBeVisible();

	const netBalance = page.getByRole('region', { name: 'Net balance' });
	await expect(netBalance).toContainText('$3,010.03');
	await expect(netBalance.getByLabel('Includes converted amounts')).toHaveCount(0);

	await goToPageViaSidebar(page, 'Big picture');

	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$3,010');
	await expect(page.getByLabel('Includes converted amounts')).toHaveCount(0);

	const cash = page.getByRole('region', { name: 'Cash' });
	await expect(cash).toContainText('$3,010');

	await goToPageViaSidebar(page, 'Settings');
	await page.getByLabel('Default currency').click();
	await page.getByRole('option', { name: /EUR\s+Euro/ }).click();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Settings updated')).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Sueldo' }).getByText('€615.38')).toBeVisible();
	await expect(page.getByRole('row', { name: 'Alquiler' }).getByText('-€307.69')).toBeVisible();

	await goToPageViaSidebar(page, 'Accounts');
	await expect(page.getByRole('region', { name: 'Net balance' })).toContainText('€2,769.23');
});

test('a US-dollar account renders without any exchange-rate indicators', async ({ page }) => {
	const user = await seedUser('omar');

	const account = await seedAccount({
		name: 'Everyday Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'USD'
	});
	await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 2500
	});
	await seedTransaction({
		account: account.id,
		owner: user.id,
		date: new Date().toISOString(),
		description: 'Paycheck',
		value: 1500
	});

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Transactions');

	await expect(page.getByRole('row', { name: 'Paycheck' }).getByText('$1,500.00')).toBeVisible();
	await expect(page.getByLabel(/Converted from/)).toHaveCount(0);
	await expect(page.getByLabel('Includes converted amounts')).toHaveCount(0);
	await expect(page.getByLabel(/No exchange rate/)).toHaveCount(0);
	await expect(
		page.getByLabel(
			'Some items are missing values or conversion rates and are excluded from this total'
		)
	).toHaveCount(0);

	await goToPageViaSidebar(page, 'Accounts');
	await expect(page.getByRole('region', { name: 'Net balance' })).toContainText('$2,500.00');
	await expect(page.getByLabel(/Converted from/)).toHaveCount(0);
	await expect(page.getByLabel('Includes converted amounts')).toHaveCount(0);
});

test('unconvertible balances render native amounts and mark partial totals', async ({ page }) => {
	const user = await seedUser('noelia');
	const noRateTooltip =
		'No exchange rate for ARS — add a quote or enable automatic updates in Currencies';
	const partialTotalTooltip =
		'Some items are missing values or conversion rates and are excluded from this total';

	await seedCurrency({ owner: user.id, code: 'ARS', name: 'Argentine peso', autoUpdate: false });
	const arsAccount = await seedAccount({
		name: 'Unquoted pesos',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'ARS'
	});
	const usdAccount = await seedAccount({
		name: 'Dollar checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'USD'
	});
	await seedAccountBalance({
		account: arsAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1_495_000
	});
	await seedAccountBalance({
		account: usdAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 200
	});

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Accounts');

	const row = page.getByRole('row', { name: 'Unquoted pesos' });
	const noRateAmount = row.getByLabel(noRateTooltip);
	await expect(noRateAmount).toBeVisible();
	await expect(row.getByText(/\$\s1\.495\.000,00/)).toBeVisible();

	const netBalance = page.getByRole('region', { name: 'Net balance' });
	await expect(netBalance).toContainText('~ $200.00');
	await expect(netBalance.getByLabel(partialTotalTooltip)).toBeVisible();
	await expect(netBalance).not.toContainText('$1,495,200.00');

	await goToPageViaSidebar(page, 'Big picture');
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('~ $200');
	await expect(netWorth.getByLabel(partialTotalTooltip)).toBeVisible();

	await goToPageViaSidebar(page, 'Balance sheet');
	const cash = page.getByRole('region', { name: 'Cash' });
	await expect(cash).toContainText('~ $200');
	await expect(cash.getByLabel(partialTotalTooltip)).toBeVisible();
});

test('totals convert at the newest rates first and wait for older ones when a balance needs them', async ({
	page
}) => {
	const user = await seedUser('ximena');
	await seedCurrency({ owner: user.id, code: 'ARS', name: 'Argentine peso', autoUpdate: false });
	for (const [daysAgo, rate] of [
		[50, 2000],
		[25, 1400],
		[0, 1000]
	]) {
		await seedExchangeRate({
			owner: user.id,
			currency: 'ARS',
			date: utcMidnightDaysAgo(daysAgo),
			rate
		});
	}
	const checking = await seedAccount({
		name: 'Caja de Ahorro',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'ARS'
	});
	await seedAccountBalance({
		account: checking.id,
		owner: user.id,
		asOf: utcMidnightDaysAgo(0),
		value: 700_000
	});

	// Serve one rate per page and hold everything after the first response, so the store knows only
	// today's rate until the full history is released.
	let releaseHistory!: () => void;
	const historyReleased = new Promise<void>((resolve) => {
		releaseHistory = resolve;
	});
	let isFirstRequest = true;
	await page.route('**/api/collections/exchangeRates/records**', async (route) => {
		const url = new URL(route.request().url());
		url.searchParams.set('perPage', '1');
		const isHeld = !isFirstRequest;
		isFirstRequest = false;
		if (isHeld) await historyReleased;
		await route.continue({ url: url.toString() });
	});

	await page.goto('/');
	await signIn(page, user.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$700');
	await expect(netWorth).not.toContainText('~');

	// This balance converts at the oldest rate, which has not arrived. Today's rate would value it
	// at $200, so the total has to go back to its placeholder instead of showing $900.
	const savings = await seedAccount({
		name: 'Plazo Fijo',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Savings',
		currency: 'ARS'
	});
	await seedAccountBalance({
		account: savings.id,
		owner: user.id,
		asOf: utcMidnightDaysAgo(50),
		value: 200_000
	});
	await expect(netWorth).toHaveAttribute('aria-busy', 'true');
	await expect(netWorth).not.toContainText('$');

	releaseHistory();
	await expect(netWorth).toHaveAttribute('aria-busy', 'false');
	await expect(netWorth).toContainText('$800');
	await expect(netWorth).not.toContainText('~');
});
