import { expect, test } from '@playwright/test';

import { goToPageViaSidebar, signIn } from './playwright.helpers';
import { deleteUser, seedUser } from './pocketbase.helpers';

test('shows connection error toast when PocketBase is unreachable', async ({ page }) => {
	const user = await seedUser('charlie');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();
	await expect(page.getByText("Can't connect to the database server")).not.toBeVisible();

	await page.route('**/api/collections/**', (route) => {
		route.abort('failed');
	});

	await page.reload();
	await expect(
		page.locator('[data-sonner-toast]', {
			hasText: "Can't connect to the database server"
		})
	).toBeVisible();
});

test('shows subscription error toast when realtime subscription fails', async ({ page }) => {
	const user = await seedUser('dave');

	await page.goto('/');

	await page.route('**/api/realtime', (route) => {
		route.abort('failed');
	});

	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();
	await expect(
		page.locator('[data-sonner-toast]', {
			hasText: 'Lost connection to live updates'
		})
	).toBeVisible();
});

test('shows auth error toast when session expires', async ({ page }) => {
	const user = await seedUser('eve');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();
	await expect(page.getByText('Your session has expired')).not.toBeVisible();
	await expect(page).not.toHaveURL('/auth');

	// Leave the app first, so the page being replaced cannot be the one that gets rejected
	await page.goto('about:blank');
	await page.route('**/api/collections/**', (route) => {
		route.fulfill({
			status: 401,
			contentType: 'application/json',
			body: JSON.stringify({
				code: 401,
				message: 'The request requires valid record authorization token to be set.',
				data: {}
			})
		});
	});

	await page.goto('/');
	await expect(page).toHaveURL('/auth');
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
	await expect(
		page.locator('[data-sonner-toast]', {
			hasText: 'Your session has expired'
		})
	).toBeVisible();
});

test('stays silent when a request is aborted mid-flight', async ({ page }) => {
	const user = await seedUser('hannah');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();

	await page.route('**/api/collections/transactions/**', (route) => {
		route.abort('aborted');
	});

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page).toHaveURL('/transactions');
	await expect(
		page.locator('[data-sonner-toast]', {
			hasText: "Can't connect to the database server"
		})
	).not.toBeVisible();
});

test('forces logout without reload when a request returns 401 mid-session', async ({ page }) => {
	const user = await seedUser('isabel');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();
	await expect(page).not.toHaveURL('/auth');

	await page.route('**/api/collections/**', (route) => {
		route.fulfill({
			status: 401,
			contentType: 'application/json',
			body: JSON.stringify({
				code: 401,
				message: 'The request requires valid record authorization token to be set.',
				data: {}
			})
		});
	});

	await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
	await expect(page).toHaveURL('/auth');
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
	await expect(
		page.locator('[data-sonner-toast]', {
			hasText: 'Your session has expired'
		})
	).toBeVisible();
});

test('stays signed in when a request is refused with a 403', async ({ page }) => {
	const user = await seedUser('ingrid');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();

	await page.route('**/api/collections/transactions/**', (route) =>
		route.fulfill({
			status: 403,
			contentType: 'application/json',
			body: JSON.stringify({ code: 403, message: 'Not allowed.', data: {} })
		})
	);

	await goToPageViaSidebar(page, 'Transactions');
	await expect(
		page.locator('[data-sonner-toast]', { hasText: "You don't have access to this data" })
	).toBeVisible();
	await expect(page).toHaveURL('/transactions');
	await expect(page.getByText('Your session has expired')).not.toBeVisible();
});

test('logs out user automatically when their account is deleted', async ({ page }) => {
	const user = await seedUser('george');

	await page.goto('/');
	await signIn(page, user.email);
	await expect(page.getByRole('region', { name: 'Net worth' })).toBeVisible();
	await expect(page).not.toHaveURL('/auth');
	await expect(page.getByRole('button', { name: 'Log in' })).not.toBeVisible();

	await deleteUser(user.id);
	await expect(page).toHaveURL('/auth');
	await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();
});
