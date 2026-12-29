import { expect, test, type Page } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import {
	captureRenewalTimer,
	dropRealtime,
	goToPageViaSidebar,
	logOut,
	renewSession,
	signIn,
	trackRealtimeSources,
	waitForSubscription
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
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

// Follows the link itself: loading the page afresh would hide a broken connection. Phones keep a rail
// of the same links on screen at all times.
async function followSidebarLink(page: Page, name: string) {
	const isPhone = (page.viewportSize()?.width ?? 0) < 768;
	const sidebar = isPhone ? page.getByRole('navigation', { name: 'Sections' }) : page;
	await sidebar.getByRole('link', { name, exact: true }).click();
}

// Lets a test hold back what the server says about subscriptions, and deliver it later in any order
async function allowHoldingConfirmations(page: Page) {
	await page.addInitScript(() => {
		const NativeEventSource = window.EventSource;
		const held: Array<() => void> = [];
		const wrappers = new WeakMap<EventListener, EventListener>();
		let isHolding = false;
		window.addEventListener('hold-confirmations-for-test', () => (isHolding = true));
		window.addEventListener('release-confirmations-for-test', () => {
			isHolding = false;
			for (const deliver of held.splice(0)) deliver();
		});
		window.addEventListener('reverse-confirmations-for-test', () => held.reverse());
		Object.assign(window, { __heldConfirmations: held });
		window.EventSource = class extends NativeEventSource {
			addEventListener(type: string, listener: EventListener) {
				if (type !== 'canutin/subscribed') return super.addEventListener(type, listener);
				const wrapper: EventListener = (event) => {
					if (isHolding) held.push(() => listener(event));
					else listener(event);
				};
				wrappers.set(listener, wrapper);
				super.addEventListener(type, wrapper);
			}
			removeEventListener(type: string, listener: EventListener) {
				super.removeEventListener(type, wrappers.get(listener) ?? listener);
			}
		} as typeof EventSource;
	});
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

		// Closing the native source emits no error, so the SDK never marks its stores stale.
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
	await page.goto('/');
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), signIn(page, maribel.email)]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$1,500');

	// Renewing the session replaces the live connection. Refuse the replacement.
	let isRealtimeDown = true;
	await page.route('**/api/realtime', (route) =>
		isRealtimeDown ? route.abort('failed') : route.continue()
	);
	await Promise.all([
		page.waitForEvent('requestfailed', (request) => request.url().endsWith('/api/realtime')),
		renewSession(page)
	]);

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
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), signIn(page, philippa.email)]);
	await expect(netWorth).toContainText('$600');
	await philippaPB.collection('accountBalances').update(balance.id, { value: 725 });
	await expect(netWorth).toContainText('$725');
});

test('a session revoked elsewhere returns to login once live updates drop', async ({ page }) => {
	const teodora = await seedUser('teodora');
	await trackRealtimeSources(page);

	await page.goto('/');
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), signIn(page, teodora.email)]);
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
	const baptiste = await seedUser('baptiste');
	const sharedAccount = await seedAccount({
		name: 'Shared rent',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: baptiste.id
	});
	await seedAccountBalance({
		account: sharedAccount.id,
		owner: baptiste.id,
		asOf: new Date().toISOString(),
		value: 3000
	});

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
	await seedAccountShare({
		account: sharedAccount.id,
		recipient: honorine.id,
		recipientEmail: honorine.email,
		grantedBy: baptiste.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	await expect(netWorth).toContainText('$800');

	release();
	await expect(netWorth).toContainText('$3,950');
});

