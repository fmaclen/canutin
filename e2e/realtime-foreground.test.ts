import { expect, test } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import {
	captureRenewalTimer,
	goToPageViaSidebar,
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
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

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
		const balanceSheetLink = page.getByRole('link', { name: 'Balance sheet', exact: true });
		if (!(await balanceSheetLink.isVisible())) {
			await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
			await expect(balanceSheetLink).toBeVisible();
		}
		await balanceSheetLink.click();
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
	// Track the SDK's EventSource so the test can report a dropped connection on it
	await page.addInitScript(() => {
		const NativeEventSource = window.EventSource;
		const sources: EventSource[] = [];
		Object.assign(window, { __realtimeSources: sources });
		window.EventSource = class extends NativeEventSource {
			constructor(url: string | URL, init?: EventSourceInit) {
				super(url, init);
				sources.push(this);
			}
		};
	});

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

	await page.evaluate(() => {
		const sources = (window as unknown as { __realtimeSources: EventSource[] }).__realtimeSources;
		for (const source of sources) source.dispatchEvent(new Event('error'));
	});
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

test('an earlier answer from the server cannot hide a change made while connecting', async ({
	page
}) => {
	const clothilde = await seedUser('clothilde');
	const asset = await seedAsset({
		name: 'Grand piano',
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		balanceType: 'Other asset',
		owner: clothilde.id
	});
	const balance = await seedAssetBalance({
		asset: asset.id,
		owner: clothilde.id,
		asOf: new Date().toISOString(),
		marketValue: 5000
	});
	const clothildePB = await getUserPB(clothilde.email);

	// Failing one store's first load makes it ask whether the server is reachable
	let hasFailed = false;
	await page.route('**/api/collections/accounts/records**', async (route) => {
		if (hasFailed) return route.continue();
		hasFailed = true;
		await route.fulfill({ status: 500, json: {} });
	});
	// That question is answered before the change, but the answer only arrives after it
	let markAnswered = () => {};
	const answered = new Promise<void>((resolve) => (markAnswered = resolve));
	let releaseAnswer = () => {};
	const answerGate = new Promise<void>((resolve) => (releaseAnswer = resolve));
	let isFirstAnswer = true;
	await page.route('**/api/health', async (route) => {
		if (!isFirstAnswer) return route.continue();
		isFirstAnswer = false;
		const response = await route.fetch();
		markAnswered();
		await answerGate;
		await route.fulfill({ response });
	});
	let connect = () => {};
	const connectGate = new Promise<void>((resolve) => (connect = resolve));
	await page.route('**/api/realtime', async (route) => {
		if (route.request().method() === 'POST') await connectGate;
		await route.continue();
	});

	await page.goto('/');
	await signIn(page, clothilde.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$5,000');
	await answered;
	await clothildePB.collection('assetBalances').update(balance.id, { marketValue: 6500 });
	await expect(netWorth).toContainText('$5,000');

	// The early answer is still on its way here, so only a fresh one can reveal the change
	connect();
	await expect(netWorth).toContainText('$6,500');
	releaseAnswer();
	await expect(netWorth).toContainText('$6,500');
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

	// Other tests write to this server all the time, so have it report that nothing changed
	let balanceLoads = 0;
	await page.route('**/api/**', async (route) => {
		const { pathname } = new URL(route.request().url());
		if (pathname === '/api/realtime') return route.continue();
		if (pathname.includes('latestAccountBalances')) balanceLoads++;
		const response = await route.fetch();
		await route.fulfill({
			response,
			headers: { ...response.headers(), 'x-canutin-revision': 'unchanged' }
		});
	});
	const checked = () =>
		page.waitForResponse((response) => new URL(response.url()).pathname === '/api/health');

	await captureRenewalTimer(page);
	await page.goto('/');
	await Promise.all([checked(), signIn(page, ottoline.email)]);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$300');

	// An event still loads the change. Its load is the second one, so connecting added none.
	await ottolinePB.collection('accountBalances').update(balance.id, { value: 450 });
	await expect(netWorth).toContainText('$450');
	expect(balanceLoads).toBe(2);

	// Renewing the session replaces the live connection
	await Promise.all([checked(), renewSession(page)]);
	await ottolinePB.collection('accountBalances').update(balance.id, { value: 575 });
	await expect(netWorth).toContainText('$575');
	expect(balanceLoads).toBe(3);
});

test('changes made while a page is still subscribing are not missed', async ({ page }) => {
	const eugenie = await seedUser('eugenie');
	const account = await seedAccount({
		name: 'Groceries card',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: eugenie.id
	});
	await seedTransaction({
		account: account.id,
		owner: eugenie.id,
		date: new Date().toISOString(),
		description: 'Corner bakery',
		value: -12
	});

	// Settings watches no transactions, so opening the list from there is what subscribes to them
	await page.goto('/');
	await signIn(page, eugenie.email);
	await goToPageViaSidebar(page, 'Settings');
	await expect(page.getByText('Interface', { exact: true })).toBeVisible();
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/api/realtime', async (route) => {
		if ((route.request().postData() ?? '').includes('transactions/*')) await gate;
		await route.continue();
	});
	const transactionsLink = page.getByRole('link', { name: 'Transactions', exact: true });
	if (!(await transactionsLink.isVisible())) {
		await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
		await expect(transactionsLink).toBeVisible();
	}
	await transactionsLink.click();
	await expect(page.getByText('Corner bakery')).toBeVisible();

	await seedTransaction({
		account: account.id,
		owner: eugenie.id,
		date: new Date().toISOString(),
		description: 'Hardware store',
		value: -34
	});
	await expect(page.getByText('Hardware store')).not.toBeVisible();

	release();
	await expect(page.getByText('Hardware store')).toBeVisible();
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

	// Follow the link itself: loading the page afresh would hide a broken connection
	const bigPicture = page.getByRole('link', { name: 'The big picture' });
	if (!(await bigPicture.isVisible())) {
		await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
		await expect(bigPicture).toBeVisible();
	}
	await bigPicture.click();
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$120');
	await solangePB.collection('accountBalances').update(balance.id, { value: 175 });
	await expect(netWorth).toContainText('$175');
});
