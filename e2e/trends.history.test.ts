import { UTCDate } from '@date-fns/utc';
import { expect, test, type Page } from '@playwright/test';
import { startOfDay, subDays, subMonths, subYears } from 'date-fns';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import { goToPageViaSidebar, signIn } from './playwright.helpers';
import {
	getAdminPB,
	seedAccount,
	seedAccountBalance,
	seedAccountShare,
	seedCurrency,
	seedExchangeRate,
	seedSecurity,
	seedSecurityBalance,
	seedUser
} from './pocketbase.helpers';

test.skip(
	({ isMobile }) => isMobile,
	'What the history adds up to does not depend on the viewport'
);

// Table columns: Group | 1W | 1M | 6M | YTD | 1Y | 2Y | 5Y | MAX | Allocation
const SIX_MONTHS = 3;
const ONE_YEAR = 5;
const TWO_YEARS = 6;
const FIVE_YEARS = 7;
const MAX = 8;

function performanceCell(page: Page, group: RegExp, column: number) {
	return page.getByRole('row', { name: group }).getByRole('cell').nth(column);
}

test('trends shows the whole history however its pages arrive', async ({ page }) => {
	const user = await seedUser('percival');
	const account = await seedAccount({
		name: 'Long history',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});

	// Listed in id order, which is how the page downloads them, two at a time. Every page holds the
	// balance that decides one of the periods, beside one that only counts if that one goes missing.
	const now = startOfDay(new UTCDate());
	const balances: Array<[Date, number]> = [
		[now, 800],
		[subDays(subYears(now, 2), 5), 999],
		[subDays(subYears(now, 5), 3), 200],
		[subDays(subYears(now, 5), 4), 150],
		[subYears(now, 6), 100],
		[subDays(subYears(now, 6), -1), 110],
		[subDays(subYears(now, 2), 3), 400],
		[subYears(now, 1), 500],
		[subDays(now, 40), 600],
		[now, 1]
	];
	const balanceId = (index: number) => `${user.id.slice(0, 13)}${String(index).padStart(2, '0')}`;
	// Added last to first, so of today's two balances the one on the first page is the latest
	for (const [index, [date, value]] of [...balances.entries()].reverse()) {
		await seedAccountBalance({
			id: balanceId(index),
			account: account.id,
			owner: user.id,
			asOf: date.toISOString(),
			value
		});
	}

	// The second page fails the first time it is asked for, and always arrives after `lastPage`
	let isFailing = true;
	let lastPage = '5';
	let beforeSecondPage = async () => {};
	await page.route('**/api/collections/accountBalances/records**', async (route) => {
		const url = new URL(route.request().url());
		url.searchParams.set('perPage', '2');
		if (url.searchParams.get('page') === '2') {
			if (isFailing) {
				isFailing = false;
				await route.abort('failed');
				return;
			}
			await page.waitForResponse(
				(response) =>
					response.url().includes('/accountBalances/records') &&
					new URL(response.url()).searchParams.get('page') === lastPage
			);
			await beforeSecondPage();
		}
		await route.continue({ url: url.toString() });
	});
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	await expect(page.getByText("Can't connect to the database server")).toBeVisible();
	await expect(page.locator('[data-growth-chart]')).toHaveCount(0);

	await expect(performanceCell(page, /^Cash/, TWO_YEARS)).toHaveText('+100%');
	await expect(performanceCell(page, /^Cash/, FIVE_YEARS)).toHaveText('+300%');
	await expect(performanceCell(page, /^Cash/, MAX)).toHaveText('+700%');
	await expect(page.locator('[data-growth-chart]')).toHaveAttribute('data-chart-end-value', '800');

	// Deleting a balance from the first page while the second is still to come moves the five-year
	// balance onto the page already read. That download must not be shown, not even for a moment.
	await page.evaluate(() => {
		const shown: string[] = [];
		Object.assign(window, { __shown: shown });
		new MutationObserver(() => {
			const cashRow = [...document.querySelectorAll('tr')].find((row) =>
				row.textContent.startsWith('Cash')
			);
			shown.push(cashRow?.cells[7].textContent.trim() ?? 'nothing');
		}).observe(document.body, { childList: true, characterData: true, subtree: true });
	});
	lastPage = '6';
	beforeSecondPage = async () => {
		beforeSecondPage = async () => {};
		lastPage = '5';
		const pb = await getAdminPB();
		await pb.collection('accountBalances').delete(balanceId(1));
	};
	await seedAccountBalance({
		id: balanceId(10),
		account: account.id,
		owner: user.id,
		asOf: now.toISOString(),
		value: 1600
	});
	await expect(performanceCell(page, /^Cash/, FIVE_YEARS)).toHaveText('+700%');
	await expect(performanceCell(page, /^Cash/, TWO_YEARS)).toHaveText('+300%');
	const shown: string[] = await page.evaluate(() => Reflect.get(window, '__shown'));
	expect(shown).toContain('+700%');
	expect(shown.filter((change) => change !== '+300%' && change !== '+700%')).toEqual([]);
});

