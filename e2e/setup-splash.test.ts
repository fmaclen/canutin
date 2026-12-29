import { expect, test } from '@playwright/test';

test('shows splash screen when setup is needed', async ({ page }) => {
	await page.route('**/api/canutin/config', (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				setupReady: false,
				demoEnabled: false,
				plausibleDomain: '',
				plausibleScriptUrl: ''
			})
		})
	);
	// App entry point at the start of the session; setup isn't ready yet so there's no
	// sign-in to click through to
	await page.goto('/');
	await expect(page.getByText('Setup required')).toBeVisible();
	await expect(page.getByText('Check your server logs')).toBeVisible();
	await expect(page.getByRole('link', { name: new URL(page.url()).host })).toHaveAttribute(
		'href',
		'/_/'
	);
});

test('setup splash follows a Spanish browser on the first visit', async ({ browser }, testInfo) => {
	const context = await browser.newContext({ ...testInfo.project.use, locale: 'es-MX' });
	const page = await context.newPage();
	await page.route('**/api/canutin/config', (route) =>
		route.fulfill({
			json: { setupReady: false, demoEnabled: false, plausibleDomain: '', plausibleScriptUrl: '' }
		})
	);
	// App entry point at the start of the session; setup isn't ready yet so there's no
	// sign-in to click through to
	await page.goto('/');
	await expect(page.getByText('Configuración requerida')).toBeVisible();

	await context.close();
});
