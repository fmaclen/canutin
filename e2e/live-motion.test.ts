import { UTCDate } from '@date-fns/utc';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addDays, addMonths, format, startOfMonth, subDays } from 'date-fns';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import { goToPageViaSidebar, signIn } from './playwright.helpers';
import {
	seedAccount,
	seedAccountBalance,
	seedAsset,
	seedAssetBalance,
	seedCurrency,
	seedExchangeRate,
	seedPortfolio,
	seedSecurity,
	seedSecurityBalance,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

async function holdAnimations(page: Page) {
	await page.addInitScript(() => {
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			const animation = animate.apply(this, args);
			if (!('released' in document.documentElement.dataset)) animation.pause();
			return animation;
		};
	});
}

async function releaseAnimations(page: Page) {
	await page.evaluate(() => {
		document.documentElement.dataset.released = '';
		for (const animation of document.getAnimations()) animation.play();
	});
}

async function watchMotion(page: Page) {
	await page.addInitScript(() => {
		const animate = Element.prototype.animate;
		Element.prototype.animate = function (...args) {
			if (this.matches('tr')) document.documentElement.dataset.moved = '';
			return animate.apply(this, args);
		};
		document.addEventListener('transitionrun', ({ propertyName }) => {
			if (/^(height|width|left|top|grid-template-rows)$/.test(propertyName))
				document.documentElement.dataset.moved = '';
		});
	});
}

async function holdFrames(page: Page) {
	await page.evaluate(() => {
		const requestFrame = window.requestAnimationFrame.bind(window);
		const held: FrameRequestCallback[] = [];
		let now = performance.now();
		window.requestAnimationFrame = (callback) => held.push(callback);
		performance.now = () => now;
		document.addEventListener('run-frame', (event) => {
			now += (event as CustomEvent<number>).detail;
			for (const callback of held.splice(0)) callback(now);
		});
		document.addEventListener('paint', (event) => {
			const { detail: painted } = event as CustomEvent<() => void>;
			requestFrame(() => requestFrame(painted));
		});
	});
}

async function runFrame(page: Page, milliseconds: number) {
	await page.evaluate(
		(detail) => document.dispatchEvent(new CustomEvent('run-frame', { detail })),
		milliseconds
	);
}

async function waitForPaint(page: Page) {
	await page.evaluate(
		() =>
			new Promise<void>((detail) => document.dispatchEvent(new CustomEvent('paint', { detail })))
	);
}

async function drawnLines(charts: Locator) {
	return charts.evaluateAll((elements) =>
		elements.map((element) =>
			[...element.querySelectorAll('path[stroke]')].flatMap((line) =>
				line
					.getAttribute('d')!
					.match(/-?[\d.]+/g)!
					.map(Number)
			)
		)
	);
}

async function expectInPlace(page: Page, charts: Locator) {
	await waitForPaint(page);
	const placed = await drawnLines(charts);
	await runFrame(page, 1);
	await runFrame(page, 1000);
	expect(await drawnLines(charts)).toEqual(placed);
}

async function expectGlide(page: Page, charts: Locator, update: () => Promise<void>) {
	const before = await drawnLines(charts);
	await update();
	await waitForPaint(page);
	expect(await drawnLines(charts)).toEqual(before);

	await runFrame(page, 100);
	const midway = await drawnLines(charts);
	await runFrame(page, 1000);
	const after = await drawnLines(charts);
	for (const [index, start] of before.entries()) {
		const travels = start.map((from, point) => Math.abs(after[index][point] - from));
		const farthest = travels.indexOf(Math.max(...travels));
		const [low, high] = [start[farthest], after[index][farthest]].sort((a, b) => a - b);
		expect(midway[index][farthest]).toBeGreaterThan(low);
		expect(midway[index][farthest]).toBeLessThan(high);
	}
}

async function holdBack(page: Page, collection: string) {
	const arrival = Promise.withResolvers<void>();
	await page.route(`**/api/collections/${collection}/records*`, async (route) => {
		await arrival.promise;
		await route.continue();
	});
	return async () => {
		arrival.resolve();
		await page.unrouteAll({ behavior: 'wait' });
	};
}

