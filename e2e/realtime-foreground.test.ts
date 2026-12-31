import { expect, test, type Page } from '@playwright/test';
import { getTokenPayload } from 'pocketbase';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions,
	SecurityTransactionsTypeOptions
} from '../src/lib/pocketbase.schema';
import {
	captureRenewalTimer,
	goToPageViaSidebar,
	isoMidOfMonthMonthsAgo,
	logOut,
	renewSession,
	signIn
} from './playwright.helpers';
import {
	getAdminPB,
	getUserPB,
	seedAccount,
	seedAccountBalance,
	seedAccountShare,
	seedAsset,
	seedAssetBalance,
	seedAssetShare,
	seedSecurity,
	seedTrade,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

type RealtimeWindow = Window & { __realtime: { sources: EventSource[]; events: string[] } };

// Keeps the page's connections reachable, and records the events the server sends for one topic
async function trackRealtime(page: Page, topic: string) {
	await page.addInitScript((topic) => {
		const NativeEventSource = window.EventSource;
		const realtime = { sources: [] as EventSource[], events: [] as string[] };
		Object.assign(window, { __realtime: realtime });
		window.EventSource = class extends NativeEventSource {
			constructor(url: string | URL, init?: EventSourceInit) {
				super(url, init);
				realtime.sources.push(this);
				this.addEventListener(topic, (event) => realtime.events.push(event.data));
			}
		};
	}, topic);
}

async function dropRealtime(page: Page) {
	await page.evaluate(() => {
		const { sources } = (window as unknown as RealtimeWindow).__realtime;
		for (const source of sources) source.dispatchEvent(new Event('error'));
	});
}

function realtimeRecords(page: Page) {
	return page.evaluate(() =>
		(window as unknown as RealtimeWindow).__realtime.events.map((data) => JSON.parse(data).record)
	);
}

// 0 is connecting, 1 is open and 2 is closed, oldest connection first
function connectionStates(page: Page) {
	return page.evaluate(() =>
		(window as unknown as RealtimeWindow).__realtime.sources.map(({ readyState }) => readyState)
	);
}

function waitForAbortedSubscription(page: Page) {
	return page.waitForEvent(
		'requestfailed',
		(request) => request.url().endsWith('/api/realtime') && request.method() === 'POST'
	);
}

// Waits until the server accepts this user's subscription, and then for a load that started afterwards. Only an event can bring in a change made after that.
function waitForCatchUp(page: Page, userId: string, collection: string) {
	let subscribedAt = Infinity;
	return page.waitForEvent('requestfinished', async (request) => {
		const response = await request.response();
		if (!response?.ok()) return false;
		const { pathname } = new URL(request.url());
		const { startTime, responseStart } = request.timing();
		if (pathname === `/api/collections/${collection}/records`) return startTime > subscribedAt;
		if (
			pathname === '/api/realtime' &&
			request.method() === 'POST' &&
			getTokenPayload(request.headers().authorization ?? '').id === userId
		) {
			subscribedAt = Math.min(subscribedAt, startTime + responseStart);
		}
		return false;
	});
}

// Follows the link itself: loading the page afresh would hide a broken connection
async function followSidebarLink(page: Page, name: string) {
	const link = page.getByRole('link', { name, exact: true });
	if (!(await link.isVisible())) {
		await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
		await expect(link).toBeVisible();
	}
	await link.click();
	// On phones the sidebar slides away, and its links stay visible until it has
	await expect(page.getByRole('dialog', { name: 'Sidebar' })).not.toBeVisible();
}

for (const signal of ['visibilitychange', 'online', 'reload']) {
	test(`net worth recovers silently missed shares on ${signal}`, async ({ page }) => {
		const leonie = await seedUser('leonie');
		const cedric = await seedUser('cedric');
		const ownedAccount = await seedAccount({
			name: 'Personal investments',
			balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
			balanceType: 'Brokerage',
			owner: leonie.id
		});
		await seedAccountBalance({
			account: ownedAccount.id,
			owner: leonie.id,
			asOf: new Date().toISOString(),
			value: 1025
		});
		const account = await seedAccount({
			name: 'Everyday checking',
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking',
			owner: cedric.id
		});
		const accountBalance = await seedAccountBalance({
			account: account.id,
			owner: cedric.id,
			asOf: new Date().toISOString(),
			value: 4000
		});
		const asset = await seedAsset({
			name: 'Family artwork',
			balanceGroup: AssetsBalanceGroupOptions.OTHER,
			balanceType: 'Other asset',
			owner: cedric.id
		});
		const assetBalance = await seedAssetBalance({
			asset: asset.id,
			owner: cedric.id,
			asOf: new Date().toISOString(),
			marketValue: 8000
		});
		const cedricPB = await getUserPB(cedric.email);

		// Closing the source emits no error, so nothing marks the stores stale.
		await page.addInitScript(() => {
			const NativeEventSource = window.EventSource;
			const sources: EventSource[] = [];
			window.EventSource = class extends NativeEventSource {
				constructor(url: string | URL, init?: EventSourceInit) {
					super(url, init);
					sources.push(this);
				}
			};
			window.addEventListener('close-realtime-for-test', () => {
				for (const source of sources) source.close();
			});
		});
		await page.goto('/');
		await Promise.all([
			page.waitForResponse((response) => {
				const request = response.request();
				const subscriptions = request.postData() ?? '';
				return (
					new URL(response.url()).pathname === '/api/realtime' &&
					request.method() === 'POST' &&
					response.ok() &&
					subscriptions.includes('accountBalances/*') &&
					subscriptions.includes('assetBalances/*')
				);
			}),
			signIn(page, leonie.email)
		]);
		const netWorth = page.getByRole('region', { name: 'Net worth' });
		await expect(netWorth).toContainText('$1,025');

		await page.evaluate((signal) => {
			window.dispatchEvent(new Event('close-realtime-for-test'));
			if (signal === 'visibilitychange') {
				Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
				Object.defineProperty(document, 'hidden', { configurable: true, value: true });
				document.dispatchEvent(new Event('visibilitychange'));
			}
		}, signal);
		await Promise.all([
			seedAccountShare({
				account: account.id,
				recipient: leonie.id,
				recipientEmail: leonie.email,
				grantedBy: cedric.id,
				accessRole: 'VIEWER',
				perspective: 'NORMAL',
				includeInNetWorth: true
			}),
			seedAssetShare({
				asset: asset.id,
				recipient: leonie.id,
				recipientEmail: leonie.email,
				grantedBy: cedric.id,
				accessRole: 'VIEWER',
				perspective: 'NORMAL',
				includeInNetWorth: true
			})
		]);
		await expect(netWorth).toContainText('$1,025');

		if (signal === 'reload') {
			await page.reload();
		} else {
			await page.evaluate((signal) => {
				if (signal === 'visibilitychange') {
					Object.defineProperty(document, 'visibilityState', {
						configurable: true,
						value: 'visible'
					});
					Object.defineProperty(document, 'hidden', { configurable: true, value: false });
					document.dispatchEvent(new Event('visibilitychange'));
				} else {
					window.dispatchEvent(new Event('online'));
				}
			}, signal);
		}
		await expect(netWorth).toContainText('$13,025');

		if (signal === 'visibilitychange') {
			// Reload must fetch current balances using the saved session, without signing in again.
			await Promise.all([
				cedricPB.collection('accountBalances').update(accountBalance.id, { value: 5000 }),
				cedricPB.collection('assetBalances').update(assetBalance.id, { marketValue: 9000 })
			]);
			await expect(netWorth).toContainText('$13,025');

			await page.reload();
			await expect(netWorth).toContainText('$15,025');
		}

		// Keep the same app stores when navigating, so navigation cannot repair missing shares.
		await followSidebarLink(page, 'Balance sheet');
		await expect(page.getByRole('link', { name: ownedAccount.name, exact: true })).toBeVisible();
		await expect(page.getByRole('link', { name: account.name, exact: true })).toBeVisible();
		await expect(page.getByRole('link', { name: asset.name, exact: true })).toBeVisible();
	});
}

test('live updates recover when reconnecting after a session renewal fails', async ({ page }) => {
	const maribel = await seedUser('maribel');
	const account = await seedAccount({
		name: 'Rainy day savings',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: maribel.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: maribel.id,
		asOf: new Date().toISOString(),
		value: 1500
	});
	const maribelPB = await getUserPB(maribel.email);

	await captureRenewalTimer(page);
	await trackRealtime(page, 'accountBalances/*');
	await page.goto('/');
	await Promise.all([
		page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/realtime' &&
				(response.request().postData() ?? '').includes('accountBalances/*')
		),
		signIn(page, maribel.email)
	]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$1,500');

	expect(await connectionStates(page)).toEqual([1]);

	// The server repeats a token renewed within the same second, so answer with one that differs
	const admin = await getAdminPB();
	const { authStore } = await admin.collection('users').impersonate(maribel.id, 3600);
	await page.route('**/api/collections/*/auth-refresh', (route) =>
		route.fulfill({ json: { token: authStore.token, record: authStore.record } })
	);

	// A new token replaces the live connection. Refuse the replacement.
	let isRealtimeDown = true;
	await page.route('**/api/realtime', (route) =>
		isRealtimeDown ? route.abort('failed') : route.continue()
	);
	await Promise.all([
		page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/realtime')),
		renewSession(page)
	]);

	expect((await connectionStates(page))[0]).toBe(2);

	// This change lands before live updates are back
	await maribelPB.collection('accountBalances').update(balance.id, { value: 2750 });
	await expect(netWorth).toContainText('$1,500');

	isRealtimeDown = false;
	await expect(netWorth).toContainText('$2,750');
});

test('changes made before live updates first connect are not missed', async ({ page }) => {
	const isidora = await seedUser('isidora');
	const account = await seedAccount({
		name: 'Holiday savings',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: isidora.id
	});
	await seedAccountBalance({
		account: account.id,
		owner: isidora.id,
		asOf: new Date().toISOString(),
		value: 800
	});

	let isRealtimeDown = true;
	await page.route('**/api/realtime', (route) =>
		isRealtimeDown ? route.abort('failed') : route.continue()
	);
	await page.goto('/');
	await signIn(page, isidora.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$800');

	await seedAccountBalance({
		account: account.id,
		owner: isidora.id,
		asOf: new Date().toISOString(),
		value: 950
	});
	await expect(netWorth).toContainText('$800');

	isRealtimeDown = false;
	await expect(netWorth).toContainText('$950');
});

test('live updates work for the next login after logging out while they were down', async ({
	page
}) => {
	const philippa = await seedUser('philippa');
	const account = await seedAccount({
		name: 'Emergency fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: philippa.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: philippa.id,
		asOf: new Date().toISOString(),
		value: 600
	});
	const philippaPB = await getUserPB(philippa.email);

	await page.route('**/api/realtime', (route) => route.abort('failed'));
	await page.goto('/');
	await signIn(page, philippa.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$600');
	await logOut(page);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();

	await page.unroute('**/api/realtime');
	await Promise.all([
		page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/realtime' &&
				(response.request().postData() ?? '').includes('accountBalances/*')
		),
		signIn(page, philippa.email)
	]);
	await expect(netWorth).toContainText('$600');
	await philippaPB.collection('accountBalances').update(balance.id, { value: 725 });
	await expect(netWorth).toContainText('$725');
});

test('a session revoked elsewhere returns to login once live updates drop', async ({ page }) => {
	const teodora = await seedUser('teodora');
	await trackRealtime(page, 'accountBalances/*');

	await page.goto('/');
	await Promise.all([
		page.waitForResponse(
			(response) =>
				new URL(response.url()).pathname === '/api/realtime' &&
				(response.request().postData() ?? '').includes('accountBalances/*')
		),
		signIn(page, teodora.email)
	]);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();

	// Changing the password anywhere invalidates every token issued before it
	const admin = await getAdminPB();
	await admin
		.collection('users')
		.update(teodora.id, { password: 'a-new-password', passwordConfirm: 'a-new-password' });
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();

	await dropRealtime(page);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await expect(page.getByText('Your session has expired')).toBeVisible();
});

test('changes made while live updates are still connecting are not missed', async ({ page }) => {
	const honorine = await seedUser('honorine');
	const account = await seedAccount({
		name: 'Travel savings',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: honorine.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: honorine.id,
		asOf: new Date().toISOString(),
		value: 800
	});
	const honorinePB = await getUserPB(honorine.email);

	// The connection opens, but the server only starts sending events once it gets this request
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/api/realtime', async (route) => {
		if (route.request().method() === 'POST') await gate;
		await route.continue();
	});
	await page.goto('/');
	await signIn(page, honorine.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$800');

	await honorinePB.collection('accountBalances').update(balance.id, { value: 950 });
	await expect(netWorth).toContainText('$800');

	release();
	await expect(netWorth).toContainText('$950');
});

test('live updates keep working after changing language', async ({ page }) => {
	const solange = await seedUser('solange');
	const account = await seedAccount({
		name: 'Household',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: solange.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: solange.id,
		asOf: new Date().toISOString(),
		value: 120
	});
	const solangePB = await getUserPB(solange.email);

	await page.goto('/');
	await signIn(page, solange.email);
	await goToPageViaSidebar(page, 'Settings');
	await page.getByLabel('Language').click();
	await page.getByRole('option', { name: 'Español', exact: true }).click();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Configuración actualizada')).toBeVisible();
	await page.getByLabel('Idioma').click();
	await page.getByRole('option', { name: 'English', exact: true }).click();
	await page.getByRole('button', { name: 'Guardar' }).click();
	await expect(page.getByText('Interface', { exact: true })).toBeVisible();

	await followSidebarLink(page, 'The big picture');
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$120');
	await solangePB.collection('accountBalances').update(balance.id, { value: 175 });
	await expect(netWorth).toContainText('$175');
});

test('live updates start after the connection drops while it is being set up', async ({ page }) => {
	const ferelith = await seedUser('ferelith');
	const account = await seedAccount({
		name: 'Bicycle fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: ferelith.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: ferelith.id,
		asOf: new Date().toISOString(),
		value: 410
	});
	const ferelithPB = await getUserPB(ferelith.email);

	// The connection opens, but its first subscription is never answered
	await trackRealtime(page, 'accountBalances/*');
	let isFirstSubscription = true;
	await page.route('**/api/realtime', async (route) => {
		if (route.request().method() !== 'POST' || !isFirstSubscription) return route.continue();
		isFirstSubscription = false;
	});
	await page.goto('/');
	await Promise.all([
		page.waitForRequest(
			(request) => request.url().endsWith('/api/realtime') && request.method() === 'POST'
		),
		signIn(page, ferelith.email)
	]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$410');

	const caughtUp = waitForCatchUp(page, ferelith.id, 'latestAccountBalances');
	await dropRealtime(page);
	await ferelithPB.collection('accountBalances').update(balance.id, { value: 520 });
	await caughtUp;
	await expect(netWorth).toContainText('$520');

	await ferelithPB.collection('accountBalances').update(balance.id, { value: 630 });
	await expect(netWorth).toContainText('$630');
	await expect
		.poll(() => realtimeRecords(page))
		.toContainEqual(expect.objectContaining({ value: 630 }));
});

// A 404 means the server no longer knows the connection. After a 503 the connection still works.
for (const status of [404, 503]) {
	test(`live updates start after being refused with a ${status}`, async ({ page }) => {
		const alaric = await seedUser('alaric');
		const account = await seedAccount({
			name: 'Lakeside brokerage',
			balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
			balanceType: 'Brokerage',
			owner: alaric.id
		});
		const security = await seedSecurity({
			name: 'Lakeside index',
			symbol: 'LKS',
			owner: alaric.id
		});
		const trade = await seedTrade({
			account: account.id,
			owner: alaric.id,
			security: security.id,
			date: new Date().toISOString(),
			type: SecurityTransactionsTypeOptions.buy,
			description: 'Opening purchase',
			quantity: 1,
			price: 100,
			amount: 100,
			fees: 0
		});
		const alaricPB = await getUserPB(alaric.email);

		await trackRealtime(page, 'securityTransactions/*');
		const pageErrors: Error[] = [];
		page.on('pageerror', (error) => pageErrors.push(error));
		let refusalsLeft = 2;
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		await page.route('**/api/realtime', async (route) => {
			if (route.request().method() !== 'POST') return route.continue();
			if (refusalsLeft === 0) {
				await gate;
				return route.continue();
			}
			refusalsLeft--;
			await route.fulfill({ status, json: { status, message: 'Unavailable', data: {} } });
		});
		await page.goto('/');
		await signIn(page, alaric.email);
		await followSidebarLink(page, 'Trades');
		await expect(page.getByRole('link', { name: 'Opening purchase' })).toBeVisible();

		// The server is sending nothing yet, so only the catch-up can bring this in
		await alaricPB
			.collection('securityTransactions')
			.update(trade.id, { description: 'Corrected purchase' });
		await Promise.all([waitForCatchUp(page, alaric.id, 'securityTransactions'), release()]);
		await expect(page.getByRole('link', { name: 'Corrected purchase' })).toBeVisible();
		expect(await realtimeRecords(page)).toEqual([]);

		await alaricPB
			.collection('securityTransactions')
			.update(trade.id, { description: 'Final purchase' });
		await expect(page.getByRole('link', { name: 'Final purchase' })).toBeVisible();
		expect(await realtimeRecords(page)).toEqual([
			expect.objectContaining({ description: 'Final purchase' })
		]);
		expect(await connectionStates(page)).toEqual([2, 2, 1]);
		expect(pageErrors).toEqual([]);
	});
}

for (const reason of ['15 seconds', 'a new token']) {
	test(`an unanswered connection is dropped after ${reason}`, async ({ page }) => {
		const evander = await seedUser('evander');
		await trackRealtime(page, 'accountBalances/*');
		let isFirstSubscription = true;
		await page.route('**/api/realtime', async (route) => {
			if (route.request().method() !== 'POST' || !isFirstSubscription) return route.continue();
			isFirstSubscription = false;
		});
		await page.clock.install();
		await page.goto('/');
		await Promise.all([
			page.waitForRequest(
				(request) => request.url().endsWith('/api/realtime') && request.method() === 'POST'
			),
			signIn(page, evander.email)
		]);

		const dropped = Promise.all([
			waitForAbortedSubscription(page),
			waitForCatchUp(page, evander.id, 'latestAccountBalances')
		]);
		if (reason === '15 seconds') {
			await page.clock.fastForward(10_000);
			expect(await connectionStates(page)).toEqual([1]);
			await page.clock.fastForward(5_000);
			await dropped;
		} else {
			// Reaches the page as a renewal in another tab would
			const admin = await getAdminPB();
			const { authStore } = await admin.collection('users').impersonate(evander.id, 3600);
			await page.evaluate(
				(newValue) => {
					localStorage.setItem('pocketbase_auth', newValue);
					window.dispatchEvent(new StorageEvent('storage', { key: 'pocketbase_auth', newValue }));
				},
				JSON.stringify({ token: authStore.token, record: authStore.record })
			);
			await dropped;
			await expect(page.getByText('Lost connection to live updates')).not.toBeVisible();
		}

		// The aborted request must not replace the new connection, which would happen after two seconds
		await page.clock.fastForward(2000);
		expect(await connectionStates(page)).toEqual([2, 1]);
	});
}

test('moving between pages quickly keeps the same live updates', async ({ page }) => {
	const odalys = await seedUser('odalys');
	const account = await seedAccount({
		name: 'Bakery checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: odalys.id
	});
	await trackRealtime(page, 'transactions/*');
	await page.goto('/');
	await Promise.all([
		waitForCatchUp(page, odalys.id, 'latestAccountBalances'),
		signIn(page, odalys.email)
	]);

	let requests = 0;
	await page.route('**/api/realtime', async (route) => {
		requests++;
		await route.abort('failed');
	});
	for (let round = 0; round < 3; round++)
		for (const name of ['Balance sheet', 'Trades', 'Transactions', 'The big picture'])
			await followSidebarLink(page, name);
	const income = page.getByRole('region', { name: 'Income per month' });
	await expect(income.getByText('$0', { exact: true })).toBeVisible();

	await seedTransaction({
		account: account.id,
		owner: odalys.id,
		date: isoMidOfMonthMonthsAgo(1),
		description: 'Wedding cake',
		value: 600
	});
	await expect(income).toContainText('$100');
	expect(await realtimeRecords(page)).toHaveLength(1);
	expect(await connectionStates(page)).toEqual([1]);
	expect(requests).toBe(0);
});

test('a page that was left loads nothing until it is reopened', async ({ page }) => {
	const thessaly = await seedUser('thessaly');
	const account = await seedAccount({
		name: 'Orchard checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: thessaly.id
	});
	await trackRealtime(page, 'transactions/*');
	await page.clock.install();
	await page.goto('/');
	await Promise.all([
		waitForCatchUp(page, thessaly.id, 'transactions'),
		signIn(page, thessaly.email)
	]);
	await followSidebarLink(page, 'Balance sheet');
	await expect(page.getByRole('link', { name: account.name, exact: true })).toBeVisible();

	let loads = 0;
	page.on('request', (request) => {
		if (request.url().includes('/api/collections/transactions/')) loads++;
	});
	await seedTransaction({
		account: account.id,
		owner: thessaly.id,
		date: isoMidOfMonthMonthsAgo(1),
		description: 'Apple crates',
		value: 600
	});
	await expect.poll(() => realtimeRecords(page)).toHaveLength(1);
	// Past the debounce that a store still listening would load after
	await page.clock.fastForward(1000);

	await followSidebarLink(page, 'The big picture');
	await expect(page.getByRole('region', { name: 'Income per month' })).toContainText('$100');
	expect(loads).toBe(1);
});

test('live updates stop at logout and start for the next login while still connecting', async ({
	page
}) => {
	const ysolde = await seedUser('ysolde');
	const ysoldeAccount = await seedAccount({
		name: 'Pottery fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: ysolde.id
	});
	const ysoldeBalance = await seedAccountBalance({
		account: ysoldeAccount.id,
		owner: ysolde.id,
		asOf: new Date().toISOString(),
		value: 7100
	});
	const ysoldePB = await getUserPB(ysolde.email);
	const lucian = await seedUser('lucian');
	const lucianAccount = await seedAccount({
		name: 'Sailing fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: lucian.id
	});
	const lucianBalance = await seedAccountBalance({
		account: lucianAccount.id,
		owner: lucian.id,
		asOf: new Date().toISOString(),
		value: 240
	});
	const lucianPB = await getUserPB(lucian.email);

	// The server accepts Ysolde's subscription, but its answer never arrives
	await trackRealtime(page, 'accountBalances/*');
	let accept = () => {};
	const accepted = new Promise<void>((resolve) => {
		accept = resolve;
	});
	let isFirstSubscription = true;
	await page.route('**/api/realtime', async (route) => {
		if (route.request().method() !== 'POST' || !isFirstSubscription) return route.continue();
		isFirstSubscription = false;
		await route.fetch();
		accept();
	});
	await page.goto('/');
	await signIn(page, ysolde.email);
	await accepted;
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$7,100');
	await ysoldePB.collection('accountBalances').update(ysoldeBalance.id, { value: 7200 });
	await expect(netWorth).toContainText('$7,200');

	// Logging out alone closes her connection and gives up on the answer
	expect(await connectionStates(page)).toEqual([1]);
	await Promise.all([waitForAbortedSubscription(page), logOut(page)]);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	expect(await connectionStates(page)).toEqual([2]);
	await ysoldePB.collection('accountBalances').update(ysoldeBalance.id, { value: 7300 });

	await Promise.all([
		waitForCatchUp(page, lucian.id, 'latestAccountBalances'),
		signIn(page, lucian.email)
	]);
	await expect(netWorth).toContainText('$240');

	// The server sends events in order, so any of hers would have arrived before his
	await ysoldePB.collection('accountBalances').update(ysoldeBalance.id, { value: 7400 });
	await lucianPB.collection('accountBalances').update(lucianBalance.id, { value: 460 });
	await expect(netWorth).toContainText('$460');
	await expect
		.poll(async () => (await realtimeRecords(page)).map(({ value }) => value))
		.toEqual([7200, 460]);
	expect(await connectionStates(page)).toEqual([2, 1]);
});
