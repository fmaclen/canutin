import { expect, test } from '@playwright/test';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import { goToPageViaSidebar, signIn } from './playwright.helpers';
import { seedAccount, seedAccountBalance, seedUser } from './pocketbase.helpers';

test.skip(({ isMobile }) => isMobile, 'Trends reconnect recovery is desktop-only');

test('trends recovers a balance missed while disconnected', async ({ page }) => {
	const user = await seedUser('eudora');
	const account = await seedAccount({
		name: 'Reconnect checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		owner: user.id,
		balanceType: 'Checking'
	});
	await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 1000
	});

	await page.goto('/');
	await signIn(page, user.email);
	await goToPageViaSidebar(page, 'Trends');
	const maxPerformance = page.getByRole('row', { name: /^Cash/ }).getByRole('cell').nth(8);
	await expect(maxPerformance.getByRole('button', { name: '0%' })).toBeVisible();

	await page.context().setOffline(true);
	await seedAccountBalance({
		account: account.id,
		owner: user.id,
		asOf: new Date().toISOString(),
		value: 2000
	});
	await expect(maxPerformance.getByRole('button', { name: '0%' })).toBeVisible();

	await Promise.all([
		page.waitForResponse(async (response) => {
			if (!response.url().includes('/api/collections/accountBalances/records')) return false;
			const { items }: { items: Array<{ account: string; value: number }> } = await response.json();
			return items.some((balance) => balance.account === account.id && balance.value === 2000);
		}),
		page.context().setOffline(false)
	]);
	await expect(maxPerformance.getByRole('button', { name: '+100%' })).toBeVisible();
});