async function places(elements: Locator) {
	const entries = await elements.evaluateAll((nodes) =>
		nodes.map((node) => [
			node.querySelector('a, .font-medium')!.textContent!.trim(),
			node.getBoundingClientRect().y -
				node.closest('table, [data-testid]')!.getBoundingClientRect().y
		])
	);
	return new Map(entries as Array<[string, number]>);
}

async function expectNotMoved(elements: Locator, before: Map<string, number>) {
	for (const [name, place] of await places(elements))
		expect(Math.abs(place - before.get(name)!), name).toBeLessThan(2);
}

async function drawnOrder(elements: Locator) {
	return [...(await places(elements))].sort(([, a], [, b]) => a - b).map(([name]) => name);
}

test('balance sheet cards and rows slide from where they were, even when both move', async ({
	page
}) => {
	const user = await seedUser('marguerite');
	const seedCash = async (name: string, balanceType: string, value: number) => {
		const { id } = await seedAccount({
			name,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			owner: user.id,
			balanceType
		});
		const setBalance = (value: number) =>
			seedAccountBalance({
				account: id,
				owner: user.id,
				asOf: new Date().toISOString(),
				value
			});
		await setBalance(value);
		return setBalance;
	};
	await seedCash('Juniper Vault', 'Savings', 5000);
	await seedCash('Juniper Nook', 'Savings', 400);
	await seedCash('Larkspur Daily', 'Checking', 2000);
	const setBills = await seedCash('Larkspur Bills', 'Checking', 1000);

	await holdAnimations(page);
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Balance sheet');
	const cash = page.getByTestId('CASH');
	const cards = cash.getByRole('region').filter({ has: page.getByRole('list') });
	const rows = cash.getByRole('listitem');
	await expect(cards).toContainText(['Savings', 'Checking']);
	await expect(rows).toContainText([
		'Juniper Vault',
		'Juniper Nook',
		'Larkspur Daily',
		'Larkspur Bills'
	]);
	const cardsBefore = await places(cards);
	const rowsBefore = await places(rows);

	await setBills(9000);
	await expect(cards).toContainText(['Checking', 'Savings']);
	await expect(rows).toContainText([
		'Larkspur Bills',
		'Larkspur Daily',
		'Juniper Vault',
		'Juniper Nook'
	]);
	await expectNotMoved(cards, cardsBefore);
	await expectNotMoved(rows, rowsBefore);
	await setBills(9500);
	await expect(rows.first()).toContainText('$9,500');
	await expectNotMoved(cards, cardsBefore);
	await expectNotMoved(rows, rowsBefore);

	await releaseAnimations(page);
	await expect
		.poll(() => drawnOrder(rows))
		.toEqual(['Larkspur Bills', 'Larkspur Daily', 'Juniper Vault', 'Juniper Nook']);
});

