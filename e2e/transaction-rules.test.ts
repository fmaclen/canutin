import { expect, test, type Locator } from '@playwright/test';
import { subDays } from 'date-fns';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import { IMPORT_PATH } from './import.helpers';
import {
	goToPageViaSidebar,
	goToRecordDetail,
	openPageActions,
	signIn
} from './playwright.helpers';
import {
	getUserPB,
	pbSend,
	seedAccount,
	seedAccountShare,
	seedTransaction,
	seedTransactionLabel,
	seedUser
} from './pocketbase.helpers';

const PREVIEW_ROUTE = '**/api/canutin/transaction-rules/preview';

async function seedRides(name: string) {
	const user = await seedUser(name);
	const account = await seedAccount({
		name: 'Everyday Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: user.id
	});
	const label = await seedTransactionLabel({ name: 'Rides', owner: user.id });
	const seed = (description: string, daysAgo: number, labels: string[]) =>
		seedTransaction({
			account: account.id,
			owner: user.id,
			date: subDays(new Date(), daysAgo).toISOString(),
			description,
			value: -12.5,
			labels
		});
	await seed('UBER TRIP 8392', 1, [label.id]);
	await seed('UBER EATS', 2, []);
	return { user, account, label, seed };
}

async function importTransaction(email: string, description: string) {
	const response = await pbSend(
		IMPORT_PATH,
		{
			sessionLabel: description,
			transactions: [
				{
					accountName: 'Everyday Checking',
					date: new Date().toISOString(),
					description,
					value: -20
				}
			]
		},
		email
	);
	expect((await response.json()).transactions.created).toBe(1);
}