test('connecting and reconnecting load nothing again when nothing changed', async ({ page }) => {
	const ottoline = await seedUser('ottoline');
	const account = await seedAccount({
		name: 'Garden fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: ottoline.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: ottoline.id,
		asOf: new Date().toISOString(),
		value: 300
	});
	const ottolinePB = await getUserPB(ottoline.email);
	let balanceLoads = 0;
	page.on('request', (request) => {
		if (request.url().includes('latestAccountBalances')) balanceLoads++;
	});
	// HACK: loading again after connecting is the bug, and nothing on the page tells that it happened,
	// so leave it time to.
	const settle = () => page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 600)));

	await trackRealtimeSources(page);
	await page.goto('/');
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), signIn(page, ottoline.email)]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$300');
	await settle();
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), dropRealtime(page)]);
	await settle();

	// An event still loads the change. Its load is the second one, so neither connection added any.
	await ottolinePB.collection('accountBalances').update(balance.id, { value: 450 });
	await expect(netWorth).toContainText('$450');
	expect(balanceLoads).toBe(2);
});

test('a load that hangs when the connection drops is started over', async ({ page }) => {
	const florimond = await seedUser('florimond');
	const account = await seedAccount({
		name: 'Boat fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: florimond.id
	});
	await seedAccountBalance({
		account: account.id,
		owner: florimond.id,
		asOf: new Date().toISOString(),
		value: 640
	});

	await trackRealtimeSources(page);
	let isFirstLoad = true;
	await page.route('**/api/collections/latestAccountBalances/**', async (route) => {
		if (!isFirstLoad) return route.continue();
		isFirstLoad = false;
	});
	await page.goto('/');
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		signIn(page, florimond.email)
	]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).not.toContainText('$640');

	await dropRealtime(page);
	await expect(netWorth).toContainText('$640');
});

test('live updates start even when the connection drops while it is being set up', async ({
	page
}) => {
	const perpetua = await seedUser('perpetua');
	const account = await seedAccount({
		name: 'Bicycle fund',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: perpetua.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: perpetua.id,
		asOf: new Date().toISOString(),
		value: 410
	});
	const perpetuaPB = await getUserPB(perpetua.email);

	// The connection is open, but its first subscription is never answered
	await trackRealtimeSources(page);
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
		signIn(page, perpetua.email)
	]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$410');

	await Promise.all([waitForSubscription(page, 'accountBalances/*'), dropRealtime(page)]);
	await perpetuaPB.collection('accountBalances').update(balance.id, { value: 520 });
	await expect(netWorth).toContainText('$520');
});

for (const slowPart of ['subscription', 'confirmation']) {
	test(`a connection whose ${slowPart} is slow is given time to finish`, async ({ page }) => {
		const theodora = await seedUser('theodora');
		const account = await seedAccount({
			name: 'Piano lessons',
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Savings',
			owner: theodora.id
		});
		const balance = await seedAccountBalance({
			account: account.id,
			owner: theodora.id,
			asOf: new Date().toISOString(),
			value: 130
		});
		const theodoraPB = await getUserPB(theodora.email);
		let connections = 0;
		page.on('request', (request) => {
			if (request.url().endsWith('/api/realtime') && request.method() === 'GET') connections++;
		});

		await allowHoldingConfirmations(page);
		await trackRealtimeSources(page);
		await page.goto('/');
		await Promise.all([
			waitForSubscription(page, 'accountBalances/*'),
			signIn(page, theodora.email)
		]);
		const netWorth = page.getByRole('region', { name: 'Net worth' });
		await expect(netWorth).toContainText('$130');
		expect(connections).toBe(1);

		let release = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		if (slowPart === 'subscription') {
			await page.route('**/api/realtime', async (route) => {
				if (route.request().method() === 'POST') await gate;
				await route.continue();
			});
		} else {
			await page.evaluate(() => window.dispatchEvent(new Event('hold-confirmations-for-test')));
		}
		await Promise.all([
			page.waitForRequest(
				(request) => request.url().endsWith('/api/realtime') && request.method() === 'POST'
			),
			dropRealtime(page)
		]);
		await theodoraPB.collection('accountBalances').update(balance.id, { value: 260 });
		// HACK: replacing a connection that is only slow is the bug. The page waits two seconds before it
		// decides to, twice over here so that a repeated replacement shows as well.
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 4500)));
		expect(connections).toBe(2);

		release();
		await page.evaluate(() => window.dispatchEvent(new Event('release-confirmations-for-test')));
		await expect(netWorth).toContainText('$260');
		expect(connections).toBe(2);
	});
}