test('trends loads beside more excluded accounts than a filter can name', async ({ page }) => {
	const user = await seedUser('perpetua');
	const counted = await seedAccount({
		name: 'Counted',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	let excluded = counted;
	for (let index = 0; index < 120; index++) {
		excluded = await seedAccount({
			name: `Excluded ${index}`,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			owner: user.id,
			balanceType: 'Checking',
			excluded: new Date().toISOString()
		});
	}
	const now = startOfDay(new UTCDate());
	for (const [account, date, value] of [
		[counted, subYears(now, 3), 100],
		[counted, now, 200],
		[excluded, subYears(now, 3), 1_000_000]
	] as const) {
		await seedAccountBalance({
			account: account.id,
			owner: user.id,
			asOf: date.toISOString(),
			value
		});
	}

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	await expect(performanceCell(page, /^Cash/, MAX)).toHaveText('+100%');
	await expect(page.locator('[data-growth-chart]')).toHaveAttribute('data-chart-end-value', '200');
});

test('trends values positions, shared accounts and other currencies', async ({ page }) => {
	const owner = await seedUser('octavian');
	const viewer = await seedUser('ptolemy');
	const now = startOfDay(new UTCDate());

	// 100 euros at 0.5 to the dollar are $200, and 200 euros at 0.8 are $250
	await seedCurrency({ code: 'EUR', owner: viewer.id });
	const euros = await seedAccount({
		name: 'Euros',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: viewer.id,
		balanceType: 'Checking',
		currency: 'EUR'
	});
	for (const [date, rate, value] of [
		[subYears(now, 3), 0.5, 100],
		[now, 0.8, 200]
	] as const) {
		await seedExchangeRate({ currency: 'EUR', date: date.toISOString(), owner: viewer.id, rate });
		await seedAccountBalance({
			account: euros.id,
			owner: viewer.id,
			asOf: date.toISOString(),
			value
		});
	}

	// The position keeps its $1,000 while unpriced, is worth nothing once sold, and only counts again
	// when what was bought back has a price
	const brokerage = await seedAccount({
		name: 'Brokerage',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		owner: viewer.id,
		balanceType: 'Brokerage'
	});
	const fund = await seedSecurity({ name: 'Harbor Fund', owner: viewer.id });
	for (const [date, quantity, value] of [
		[subYears(now, 4), 5, 1000],
		[subYears(now, 3), 5, null],
		[subMonths(now, 18), 0, 0],
		[subMonths(now, 10), 3, null],
		[now, 3, 900]
	] as const) {
		await seedSecurityBalance({
			account: brokerage.id,
			security: fund.id,
			owner: viewer.id,
			asOf: date.toISOString(),
			quantity,
			value
		});
	}

	// The owner owes this money to the viewer, so the viewer sees it with the opposite sign. The
	// savings are shared too, but left out of the viewer's net worth.
	for (const [name, balanceGroup, past, today, perspective, includeInNetWorth] of [
		['Family loan', AccountsBalanceGroupOptions.DEBT, -400, -300, 'INVERSE', true],
		['Shared savings', AccountsBalanceGroupOptions.CASH, 5000, 9000, 'NORMAL', false]
	] as const) {
		const account = await seedAccount({
			name,
			balanceGroup,
			owner: owner.id,
			balanceType: 'Shared'
		});
		for (const [date, value] of [
			[subYears(now, 3), past],
			[now, today]
		] as const) {
			await seedAccountBalance({
				account: account.id,
				owner: owner.id,
				asOf: date.toISOString(),
				value
			});
		}
		await seedAccountShare({
			account: account.id,
			recipient: viewer.id,
			recipientEmail: viewer.email,
			grantedBy: owner.id,
			accessRole: 'VIEWER',
			perspective,
			includeInNetWorth
		});
	}

	await page.goto('/');
	await signIn(page, viewer.email);
	await goToPageViaSidebar(page, 'Trends');
	await expect(performanceCell(page, /^Cash/, TWO_YEARS)).toHaveText('+25%');
	await expect(performanceCell(page, /^Investments/, TWO_YEARS)).toHaveText('-10%');
	await expect(performanceCell(page, /^Investments/, ONE_YEAR)).toHaveText('~');
	await expect(performanceCell(page, /^Investments/, SIX_MONTHS)).toHaveText('~');
	await expect(performanceCell(page, /^Debt/, TWO_YEARS)).toHaveText('-25%');
	// 200 + 1000 + 400 two years ago against 250 + 900 + 300 today
	await expect(performanceCell(page, /^Net worth/, TWO_YEARS)).toHaveText('-9.4%');

	const growthChart = page.locator('[data-growth-chart]');
	await page
		.getByRole('tablist', { name: 'Growth period' })
		.getByRole('tab', { name: '2Y' })
		.click();
	await expect(growthChart).toHaveAttribute('data-chart-start-value', '1600');
	await expect(growthChart).toHaveAttribute('data-chart-end-value', '1450');
	await expect(page.locator('[data-group-chart="debt"]')).toHaveAttribute(
		'data-chart-end-value',
		'300'
	);
	await expect(page.getByRole('button', { name: 'Shared savings' })).toHaveCount(0);
});

test('trends treats amounts that cancel out as zero and keeps tiny ones', async ({ page }) => {
	const user = await seedUser('petronella');
	const now = startOfDay(new UTCDate());
	// 300.30 - 700.70 + 400.40 is -5.7e-14 in floating point, in this order
	for (const [name, group, past, today] of [
		['First', AccountsBalanceGroupOptions.CASH, 300.3, 301.3],
		['Second', AccountsBalanceGroupOptions.CASH, -700.7, -700.7],
		['Third', AccountsBalanceGroupOptions.CASH, 400.4, 400.4],
		['Dust', AccountsBalanceGroupOptions.OTHER, 0.00000002, 0.00000003]
	] as const) {
		const account = await seedAccount({
			name,
			balanceGroup: group,
			owner: user.id,
			balanceType: 'Checking'
		});
		for (const [date, value] of [
			[subYears(now, 3), past],
			[now, today]
		] as const) {
			await seedAccountBalance({
				account: account.id,
				owner: user.id,
				asOf: date.toISOString(),
				value
			});
		}
	}

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	await expect(performanceCell(page, /^Cash/, TWO_YEARS)).toHaveText('~');
	await expect(performanceCell(page, /^Other assets/, TWO_YEARS)).toHaveText('+50%');
});

test('trends keeps the chart of a group whose accounts all closed long ago', async ({ page }) => {
	const user = await seedUser('prudence');
	const now = startOfDay(new UTCDate());
	const loan = await seedAccount({
		name: 'Paid off loan',
		balanceGroup: AccountsBalanceGroupOptions.DEBT,
		owner: user.id,
		balanceType: 'Loan',
		closed: subYears(now, 2).toISOString()
	});
	for (const [date, value] of [
		[subYears(now, 4), -5000],
		[subYears(now, 3), -1000]
	] as const) {
		await seedAccountBalance({
			account: loan.id,
			owner: user.id,
			asOf: date.toISOString(),
			value
		});
	}

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	await expect(page.getByRole('heading', { name: 'Debt', exact: true })).toBeVisible();
	await expect(page.getByText('No data in this period')).toBeVisible();
	await expect(page.locator('[data-group-chart="debt"]')).toHaveCount(0);

	await page
		.getByRole('tablist', { name: 'Debt period' })
		.getByRole('tab', { name: 'MAX' })
		.click();
	await expect(page.locator('[data-group-chart="debt"]')).toHaveAttribute(
		'data-chart-start-value',
		'-5000'
	);
	await expect(page.getByText('No data in this period')).not.toBeVisible();
});

test('trends waits for exchange rates before it charts foreign balances', async ({ page }) => {
	const user = await seedUser('priscilla');
	const now = startOfDay(new UTCDate());
	await seedCurrency({ code: 'EUR', owner: user.id });
	await seedExchangeRate({ currency: 'EUR', date: now.toISOString(), owner: user.id, rate: 0.5 });
	const account = await seedAccount({
		name: 'Euros',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		currency: 'EUR'
	});
	for (const date of [subYears(now, 2), now]) {
		await seedAccountBalance({
			account: account.id,
			owner: user.id,
			asOf: date.toISOString(),
			value: 100
		});
	}
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	const growthChart = page.locator('[data-growth-chart]');
	await expect(growthChart).toHaveAttribute('data-chart-end-value', '200');

	let releaseRates = () => {};
	const ratesReleased = new Promise<void>((resolve) => {
		releaseRates = resolve;
	});
	await page.route('**/api/collections/exchangeRates/records**', async (route) => {
		await ratesReleased;
		await route.continue();
	});
	const historyLoaded = Promise.all(
		['accountBalances', 'securityBalances', 'assetBalances'].map((collection) =>
			page.waitForResponse(`**/api/collections/${collection}/records**`)
		)
	);
	await page.reload();
	await Promise.all((await historyLoaded).map((response) => response.finished()));
	// Two frames are enough for the page to have drawn what it just received
	await page.evaluate(
		() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
	);
	await expect(growthChart).toHaveCount(0);

	releaseRates();
	await expect(growthChart).toHaveAttribute('data-chart-end-value', '200');
});