test('a rule is added, paused, resumed, edited and deleted from Transactions', async ({ page }) => {
	const { user } = await seedRides('anibal');
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Transactions');
	const addButton = page.getByRole('button', { name: 'Add', exact: true });
	const saveButton = page.getByRole('button', { name: 'Save' });
	const matches = page.getByRole('row');
	const ruleRow = page.getByRole('row', { name: 'uber trip' });
	await openPageActions(page);
	await expect(page.getByRole('link', { name: 'Add transaction' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Add rule' })).toHaveCount(0);

	await page.keyboard.press('Escape');
	await expect(page.getByRole('heading', { name: 'Activity' })).toBeVisible();
	await page.getByRole('link', { name: 'Rules', exact: true }).click();
	await expect(page.getByRole('heading', { name: 'Imports and bank sync' })).toBeVisible();
	await expect(page.getByText('No rules yet')).toBeVisible();
	await openPageActions(page);
	await expect(page.getByRole('link', { name: 'Add rule' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Add transaction' })).toHaveCount(0);

	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview' })).toBeVisible();
	await expect(page.getByLabel('Description')).toHaveValue('');
	await expect(page.getByLabel('Excluded from totals')).not.toBeChecked();
	await expect(page.getByText('Enter part of a description')).toBeVisible();
	await expect(addButton).toBeDisabled();

	await page.getByLabel('Description').fill('uber');
	await expect(page.getByRole('heading', { name: 'Filter preview (2 matches)' })).toBeVisible();
	await expect(matches.filter({ hasText: 'UBER TRIP 8392' })).toContainText('Rides');
	await expect(matches.filter({ hasText: 'UBER EATS' })).toContainText('Everyday Checking');

	await page.getByLabel('Description').fill('uber trip');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	await expect(page.getByText('UBER EATS')).not.toBeVisible();
	await expect(addButton).toBeDisabled();

	await page.getByLabel('Apply label').click();
	await page.getByRole('option', { name: 'Rides' }).click();
	await addButton.click();
	await expect(page.getByText('Rule added')).toBeVisible();
	await expect(page).toHaveURL('/transactions/rules');
	await expect(ruleRow).toContainText('Rides');
	await expect(ruleRow).toContainText('All accounts');
	await expect(ruleRow).toContainText('Active');

	await importTransaction(user.email, 'UBER TRIP WHILE ACTIVE');
	await ruleRow.getByRole('button', { name: 'Pause' }).click();
	await expect(page.getByText('Rule paused')).toBeVisible();
	await expect(ruleRow).toContainText('Paused');
	await importTransaction(user.email, 'UBER TRIP WHILE PAUSED');

	await ruleRow.getByRole('button', { name: 'Resume' }).click();
	await expect(page.getByText('Rule resumed')).toBeVisible();
	await expect(ruleRow).toContainText('Active');

	await ruleRow.getByRole('link', { name: 'uber trip' }).click();
	await expect(page.getByLabel('Description')).toHaveValue('uber trip');
	await expect(page.getByRole('heading', { name: 'Filter preview (3 matches)' })).toBeVisible();
	await page.getByLabel('Description').fill('uber eats');
	await page.getByLabel('Account', { exact: true }).click();
	await page.getByRole('option', { name: 'Everyday Checking' }).click();
	await saveButton.click();
	await expect(page.getByText('Rule updated')).toBeVisible();
	const editedRow = page.getByRole('row', { name: 'uber eats' });
	await expect(editedRow).toContainText('Everyday Checking');
	await expect(ruleRow).not.toBeVisible();

	await page.reload();
	await editedRow.getByRole('link', { name: 'uber eats' }).click();
	const dialog = page.getByRole('alertdialog', { name: 'Are you absolutely sure?' });
	await page.getByRole('button', { name: 'Delete' }).click();
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).not.toBeVisible();
	await page.getByRole('button', { name: 'Delete' }).click();
	await dialog.getByRole('button', { name: 'Continue' }).click();
	await expect(page.getByText('Rule deleted')).toBeVisible();
	await expect(page.getByText('No rules yet')).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(matches.filter({ hasText: 'UBER TRIP WHILE ACTIVE' })).toContainText('Rides');
	await expect(matches.filter({ hasText: 'UBER TRIP WHILE PAUSED' })).not.toContainText('Rides');
	await expect(matches.filter({ hasText: 'UBER EATS' })).not.toContainText('Rides');
});

test('a rule starts from a transaction and returns to it', async ({ page }) => {
	const { user, account, label } = await seedRides('ludmila');
	const sharer = await seedUser('teodoro');
	const sharedAccount = await seedAccount({
		name: 'Shared Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: sharer.id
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
	await seedTransaction({
		account: sharedAccount.id,
		owner: sharer.id,
		date: new Date().toISOString(),
		description: 'SHARED GROCER',
		value: -8
	});
	await page.goto('/');
	await signIn(page, user.email);
	await goToRecordDetail(page, 'Transactions', 'UBER TRIP 8392');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview' })).toBeVisible();
	await expect(page.getByLabel('Description')).toHaveValue('UBER TRIP 8392');
	await expect(page.getByLabel('Account', { exact: true })).toContainText(account.name);
	await expect(page.getByLabel('Apply label')).toContainText(label.name);

	await page.getByLabel('Description').fill('UBER TRIP');
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	await expect(page.getByText('Rule added')).toBeVisible();
	await expect(page.getByLabel('Description', { exact: true })).toHaveValue('UBER TRIP 8392');
	await expect(page.getByLabel('Labels')).toHaveValue('Rides');

	await goToPageViaSidebar(page, 'Rules');
	await expect(page.getByRole('row', { name: 'UBER TRIP' })).toContainText(account.name);

	await goToRecordDetail(page, 'Transactions', 'SHARED GROCER');
	await expect(page.getByLabel('Description', { exact: true })).toHaveValue('SHARED GROCER');
	await expect(page.getByRole('link', { name: 'Add rule' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Page actions' })).toHaveCount(0);
});

test('a rule excludes new transactions from totals with or without a label', async ({ page }) => {
	const { user } = await seedRides('hortensia');
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Rules');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview' })).toBeVisible();
	const excluded = page.getByLabel('Excluded from totals');
	const saveButton = page.getByRole('button', { name: 'Save' });
	await page.getByLabel('Description').fill('card payment');
	await excluded.click();
	await page.getByRole('button', { name: 'Add', exact: true }).click();
	const ruleRow = page.getByRole('row', { name: 'card payment' });
	await expect(ruleRow).toContainText('Exclude from totals');
	await expect(ruleRow).not.toContainText('Apply label');

	await importTransaction(user.email, 'CARD PAYMENT THANK YOU');
	await goToPageViaSidebar(page, 'Transactions');
	const summary = page.getByRole('region', { name: 'Transactions summary' });
	await expect(summary.getByRole('region', { name: 'Count' })).toContainText('3');
	await expect(summary.getByRole('region', { name: 'Net amount' })).toContainText('-$25.00');

	await goToPageViaSidebar(page, 'Rules');
	await ruleRow.getByRole('link', { name: 'card payment' }).click();
	await expect(excluded).toBeChecked();
	await page.getByLabel('Apply label').click();
	await page.getByRole('option', { name: 'Rides' }).click();
	await saveButton.click();
	await expect(ruleRow).toContainText('Exclude from totals');
	await expect(ruleRow).toContainText(/Exclude from totals, Apply label\s*Rides/);

	await ruleRow.getByRole('link', { name: 'card payment' }).click();
	await excluded.click();
	await expect(saveButton).toBeEnabled();
	await page.getByRole('button', { name: 'Clear label' }).focus();
	await page.keyboard.press('Enter');
	await expect(page.getByLabel('Apply label', { exact: true })).toBeFocused();
	await expect(page.getByLabel('Apply label', { exact: true })).toContainText('Select label');
	await expect(saveButton).toBeDisabled();
});

test('a draft is applied to existing transactions without saving its rule', async ({ page }) => {
	const { user, label, seed } = await seedRides('petronila');
	for (let index = 1; index <= 5; index++) await seed(`UBER TRIP ${index}`, 400 * index, []);
	const pb = await getUserPB(user.email);
	const paused = await pb
		.collection('transactionRules')
		.create({ owner: user.id, descriptionContains: 'uber trip', label: label.id, paused: true });
	const applyButton = page.getByRole('button', { name: 'Apply to existing' });
	const dialog = page.getByRole('alertdialog', { name: /^Update \d+ transactions?\?$/ });
	const labeled = async () =>
		(await pb.collection('transactions').getFullList()).filter(({ labels }) => labels.length)
			.length;
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Rules');
	await page.getByRole('link', { name: 'uber trip' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview (6 matches)' })).toBeVisible();
	await applyButton.click();
	await expect(dialog).toContainText('Update 5 transactions?');
	await expect(dialog).toContainText('Label as “Rides”, across all dates and accounts.');
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	await expect(dialog).not.toBeVisible();
	expect(await labeled()).toBe(1);

	await page.getByLabel('Description').fill('uber');
	await expect(page.getByRole('heading', { name: 'Filter preview (7 matches)' })).toBeVisible();
	await applyButton.click();
	await expect(dialog).toContainText('Update 6 transactions?');
	let applications = 0;
	await page.route('**/api/canutin/transaction-rules/apply', async (route) => {
		applications++;
		await route.continue();
	});
	await dialog.getByRole('button', { name: 'Apply' }).dblclick();
	await expect(page.getByText('6 transactions updated')).toBeVisible();
	await expect(dialog).not.toBeVisible();
	await expect(page.getByLabel('Description')).toHaveValue('uber');
	await expect(applyButton).toBeDisabled();
	expect(applications).toBe(1);
	expect(await labeled()).toBe(7);
	expect(await pb.collection('transactionRules').getFullList()).toEqual([paused]);

	await page.getByLabel('Excluded from totals').click();
	await applyButton.click();
	await expect(dialog).toContainText('Update 7 transactions?');
	const trip = await pb
		.collection('transactions')
		.getFirstListItem('description = "UBER TRIP 8392"');
	await pb.collection('transactions').update(trip.id, { excluded: new Date().toISOString() });
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('The matching transactions changed')).toBeVisible();
	await applyButton.click();
	await expect(dialog).toContainText('Update 6 transactions?');

	const repriced = await pb
		.collection('transactions')
		.getFirstListItem('description = "UBER TRIP 1"');
	await pb.collection('transactions').update(repriced.id, { value: -1000 });
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByRole('row', { name: 'UBER TRIP 1' })).toContainText('1,000');
	expect((await pb.collection('transactions').getOne(repriced.id)).excluded).toBe('');
	await applyButton.click();
	await expect(dialog).toContainText('Update 6 transactions?');
	await dialog.getByRole('button', { name: 'Cancel' }).click();

	await goToPageViaSidebar(page, 'Rules');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(applyButton).toBeDisabled();
	await page.getByLabel('Description').fill('uber eats');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	await expect(applyButton).toBeDisabled();
	await page.getByLabel('Account', { exact: true }).click();
	await page.getByRole('option', { name: 'Everyday Checking' }).click();
	await page.getByLabel('Excluded from totals').click();
	await applyButton.click();
	await expect(dialog).toContainText('across all dates in Everyday Checking');
	await dialog.getByRole('button', { name: 'Apply' }).click();
	await expect(page.getByText('Transaction updated')).toBeVisible();
	await expect(page.getByLabel('Excluded from totals')).toBeChecked();
	expect(await pb.collection('transactionRules').getFullList()).toEqual([paused]);
});

test('the confirmation says what a draft would change before it is applied', async ({ page }) => {
	const { user, account, label } = await seedRides('saturnino');
	const excluded = new Date().toISOString();
	for (const [description, more] of [
		['UBER EATS DONE', { labels: [label.id], excluded }],
		['UBER PASS', { excluded }],
		['LYFT', {}]
	] as const) {
		await seedTransaction({
			account: account.id,
			owner: user.id,
			date: new Date().toISOString(),
			description,
			value: -5,
			...more
		});
	}
	const pb = await getUserPB(user.email);
	const before = await pb.collection('transactions').getFullList();
	const applyButton = page.getByRole('button', { name: 'Apply to existing' });
	const dialog = page.getByRole('alertdialog', { name: /^Update \d+ transactions?\?$/ });
	const filter = page.getByLabel('Description', { exact: true });
	const unsaved = "This can't be undone and won't save the rule.";
	const balances = `Auto-calculated balances may change. ${unsaved}`;
	const expectConfirmation = async (title: string, text: string) => {
		await applyButton.click();
		await expect(dialog).toHaveAccessibleName(title);
		await expect(dialog).toHaveAccessibleDescription(text);
		await dialog.getByRole('button', { name: 'Cancel' }).click();
		await expect(dialog).not.toBeVisible();
	};
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Rules');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await filter.fill('uber');
	await expect(page.getByRole('heading', { name: 'Filter preview (4 matches)' })).toBeVisible();
	await expect(applyButton).toBeDisabled();

	await page.getByLabel('Excluded from totals').click();
	await expect(applyButton).toBeEnabled();
	await applyButton.focus();
	await page.keyboard.press('Enter');
	await expect(dialog).toBeFocused();
	const backgroundOf = (button: Locator) =>
		button.evaluate((element) => getComputedStyle(element).backgroundColor);
	const addButton = page.getByRole('button', { name: 'Add', exact: true, includeHidden: true });
	await expect
		.poll(() => backgroundOf(dialog.getByRole('button', { name: 'Apply' })))
		.toBe(await backgroundOf(addButton));
	await page.keyboard.press('Enter');
	await page.keyboard.press('Escape');
	await expect(dialog).not.toBeVisible();
	await expect(applyButton).toBeFocused();
	await expect(page.getByRole('heading', { name: 'Add rule' })).toBeVisible();

	await expectConfirmation(
		'Update 2 transactions?',
		`Exclude from totals, across all dates and accounts. ${balances}`
	);

	await page.getByLabel('Apply label').click();
	await page.getByRole('option', { name: 'Rides' }).click();
	await expectConfirmation(
		'Update 3 transactions?',
		`Label 2 as “Rides” and exclude 2 from totals, across all dates and accounts. ${balances}`
	);

	await filter.fill('uber eats');
	await expectConfirmation(
		'Update 1 transaction?',
		`Label as “Rides” and exclude from totals, across all dates and accounts. ${balances}`
	);

	await filter.fill('lyft');
	await expectConfirmation(
		'Update 1 transaction?',
		`Label as “Rides” and exclude from totals, across all dates and accounts. ${balances}`
	);

	await filter.fill('uber trip');
	await expectConfirmation(
		'Update 1 transaction?',
		`Exclude from totals, across all dates and accounts. ${balances}`
	);

	await filter.fill('uber pass');
	await expectConfirmation(
		'Update 1 transaction?',
		`Label as “Rides”, across all dates and accounts. ${unsaved}`
	);

	await filter.fill('uber eats done');
	await expect(page.getByText('Already applied')).toBeVisible();
	await expect(applyButton).toBeDisabled();

	await page.getByLabel('Excluded from totals').click();
	await page.getByLabel('Account', { exact: true }).click();
	await page.getByRole('option', { name: 'Everyday Checking' }).click();
	await filter.fill('uber');
	await expectConfirmation(
		'Update 2 transactions?',
		`Label as “Rides”, across all dates in Everyday Checking. ${unsaved}`
	);
	expect(await pb.collection('transactions').getFullList()).toEqual(before);
	expect(await pb.collection('transactionRules').getFullList()).toEqual([]);
});

test('the preview ignores a late answer and explains empty and failed results', async ({
	page
}) => {
	const { user } = await seedRides('graciela');
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Rules');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview' })).toBeVisible();
	const field = page.getByLabel('Description');
	const plainHeading = page.getByRole('heading', { name: 'Filter preview', exact: true });

	let releaseLateAnswer = () => {};
	const lateAnswer = new Promise<void>((resolve) => (releaseLateAnswer = resolve));
	await page.route(PREVIEW_ROUTE, async (route) => {
		if (route.request().postDataJSON().descriptionContains === 'uber') await lateAnswer;
		await route.continue().catch(() => {});
	});
	await field.fill('uber eats');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	await expect(page.getByText('UBER EATS')).toBeVisible();

	const lateRequest = page.waitForRequest(
		(request) => request.postDataJSON()?.descriptionContains === 'uber'
	);
	await field.fill('uber');
	await lateRequest;
	await expect(plainHeading).toBeVisible();
	await expect(page.getByText('UBER EATS')).not.toBeVisible();

	await field.fill('uber eats');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	releaseLateAnswer();
	await field.fill('uber eats ');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	await expect(page.getByText('UBER TRIP 8392')).not.toBeVisible();

	await field.fill('no such merchant');
	await expect(page.getByText('No existing transactions match')).toBeVisible();
	await expect(plainHeading).toBeVisible();
	await expect(page.getByText('UBER EATS')).not.toBeVisible();

	await page.unroute(PREVIEW_ROUTE);
	await page.route(PREVIEW_ROUTE, (route) => route.fulfill({ status: 500, json: {} }));
	await field.fill('uber');
	await expect(page.getByText("Couldn't load the filter preview")).toBeVisible();
	await expect(plainHeading).toBeVisible();

	await page.unroute(PREVIEW_ROUTE);
	await field.fill('uber trip');
	await expect(page.getByRole('heading', { name: 'Filter preview (1 match)' })).toBeVisible();
	await expect(page.getByText("Couldn't load the filter preview")).not.toBeVisible();
});

test('the account of a rule can be cleared with the keyboard', async ({ page }) => {
	const { user, seed } = await seedRides('florinda');
	const savings = await seedAccount({
		name: 'Savings',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings',
		owner: user.id
	});
	await seed('UBER TRIP 8392', 3, []);
	await seedTransaction({
		account: savings.id,
		owner: user.id,
		date: new Date().toISOString(),
		description: 'UBER TRIP 8392',
		value: -5
	});
	await page.goto('/');
	await signIn(page, user.email);
	await goToRecordDetail(page, 'Transactions', 'UBER EATS');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add rule' }).click();
	await expect(page.getByRole('heading', { name: 'Filter preview' })).toBeVisible();
	await page.getByLabel('Description').fill('uber trip');
	const accountPicker = page.getByLabel('Account', { exact: true });
	const clearButton = page.getByRole('button', { name: 'Clear account filter' });

	for (const key of ['Enter', 'Space']) {
		await expect(page.getByRole('heading', { name: 'Filter preview (2 matches)' })).toBeVisible();
		await clearButton.focus();
		await page.keyboard.press(key);
		await expect(accountPicker).toContainText('All accounts');
		await expect(accountPicker).toBeFocused();
		await expect(page.getByRole('option')).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'Filter preview (3 matches)' })).toBeVisible();

		await page.keyboard.press(key);
		await page.getByRole('option', { name: 'Everyday Checking' }).click();
	}
});

test('transaction rules are available in Spanish', async ({ page }) => {
	const { user } = await seedRides('baltasar');
	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Settings');
	await page.getByLabel('Language').click();
	await page.getByRole('option', { name: 'Español', exact: true }).click();
	await page.getByRole('button', { name: 'Save' }).click();
	await expect(page.getByText('Configuración actualizada')).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await page.getByRole('link', { name: 'Reglas', exact: true }).click();
	await expect(page.getByText('No hay reglas todavía')).toBeVisible();

	await goToRecordDetail(page, 'Transactions', 'UBER TRIP 8392');
	await expect(page.getByLabel('Descripción', { exact: true })).toHaveValue('UBER TRIP 8392');
	const pageActions = page.getByRole('button', { name: 'Acciones de la página' });
	const addLink = page.getByRole('link', { name: 'Agregar regla' });
	await expect(pageActions.or(addLink).first()).toBeVisible();
	if (await pageActions.isVisible()) await pageActions.click();
	await addLink.click();
	await expect(
		page.getByRole('heading', { name: 'Vista previa del filtro (1 coincidencia)' })
	).toBeVisible();
	await expect(page.getByLabel('Descripción')).toHaveValue('UBER TRIP 8392');
	await expect(page.getByLabel('Aplicar etiqueta')).toContainText('Rides');
	await expect(page.getByText('Ya aplicado')).toBeVisible();

	await page.getByLabel('Excluida de los totales').click();
	await page.getByRole('button', { name: 'Aplicar a existentes' }).click();
	const dialog = page.getByRole('alertdialog');
	await expect(dialog).toHaveAccessibleName('¿Actualizar 1 transacción?');
	await expect(dialog).toHaveAccessibleDescription(
		'Excluir de los totales, en todas las fechas de Everyday Checking. Los saldos calculados automáticamente pueden cambiar. No se puede deshacer y no guarda la regla.'
	);
	await dialog.getByRole('button', { name: 'Cancelar' }).click();
	await page.getByRole('button', { name: 'Agregar', exact: true }).click();
	await expect(page.getByText('Regla agregada')).toBeVisible();

	await goToPageViaSidebar(page, 'Rules');
	await expect(page.getByRole('row', { name: 'UBER TRIP 8392' })).toContainText('Activa');
});
