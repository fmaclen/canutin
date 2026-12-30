import { expect, test, type Page, type Request } from '@playwright/test';
import { addDays, endOfDay, format, parseISO } from 'date-fns';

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

function isKeyCreation(request: Request) {
	return request.method() === 'POST' && request.url().endsWith('/api/canutin/keys');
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
	await goToPageViaSidebar(page, 'API & Agents');
	const createButton = page.getByRole('button', { name: 'Create key' });
	const secretDialog = page.getByRole('alertdialog', { name: 'Copy your API key now' });
	const keyRow = page.getByRole('row', { name: 'Budget script' });
	await expect(page.getByText('No API keys yet')).toBeVisible();
	await expect(page.getByLabel('Access')).toContainText('Read only');
	await expect(page.getByLabel('Expires')).toHaveValue('');
	await expect(createButton).toBeDisabled();
	await expect(secretDialog).not.toBeVisible();

	await page.getByLabel('Name').fill('Budget script');
	const [creation] = await Promise.all([page.waitForRequest(isKeyCreation), createButton.click()]);
	expect(creation.postDataJSON()).toEqual({ name: 'Budget script', scope: 'read', expiresAt: '' });
	const secret = await takeSecret(page);
	await expect(secretDialog).toContainText("Canutin can't show it again");

	// Only the desktop project is granted clipboard access; WebKit has no clipboard permissions
	if (!isMobile) {
		await secretDialog.getByRole('button', { name: 'Copy', exact: true }).click();
		await expect(secretDialog.getByRole('button', { name: 'Copied', exact: true })).toBeVisible();
		const copied = await page.evaluate(() => navigator.clipboard.readText());
		expect(copied === secret).toBe(true);
	}
	await expect(secretDialog.getByLabel('API key')).toHaveAttribute('type', 'password');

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

test('a new API key stays hidden until it is shown', async ({ page }) => {
	const leocadia = await seedUser('leocadia');
	await page.goto('/');
	await signIn(page, leocadia.email);
	await goToPageViaSidebar(page, 'API & Agents');
	const secretDialog = page.getByRole('alertdialog', { name: 'Copy your API key now' });
	const field = secretDialog.getByLabel('API key');
	const showButton = secretDialog.getByRole('button', { name: 'Show' });
	const hideButton = secretDialog.getByRole('button', { name: 'Hide' });

	// The first key is left showing, which must not carry over to the second
	for (const name of ['Budget script', 'Tax script']) {
		await page.getByLabel('Name').fill(name);
		await page.getByRole('button', { name: 'Create key' }).click();
		await takeSecret(page);
		await expect(field).toHaveAttribute('type', 'password');
		await expect(hideButton).not.toBeVisible();

		await showButton.click();
		await expect(field).toHaveAttribute('type', 'text');
		await hideButton.click();
		await expect(field).toHaveAttribute('type', 'password');
		await showButton.click();
		await expect(field).toHaveAttribute('type', 'text');

		await secretDialog.getByRole('button', { name: "I've copied it" }).click();
		await expect(secretDialog).not.toBeVisible();
	}
});

test('an API key can be given write access and an expiry date', async ({ page }) => {
	const bruno = await seedUser('bruno');
	const expiresOn = format(addDays(new Date(), 30), 'yyyy-MM-dd');
	const name = 'Statement importer on the family computer in the home office upstairs';
	await page.goto('/');
	await signIn(page, bruno.email);
	await goToPageViaSidebar(page, 'API & Agents');
	await expect(page.getByLabel('Access')).toContainText('Read only');

	await page.getByLabel('Name').fill(name);
	await page.getByLabel('Access').click();
	await page.getByRole('option', { name: 'Read and write' }).click();
	await expect(page.getByLabel('Access')).toContainText('Read and write');

	// The day picked counts in full, in the time zone of whoever picked it
	await page.getByLabel('Expires').fill(expiresOn);
	const [creation] = await Promise.all([
		page.waitForRequest(isKeyCreation),
		page.getByRole('button', { name: 'Create key' }).click()
	]);
	expect(creation.postDataJSON()).toEqual({
		name,
		scope: 'write',
		expiresAt: endOfDay(parseISO(expiresOn)).toISOString()
	});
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

test('an unusable expiry date never becomes a key that works until revoked', async ({
	page,
	isMobile
}) => {
	const sunniva = await seedUser('sunniva');
	await page.goto('/');
	await signIn(page, sunniva.email);
	await goToPageViaSidebar(page, 'API & Agents');
	const expires = page.getByLabel('Expires');
	const createButton = page.getByRole('button', { name: 'Create key' });
	await page.getByLabel('Name').fill('Budget script');
	await expect(createButton).toBeEnabled();

	// A date field accepts years of more than four digits from anything but the keyboard
	await expires.evaluate((field: HTMLInputElement) => {
		field.value = '12345-01-01';
		field.dispatchEvent(new Event('input', { bubbles: true }));
	});
	await expect(expires).toHaveValue('12345-01-01');
	await expect(createButton).toBeDisabled();

	await expires.fill('');
	await expect(expires).toHaveValue('');
	await expect(createButton).toBeEnabled();

	// Phones pick dates from a calendar, so only a keyboard can type part of a date or a long year
	if (!isMobile) {
		await expires.focus();
		await page.keyboard.type('0101');
		await createButton.click();
		await expect(expires).toBeFocused();
		await expect(page.getByText('No API keys yet')).toBeVisible();

		await expires.fill('');
		await expires.blur();
		await expires.focus();
		await page.keyboard.type('0101123456');
		await expect(expires).toHaveValue(/^\d{4}-01-01$/);
	}
});

test('a key whose answer was lost shows up so that it can be revoked', async ({ page }) => {
	const odalric = await seedUser('odalric');
	await page.goto('/');
	await signIn(page, odalric.email);
	await goToPageViaSidebar(page, 'API & Agents');
	const keyRow = page.getByRole('row', { name: 'Budget script' });
	await expect(page.getByText('No API keys yet')).toBeVisible();

	const failed = page.getByText("Couldn't create the API key");
	const unconfirmed = page.getByText("Couldn't confirm whether the API key was created");

	// A refusal is certain, so it reads as a plain failure
	await page.route('**/api/canutin/keys', (route) => route.fulfill({ status: 400, json: {} }));
	await page.getByLabel('Name').fill('Budget script');
	await page.getByRole('button', { name: 'Create key' }).click();
	await expect(failed).toBeVisible();
	await expect(unconfirmed).not.toBeVisible();
	await page.unroute('**/api/canutin/keys');
	await page.reload();
	await expect(page.getByText('No API keys yet')).toBeVisible();

	let creations = 0;
	await page.route('**/api/canutin/keys', async (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		creations++;
		await route.fetch();
		await route.abort('connectionreset');
	});
	await page.getByLabel('Name').fill('Budget script');
	await page.getByRole('button', { name: 'Create key' }).click();
	await expect(unconfirmed).toBeVisible();
	await expect(unconfirmed).toContainText("If it's listed, revoke it");
	await expect(failed).not.toBeVisible();
	await expect(keyRow).toBeVisible();
	await expect(page.getByRole('alertdialog', { name: 'Copy your API key now' })).not.toBeVisible();
	expect(creations).toBe(1);

	await keyRow.getByRole('button', { name: 'Revoke' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
	await expect(keyRow).not.toBeVisible();
	await expect(page.getByText('No API keys yet')).toBeVisible();
});

test('a key whose answer was cut short is treated like one whose answer was lost', async ({
	page
}) => {
	const eulalie = await seedUser('eulalie');
	await page.goto('/');
	await signIn(page, eulalie.email);
	await goToPageViaSidebar(page, 'API & Agents');
	const keyRow = page.getByRole('row', { name: 'Budget script' });
	await expect(page.getByText('No API keys yet')).toBeVisible();

	// The key is created, but a success arrives without the end of its body
	const logged: string[] = [];
	page.on('console', (message) => logged.push(message.text()));
	let creations = 0;
	await page.route('**/api/canutin/keys', async (route) => {
		if (route.request().method() !== 'POST') return route.continue();
		creations++;
		const response = await route.fetch();
		await route.fulfill({ response, body: (await response.text()).slice(0, -10) });
	});
	await page.getByLabel('Name').fill('Budget script');
	await page.getByRole('button', { name: 'Create key' }).click();
	await expect(page.getByText("Couldn't confirm whether the API key was created")).toBeVisible();
	await expect(page.getByText("Couldn't create the API key")).not.toBeVisible();
	await expect(page.getByRole('alertdialog')).not.toBeVisible();
	await expect(keyRow).toHaveCount(1);
	expect(creations).toBe(1);
	expect(logged.some((text) => text.includes('canutin_'))).toBe(false);

	await keyRow.getByRole('button', { name: 'Revoke' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
	await expect(keyRow).not.toBeVisible();
	await expect(page.getByText('No API keys yet')).toBeVisible();
});

test('a revocation on its way cannot be cancelled or overtaken by another', async ({ page }) => {
	const thyra = await seedUser('thyra');
	const userPB = await getUserPB(thyra.email);
	for (const name of ['Budget script', 'Tax script']) {
		await userPB.send('/api/canutin/keys', { method: 'POST', body: { name } });
	}
	await page.goto('/');
	await signIn(page, thyra.email);
	await goToPageViaSidebar(page, 'API & Agents');
	const budgetRow = page.getByRole('row', { name: 'Budget script' });
	const taxRow = page.getByRole('row', { name: 'Tax script' });
	const dialog = page.getByRole('alertdialog', { name: 'Revoke Budget script?' });
	const cancelButton = dialog.getByRole('button', { name: 'Cancel' });
	const confirmButton = dialog.getByRole('button', { name: 'Revoke' });

	await expect(budgetRow).toBeVisible();
	await expect(taxRow).toBeVisible();

	// Hold both the revocation and the list it refreshes
	const releases: (() => void)[] = [];
	await page.route('**/api/canutin/keys**', async (route) => {
		await new Promise<void>((resolve) => releases.push(resolve));
		await route.continue();
	});
	await budgetRow.getByRole('button', { name: 'Revoke' }).click();
	await expect(cancelButton).toBeEnabled();
	await expect(confirmButton).toBeEnabled();
	await confirmButton.click();
	const expectPending = async () => {
		await expect(confirmButton).toBeDisabled();
		await expect(cancelButton).toBeDisabled();
		await expect(confirmButton).toHaveAttribute('aria-busy', 'true');
		for (const button of await page.locator('td').getByText('Revoke', { exact: true }).all()) {
			await expect(button).toBeDisabled();
		}
		await cancelButton.click({ force: true });
		await page.keyboard.press('Escape');
		await page.keyboard.press('Enter');
		await expect(dialog).toBeVisible();
	};
	await expect.poll(() => releases.length).toBe(1);
	await expectPending();
	releases[0]();
	await expect.poll(() => releases.length).toBe(2);
	await expectPending();
	releases[1]();

	await expect(dialog).not.toBeVisible();
	await expect(budgetRow).not.toBeVisible();
	await page.unroute('**/api/canutin/keys**');
	await taxRow.getByRole('button', { name: 'Revoke' }).click();
	await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke' }).click();
	await expect(taxRow).not.toBeVisible();
	await expect(page.getByText('No API keys yet')).toBeVisible();
});

test('a new API key is never shown to whoever uses the browser next', async ({ page }) => {
	const cordelia = await seedUser('cordelia');
	const hugo = await seedUser('hugo');
	await page.goto('/');
	await signIn(page, cordelia.email);
	await goToPageViaSidebar(page, 'API & Agents');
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

	await Promise.all([page.waitForEvent('requestfinished', isKeyCreation), release()]);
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
	await goToPageViaSidebar(page, 'API & Agents');
	await expect(page.getByText("Couldn't load your API keys")).toBeVisible();
	await expect(page.getByText('No API keys yet')).not.toBeVisible();

	// A success whose body was cut short holds no list at all
	await page.unroute('**/api/canutin/keys');
	await page.route('**/api/canutin/keys', (route) =>
		route.fulfill({ status: 200, contentType: 'application/json', body: '{"items":[' })
	);
	await page.reload();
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

	await goToPageViaSidebar(page, 'API & Agents');
	await expect(page.getByText("so it can't have API keys")).toBeVisible();
	await expect(page.getByLabel('Skill')).toHaveValue(/\/api\/canutin\/skill$/);
	await expect(page.getByText('New API key')).not.toBeVisible();
	await expect(page.getByRole('button', { name: 'Create key' })).not.toBeVisible();
});