test('cash flow bars move with new transactions, across zero, and not on the first draw', async ({
	page
}) => {
	const user = await seedUser('leopold');
	const account = await seedAccount({
		name: 'Fennel Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking',
		autoCalculated: new Date().toISOString()
	});
	const twoMonthsAgo = addMonths(startOfMonth(new UTCDate()), -2);
	const addTransaction = (date: Date, value: number) =>
		seedTransaction({
			account: account.id,
			owner: user.id,
			date: addDays(date, 9).toISOString(),
			description: `Market stall ${value}`,
			value
		});
	await addTransaction(twoMonthsAgo, 1000);
	await addTransaction(addMonths(twoMonthsAgo, 1), 800);

	await watchMotion(page);
	await page.goto('/');
	await signIn(page, user.email);
	const month = format(twoMonthsAgo, 'MMMM yyyy');
	const column = page.getByRole('link', { name: `${month}:` });
	const [income, deficit] = [column.locator('.bar').first(), column.locator('.bar').last()];
	await expect(column).toHaveAccessibleName(`${month}: $1,000`);
	expect((await income.boundingBox())!.height).toBeGreaterThan(50);
	expect((await deficit.boundingBox())!.height).toBe(0);
	await expect(page.locator('html')).not.toHaveAttribute('data-moved');

	await addTransaction(twoMonthsAgo, -3000);
	await expect(column).toHaveAccessibleName(`${month}: -$2,000`);
	await expect(page.locator('html')).toHaveAttribute('data-moved');
	await expect.poll(async () => (await income.boundingBox())!.height).toBe(0);
	await expect.poll(async () => (await deficit.boundingBox())!.height).toBeGreaterThan(50);

	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.evaluate(() => delete document.documentElement.dataset.moved);
	await addTransaction(twoMonthsAgo, 4000);
	await expect(column).toHaveAccessibleName(`${month}: $2,000`);
	expect((await income.boundingBox())!.height).toBeGreaterThan(50);
	await expect(page.locator('html')).not.toHaveAttribute('data-moved');
});

test('chart lines move with new balances, and redraw at once for anything else', async ({
	page
}) => {
	const user = await seedUser('ottilie');
	const checking = await seedAccount({
		name: 'Sorrel Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	const loan = await seedAccount({
		name: 'Sorrel Loan',
		balanceGroup: AccountsBalanceGroupOptions.DEBT,
		owner: user.id,
		balanceType: 'Loan'
	});
	const setBalance = (account: string, daysAgo: number, value: number) =>
		seedAccountBalance({
			account,
			owner: user.id,
			asOf: subDays(new Date(), daysAgo).toISOString(),
			value
		});
	await setBalance(checking.id, 300, 1000);
	await setBalance(checking.id, 20, 3000);
	await setBalance(loan.id, 300, -2000);

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	const chart = page.locator('[data-growth-chart]');
	await expect(chart).toHaveAttribute('data-chart-end-value', '1000');
	const cashLine = chart.locator('path[stroke="var(--cash)"]');
	await expect(cashLine).toBeVisible();

	await holdFrames(page);
	await page.getByRole('tab', { name: '6M' }).first().click();
	await expect(chart).toHaveAttribute('data-chart-period', '6m');
	await expectInPlace(page, chart);

	await chart.getByRole('button', { name: 'Debt' }).click();
	await expect(cashLine).toHaveCount(0);
	await expectInPlace(page, chart);

	await chart.getByRole('button', { name: 'Debt' }).click();
	await expect(cashLine).toBeVisible();
	await expectInPlace(page, chart);

	const drawnWidth = () => chart.locator('svg').first().getAttribute('width');
	const resizeChart = (width: string) =>
		chart.evaluate((element, width) => (element.style.width = width), width);
	const widthBefore = await drawnWidth();
	await resizeChart('300px');
	await expect.poll(drawnWidth).toBe('300');
	await expectInPlace(page, chart);

	await expectGlide(page, chart, async () => {
		await setBalance(checking.id, 0, 9000);
		await expect(chart).toHaveAttribute('data-chart-end-value', '7000');
	});

	await setBalance(checking.id, 0, 5000);
	await expect(chart).toHaveAttribute('data-chart-end-value', '3000');
	await setBalance(checking.id, 0, 90000);
	await expect(chart).toHaveAttribute('data-chart-end-value', '88000');
	await resizeChart('');
	await expect.poll(drawnWidth).toBe(widthBefore);
	await expectInPlace(page, chart);
	const line = chart.locator('path[stroke="var(--foreground)"]');
	const settled = (await line.getAttribute('d'))!;

	await page.emulateMedia({ reducedMotion: 'reduce' });
	await goToPageViaSidebar(page, 'Trends');
	await page.getByRole('tab', { name: '6M' }).first().click();
	await expect(line).toHaveAttribute('d', settled);

	await holdFrames(page);
	await setBalance(checking.id, 0, 4000);
	await expect(chart).toHaveAttribute('data-chart-end-value', '2000');
	await expect(line).not.toHaveAttribute('d', settled);
	await expectInPlace(page, chart);
});

