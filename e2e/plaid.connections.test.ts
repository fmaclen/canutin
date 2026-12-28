import { expect, test } from '@playwright/test';

import { setPlaidItem, stubPlaidWidget, type FakePlaidAccount } from './plaid.helpers';
import {
	formatDateForInput,
	goToEditTab,
	goToPageViaSidebar,
	goToRecordDetail,
	openPageActions,
	signIn
} from './playwright.helpers';
import { seedUser } from './pocketbase.helpers';

const checkingAccount: FakePlaidAccount = {
	account_id: 'fake-checking',
	name: 'Everyday Checking',
	mask: '4321',
	type: 'depository',
	subtype: 'checking',
	balances: { current: 1250.5, iso_currency_code: 'USD' }
};

test('a sync that needs re-authentication is flagged and cleared by reconnecting', async ({
	page
}) => {
	const user = await seedUser('evangeline');
	// The desktop and mobile projects run this test at the same time, so the bank is keyed to the
	// user each run seeds rather than to the test.
	const publicToken = `public-token-${user.id}`;
	const today = formatDateForInput(new Date());
	const firstPage = {
		added: [
			{
				account_id: 'fake-checking',
				transaction_id: 'fake-transaction-rent',
				date: today,
				name: 'Rent',
				original_description: 'Fake Landlord',
				amount: 1200
			}
		]
	};
	const secondPage = {
		added: [
			{
				account_id: 'fake-checking',
				transaction_id: 'fake-transaction-gym',
				date: today,
				name: 'Gym',
				original_description: 'Fake Gym',
				amount: 45
			}
		]
	};

	await setPlaidItem({ publicToken, accounts: [checkingAccount], transactionPages: [firstPage] });
	await stubPlaidWidget(page, { publicToken, institutionName: 'Fake Bank', outcome: 'success' });

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add account' }).click();
	await page.getByRole('link', { name: 'Link account' }).click();
	await expect(page.getByText('Match accounts')).toBeVisible();

	await page.getByRole('button', { name: 'Confirm' }).click();
	await expect(page.getByText('Accounts linked', { exact: true })).toBeVisible();

	// The sync the link handshake fires has to land before the bank starts failing, otherwise the
	// error lands on that sync instead of the one this test drives from the connections page.
	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Landlord' })).toBeVisible();

	await setPlaidItem({
		publicToken,
		accounts: [checkingAccount],
		transactionPages: [firstPage],
		errors: { '/transactions/sync': 'ITEM_LOGIN_REQUIRED' }
	});
	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Linked institutions' }).click();
	await expect(page).toHaveURL('/settings/connections');
	const connectionRow = page.getByRole('row', { name: 'Fake Bank' });
	await expect(connectionRow).toContainText('Connected');
	await expect(connectionRow).not.toContainText('Reconnection required');

	await connectionRow.getByRole('button', { name: 'Sync' }).click();
	await expect(
		page.getByText('Sync finished with errors: 0 created, 0 skipped, 1 failed')
	).toBeVisible();
	await expect(connectionRow).toContainText('Reconnection required');
	await expect(connectionRow.getByRole('link', { name: 'Reconnect' })).toBeVisible();

	await goToPageViaSidebar(page, 'Accounts');
	await expect(page.getByRole('row', { name: 'Everyday Checking' })).toContainText(
		'Reconnection required'
	);

	await setPlaidItem({
		publicToken,
		accounts: [checkingAccount],
		transactionPages: [firstPage, secondPage]
	});
	await openPageActions(page);
	await page.getByRole('link', { name: 'Linked institutions' }).click();
	await connectionRow.getByRole('link', { name: 'Reconnect' }).click();
	await expect(page.getByText('Sync complete: 1 created')).toBeVisible();
	await expect(page).toHaveURL('/settings/connections');
	await expect(connectionRow).toContainText('Connected');
	await expect(connectionRow).not.toContainText('Reconnection required');

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Gym' })).toBeVisible();
});

