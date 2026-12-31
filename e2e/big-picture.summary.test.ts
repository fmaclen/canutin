import { expect, test } from '@playwright/test';
import { subDays } from 'date-fns';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import {
	countRolls,
	drawnDigits,
	goToPageViaSidebar,
	rollingDigits,
	signIn
} from './playwright.helpers';
import {
	seedAccount,
	seedAccountBalance,
	seedAsset,
	seedAssetBalance,
	seedCurrency,
	seedExchangeRate,
	seedSecurity,
	seedSecurityBalance,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

test('big picture summary', async ({ page }) => {
	const user = await seedUser('alice');

	await page.goto('/');
	await signIn(page, user.email);

	const netWorth = page.getByRole('region', { name: 'Net worth' });
	const cash = page.getByRole('region', { name: 'Cash' });
	const investments = page.getByRole('region', { name: 'Investments' });
	const debt = page.getByRole('region', { name: 'Debt' });
	const other = page.getByRole('region', { name: 'Other assets' });
	await expect(netWorth.getByText('$0', { exact: true })).toBeVisible();
	await expect(cash.getByText('$0', { exact: true })).toBeVisible();
	await expect(investments.getByText('$0', { exact: true })).toBeVisible();
	await expect(debt.getByText('$0', { exact: true })).toBeVisible();
	await expect(other.getByText('$0', { exact: true })).toBeVisible();

	const creditCard = await seedAccount({
		name: 'Crescent Classic',
		balanceGroup: AccountsBalanceGroupOptions.DEBT,
		owner: user.id,
		balanceType: 'Credit card'
	});

	await seedAccountBalance({
		account: creditCard.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: -1000
	});

	await expect(netWorth).toContainText('-$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(cash.getByText('$0', { exact: true })).toBeVisible();
	await expect(investments.getByText('$0', { exact: true })).toBeVisible();
	await expect(other.getByText('$0', { exact: true })).toBeVisible();

	const checkingAccount = await seedAccount({
		name: 'Willow Everyday',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});

	await seedAccountBalance({
		account: checkingAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1000
	});

	await expect(netWorth.getByText('$0', { exact: true })).toBeVisible();
	await expect(cash).toContainText('$1,000');
	await expect(investments.getByText('$0', { exact: true })).toBeVisible();
	await expect(debt).toContainText('-$1,000');
	await expect(other.getByText('$0', { exact: true })).toBeVisible();

	const investmentAccount = await seedAccount({
		name: 'Orchard Growth',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		owner: user.id,
		balanceType: 'Investment'
	});

	await seedAccountBalance({
		account: investmentAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1000
	});

	await expect(netWorth).toContainText('$1,000');
	await expect(cash).toContainText('$1,000');
	await expect(investments).toContainText('$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(other.getByText('$0', { exact: true })).toBeVisible();

	const otherAsset = await seedAsset({
		name: 'Decorative Sculpture',
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		owner: user.id,
		balanceType: 'Other asset'
	});

	await seedAssetBalance({
		asset: otherAsset.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		marketValue: 1000
	});

	await expect(netWorth).toContainText('$2,000');
	await expect(cash).toContainText('$1,000');
	await expect(investments).toContainText('$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(other).toContainText('$1,000');

	const closedAccount = await seedAccount({
		name: 'Harbor Legacy',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		closed: new Date().toISOString()
	});

	await seedAccountBalance({
		account: closedAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1234
	});

	const soldAsset = await seedAsset({
		name: 'Decorative Sculpture',
		balanceGroup: AssetsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Other asset',
		sold: new Date().toISOString()
	});

	await seedAssetBalance({
		asset: soldAsset.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		marketValue: 1234
	});

	const excludedAsset = await seedAsset({
		name: 'Decorative Sculpture',
		balanceGroup: AssetsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Other asset',
		excluded: new Date().toISOString()
	});

	await seedAssetBalance({
		asset: excludedAsset.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		marketValue: 1234
	});

	await expect(netWorth).toContainText('$2,000');
	await expect(cash).toContainText('$1,000');
	await expect(investments).toContainText('$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(other).toContainText('$1,000');

	const autoCalculatedAccount = await seedAccount({
		name: 'Maple Reserve',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		autoCalculated: new Date().toISOString()
	});

	await seedTransaction({
		account: autoCalculatedAccount.id,
		owner: user.id,
		date: new Date().toISOString(),
		description: 'Payroll',
		value: 1000
	});

	await expect(netWorth).toContainText('$3,000');
	await expect(cash).toContainText('$2,000');
	await expect(investments).toContainText('$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(other).toContainText('$1,000');

	await seedTransaction({
		account: autoCalculatedAccount.id,
		owner: user.id,
		date: new Date().toISOString(),
		description: 'Transfer',
		value: 1234,
		excluded: new Date().toISOString()
	});

	await expect(netWorth).toContainText('$3,000');
	await expect(cash).toContainText('$2,000');
	await expect(investments).toContainText('$1,000');
	await expect(debt).toContainText('-$1,000');
	await expect(other).toContainText('$1,000');
});

test('big picture summary waits for every balance before showing totals', async ({ page }) => {
	const user = await seedUser('ambrose');
	const checkingAccount = await seedAccount({
		name: 'Willow Everyday',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	await seedAccountBalance({
		account: checkingAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1000
	});
	const brokerageAccount = await seedAccount({
		name: 'Orchard Growth',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		owner: user.id,
		balanceType: 'Brokerage'
	});
	const security = await seedSecurity({ name: 'Orchard Index Fund', owner: user.id });
	await seedSecurityBalance({
		account: brokerageAccount.id,
		security: security.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		quantity: 5,
		price: 100,
		value: 500
	});

	// Hold the holdings request until every other store the totals read from has committed, so a
	// summary that rendered early would show the cash-only $1,000.
	let releaseSecurityBalances!: () => void;
	const securityBalancesReleased = new Promise<void>((resolve) => {
		releaseSecurityBalances = resolve;
	});
	await page.route('**/api/collections/latestSecurityBalances/records**', async (route) => {
		await securityBalancesReleased;
		await route.continue();
	});
	const otherStoresLoaded = Promise.all([
		page.waitForResponse('**/api/collections/latestAssetBalances/records**'),
		page.waitForResponse('**/api/collections/currencies/records**'),
		page.waitForResponse('**/api/collections/exchangeRates/records**')
	]);

	await page.goto('/');
	await signIn(page, user.email);
	await otherStoresLoaded;
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	const cash = page.getByRole('region', { name: 'Cash' });
	const investments = page.getByRole('region', { name: 'Investments' });
	// The trailing cashflow only fetches once the accounts have committed, so its averages
	// settling proves the accounts are in as well.
	await expect(page.getByRole('region', { name: 'Income per month' })).toHaveAttribute(
		'aria-busy',
		'false'
	);
	await expect(netWorth).toHaveAttribute('aria-busy', 'true');
	await expect(netWorth).not.toContainText('$');
	await expect(cash).not.toContainText('$');
	await expect(investments).not.toContainText('$');

	releaseSecurityBalances();
	await expect(netWorth).toHaveAttribute('aria-busy', 'false');
	await expect(netWorth).toContainText('$1,500');
	await expect(cash).toContainText('$1,000');
	await expect(investments).toContainText('$500');
});

test('big picture summary updates holdings in realtime without reloading', async ({ page }) => {
	const user = await seedUser('leopold');
	const brokerageAccount = await seedAccount({
		name: 'Orchard Growth',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		owner: user.id,
		balanceType: 'Brokerage'
	});
	const security = await seedSecurity({ name: 'Orchard Index Fund', owner: user.id });
	await seedSecurityBalance({
		account: brokerageAccount.id,
		security: security.id,
		owner: user.id,
		asOf: subDays(new Date(), 1).toISOString(),
		quantity: 5,
		price: 100,
		value: 500
	});

	await countRolls(page);
	await page.goto('/');
	await signIn(page, user.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	const investments = page.getByRole('region', { name: 'Investments' });
	await expect(netWorth).toContainText('$500');
	await expect(investments).toContainText('$500');
	await expect(drawnDigits(netWorth)).toHaveText(['5', '0', '0']);
	await expect(drawnDigits(netWorth).first()).toHaveCSS('font-family', /Decima Mono Pro/);
	await expect(rollingDigits(netWorth)).not.toHaveAttribute('data-rolls');
	await expect(rollingDigits(investments)).not.toHaveAttribute('data-rolls');

	// Flag the region if it ever returns to its loading state, so a skeleton flashing during the
	// realtime refresh fails the test even though it is gone by the time the new total lands.
	await netWorth.evaluate((region) => {
		new MutationObserver(() => {
			if (region.getAttribute('aria-busy') === 'true') region.dataset.wentBusy = 'true';
		}).observe(region, { attributeFilter: ['aria-busy'] });
	});
	await seedSecurityBalance({
		account: brokerageAccount.id,
		security: security.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		quantity: 5,
		price: 150,
		value: 750
	});
	await expect(netWorth).toContainText('$750');
	await expect(investments).toContainText('$750');
	await expect(drawnDigits(netWorth)).toHaveText(['7', '5', '0']);
	await expect(rollingDigits(netWorth)).toHaveAttribute('data-rolls', '1');
	await expect(rollingDigits(investments)).toHaveAttribute('data-rolls', '1');
	await expect(netWorth).not.toHaveAttribute('data-went-busy');
	await expect(rollingDigits(netWorth)).toHaveAttribute('data-finished-rolls', '1');
	await expect(rollingDigits(investments)).toHaveAttribute('data-finished-rolls', '1');

	// With reduced motion the same kind of update lands without rolling
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await seedSecurityBalance({
		account: brokerageAccount.id,
		security: security.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		quantity: 5,
		price: 180,
		value: 900
	});
	await expect(netWorth).toContainText('$900');
	await expect(investments).toContainText('$900');
	await expect(drawnDigits(netWorth)).toHaveText(['9', '0', '0']);
	await expect(rollingDigits(netWorth)).toHaveAttribute('data-rolls', '1');
	await expect(rollingDigits(investments)).toHaveAttribute('data-rolls', '1');
});

test('big picture and balance sheet show totals while currencies and exchange rates fail, then convert once they load', async ({
	page
}) => {
	const user = await seedUser('florencia');
	await seedCurrency({ owner: user.id, code: 'ARS', name: 'Argentine peso', autoUpdate: false });
	await seedExchangeRate({
		owner: user.id,
		currency: 'ARS',
		date: subDays(new Date(), 1).toISOString(),
		rate: 1000
	});
	const pesoAccount = await seedAccount({
		name: 'Cuenta Corriente',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'ARS'
	});
	await seedAccountBalance({
		account: pesoAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 100_000
	});
	const dollarAccount = await seedAccount({
		name: 'Willow Everyday',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	await seedAccountBalance({
		account: dollarAccount.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 200
	});

	// Once loaded, the rate converts the pesos to $100 for a $300 total. With both requests failing,
	// the totals should still appear, falling back to the dollar balance marked as partial.
	await page.route('**/api/collections/currencies/records**', (route) => route.abort('failed'));
	await page.route('**/api/collections/exchangeRates/records**', (route) => route.abort('failed'));

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Balance sheet');
	const cash = page.getByRole('region', { name: 'Cash' });
	await expect(cash).toContainText('~ $200');

	// Each sidebar navigation is a full page load, so the big picture starts a fresh load that fails
	// and schedules its first retry a second later. Letting the requests through before that retry
	// fires means the stores recover on their own, with no reload or navigation.
	await goToPageViaSidebar(page, 'Big picture');
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('~ $200');
	await expect(cash).toContainText('~ $200');

	await page.unrouteAll();
	await expect(netWorth).toContainText('$300');
	await expect(netWorth).not.toContainText('~');
	await expect(cash).toContainText('$300');
	await expect(cash).not.toContainText('~');
});
