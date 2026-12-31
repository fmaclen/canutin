import { expect, test } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	SecurityTransactionsTypeOptions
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
	seedCurrency,
	seedExchangeRate,
	seedPortfolio,
	seedSecurityBalance,
	seedTrade,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

test('cashflow and balance sheet totals roll as transactions arrive', async ({ page }) => {
	const user = await seedUser('ottoline');
	const account = await seedAccount({
		name: 'Copper Kettle Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		autoCalculated: new Date().toISOString()
	});
	const addTransaction = (value: number) =>
		seedTransaction({
			account: account.id,
			owner: user.id,
			date: new Date().toISOString(),
			description: `Tea sale ${value}`,
			value
		});
	await addTransaction(1500);
	await addTransaction(-300);

	await countRolls(page);
	await page.goto('/');
	await signIn(page, user.email);
	const income = page.getByRole('region', { name: 'Income per month' });
	const expenses = page.getByRole('region', { name: 'Expenses per month' });
	const surplus = page.getByRole('region', { name: 'Surplus per month' });
	await expect(drawnDigits(income)).toHaveText([...'250']);
	await expect(drawnDigits(expenses)).toHaveText([...'50']);
	await expect(drawnDigits(surplus)).toHaveText([...'200']);
	await expect(page.locator('html')).not.toHaveAttribute('data-rolls');

	// Expenses did not change, so they stay still
	await addTransaction(600);
	await expect(drawnDigits(income)).toHaveText([...'350']);
	await expect(drawnDigits(surplus)).toHaveText([...'300']);
	await expect(rollingDigits(income)).toHaveAttribute('data-rolls', '1');
	await expect(rollingDigits(surplus)).toHaveAttribute('data-rolls', '1');
	await expect(rollingDigits(expenses)).not.toHaveAttribute('data-rolls');

	// Another period is another total, so its digits are simply there
	await page.getByRole('tab', { name: '3M' }).click();
	await expect(drawnDigits(income)).toHaveText([...'700']);
	await expect(rollingDigits(income)).not.toHaveAttribute('data-rolls');

	await goToPageViaSidebar(page, 'Balance sheet');
	const cash = page.getByRole('region', { name: 'Cash' });
	const checking = page.getByRole('region', { name: 'Checking' });
	const row = checking.getByRole('listitem');
	await expect(drawnDigits(cash)).toHaveText([...'1800']);
	await expect(rollingDigits(cash)).not.toHaveAttribute('data-rolls');

	// The group and its subtotal roll, the account they add up does not
	await addTransaction(400);
	await expect(drawnDigits(cash)).toHaveText([...'2200']);
	await expect(drawnDigits(checking)).toHaveText([...'2200']);
	await expect(rollingDigits(cash)).toHaveAttribute('data-rolls', '1');
	await expect(rollingDigits(checking)).toHaveAttribute('data-rolls', '1');
	await expect(row.getByText('$2,200', { exact: true })).toBeVisible();
	await expect(rollingDigits(row)).toHaveCount(0);
});