test('re-syncing adds no duplicates and unlinking leaves the account fully manual', async ({
	page
}) => {
	const user = await seedUser('clementine');
	const publicToken = `public-token-${user.id}`;
	await setPlaidItem({
		publicToken,
		accounts: [checkingAccount],
		transactionPages: [
			{
				added: [
					{
						account_id: 'fake-checking',
						transaction_id: 'fake-transaction-coffee',
						date: formatDateForInput(new Date()),
						name: 'Coffee',
						original_description: 'Fake Coffee Roasters',
						amount: 4.5
					}
				]
			}
		]
	});
	await stubPlaidWidget(page, { publicToken, institutionName: 'Fake Bank', outcome: 'success' });

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add account' }).click();
	await page.getByRole('link', { name: 'Link account' }).click();
	await expect(page.getByText('Match accounts')).toBeVisible();

	await page.getByRole('button', { name: 'Confirm' }).click();
	await expect(page.getByText('Accounts linked', { exact: true })).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Coffee Roasters' })).toHaveCount(1);

	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Linked institutions' }).click();
	const connectionRow = page.getByRole('row', { name: 'Fake Bank' });
	await expect(connectionRow).toContainText('Connected');

	// The bank has no page left after the first sync, so a second one must find nothing to create.
	await connectionRow.getByRole('button', { name: 'Sync' }).click();
	await expect(page.getByText('Sync complete: 0 created')).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Coffee Roasters' })).toHaveCount(1);

	await goToRecordDetail(page, 'Accounts', 'Everyday Checking');
	await goToEditTab(page);
	await expect(page.getByText('Connection', { exact: true })).toBeVisible();
	await expect(page.getByLabel('Institution')).toBeDisabled();
	await expect(page.getByLabel('Category')).toBeDisabled();

	await page.getByRole('link', { name: 'Manage connection' }).click();
	await expect(page).toHaveURL('/settings/connections');

	await connectionRow.getByRole('button', { name: 'Unlink' }).click();
	const unlinkDialog = page.getByRole('alertdialog');
	await expect(unlinkDialog.getByText('Unlink Fake Bank?')).toBeVisible();

	await unlinkDialog.getByRole('button', { name: 'Unlink' }).click();
	await expect(page.getByText('Connection removed from 1 account')).toBeVisible();
	await expect(page.getByText('No banks connected yet')).toBeVisible();

	await goToPageViaSidebar(page, 'Accounts');
	await expect(page.getByRole('row', { name: 'Everyday Checking' })).not.toContainText('Linked');

	await goToRecordDetail(page, 'Accounts', 'Everyday Checking');
	await goToEditTab(page);
	await expect(page.getByText('Connection', { exact: true })).not.toBeVisible();
	await expect(page.getByLabel('Institution')).toBeEnabled();
	await expect(page.getByLabel('Category')).toBeEnabled();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Coffee Roasters' })).toHaveCount(1);
});

test('a later sync applies the changes the bank made without duplicating trades', async ({
	page
}) => {
	const user = await seedUser('philippa');
	const publicToken = `public-token-${user.id}`;
	const today = formatDateForInput(new Date());
	const coffee = {
		account_id: 'fake-checking',
		transaction_id: 'fake-transaction-coffee',
		date: today,
		name: 'Fake Coffee Roasters',
		amount: 4.5
	};
	const bank = {
		publicToken,
		accounts: [
			checkingAccount,
			{
				account_id: 'fake-brokerage',
				name: 'Fake Brokerage',
				mask: '8765',
				type: 'investment',
				subtype: 'brokerage',
				balances: { current: 500, iso_currency_code: 'USD' }
			}
		],
		transactionPages: [
			{
				added: [
					coffee,
					{ ...coffee, transaction_id: 'fake-transaction-books', name: 'Fake Bookshop', amount: 20 }
				]
			}
		],
		securities: [
			{
				security_id: 'fake-security',
				name: 'Fake Index Fund',
				ticker_symbol: 'FAKE',
				type: 'etf',
				iso_currency_code: 'USD'
			}
		],
		investmentTransactions: [
			{
				account_id: 'fake-brokerage',
				security_id: 'fake-security',
				investment_transaction_id: 'fake-trade',
				date: today,
				type: 'buy',
				subtype: 'buy',
				name: 'Fake index purchase',
				quantity: 2,
				price: 50,
				amount: 100
			}
		]
	};
	await setPlaidItem(bank);
	await stubPlaidWidget(page, { publicToken, institutionName: 'Fake Bank', outcome: 'success' });

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Add account' }).click();
	await page.getByRole('link', { name: 'Link account' }).click();
	await expect(page.getByText('Match accounts')).toBeVisible();

	// The first sync keeps running after the accounts are linked, and must not see the later changes.
	const firstSync = page.waitForResponse((response) => response.url().endsWith('/sync'));
	await page.getByRole('button', { name: 'Confirm' }).click();
	await expect(page.getByText('Accounts linked', { exact: true })).toBeVisible();
	expect((await firstSync).ok()).toBe(true);

	// The bank corrects one transaction, withdraws another, reports a new one, and repeats the trade.
	await setPlaidItem({
		...bank,
		transactionPages: [
			...bank.transactionPages,
			{
				added: [{ ...coffee, transaction_id: 'fake-transaction-bakery', name: 'Fake Bakery' }],
				modified: [{ ...coffee, name: 'Fake Coffee Bar' }],
				removed: [{ account_id: 'fake-checking', transaction_id: 'fake-transaction-books' }]
			}
		]
	});
	await goToPageViaSidebar(page, 'Accounts');
	await openPageActions(page);
	await page.getByRole('link', { name: 'Linked institutions' }).click();
	// Rows on the accounts page also mention the bank, but only its connection row starts with it.
	await page
		.getByRole('row', { name: /^Fake Bank/ })
		.getByRole('button', { name: 'Sync' })
		.click();
	await expect(page.getByText('Sync complete: 1 created')).toBeVisible();

	await goToPageViaSidebar(page, 'Transactions');
	await expect(page.getByRole('row', { name: 'Fake Coffee Bar' })).toHaveCount(1);
	await expect(page.getByRole('row', { name: 'Fake Bakery' })).toHaveCount(1);
	await expect(page.getByRole('row', { name: 'Fake Coffee Roasters' })).toHaveCount(0);
	await expect(page.getByRole('row', { name: 'Fake Bookshop' })).toHaveCount(0);
});
