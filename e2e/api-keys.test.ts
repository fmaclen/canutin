import { expect, test, type Page } from '@playwright/test';
import { addDays, format } from 'date-fns';

import { goToPageViaSidebar, signIn } from './playwright.helpers';
import { getUserPB, PB_URL, seedUser } from './pocketbase.helpers';

// A trace records everything on screen and on the network, including the keys these tests create.
// Comparisons involving a key assert a boolean for the same reason: a failure would print it.
test.use({ trace: 'off' });

// Reads the new key and blanks it on screen in one step, because a failing test saves what the page
// shows. The copy button still holds the real key.
async function takeSecret(page: Page) {
	const secret = await page
		.getByRole('alertdialog', { name: 'Copy your API key now' })
		.getByLabel('API key')
		.evaluate((field) => {
			if (!(field instanceof HTMLInputElement)) throw new Error('The key is not in a text field');
			const { value } = field;
			field.value = '';
			return value;
		});
	expect(/^canutin_\w{43}$/.test(secret)).toBe(true);
	return secret;
}

function listAccounts(key: string) {
	return fetch(`${PB_URL}/api/collections/accounts/records`, {
		headers: { Authorization: `Bearer ${key}` }
	});
}

async function switchSession(page: Page, email: string) {
	const userPB = await getUserPB(email);
	await page.evaluate(
		(session) => localStorage.setItem('pocketbase_auth', JSON.stringify(session)),
		{ token: userPB.authStore.token, record: userPB.authStore.record }
	);
}