test('clearing site data returns to login when only the connection is renewed', async ({
	page
}) => {
	const evariste = await seedUser('evariste');
	const account = await seedAccount({
		name: 'Nest egg',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: evariste.id
	});
	await seedAccountBalance({
		account: account.id,
		owner: evariste.id,
		asOf: new Date().toISOString(),
		value: 7100
	});

	await trackRealtimeSources(page);
	await page.goto('/');
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), signIn(page, evariste.email)]);
	await expect(page.getByRole('region', { name: 'Net worth' })).toContainText('$7,100');

	await page.evaluate(() => localStorage.clear());
	await dropRealtime(page);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await expect(page.getByText('$7,100')).not.toBeVisible();
});

test('live updates belong to the next login even while the previous one was still connecting', async ({
	page
}) => {
	const sidonie = await seedUser('sidonie');
	const anselme = await seedUser('anselme');
	const account = await seedAccount({
		name: 'New roof',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: anselme.id
	});
	const balance = await seedAccountBalance({
		account: account.id,
		owner: anselme.id,
		asOf: new Date().toISOString(),
		value: 220
	});
	const anselmePB = await getUserPB(anselme.email);

	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	let isFirstSubscription = true;
	await page.route('**/api/realtime', async (route) => {
		if (route.request().method() === 'POST' && isFirstSubscription) {
			isFirstSubscription = false;
			await gate;
		}
		await route.continue();
	});
	await page.goto('/');
	await signIn(page, sidonie.email);
	await logOut(page);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await signIn(page, anselme.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$220');

	// The server now finishes setting up the connection for the user who left.
	// HACK: a load started by that would also show the change, and nothing on the page tells that one is
	// over, so leave it time to. Only live updates can show the change after that.
	await Promise.all([waitForSubscription(page, 'accountBalances/*'), release()]);
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 600)));
	await anselmePB.collection('accountBalances').update(balance.id, { value: 330 });
	await expect(netWorth).toContainText('$330');
});

for (const problem of ['is slow', 'was asked for by the previous page', 'fails']) {
	test(`changes are not missed when the subscription of a page ${problem}`, async ({ page }) => {
		const eugenie = await seedUser('eugenie');
		const account = await seedAccount({
			name: 'Groceries card',
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking',
			owner: eugenie.id
		});
		const purchase = { account: account.id, owner: eugenie.id, date: new Date().toISOString() };
		await seedTransaction({ ...purchase, description: 'Corner bakery', value: -12 });

		// Settings watches no transactions, so the page opened from there is what subscribes to them
		await page.goto('/');
		await signIn(page, eugenie.email);
		await Promise.all([
			waitForSubscription(page, 'accountBalances/*'),
			goToPageViaSidebar(page, 'Settings')
		]);
		let release = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		let isFirstSubscription = true;
		await page.route('**/api/realtime', async (route) => {
			if (!(route.request().postData() ?? '').includes('transactions/*')) return route.continue();
			await gate;
			if (problem !== 'fails' || !isFirstSubscription) return route.continue();
			isFirstSubscription = false;
			await route.abort('failed');
		});
		if (problem === 'was asked for by the previous page') {
			await followSidebarLink(page, 'The big picture');
			await expect(page.getByRole('region', { name: 'Income per month' })).toBeVisible();
		}
		await followSidebarLink(page, 'Transactions');
		await expect(page.getByText('Corner bakery')).toBeVisible();
		// HACK: checking for changes before the server confirmed the subscription is the bug, and nothing
		// on the page tells that it happened, so leave it time to.
		await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 400)));

		await seedTransaction({ ...purchase, description: 'Hardware store', value: -34 });
		await expect(page.getByText('Hardware store')).not.toBeVisible();

		release();
		await expect(page.getByText('Hardware store')).toBeVisible();
	});
}