test('filtered totals roll with new data but not from one filter to another', async ({ page }) => {
	const user = await seedUser('cornelius');
	const { accounts, securities } = await seedPortfolio(user.id, {
		accounts: ['Harbor Fund', 'Summit Fund'],
		securities: [
			{ name: 'Granite Trust', symbol: 'GRNT' },
			{ name: 'Cedar Trust', symbol: 'CEDR' }
		],
		balances: [
			{ account: 'Harbor Fund', security: 'Granite Trust', quantity: 1, price: 100, value: 100 },
			{ account: 'Summit Fund', security: 'Granite Trust', quantity: 1, price: 700, value: 700 },
			{ account: 'Summit Fund', security: 'Cedar Trust', quantity: 1, price: 50, value: 50 }
		]
	});
	const [harbor, summit] = accounts;
	const [granite] = securities;
	const addTransaction = (account: string, value: number) =>
		seedTransaction({
			account,
			owner: user.id,
			date: new Date().toISOString(),
			description: `Dividend ${value}`,
			value
		});
	const addTrade = (account: string, amount: number) =>
		seedTrade({
			account,
			owner: user.id,
			security: granite.id,
			date: new Date().toISOString(),
			type: SecurityTransactionsTypeOptions.sell,
			description: `Sale ${amount}`,
			amount
		});
	for (const add of [addTransaction, addTrade]) {
		await add(harbor.id, 120);
		await add(summit.id, 450);
	}

	await countRolls(page);
	await page.goto('/');
	await signIn(page, user.email);
	const chooseAccount = async (name: string) => {
		await page.getByLabel('Account', { exact: true }).click();
		await page.getByRole('option', { name }).click();
	};
	const net = page.getByRole('region', { name: 'Net amount' });
	for (const [label, add] of [
		['Transactions', addTransaction],
		['Trades', addTrade]
	] as const) {
		// The count covers totals that were on screen only for a moment, like the zero between two accounts
		await page.evaluate(() => delete document.documentElement.dataset.rolls);
		await goToPageViaSidebar(page, label);
		await expect(drawnDigits(net)).toHaveText([...'57000']);
		await chooseAccount('Harbor Fund');
		await expect(drawnDigits(net)).toHaveText([...'12000']);
		await chooseAccount('Summit Fund');
		await expect(drawnDigits(net)).toHaveText([...'45000']);
		await expect(page.locator('html')).not.toHaveAttribute('data-rolls');

		await add(summit.id, 50);
		await expect(drawnDigits(net)).toHaveText([...'50000']);
		await expect(net.getByText('$500.00', { exact: true })).toBeVisible();
		await expect(rollingDigits(net)).toHaveAttribute('data-rolls', '1');
	}

	await page.evaluate(() => delete document.documentElement.dataset.rolls);
	await goToPageViaSidebar(page, 'Portfolio');
	const marketValue = page.getByRole('region', { name: 'Net market value' });
	await expect(drawnDigits(marketValue)).toHaveText([...'85000']);
	await chooseAccount('Harbor Fund');
	await expect(drawnDigits(marketValue)).toHaveText([...'10000']);
	await chooseAccount('Summit Fund');
	await expect(drawnDigits(marketValue)).toHaveText([...'75000']);
	await page.getByPlaceholder('Search positions').fill('Granite');
	await expect(drawnDigits(marketValue)).toHaveText([...'70000']);
	await expect(page.locator('html')).not.toHaveAttribute('data-rolls');

	await seedSecurityBalance({
		account: summit.id,
		security: granite.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		quantity: 1,
		price: 900,
		value: 900
	});
	await expect(drawnDigits(marketValue)).toHaveText([...'90000']);
	await expect(rollingDigits(marketValue)).toHaveAttribute('data-rolls', '1');
});

test('totals in a custom currency wait for slow exchange rates, then roll with new data', async ({
	page
}) => {
	const user = await seedUser('philippa');
	await seedCurrency({ owner: user.id, code: 'ACORN', name: 'Acorn', autoUpdate: false });
	await seedExchangeRate({
		currency: 'ACORN',
		date: new Date().toISOString(),
		owner: user.id,
		rate: 2
	});
	const account = await seedAccount({
		name: 'Bramble Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	const setBalance = (value: number) =>
		seedAccountBalance({
			account: account.id,
			owner: user.id,
			asOf: new Date().toISOString(),
			value
		});
	await setBalance(600);
	await seedTransaction({
		account: account.id,
		owner: user.id,
		date: new Date().toISOString(),
		description: 'Jam stall',
		value: 600
	});

	await countRolls(page);
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Settings');
	await page.getByLabel('Default currency').click();
	await page.getByRole('option', { name: /ACORN/ }).click();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Settings updated')).toBeVisible();

	// Cashflow is on screen before the rates that convert it, so for a moment it adds up to nothing
	const rates = Promise.withResolvers<void>();
	await page.route('**/api/collections/exchangeRates/records*', async (route) => {
		await rates.promise;
		await route.continue();
	});
	await page.goto('/');
	const income = page.getByRole('region', { name: 'Income per month' });
	await expect(income.getByText('0 ACORN', { exact: true })).toBeVisible();
	await expect(rollingDigits(income)).toHaveCount(0);

	rates.resolve();
	await expect(income.getByText('200 ACORN', { exact: true })).toBeVisible();
	await expect(drawnDigits(income)).toHaveText([...'200']);
	await expect(page.locator('html')).not.toHaveAttribute('data-rolls');

	const cash = page.getByRole('region', { name: 'Cash', exact: true });
	await expect(cash.getByText('1,200 ACORN', { exact: true })).toBeVisible();
	await setBalance(700);
	await expect(cash.getByText('1,400 ACORN', { exact: true })).toBeVisible();
	await expect(drawnDigits(cash)).toHaveText([...'1400']);
	await expect(rollingDigits(cash)).toHaveAttribute('data-rolls', '1');
});
