import { expect, test } from '@playwright/test';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import {
	DEFAULT_PASSWORD,
	getAdminPB,
	getUserPB,
	PB_URL,
	seedAccount,
	seedUser
} from './pocketbase.helpers';

test('only record lists read by regular users are compressed', async () => {
	const frances = await seedUser('frances');
	for (const name of ['Checking', 'Savings', 'Emergency fund', 'Vacation fund']) {
		await seedAccount({
			name,
			owner: frances.id,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking'
		});
	}
	const userToken = (await getUserPB(frances.email)).authStore.token;
	const adminToken = (await getAdminPB()).authStore.token;
	const list = (collection: string, authorization: string, encoding: string) =>
		fetch(`${PB_URL}/api/collections/${collection}/records`, {
			headers: { authorization, 'accept-encoding': encoding }
		});

	const compressed = await list('accounts', userToken, 'gzip');
	const plain = await list('accounts', userToken, 'identity');
	expect(compressed.headers.get('content-encoding')).toBe('gzip');
	expect(plain.headers.get('content-encoding')).toBeNull();
	const body = await plain.json();
	expect(body.items).toHaveLength(4);
	expect(await compressed.json()).toEqual(body);

	// A response of a few bytes only grows when compressed.
	const empty = await list('assets', userToken, 'gzip');
	expect(empty.status).toBe(200);
	expect(empty.headers.get('content-encoding')).toBeNull();

	// Superuser lists include hidden credentials, and sign-in responses carry the session token.
	const admin = await list('accounts', adminToken, 'gzip');
	expect(admin.status).toBe(200);
	expect(admin.headers.get('content-encoding')).toBeNull();
	const signIn = await fetch(`${PB_URL}/api/collections/users/auth-with-password`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', 'accept-encoding': 'gzip' },
		body: JSON.stringify({ identity: frances.email, password: DEFAULT_PASSWORD })
	});
	expect(signIn.status).toBe(200);
	expect(signIn.headers.get('vary')).not.toContain('Accept-Encoding');
});