test('a late confirmation from an earlier visit does not count for the next one', async ({
	page
}) => {
	const barnaby = await seedUser('barnaby');
	const account = await seedAccount({
		name: 'Everyday card',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: barnaby.id
	});
	const purchase = { account: account.id, owner: barnaby.id, date: new Date().toISOString() };
	await seedTransaction({ ...purchase, description: 'Flower stall', value: -9 });

	await allowHoldingConfirmations(page);
	await page.goto('/');
	await signIn(page, barnaby.email);
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		goToPageViaSidebar(page, 'Settings')
	]);
	await page.evaluate(() => window.dispatchEvent(new Event('hold-confirmations-for-test')));
	await Promise.all([
		waitForSubscription(page, 'transactions/*'),
		followSidebarLink(page, 'Transactions')
	]);
	await expect(page.getByText('Flower stall')).toBeVisible();
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		followSidebarLink(page, 'Settings')
	]);

	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/realtime', async (route) => {
		if ((route.request().postData() ?? '').includes('transactions/*')) await gate;
		await route.continue();
	});
	await followSidebarLink(page, 'Transactions');
	await expect(page.getByText('Flower stall')).toBeVisible();
	await page.evaluate(() => window.dispatchEvent(new Event('release-confirmations-for-test')));
	await seedTransaction({ ...purchase, description: 'Key cutting', value: -14 });
	// HACK: taking the late confirmation for this visit's is the bug, and nothing on the page tells that
	// it happened, so leave it time to.
	await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 600)));

	release();
	await expect(page.getByText('Key cutting')).toBeVisible();
});

test('confirmations that arrive out of order do not hide a change', async ({ page }) => {
	const cordelia = await seedUser('cordelia');
	const account = await seedAccount({
		name: 'Holiday card',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: cordelia.id
	});
	const purchase = { account: account.id, owner: cordelia.id, date: new Date().toISOString() };
	await seedTransaction({ ...purchase, description: 'Ferry ticket', value: -28 });

	await allowHoldingConfirmations(page);
	await page.goto('/');
	await signIn(page, cordelia.email);
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		goToPageViaSidebar(page, 'Settings')
	]);
	await Promise.all([
		waitForSubscription(page, 'transactions/*'),
		followSidebarLink(page, 'Transactions')
	]);
	await expect(page.getByText('Ferry ticket')).toBeVisible();

	// Leaving stops the events and coming back asks for them again. Hold what the server says to both.
	await page.evaluate(() => window.dispatchEvent(new Event('hold-confirmations-for-test')));
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		followSidebarLink(page, 'Settings')
	]);
	let release = () => {};
	const gate = new Promise<void>((resolve) => (release = resolve));
	await page.route('**/api/realtime', async (route) => {
		if ((route.request().postData() ?? '').includes('transactions/*')) await gate;
		await route.continue();
	});
	await followSidebarLink(page, 'Transactions');
	await expect(page.getByText('Ferry ticket')).toBeVisible();
	await seedTransaction({ ...purchase, description: 'Beach towel', value: -17 });
	release();
	await expect
		.poll(() =>
			page.evaluate(
				() => (window as unknown as { __heldConfirmations: unknown[] }).__heldConfirmations.length
			)
		)
		.toBe(2);
	await expect(page.getByText('Beach towel')).not.toBeVisible();

	await page.evaluate(() => {
		window.dispatchEvent(new Event('reverse-confirmations-for-test'));
		window.dispatchEvent(new Event('release-confirmations-for-test'));
	});
	await expect(page.getByText('Beach towel')).toBeVisible();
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