test('portfolio rows and allocation tiles move with new values, not when the mode changes', async ({
	page
}) => {
	const user = await seedUser('cassius');
	const { accounts, securities } = await seedPortfolio(user.id, {
		accounts: ['Thistle Fund'],
		securities: [
			{ name: 'Basalt Works', symbol: 'BSLT' },
			{ name: 'Cobalt Mills', symbol: 'CBLT' },
			{ name: 'Dolomite Freight', symbol: 'DLMT' }
		],
		balances: [
			{
				account: 'Thistle Fund',
				security: 'Basalt Works',
				quantity: 1,
				value: 900,
				costBasis: 500
			},
			{
				account: 'Thistle Fund',
				security: 'Cobalt Mills',
				quantity: 1,
				value: 600,
				costBasis: 500
			},
			{
				account: 'Thistle Fund',
				security: 'Dolomite Freight',
				quantity: 1,
				value: 300,
				costBasis: 500
			}
		]
	});

	await holdAnimations(page);
	await watchMotion(page);
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Portfolio');
	const rows = page.locator('tbody').getByRole('row');
	const tile = page.getByRole('link', { name: /^Cobalt Mills: / });
	await expect(rows).toContainText(['Basalt Works', 'Cobalt Mills', 'Dolomite Freight']);
	await expect(tile).toBeVisible();
	const before = await places(rows);
	const widthBefore = (await tile.boundingBox())!.width;

	await page.getByRole('tab', { name: 'Gain' }).click();
	await expect.poll(async () => (await tile.boundingBox())!.width).not.toBe(widthBefore);
	await page.getByRole('tab', { name: 'Market value' }).click();
	await expect.poll(async () => (await tile.boundingBox())!.width).toBe(widthBefore);
	await expect(page.locator('html')).not.toHaveAttribute('data-moved');

	await seedSecurityBalance({
		account: accounts[0].id,
		security: securities[2].id,
		owner: user.id,
		asOf: new Date().toISOString(),
		quantity: 1,
		value: 5000,
		costBasis: 500
	});
	await expect(rows).toContainText(['Dolomite Freight', 'Basalt Works', 'Cobalt Mills']);
	await expectNotMoved(rows, before);
	await expect(page.locator('html')).toHaveAttribute('data-moved');

	await releaseAnimations(page);
	await expect
		.poll(() => drawnOrder(rows))
		.toEqual(['Dolomite Freight', 'Basalt Works', 'Cobalt Mills']);
});