test('an API key is shown once, works in a script and stops working when revoked', async ({
	page,
	isMobile
}) => {
	const ximena = await seedUser('ximena');
	await page.goto('/');
	await signIn(page, ximena.email);
	await goToPageViaSidebar(page, 'AI agents');
	const createButton = page.getByRole('button', { name: 'Create key' });
	const secretDialog = page.getByRole('alertdialog', { name: 'Copy your API key now' });
	const keyRow = page.getByRole('row', { name: 'Budget script' });
	await expect(page.getByText('No API keys yet')).toBeVisible();
	await expect(page.getByLabel('Access')).toContainText('Read only');
	await expect(page.getByText('Works until you revoke it')).toBeVisible();
	await expect(createButton).toBeDisabled();
	await expect(secretDialog).not.toBeVisible();

	await page.getByLabel('Name').fill('Budget script');
	await createButton.click();
	const secret = await takeSecret(page);
	await expect(secretDialog).toContainText("Canutin can't show it again");

	// Only the desktop project is granted clipboard access; WebKit has no clipboard permissions
	if (!isMobile) {
		await secretDialog.getByRole('button', { name: 'Copy', exact: true }).click();
		await expect(secretDialog.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
		const copied = await page.evaluate(() => navigator.clipboard.readText());
		expect(copied === secret).toBe(true);
	}

	// Escape would lose the key for good, so only the button closes the dialog
	await page.keyboard.press('Escape');
	await expect(secretDialog).toBeVisible();

	await secretDialog.getByRole('button', { name: "I've copied it" }).click();
	await expect(secretDialog).not.toBeVisible();
	await expect(keyRow).toContainText('Read only');
	await expect(keyRow).toContainText('Never');
	await expect(keyRow).toContainText('When revoked');
	await expect(page.getByLabel('Name')).toHaveValue('');

	// Nothing the browser keeps or shows still holds the key
	const isKept = await page.evaluate(
		(value) =>
			[
				JSON.stringify(localStorage),
				JSON.stringify(sessionStorage),
				location.href,
				document.documentElement.outerHTML,
				...Array.from(document.querySelectorAll('input'), (input) => input.value)
			].some((text) => text.includes(value)),
		secret
	);
	expect(isKept).toBe(false);

	expect((await listAccounts(secret)).status).toBe(200);
	await page.reload();
	await expect(keyRow).toBeVisible();
	await expect(keyRow).not.toContainText('Never');
	await expect(secretDialog).not.toBeVisible();

	const revokeDialog = page.getByRole('alertdialog', { name: 'Revoke Budget script?' });
	await keyRow.getByRole('button', { name: 'Revoke' }).click();
	await revokeDialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(revokeDialog).not.toBeVisible();
	await expect(keyRow).toBeVisible();
	expect((await listAccounts(secret)).status).toBe(200);

	await keyRow.getByRole('button', { name: 'Revoke' }).click();
	await revokeDialog.getByRole('button', { name: 'Revoke' }).click();
	await expect(page.getByText('API key revoked')).toBeVisible();
	await expect(keyRow).not.toBeVisible();
	await expect(page.getByText('No API keys yet')).toBeVisible();
	expect((await listAccounts(secret)).status).toBe(401);
});

test('an API key can be given write access and an expiry date', async ({ page }) => {
	const bruno = await seedUser('bruno');
	const expiresOn = format(addDays(new Date(), 30), 'yyyy-MM-dd');
	const name = 'Statement importer on the family computer in the home office upstairs';
	await page.goto('/');
	await signIn(page, bruno.email);
	await goToPageViaSidebar(page, 'AI agents');
	await expect(page.getByText('Can see the financial data you can see')).toBeVisible();

	await page.getByLabel('Name').fill(name);
	await page.getByLabel('Access').click();
	await page.getByRole('option', { name: 'Read and write' }).click();
	await expect(page.getByText('Can also add, edit and delete financial data')).toBeVisible();
	await expect(page.getByText('Can see the financial data you can see')).not.toBeVisible();

	// The day picked counts in full, in the time zone of whoever picked it
	await page.getByLabel('Expires').fill(expiresOn);
	await expect(
		page.getByText(`Stops working after ${expiresOn} 11:59 PM, your local time`)
	).toBeVisible();
	await expect(page.getByText('Works until you revoke it')).not.toBeVisible();

	await page.getByRole('button', { name: 'Create key' }).click();
	await takeSecret(page);
	await page.getByRole('button', { name: "I've copied it" }).click();
	const keyRow = page.getByRole('row', { name });
	await expect(keyRow).not.toContainText('When revoked');
	await expect(page.getByLabel('Access')).toContainText('Read only');
	await expect(page.getByLabel('Expires')).toHaveValue('');

	// A fresh load has scrolled nowhere, so everything about the key has to fit the screen as it is
	await page.reload();
	for (const text of [name, 'Read and write', 'Never', `${expiresOn} 11:59 PM`]) {
		await expect(keyRow.getByText(text, { exact: true }).filter({ visible: true })).toBeInViewport({
			ratio: 1
		});
	}
	await expect(keyRow.getByRole('button', { name: 'Revoke' })).toBeInViewport({ ratio: 1 });
});

test('a new API key is never shown to whoever uses the browser next', async ({ page }) => {
	const cordelia = await seedUser('cordelia');
	const hugo = await seedUser('hugo');
	await page.goto('/');
	await signIn(page, cordelia.email);
	await goToPageViaSidebar(page, 'AI agents');
	const secretDialog = page.getByRole('alertdialog', { name: 'Copy your API key now' });
	await page.getByLabel('Name').fill('Cordelia laptop');
	await page.getByRole('button', { name: 'Create key' }).click();
	await takeSecret(page);
	await secretDialog.getByRole('button', { name: "I've copied it" }).click();
	await expect(page.getByRole('row', { name: 'Cordelia laptop' })).toBeVisible();

	// The server creates another key for Cordelia, but its answer arrives after Hugo has signed in
	let release = () => {};
	const released = new Promise<void>((resolve) => (release = resolve));
	let isCreated = () => {};
	const created = new Promise<void>((resolve) => (isCreated = resolve));
	await page.route('**/api/canutin/keys', async (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		const response = await route.fetch();
		isCreated();
		await released;
		await route.fulfill({ response });
	});
	await page.getByLabel('Name').fill('Cordelia tablet');
	await page.getByRole('button', { name: 'Create key' }).click();
	await created;
	const secondTab = await page.context().newPage();
	await secondTab.goto('/');
	await switchSession(secondTab, hugo.email);
	await expect(page.getByText('No API keys yet')).toBeVisible();
	await expect(page.getByRole('row', { name: 'Cordelia laptop' })).not.toBeVisible();

	await Promise.all([
		page.waitForEvent(
			'requestfinished',
			(request) => request.method() === 'POST' && request.url().endsWith('/api/canutin/keys')
		),
		release()
	]);
	await page.unroute('**/api/canutin/keys');
	await expect(secretDialog).not.toBeVisible();
	await expect(page.getByText('No API keys yet')).toBeVisible();

	// Signing out elsewhere takes away a key that is still on screen
	await page.getByLabel('Name').fill('Hugo phone');
	await page.getByRole('button', { name: 'Create key' }).click();
	await takeSecret(page);
	await expect(secretDialog).toBeVisible();
	await secondTab.evaluate(() => localStorage.removeItem('pocketbase_auth'));
	await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
	await expect(secretDialog).not.toBeVisible();
});

test('API keys that fail to load are not mistaken for having none', async ({ page }) => {
	const anselm = await seedUser('anselm');
	await page.route('**/api/canutin/keys', (route) => route.fulfill({ status: 500, json: {} }));
	await page.goto('/');
	await signIn(page, anselm.email);
	await goToPageViaSidebar(page, 'AI agents');
	await expect(page.getByText("Couldn't load your API keys")).toBeVisible();
	await expect(page.getByText('No API keys yet')).not.toBeVisible();

	await page.unroute('**/api/canutin/keys');
	await page.reload();
	await expect(page.getByText('No API keys yet')).toBeVisible();
	await expect(page.getByText("Couldn't load your API keys")).not.toBeVisible();
});

test('the shared demo account explains why it has no API keys', async ({ page }) => {
	await page.goto('/');
	await page.getByRole('link', { name: 'Try the demo' }).click();
	await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();

	await goToPageViaSidebar(page, 'AI agents');
	await expect(page.getByText("so it can't have API keys")).toBeVisible();
	await expect(page.getByLabel('Skill')).toHaveValue(/\/api\/canutin\/skill$/);
	await expect(page.getByText('New API key')).not.toBeVisible();
	await expect(page.getByRole('button', { name: 'Create key' })).not.toBeVisible();
});
