import { UTCDate } from '@date-fns/utc';
import { expect, test } from '@playwright/test';
import { addDays, startOfDay } from 'date-fns';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import {
	dropRealtime,
	signIn,
	trackRealtimeSources,
	waitForSubscription
} from './playwright.helpers';
import { seedAccount, seedAccountBalance, seedUser } from './pocketbase.helpers';

// Three hours behind UTC all year, so the two calendars turn at different moments
test.use({ timezoneId: 'America/Argentina/Buenos_Aires' });

test('reconnecting on a new day loads again, by UTC and by the local calendar', async ({
	page
}) => {
	const ferdinand = await seedUser('ferdinand');
	const account = await seedAccount({
		name: 'Daily spending',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: ferdinand.id
	});
	await seedAccountBalance({
		account: account.id,
		owner: ferdinand.id,
		asOf: new Date().toISOString(),
		value: 85
	});
	let balanceLoads = 0;
	page.on('request', (request) => {
		if (request.url().includes('latestAccountBalances')) balanceLoads++;
	});

	await trackRealtimeSources(page);
	await page.goto('/');
	await Promise.all([
		waitForSubscription(page, 'accountBalances/*'),
		signIn(page, ferdinand.email)
	]);
	await expect(page.getByRole('region', { name: 'Net worth' })).toContainText('$85');
	expect(balanceLoads).toBe(1);

	// The clock can only be set once the app is up: extending the fake Date yields plain dates, so a
	// UTCDate defined on top of it reads local time. Coming back online always loads, which dates the
	// data by the new clock.
	const utcMidnight = startOfDay(addDays(new UTCDate(), 1)).getTime();
	const minutes = 60 * 1000;
	await page.clock.setFixedTime(utcMidnight - 10 * minutes);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => balanceLoads).toBe(2);

	await page.clock.setFixedTime(utcMidnight + 10 * minutes);
	await dropRealtime(page);
	await expect.poll(() => balanceLoads).toBe(3);

	const localMidnight = utcMidnight + 180 * minutes;
	await page.clock.setFixedTime(localMidnight - 10 * minutes);
	await page.evaluate(() => window.dispatchEvent(new Event('online')));
	await expect.poll(() => balanceLoads).toBe(4);
	await page.clock.setFixedTime(localMidnight + 10 * minutes);
	await dropRealtime(page);
	await expect.poll(() => balanceLoads).toBe(5);
});
