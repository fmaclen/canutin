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
	const list = (path: string, authorization: string, encoding: string) =>
		fetch(`${PB_URL}/api/collections/${path}`, {
			headers: { authorization, 'accept-encoding': encoding }
		});

	const compressed = await list('accounts/records', userToken, 'gzip, deflate, br');
	expect(compressed.headers.get('content-encoding')).toBe('gzip');
	expect(compressed.headers.get('vary')).toContain('Accept-Encoding');
	const body = await compressed.json();
	expect(body.items).toHaveLength(4);

	for (const encoding of ['identity', 'gzip;q=0', 'br, GZIP; Q=0.000, identity']) {
		const plain = await list('accounts/records', userToken, encoding);
		expect(plain.headers.get('content-encoding')).toBeNull();
		expect(plain.headers.get('vary')).toContain('Accept-Encoding');
		expect(await plain.json()).toEqual(body);
	}
	const leastPreferred = await list('accounts/records', userToken, 'identity, gzip;q=0.01');
	expect(leastPreferred.headers.get('content-encoding')).toBe('gzip');

	// A response of a few bytes only grows when compressed.
	const small = await list('assets/records', userToken, 'gzip');
	expect(small.headers.get('content-encoding')).toBeNull();
	expect(await small.json()).toMatchObject({ items: [], totalItems: 0 });

	const invalid = await list('accounts/records?filter=(', userToken, 'gzip');
	expect(invalid.status).toBe(400);
	expect(invalid.headers.get('content-encoding')).toBeNull();
	expect(await invalid.json()).toMatchObject({ status: 400 });

	// These can be too short to compress, so Vary is what shows compression never applies to them.
	const post = (path: string, payload: Record<string, unknown>) =>
		fetch(`${PB_URL}${path}`, {
			method: 'POST',
			headers: {
				authorization: userToken,
				'accept-encoding': 'gzip',
				'content-type': 'application/json'
			},
			body: JSON.stringify(payload)
		});
	const excluded = {
		'superuser list': await list('accounts/records', adminToken, 'gzip'),
		'anonymous list': await list('accounts/records', '', 'gzip'),
		'single record': await list(`accounts/records/${body.items[0].id}`, userToken, 'gzip'),
		'sign-in': await post('/api/collections/users/auth-with-password', {
			identity: frances.email,
			password: DEFAULT_PASSWORD
		}),
		'session renewal': await post('/api/collections/users/auth-refresh', {}),
		'file token': await post('/api/files/token', {}),
		'Plaid link token': await post('/api/canutin/plaid/link-token', {})
	};
	for (const [name, response] of Object.entries(excluded)) {
		expect(response.status, name).toBe(200);
		expect(response.headers.get('content-encoding'), name).toBeNull();
		expect(response.headers.get('vary') ?? '', name).not.toContain('Accept-Encoding');
	}
});

test('live updates stream uncompressed while the connection stays open', async () => {
	const ottoline = await seedUser('ottoline');
	const authorization = (await getUserPB(ottoline.email)).authStore.token;
	const connection = new AbortController();
	const stream = await fetch(`${PB_URL}/api/realtime`, {
		headers: { authorization, 'accept-encoding': 'gzip' },
		signal: connection.signal
	});
	expect(stream.headers.get('content-type')).toContain('text/event-stream');
	expect(stream.headers.get('content-encoding')).toBeNull();
	if (!stream.body) throw new Error('Realtime response has no body');

	// The server never ends this response, so a buffered message would leave the read hanging.
	const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
	let received = '';
	const readUntil = async (text: string) => {
		while (!received.includes(text)) {
			const { done, value } = await reader.read();
			if (done) throw new Error(`Realtime stream ended before ${text}`);
			received += value;
		}
	};
	await readUntil('"clientId":"');
	const clientId = received.match(/"clientId":"([^"]+)"/)?.[1];
	const subscribed = await fetch(`${PB_URL}/api/realtime`, {
		method: 'POST',
		headers: { authorization, 'content-type': 'application/json' },
		body: JSON.stringify({ clientId, subscriptions: ['accounts/*'] })
	});
	expect(subscribed.status).toBe(204);
	expect(received).not.toContain('Rainy day fund');

	await seedAccount({
		name: 'Rainy day fund',
		owner: ottoline.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Savings'
	});
	await readUntil('Rainy day fund');
	connection.abort();
});