test('data that arrives late on the first load is put in place without moving', async ({
	page
}) => {
	const user = await seedUser('eugenia');
	const owner = user.id;
	const asOf = new Date().toISOString();
	const thisMonth = startOfMonth(new UTCDate());
	await seedCurrency({ owner, code: 'ACORN', name: 'Acorn', autoUpdate: false });
	await seedExchangeRate({ owner, currency: 'ACORN', date: asOf, rate: 0.001 });
	const broker = await seedAccount({
		name: 'Quill Broker',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		balanceType: 'Brokerage',
		owner
	});
	for (const [name, currency, value, transactions, excluded] of [
		['Quill Acorns', 'ACORN', 400, 2, undefined],
		['Quill Checking', 'USD', 500, 1, undefined],
		['Quill Jar', 'USD', 100, 3, asOf]
	] as const) {
		const account = await seedAccount({
			name,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking',
			owner,
			currency,
			excluded
		});
		await seedAccountBalance({ account: account.id, owner, asOf, value });
		for (let index = 0; index < transactions; index++)
			await seedTransaction({
				account: account.id,
				owner,
				date: addDays(addMonths(thisMonth, currency === 'ACORN' ? -2 : -3), 9).toISOString(),
				description: `Acorn stall ${index}`,
				value
			});
		if (excluded) continue;
		const asset = await seedAsset({
			name: name.replace('Quill', 'Nut'),
			balanceGroup: AssetsBalanceGroupOptions.OTHER,
			balanceType: 'Collectible',
			owner,
			currency
		});
		await seedAssetBalance({ asset: asset.id, owner, asOf, marketValue: value, bookValue: value });
		const security = await seedSecurity({ name: name.replace('Quill', 'Oak'), owner, currency });
		await seedSecurityBalance({
			account: broker.id,
			security: security.id,
			owner,
			asOf,
			quantity: 1,
			value,
			costBasis: value
		});
	}

	await watchMotion(page);
	await page.goto('/');
	await signIn(page, user.email);
	const expectNoMotion = async () => {
		await page.evaluate(
			() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
		);
		await expect(page.locator('html')).not.toHaveAttribute('data-moved');
	};
	const rows = page.locator('tbody').getByRole('row');
	const compared = rows.filter({ hasText: /(Quill|Nut|Oak) (Acorns|Checking)/ });
	for (const [label, firstWithoutRates, firstWithRates] of [
		['Accounts', 'Quill Checking', 'Quill Acorns'],
		['Assets', 'Nut Checking', 'Nut Acorns'],
		['Portfolio', 'Oak Checking', 'Oak Acorns']
	]) {
		const sendRates = await holdBack(page, 'exchangeRates');
		await goToPageViaSidebar(page, label);
		await expect(compared.first()).toContainText(firstWithoutRates);

		await sendRates();
		await expect(compared.first()).toContainText(firstWithRates);
		await expectNoMotion();
	}

	const sendRates = await holdBack(page, 'exchangeRates');
	await goToPageViaSidebar(page, 'Big picture');
	const acorns = page.getByRole('link', {
		name: `${format(addMonths(thisMonth, -2), 'MMMM yyyy')}:`
	});
	await expect(acorns).toHaveAccessibleName(/\$0$/);

	await sendRates();
	await expect(acorns).toHaveAccessibleName(/\$800,000$/);
	await expectNoMotion();

	await goToPageViaSidebar(page, 'Accounts');
	await page.getByRole('button', { name: 'Transactions' }).click();
	await expect(rows.first()).toContainText('Quill Jar');
	const sendCounts = await holdBack(page, 'transactions');
	await page.reload();
	await expect(rows).toHaveCount(4);
	await sendCounts();
	await expect(rows).toContainText(['Quill Jar', 'Quill Acorns', 'Quill Checking', 'Quill Broker']);
	await expectNoMotion();
	const backgrounds = await rows.evaluateAll((elements) =>
		elements.map((element) => getComputedStyle(element).backgroundColor)
	);
	expect(new Set(backgrounds).size).toBe(1);
});

test('Trends lines stay put while rates or currencies arrive late, then move with new balances', async ({
	page
}) => {
	const user = await seedUser('rosamund');
	const owner = user.id;
	await seedCurrency({ owner, code: 'ACORN', name: 'Acorn', autoUpdate: false });
	await seedExchangeRate({
		owner,
		currency: 'ACORN',
		date: new Date().toISOString(),
		rate: 0.05
	});
	const seedCash = async (name: string, currency: string, values: number[]) => {
		const { id } = await seedAccount({
			name,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking',
			owner,
			currency
		});
		const setBalance = (value: number, daysAgo: number) =>
			seedAccountBalance({
				account: id,
				owner,
				asOf: subDays(new Date(), daysAgo).toISOString(),
				value
			});
		for (const [index, value] of values.entries())
			await setBalance(value, (values.length - 1 - index) * 100);
		return setBalance;
	};
	const setTeasel = await seedCash('Teasel Acorns', 'ACORN', [900, 100, 400]);
	await seedCash('Teasel Checking', 'USD', [200, 3000, 500]);

	await page.goto('/');
	await signIn(page, user.email);
	const growth = page.locator('[data-growth-chart]');
	const charts = page.locator('[data-growth-chart], [data-group-chart="cash"]');
	for (const collection of ['exchangeRates', 'currencies']) {
		const sendLate = await holdBack(page, collection);
		await Promise.all([
			...['accountBalances', 'securityBalances', 'assetBalances'].map((history) =>
				page.waitForResponse((response) =>
					response.url().includes(`/api/collections/${history}/records`)
				)
			),
			goToPageViaSidebar(page, 'Trends')
		]);
		if (collection === 'currencies')
			await expect(growth).toHaveAttribute('data-chart-end-value', '500');

		await holdFrames(page);
		await sendLate();
		await expect(growth).toHaveAttribute('data-chart-end-value', '8500');
		await expect(charts).toHaveCount(2);
		await expectInPlace(page, charts);

		await expectGlide(page, charts, async () => {
			await setTeasel(600, 0);
			await expect(growth).toHaveAttribute('data-chart-end-value', '12500');
		});

		await page.emulateMedia({ reducedMotion: 'reduce' });
		const beforeReduced = await drawnLines(charts);
		await setTeasel(400, 0);
		await expect(growth).toHaveAttribute('data-chart-end-value', '8500');
		await expect.poll(() => drawnLines(charts)).not.toEqual(beforeReduced);
		await expectInPlace(page, charts);
		await page.emulateMedia({ reducedMotion: null });
	}
});

