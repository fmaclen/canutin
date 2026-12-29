import { expect, Page, test } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import { captureRenewalTimer, logOut, renewSession, signIn } from './playwright.helpers';
import {
	DEFAULT_PASSWORD,
	getAdminPB,
	getUserPB,
	seedAccount,
	seedAccountBalance,
	seedAccountShare,
	seedAsset,
	seedAssetBalance,
	seedAssetShare,
	seedUser
} from './pocketbase.helpers';

// Sign-ups ship closed by default (users.createRule = null), so anonymous registration is
// rejected at the collection rule rather than by the form.
test('sign-ups are closed by default', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('link', { name: 'Sign up' }).click();
	await expect(page.getByRole('button', { name: 'Sign up' })).toBeVisible();

	await page.getByLabel('Email').fill(`closed.${Date.now()}@example.com`);
	await page.getByLabel('Password', { exact: true }).fill(DEFAULT_PASSWORD);
	await page.getByLabel('Confirm password').fill(DEFAULT_PASSWORD);
	await page.getByRole('button', { name: 'Sign up' }).click();

	await expect(page.getByText('Sign-ups are closed on this server')).toBeVisible();
	await expect(page.getByText('Account created, you can now log in')).not.toBeVisible();
});

test('expired saved session returns to login before showing financial totals', async ({ page }) => {
	const user = await seedUser('celestine');
	const sharer = await seedUser('edmund');
	const account = await seedAccount({
		name: 'Personal brokerage',
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		balanceType: 'Brokerage',
		owner: user.id
	});
	const personalBalance = await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1025
	});
	const sharedAccount = await seedAccount({
		name: 'Shared checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: sharer.id
	});
	await seedAccountBalance({
		account: sharedAccount.id,
		owner: sharer.id,
		asOf: new Date().toISOString(),
		value: 4000
	});
	await seedAccountShare({
		account: sharedAccount.id,
		recipient: user.id,
		recipientEmail: user.email,
		grantedBy: sharer.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	const sharedAsset = await seedAsset({
		name: 'Shared artwork',
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		balanceType: 'Artwork',
		owner: sharer.id
	});
	await seedAssetBalance({
		asset: sharedAsset.id,
		owner: sharer.id,
		asOf: new Date().toISOString(),
		marketValue: 8000
	});
	await seedAssetShare({
		asset: sharedAsset.id,
		recipient: user.id,
		recipientEmail: user.email,
		grantedBy: sharer.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toContainText('$13,025');

	// A server-issued short-lived token preserves a valid signature and expires while the tab is
	// closed. Impersonation disables renewal, so this tests expiry, not normal token refreshing.
	const admin = await getAdminPB();
	const expiring = await admin.collection('users').impersonate(user.id, 1);
	await page.evaluate(
		(session) => localStorage.setItem('pocketbase_auth', JSON.stringify(session)),
		{ token: expiring.authStore.token, record: expiring.authStore.record }
	);
	const context = page.context();
	await page.close();
	await expect.poll(() => expiring.authStore.isValid).toBe(false);
	await expect(expiring.collection('users').authRefresh()).rejects.toMatchObject({ status: 401 });
	const reopened = await context.newPage();
	await reopened.goto('/');
	await expect(reopened.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await expect(reopened.getByRole('region', { name: 'Net worth' })).not.toBeVisible();

	for (const signal of ['visibilitychange', 'realtime']) {
		await signIn(reopened, user.email);
		await expect(reopened.getByRole('region', { name: 'Net worth' })).toContainText('$13,025');

		// A storage event updates the live SDK session as it would when another tab renews it.
		const expiringLiveSession = await admin.collection('users').impersonate(user.id, 1);
		await reopened.evaluate(
			(session) => {
				const newValue = JSON.stringify(session);
				localStorage.setItem('pocketbase_auth', newValue);
				window.dispatchEvent(new StorageEvent('storage', { key: 'pocketbase_auth', newValue }));
			},
			{ token: expiringLiveSession.authStore.token, record: expiringLiveSession.authStore.record }
		);
		await expect.poll(() => expiringLiveSession.authStore.isValid).toBe(false);

		if (signal === 'visibilitychange') {
			await reopened.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
		} else {
			// The existing realtime connection can still deliver an event after the saved token expires.
			await admin.collection('accountBalances').update(personalBalance.id, { value: 2025 });
		}
		await expect(reopened.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
		await expect(reopened.getByRole('region', { name: 'Net worth' })).not.toBeVisible();
	}
});

// Let the server renew the session, but keep its answer from the page until released
async function holdRenewal(page: Page) {
	let release = () => {};
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	await page.route('**/api/collections/*/auth-refresh', async (route) => {
		const response = await route.fetch();
		await gate;
		await route.fulfill({ response });
	});
	return () => release();
}

async function seedUserWithBalance(name: string, value: number) {
	const user = await seedUser(name);
	const account = await seedAccount({
		name: `${name} checking`,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: user.id
	});
	await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value
	});
	return user;
}

test('a session renews on its own and a late renewal cannot undo a logout', async ({ page }) => {
	const odette = await seedUserWithBalance('odette', 2500);
	await captureRenewalTimer(page);
	await page.goto('/');
	await signIn(page, odette.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$2,500');

	const [renewal] = await Promise.all([
		page.waitForResponse('**/api/collections/*/auth-refresh'),
		renewSession(page)
	]);
	expect(renewal.status()).toBe(200);
	await expect(netWorth).toContainText('$2,500');

	const releaseRenewal = await holdRenewal(page);
	await Promise.all([page.waitForRequest('**/api/collections/*/auth-refresh'), renewSession(page)]);
	await logOut(page);
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();

	await Promise.all([
		page.waitForEvent('requestfinished', (request) => request.url().endsWith('/auth-refresh')),
		releaseRenewal()
	]);
	await page.reload();
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await expect(netWorth).not.toBeVisible();
});

test('another user signing in from a second tab replaces everything the first tab shows', async ({
	page
}) => {
	const fabienne = await seedUserWithBalance('fabienne', 1500);
	const gustave = await seedUserWithBalance('gustave', 40);
	const gustavePB = await getUserPB(gustave.email);
	await captureRenewalTimer(page);
	await page.goto('/');
	await signIn(page, fabienne.email);
	const netWorth = page.getByRole('region', { name: 'Net worth' });
	await expect(netWorth).toContainText('$1,500');

	// The first tab is mid-renewal, and none of the next user's balances will load
	const releaseRenewal = await holdRenewal(page);
	await Promise.all([page.waitForRequest('**/api/collections/*/auth-refresh'), renewSession(page)]);
	await page.route('**/api/collections/latestAccountBalances/records**', (route) =>
		route.abort('failed')
	);
	const secondTab = await page.context().newPage();
	await secondTab.goto('/');
	await Promise.all([
		page.waitForEvent('requestfailed', (request) =>
			request.url().includes('/latestAccountBalances/')
		),
		secondTab.evaluate(
			(session) => localStorage.setItem('pocketbase_auth', JSON.stringify(session)),
			{ token: gustavePB.authStore.token, record: gustavePB.authStore.record }
		)
	]);
	await expect(netWorth).toBeVisible();
	await expect(netWorth).not.toContainText('$1,500');

	await Promise.all([
		page.waitForEvent('requestfinished', (request) => request.url().endsWith('/auth-refresh')),
		releaseRenewal()
	]);
	await page.unroute('**/api/collections/latestAccountBalances/records**');
	await expect(netWorth).toContainText('$40');

	// The saved session is still the second user's
	await page.reload();
	await expect(netWorth).toContainText('$40');
});
