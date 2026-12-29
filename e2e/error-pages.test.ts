import { expect, test } from '@playwright/test';

import { signIn } from './playwright.helpers';
import { seedUser } from './pocketbase.helpers';

test('displays error 404 page when visiting non-existent route', async ({ page }) => {
	const user = await seedUser('dimitri');

	await page.goto('/');
	await expect(page).toHaveURL('/auth');

	// Intentionally visiting a broken URL the UI never links to, to verify the
	// unauthenticated auth-guard redirect wins over the 404 page
	await page.goto('/this-route-does-not-exist');
	await expect(page).toHaveURL('/auth');

	await signIn(page, user.email);
	await expect(page).toHaveURL('/big-picture');

	// Explicit purpose of this test is direct-URL 404 behavior for a route the UI never links to
	await page.goto('/this-route-does-not-exist');
	await expect(page).toHaveURL('/this-route-does-not-exist');
	await expect(page.getByText('404', { exact: true })).toBeVisible();
	await expect(page.getByText("There's nothing at this address")).toBeVisible();
	await expect(page.getByRole('link', { name: 'go back' })).toBeVisible();
});

test('displays error 500 page when server error occurs', async ({ page }) => {
	const user = await seedUser('raj');

	await page.goto('/');
	await expect(page).toHaveURL('/auth');

	await signIn(page, user.email);
	await expect(page).toHaveURL('/big-picture');
	await expect(page.getByText('500', { exact: true })).not.toBeVisible();

	// Explicit purpose of this test is direct-URL 500 behavior; the dev-only error route
	// has no UI link
	await page.goto('/dev/error-500');
	await expect(page).toHaveURL('/dev/error-500');
	await expect(page.getByText('500', { exact: true })).toBeVisible();
	await expect(page.getByText('Test server error for playwright')).toBeVisible();
});

for (const { locale, title, description, reload, logIn } of [
	{
		locale: 'en-US',
		title: 'Unable to open Canutin',
		description: 'Something went wrong while loading the app',
		reload: 'Reload page',
		logIn: 'Log in'
	},
	{
		locale: 'es-MX',
		title: 'No se pudo abrir Canutin',
		description: 'Algo salió mal al cargar la aplicación',
		reload: 'Recargar la página',
		logIn: 'Iniciar sesión'
	}
]) {
	test(`configuration failure is explained in ${locale} and reload recovers`, async ({
		browser
	}, testInfo) => {
		const context = await browser.newContext({ ...testInfo.project.use, locale });
		const page = await context.newPage();

		// The server answers with an error, then with something that is not a configuration, then not
		// at all: each one must reach the same screen
		for (const failure of [
			{ status: 500, json: { message: 'Internal error' } },
			{ status: 200, json: {} },
			null
		]) {
			await page.route('**/api/canutin/config', (route) =>
				failure ? route.fulfill(failure) : route.abort()
			);
			await page.goto('/');
			await expect(page.getByRole('heading', { name: title })).toBeVisible();
			await expect(page.getByText(description)).toBeVisible();
			await expect(page.getByRole('button', { name: logIn })).not.toBeVisible();
			await page.unroute('**/api/canutin/config');
		}
		await page.screenshot({ path: testInfo.outputPath('configuration-error.png') });

		await page.getByRole('button', { name: reload }).click();
		await expect(page).toHaveURL('/auth');
		await expect(page.getByRole('button', { name: logIn })).toBeVisible();

		await context.close();
	});
}