test('cash flow bars stay still when rates arrive while transactions are being refreshed', async ({
	page
}) => {
	const user = await seedUser('florian');
	const owner = user.id;
	const now = new Date().toISOString();
	await seedCurrency({ owner, code: 'ACORN', name: 'Acorn', autoUpdate: false });
	await seedExchangeRate({ owner, currency: 'ACORN', date: now, rate: 0.05 });
	const lastMonth = addMonths(startOfMonth(new UTCDate()), -1);
	const addTransaction = async (name: string, currency: string, value: number) => {
		const { id } = await seedAccount({
			name,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking',
			owner,
			currency
		});
		await seedAccountBalance({ account: id, owner, asOf: now, value });
		return () =>
			seedTransaction({
				account: id,
				owner,
				date: addDays(lastMonth, currency === 'USD' ? -20 : 9).toISOString(),
				description: `${name} sale`,
				value
			});
	};
	await (
		await addTransaction('Bramble Dollars', 'USD', 1000)
	)();
	const sellAcorns = await addTransaction('Bramble Acorns', 'ACORN', 100);
	await sellAcorns();

	await watchMotion(page);
	await page.goto('/');
	await signIn(page, user.email);
	const rates = Promise.withResolvers<void>();
	let transactions = Promise.withResolvers<void>();
	transactions.resolve();
	await page.route('**/api/collections/exchangeRates/records*', async (route) => {
		await rates.promise;
		await route.continue();
	});
	await page.route('**/api/collections/transactions/records*', async (route) => {
		await transactions.promise;
		await route.continue();
	});
	await goToPageViaSidebar(page, 'Big picture');
	const column = page.getByRole('link', { name: `${format(lastMonth, 'MMMM yyyy')}:` });
	await expect(column).toHaveAccessibleName(/\$0$/);

	transactions = Promise.withResolvers<void>();
	const refresh = page.waitForRequest('**/api/collections/transactions/records*');
	await sellAcorns();
	await refresh;
	rates.resolve();
	const cash = page.getByRole('region', { name: 'Cash', exact: true });
	await expect(cash.getByText('$3,000', { exact: true })).toBeVisible();
	const waitOutTransition = async () => {
		const end = await page.evaluate(() => performance.now() + 1000);
		await page.waitForFunction((end) => performance.now() > end, end);
	};
	await waitOutTransition();

	transactions.resolve();
	await expect(column).toHaveAccessibleName(/\$4,000$/);
	await waitOutTransition();
	await expect(page.locator('html')).not.toHaveAttribute('data-moved');

	await sellAcorns();
	await expect(column).toHaveAccessibleName(/\$6,000$/);
	await expect(page.locator('html')).toHaveAttribute('data-moved');
	await page.unrouteAll({ behavior: 'wait' });
});
