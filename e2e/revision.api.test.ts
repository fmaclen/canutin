import { expect, test } from '@playwright/test';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import { getAdminPB, getUserPB, PB_URL, seedAccount, seedUser } from './pocketbase.helpers';

async function getRevision() {
	const response = await fetch(`${PB_URL}/api/health`);
	return response.headers.get('x-canutin-revision');
}

test('every record write replaces the revision, and reading or signing in does not', async () => {
	const rosamund = await seedUser('rosamund');
	const account = await seedAccount({
		name: 'Pocket money',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: rosamund.id
	});
	const admin = await getAdminPB();

	const beforeUpdate = await getRevision();
	expect(beforeUpdate).toBeTruthy();
	await admin.collection('accounts').update(account.id, { name: 'Allowance' });
	const beforeDelete = await getRevision();
	expect(beforeDelete).not.toBe(beforeUpdate);
	await admin.collection('accounts').delete(account.id);
	const beforeCreate = await getRevision();
	expect(beforeCreate).not.toBe(beforeDelete);
	await admin.collection('balanceTypes').create({ name: 'Piggy bank', owner: rosamund.id });
	expect(await getRevision()).not.toBe(beforeCreate);

	// Other tests write at the same time, so try until none did
	await expect(async () => {
		const before = await getRevision();
		const rosamundPB = await getUserPB(rosamund.email);
		await rosamundPB.collection('accounts').getFullList();
		expect(await getRevision()).toBe(before);
	}).toPass();
});
