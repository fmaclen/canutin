import { createHash } from 'node:crypto';
import { expect, test } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	AssetsBalanceGroupOptions
} from '../src/lib/pocketbase.schema';
import {
	DEFAULT_PASSWORD,
	DEMO_EMAIL,
	getAdminPB,
	getUserPB,
	PB_URL,
	recordExists,
	seedAccount,
	seedAccountBalance,
	seedAccountShare,
	seedAsset,
	seedAssetShare,
	seedTransactionLabel,
	seedUser
} from './pocketbase.helpers';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function send(token: string, method: string, path: string, body?: Record<string, unknown>) {
	return fetch(`${PB_URL}${path}`, {
		method,
		headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
		body: body && JSON.stringify(body)
	});
}

async function createKey(session: string, scope: 'read' | 'write') {
	const response = await send(session, 'POST', '/api/canutin/keys', { name: 'Script', scope });
	expect(response.status).toBe(200);
	const { key, secret }: { key: { id: string }; secret: string } = await response.json();
	return { id: key.id, secret };
}

test('a key is shown once, listed without its secret and revoked only by its owner', async () => {
	const imogen = await seedUser('imogen');
	const rufus = await seedUser('rufus');
	const session = (await getUserPB(imogen.email)).authStore.token;
	const otherSession = (await getUserPB(rufus.email)).authStore.token;

	// Scope and expiry are optional and default to a read key that lasts until revoked
	const created = await send(session, 'POST', '/api/canutin/keys', { name: '  Budget script ' });
	expect(created.status).toBe(200);
	expect(created.headers.get('cache-control')).toBe('no-store');
	const { key, secret } = await created.json();
	expect(secret).toMatch(/^canutin_[A-Za-z0-9]{43}$/);
	expect(key).toEqual({
		id: expect.any(String),
		name: 'Budget script',
		scope: 'read',
		expiresAt: '',
		lastUsedAt: '',
		created: expect.stringMatching(ISO_DATE)
	});

	const listed = await send(session, 'GET', '/api/canutin/keys');
	expect(listed.status).toBe(200);
	expect(await listed.json()).toEqual({ items: [key] });

	// Only a digest is stored
	const admin = await getAdminPB();
	const stored = await admin.collection('apiKeys').getOne(key.id);
	expect(stored.digest).toBe(createHash('sha256').update(secret).digest('hex'));
	expect(JSON.stringify(stored)).not.toContain(secret);

	const identity = await send(secret, 'GET', '/api/canutin/whoami');
	expect(await identity.json()).toEqual({ id: imogen.id, scope: 'read' });
	const { items } = await (await send(session, 'GET', '/api/canutin/keys')).json();
	expect(items[0].lastUsedAt).toMatch(ISO_DATE);

	const otherList = await send(otherSession, 'GET', '/api/canutin/keys');
	expect(await otherList.json()).toEqual({ items: [] });
	expect((await send(otherSession, 'DELETE', `/api/canutin/keys/${key.id}`)).status).toBe(404);
	expect((await send(secret, 'GET', '/api/canutin/whoami')).status).toBe(200);

	expect((await send(session, 'DELETE', `/api/canutin/keys/${key.id}`)).status).toBe(204);
	expect((await send(secret, 'GET', '/api/canutin/whoami')).status).toBe(401);
	expect((await send(session, 'DELETE', `/api/canutin/keys/${key.id}`)).status).toBe(404);
});

test('key creation validates its input and needs a signed-in user', async () => {
	const session = (await getUserPB((await seedUser('leontyne')).email)).authStore.token;
	const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
	const valid = await send(session, 'POST', '/api/canutin/keys', {
		name: 'Yearly report',
		scope: 'write',
		expiresAt
	});
	expect(valid.status).toBe(200);
	expect((await valid.json()).key).toMatchObject({ scope: 'write', expiresAt });

	const rejected = [
		['name', { name: '  ' }],
		['name', { name: 'x'.repeat(101) }],
		['scope', { name: 'Script', scope: 'admin' }],
		['expiresAt', { name: 'Script', expiresAt: 'tomorrow' }],
		['expiresAt', { name: 'Script', expiresAt: '2020-01-01T00:00:00.000Z' }]
	] as const;
	for (const [field, body] of rejected) {
		const response = await send(session, 'POST', '/api/canutin/keys', body);
		expect(response.status, JSON.stringify(body)).toBe(400);
		expect((await response.json()).data, JSON.stringify(body)).toHaveProperty(field);
	}

	const admin = (await getAdminPB()).authStore.token;
	for (const method of ['GET', 'POST']) {
		expect((await fetch(`${PB_URL}/api/canutin/keys`, { method })).status).toBe(401);
		expect((await send(admin, method, '/api/canutin/keys')).status).toBe(403);
	}

	// Anyone can open the shared demo account, so it cannot hold keys
	const demo = (await getUserPB(DEMO_EMAIL)).authStore.token;
	expect((await send(demo, 'POST', '/api/canutin/keys', { name: 'Script' })).status).toBe(403);
	expect(await (await send(demo, 'GET', '/api/canutin/keys')).json()).toEqual({ items: [] });
});

test('a read key sees owned and shared records and changes nothing', async () => {
	const octave = await seedUser('octave');
	const sidonie = await seedUser('sidonie');
	const balanceGroup = AccountsBalanceGroupOptions.CASH;
	const owned = await seedAccount({
		name: 'Checking',
		owner: octave.id,
		balanceGroup,
		balanceType: 'Checking'
	});
	const shared = await seedAccount({
		name: 'Joint savings',
		owner: sidonie.id,
		balanceGroup,
		balanceType: 'Savings'
	});
	const hidden = await seedAccount({
		name: 'Private savings',
		owner: sidonie.id,
		balanceGroup,
		balanceType: 'Savings'
	});
	const share = await seedAccountShare({
		account: shared.id,
		recipient: octave.id,
		recipientEmail: octave.email,
		grantedBy: sidonie.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	const balances = [];
	for (const account of [owned, shared, hidden]) {
		balances.push(
			await seedAccountBalance({
				account: account.id,
				owner: account.owner,
				asOf: '2026-02-01 00:00:00.000Z',
				value: 100
			})
		);
	}
	const session = (await getUserPB(octave.email)).authStore.token;
	const { secret } = await createKey(session, 'read');

	const ids = async (path: string) => {
		const response = await send(secret, 'GET', `/api/collections/${path}`);
		expect(response.status, path).toBe(200);
		const { items }: { items: { id: string }[] } = await response.json();
		return items.map((item) => item.id).sort();
	};
	expect(await ids('accounts/records')).toEqual([owned.id, shared.id].sort());
	expect(await ids('latestAccountBalances/records')).toEqual(
		[balances[0].id, balances[1].id].sort()
	);
	expect(await ids('accountShares/records')).toEqual([share.id]);
	expect(
		await ids(`accounts/records?filter=${encodeURIComponent(`owner='${octave.id}'`)}`)
	).toEqual([owned.id]);
	expect(
		await ids(
			`accountBalances/records?sort=account.name&filter=${encodeURIComponent("account.name~'Joint'")}`
		)
	).toEqual([balances[1].id]);

	const view = (id: string) => send(secret, 'GET', `/api/collections/accounts/records/${id}`);
	expect((await view(shared.id)).status).toBe(200);
	expect((await view(hidden.id)).status).toBe(404);
	const expanded = await send(
		secret,
		'GET',
		`/api/collections/accountBalances/records/${balances[1].id}?expand=account`
	);
	expect((await expanded.json()).expand.account.name).toBe('Joint savings');

	const writes = [
		['POST', '/api/collections/accounts/records'],
		['PATCH', `/api/collections/accounts/records/${owned.id}`],
		['DELETE', `/api/collections/accounts/records/${owned.id}`],
		['POST', '/api/canutin/import'],
		['POST', '/api/canutin/import/revert'],
		['POST', '/api/canutin/securities/with-initial-transaction']
	] as const;
	for (const [method, path] of writes) {
		const response = await send(secret, method, path, method === 'DELETE' ? undefined : {});
		expect(response.status, `${method} ${path}`).toBe(403);
	}
	expect(await recordExists('accounts', owned.id)).toBe(true);
});

test('a key reads shares without the recipient email that sessions still get', async () => {
	const amparo = await seedUser('amparo');
	const evert = await seedUser('evert');
	const account = await seedAccount({
		name: 'Mortgage',
		owner: amparo.id,
		balanceGroup: AccountsBalanceGroupOptions.DEBT,
		balanceType: 'Mortgage'
	});
	const asset = await seedAsset({
		name: 'House',
		owner: amparo.id,
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		balanceType: 'Real estate'
	});
	const share = {
		recipient: evert.id,
		recipientEmail: evert.email,
		grantedBy: amparo.id,
		accessRole: 'VIEWER',
		perspective: 'INVERSE',
		includeInNetWorth: true
	} as const;
	const accountShare = await seedAccountShare({ account: account.id, ...share });
	const assetShare = await seedAssetShare({ asset: asset.id, ...share });
	const { recipientEmail, ...visible } = share;

	// The sharer and the recipient both see the share, so both are checked
	for (const user of [amparo, evert]) {
		const session = (await getUserPB(user.email)).authStore.token;
		const { secret } = await createKey(session, 'read');
		const read = async (token: string, path: string) => {
			const response = await send(token, 'GET', `/api/collections/${path}`);
			expect(response.status, path).toBe(200);
			return response.text();
		};
		for (const path of [
			'accountShares/records',
			`accountShares/records/${accountShare.id}`,
			`accountShares/records?fields=recipientEmail,perspective`,
			'assetShares/records',
			`assetShares/records/${assetShare.id}`,
			'accounts/records?expand=accountShares_via_account',
			`assets/records/${asset.id}?expand=assetShares_via_asset`
		]) {
			const seen = await read(secret, path);
			expect(seen, path).toContain('"perspective":"INVERSE"');
			expect(seen, path).not.toContain('recipientEmail');
			expect(await read(session, path), path).toContain(`"recipientEmail":"${recipientEmail}"`);
		}
		expect(
			JSON.parse(await read(secret, `accountShares/records/${accountShare.id}`))
		).toMatchObject({ account: account.id, ...visible });
		const sorted = await send(
			session,
			'GET',
			`/api/collections/accountShares/records?sort=recipientEmail&filter=${encodeURIComponent(`recipientEmail='${recipientEmail}'`)}`
		);
		expect((await sorted.json()).totalItems).toBe(1);
	}
});

test('a write key cannot revert a Plaid sync, while a session still can', async () => {
	const isaura = await seedUser('isaura');
	const admin = await getAdminPB();
	const connection = await admin.collection('plaidConnections').create({
		owner: isaura.id,
		itemId: 'fake-item',
		cursor: 'fake-cursor',
		lastSyncedAt: '2026-02-01 00:00:00.000Z'
	});
	const account = await seedAccount({
		name: 'Checking',
		owner: isaura.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking'
	});
	const syncSession = await admin.collection('importSessions').create({
		label: 'Plaid: Fake bank',
		owner: isaura.id,
		connection: connection.id,
		status: 'completed',
		recordsCreated: 1
	});
	const transaction = await admin.collection('transactions').create({
		owner: isaura.id,
		account: account.id,
		date: '2026-02-01 00:00:00.000Z',
		description: 'Synced groceries',
		value: -20,
		importSession: syncSession.id
	});
	const session = (await getUserPB(isaura.email)).authStore.token;
	const { secret } = await createKey(session, 'write');
	const body = { sessionId: syncSession.id };

	const refused = await send(secret, 'POST', '/api/canutin/import/revert', body);
	expect(refused.status).toBe(403);
	expect(await admin.collection('plaidConnections').getOne(connection.id)).toEqual(connection);
	expect(await admin.collection('importSessions').getOne(syncSession.id)).toEqual(syncSession);
	expect(await recordExists('transactions', transaction.id)).toBe(true);

	const reverted = await send(session, 'POST', '/api/canutin/import/revert', body);
	expect(await reverted.json()).toEqual({ ...body, deleted: 1 });
	expect(await admin.collection('plaidConnections').getOne(connection.id)).toMatchObject({
		cursor: '',
		lastSyncedAt: ''
	});
	await expect(admin.collection('transactions').getOne(transaction.id)).rejects.toMatchObject({
		status: 404
	});

	// Unlinking deletes the connection, so its past syncs hold no sync state and revert like any import
	const pastSync = await admin.collection('importSessions').create({
		label: 'Plaid: Fake bank',
		owner: isaura.id,
		connection: connection.id,
		status: 'completed'
	});
	await admin.collection('plaidConnections').delete(connection.id);
	const past = await send(secret, 'POST', '/api/canutin/import/revert', { sessionId: pastSync.id });
	expect(past.status).toBe(200);
});

test('filters and sorts are judged by the fields they use, not by their text', async () => {
	const jorunn = await seedUser('jorunn');
	const name = `it's owner.email, "connection.status" & recipientEmail`;
	const account = await seedAccount({
		name,
		owner: jorunn.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking'
	});
	const { secret } = await createKey((await getUserPB(jorunn.email)).authStore.token, 'read');
	const search = (filter: string, sort: string) =>
		send(
			secret,
			'GET',
			`/api/collections/accounts/records?${new URLSearchParams({ filter, sort }).toString()}`
		);

	for (const filter of [
		`name = 'it\\'s owner.email, "connection.status" & recipientEmail'`,
		`name ~ "owner.email" // connection.status isn't read here`,
		`(name ~ 'connection.status' && closed = null) || created > @now`
	]) {
		const response = await search(filter, '-created,@random');
		expect(response.status, filter).toBe(200);
		expect((await response.json()).items, filter).toMatchObject([{ id: account.id, name }]);
	}

	// PocketBase's date macros and special sorts are not field paths
	expect((await search('created >= @yearStart && created <= @now', '-@rowid')).status).toBe(200);

	// @request and @collection would reach past the collections an API key can use
	for (const [filter, sort] of [
		["@request.auth.email ~ '@'", ''],
		["@request.auth.id:lower != ''", ''],
		["@collection.users.email ~ '@'", ''],
		["name != '' && @collection.plaidConnections.institutionName ?!= ''", ''],
		["@collection.accountShares:other.recipientEmail ?!= ''", ''],
		['', '@request.auth.email'],
		['', '-created,-@collection.plaidConnections.institutionName'],
		['', '@collection.accountShares.recipientEmail']
	]) {
		const response = await search(filter, sort);
		expect(response.status, filter + sort).toBe(403);
		expect((await response.json()).message, filter + sort).toBe(
			'API keys cannot use this field or relation.'
		);
	}

	// A real path is still refused beside such text, and an unreadable filter never runs
	expect((await search(`name ~ 'owner.email' && connection.status = 'ok'`, '')).status).toBe(403);
	expect((await search(`name ~ 'owner.email`, '')).status).toBe(400);
});

test('a write key changes only what its owner can change', async () => {
	const benedikt = await seedUser('benedikt');
	const oona = await seedUser('oona');
	const account = await seedAccount({
		name: 'Brokerage',
		owner: benedikt.id,
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		balanceType: 'Brokerage'
	});
	const shared = await seedAccount({
		name: 'Family fund',
		owner: oona.id,
		balanceGroup: AccountsBalanceGroupOptions.INVESTMENT,
		balanceType: 'Brokerage'
	});
	await seedAccountShare({
		account: shared.id,
		recipient: benedikt.id,
		recipientEmail: benedikt.email,
		grantedBy: oona.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	const session = (await getUserPB(benedikt.email)).authStore.token;
	const { secret } = await createKey(session, 'write');
	const date = '2026-02-01 00:00:00.000Z';

	const records = '/api/collections/transactions/records';
	const deposit = { owner: benedikt.id, account: account.id, date, description: 'Pay', value: 50 };
	const created = await send(secret, 'POST', records, deposit);
	expect(created.status).toBe(200);
	const { id } = await created.json();
	expect((await send(secret, 'PATCH', `${records}/${id}`, { value: 75 })).status).toBe(200);
	expect((await send(secret, 'DELETE', `${records}/${id}`)).status).toBe(204);

	// Another user's records stay out of reach, shared ones included
	expect((await send(secret, 'POST', records, { ...deposit, owner: oona.id })).status).toBe(400);
	expect((await send(secret, 'POST', records, { ...deposit, account: shared.id })).status).toBe(
		400
	);
	const sharedPath = `/api/collections/accounts/records/${shared.id}`;
	expect((await send(secret, 'PATCH', sharedPath, { name: 'Mine' })).status).toBe(404);
	expect((await send(secret, 'DELETE', sharedPath)).status).toBe(404);

	// Ordinary account edits work, but the bank connection is off limits
	const accountPath = `/api/collections/accounts/records/${account.id}`;
	expect((await send(secret, 'PATCH', accountPath, { name: 'Retirement' })).status).toBe(200);
	for (const field of ['connection', 'externalId', 'externalMask']) {
		const response = await send(secret, 'PATCH', accountPath, { [field]: 'abcdefghijklmno' });
		expect(response.status, field).toBe(403);
	}

	const linked = await send(secret, 'POST', '/api/collections/accounts/records', {
		name: 'Linked checking',
		owner: benedikt.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: account.balanceType,
		connection: 'abcdefghijklmno'
	});
	expect(linked.status).toBe(403);

	const trade = await send(secret, 'POST', '/api/canutin/securities/with-initial-transaction', {
		security: { name: 'Index fund', symbol: 'IDX', owner: benedikt.id },
		transaction: { account: account.id, owner: benedikt.id, date, type: 'buy', description: 'Buy' }
	});
	expect(trade.status).toBe(200);

	const imported = await send(secret, 'POST', '/api/canutin/import', {
		sessionLabel: 'statement',
		transactions: [{ accountName: 'Retirement', date, description: 'Dividend', value: 5 }]
	});
	expect(imported.status).toBe(200);
	const { sessionId, transactions } = await imported.json();
	expect(transactions.created).toBe(1);
	const admin = await getAdminPB();
	const dividend = await admin
		.collection('transactions')
		.getFirstListItem(`importSession='${sessionId}'`);
	const reverted = await send(secret, 'POST', '/api/canutin/import/revert', { sessionId });
	expect(reverted.status).toBe(200);
	expect(await reverted.json()).toEqual({ sessionId, deleted: 1 });
	await expect(admin.collection('transactions').getOne(dividend.id)).rejects.toMatchObject({
		status: 404
	});
	await expect(admin.collection('importSessions').getOne(sessionId)).resolves.toMatchObject({
		status: 'rolled_back'
	});
});

test('records keep their owner whether a session or a key edits them', async () => {
	const lioba = await seedUser('lioba');
	const wendel = await seedUser('wendel');
	const account = await seedAccount({
		name: 'Checking',
		owner: lioba.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking'
	});
	const asset = await seedAsset({
		name: 'Piano',
		owner: lioba.id,
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		balanceType: 'Instrument'
	});
	const label = await seedTransactionLabel({ name: 'Music', owner: lioba.id });
	const session = (await getUserPB(lioba.email)).authStore.token;
	const { secret } = await createKey(session, 'write');
	const admin = await getAdminPB();

	for (const token of [session, secret]) {
		for (const [collection, id] of [
			['accounts', account.id],
			['assets', asset.id],
			['balanceTypes', account.balanceType],
			['transactionLabels', label.id]
		]) {
			const path = `/api/collections/${collection}/records/${id}`;
			expect((await send(token, 'PATCH', path, { owner: wendel.id })).status, path).toBe(400);
			const edited = await send(token, 'PATCH', path, { owner: lioba.id, name: 'Renamed' });
			expect(edited.status, path).toBe(200);
			expect(await admin.collection(collection).getOne(id)).toMatchObject({ owner: lioba.id });
		}
	}
});

test('a write key cannot delete a record along with its bank link, shares or rules', async () => {
	const ottokar = await seedUser('ottokar');
	const fenna = await seedUser('fenna');
	const admin = await getAdminPB();
	const connection = await admin
		.collection('plaidConnections')
		.create({ owner: ottokar.id, itemId: 'fake-item' });
	const newAccount = (name: string) =>
		seedAccount({
			name,
			owner: ottokar.id,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Checking'
		});
	const newAsset = (name: string) =>
		seedAsset({
			name,
			owner: ottokar.id,
			balanceGroup: AssetsBalanceGroupOptions.OTHER,
			balanceType: 'Vehicle'
		});
	const linked = await newAccount('Linked');
	await admin.collection('accounts').update(linked.id, { connection: connection.id });
	// Unlinking keeps the bank's account ID so that the account can be matched again
	const unlinked = await newAccount('Unlinked');
	await admin.collection('accounts').update(unlinked.id, { externalId: 'fake-checking' });
	const sharedAccount = await newAccount('Shared');
	const sharedAsset = await newAsset('Shared van');
	const share = {
		recipient: fenna.id,
		recipientEmail: fenna.email,
		grantedBy: ottokar.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	} as const;
	const accountShare = await seedAccountShare({ account: sharedAccount.id, ...share });
	const assetShare = await seedAssetShare({ asset: sharedAsset.id, ...share });
	const ruleAccount = await newAccount('In a rule');
	const ruleLabel = await seedTransactionLabel({ name: 'Rides', owner: ottokar.id });
	const rules = admin.collection('transactionRules');
	const rule = { owner: ottokar.id, descriptionContains: 'uber', label: ruleLabel.id };
	await rules.create(rule);
	await rules.create({ ...rule, account: ruleAccount.id });
	const ownRules = { filter: `owner='${ottokar.id}'` };
	const rulesBefore = await rules.getFullList(ownRules);
	const plainAccount = await newAccount('Plain');
	const plainAsset = await newAsset('Plain van');
	const plainLabel = await seedTransactionLabel({ name: 'Unused', owner: ottokar.id });

	const session = (await getUserPB(ottokar.email)).authStore.token;
	const { secret } = await createKey(session, 'write');
	const remove = async (token: string, collection: string, id: string) =>
		(await send(token, 'DELETE', `/api/collections/${collection}/records/${id}`)).status;
	const kept = [
		['accounts', linked.id],
		['accounts', unlinked.id],
		['accounts', sharedAccount.id],
		['assets', sharedAsset.id],
		['accounts', ruleAccount.id],
		['transactionLabels', ruleLabel.id]
	];
	for (const [collection, id] of kept) {
		const before = await admin.collection(collection).getOne(id);
		expect(await remove(secret, collection, id), before.name).toBe(403);
		expect(await admin.collection(collection).getOne(id)).toEqual(before);
	}
	expect(await admin.collection('accountShares').getOne(accountShare.id)).toEqual(accountShare);
	expect(await admin.collection('assetShares').getOne(assetShare.id)).toEqual(assetShare);
	expect(await rules.getFullList(ownRules)).toEqual(rulesBefore);

	expect(await remove(secret, 'accounts', plainAccount.id)).toBe(204);
	expect(await remove(secret, 'assets', plainAsset.id)).toBe(204);
	expect(await remove(secret, 'transactionLabels', plainLabel.id)).toBe(204);
	for (const [collection, id] of kept) {
		expect(await remove(session, collection, id)).toBe(204);
	}
	await expect(admin.collection('accountShares').getOne(accountShare.id)).rejects.toMatchObject({
		status: 404
	});
});

test('a write key reverts an import only while nothing it created is linked, shared or in a rule', async () => {
	const tancred = await seedUser('tancred');
	const ysabel = await seedUser('ysabel');
	const admin = await getAdminPB();
	const session = (await getUserPB(tancred.email)).authStore.token;
	const { secret } = await createKey(session, 'write');
	const imported = await send(secret, 'POST', '/api/canutin/import', {
		sessionLabel: 'statement',
		accounts: [{ name: 'Imported', balanceGroup: 'CASH', balanceType: 'Checking' }],
		assets: [{ name: 'Boat', balanceGroup: 'OTHER', balanceType: 'Vehicle' }],
		transactions: [{ accountName: 'Imported', date: '2026-02-01', description: 'Fuel', value: -5 }]
	});
	const { sessionId } = await imported.json();
	const owned = { filter: `importSession='${sessionId}'` };
	const account = await admin.collection('accounts').getFirstListItem(owned.filter);
	const asset = await admin.collection('assets').getFirstListItem(owned.filter);
	const share = {
		recipient: ysabel.id,
		recipientEmail: ysabel.email,
		grantedBy: tancred.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	} as const;
	const snapshot = () =>
		Promise.all([
			admin.collection('importSessions').getOne(sessionId),
			...(['accounts', 'assets', 'transactions'] as const).map((collection) =>
				admin.collection(collection).getFullList(owned)
			),
			admin.collection('accountShares').getFullList({ filter: `grantedBy='${tancred.id}'` }),
			admin.collection('assetShares').getFullList({ filter: `grantedBy='${tancred.id}'` })
		]);
	const refuses = async () => {
		const before = await snapshot();
		const response = await send(secret, 'POST', '/api/canutin/import/revert', { sessionId });
		expect(response.status).toBe(403);
		expect(await snapshot()).toEqual(before);
	};

	await admin.collection('accounts').update(account.id, { externalId: 'fake-checking' });
	await refuses();
	await admin.collection('accounts').update(account.id, { externalId: '' });
	const accountShare = await seedAccountShare({ account: account.id, ...share });
	await refuses();
	await admin.collection('accountShares').delete(accountShare.id);
	const assetShare = await seedAssetShare({ asset: asset.id, ...share });
	await refuses();
	await admin.collection('assetShares').delete(assetShare.id);
	const label = await seedTransactionLabel({ name: 'Rides', owner: tancred.id });
	const rules = admin.collection('transactionRules');
	const rule = await rules.create({
		owner: tancred.id,
		descriptionContains: 'uber',
		account: account.id,
		label: label.id
	});
	await refuses();
	expect(await rules.getOne(rule.id)).toEqual(rule);
	await rules.delete(rule.id);

	const reverted = await send(secret, 'POST', '/api/canutin/import/revert', { sessionId });
	expect(await reverted.json()).toEqual({ sessionId, deleted: 3 });
	const [, ...remaining] = await snapshot();
	expect(remaining).toEqual([[], [], [], [], []]);
});

test('a write key cannot reach credentials, keys, shares, Plaid or live updates', async () => {
	const casimir = await seedUser('casimir');
	const lotte = await seedUser('lotte');
	const account = await seedAccount({
		name: 'Checking',
		owner: casimir.id,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking'
	});
	const asset = await seedAsset({
		name: 'Bicycle',
		owner: casimir.id,
		balanceGroup: AssetsBalanceGroupOptions.OTHER,
		balanceType: 'Vehicle'
	});
	const share = await seedAccountShare({
		account: account.id,
		recipient: lotte.id,
		recipientEmail: lotte.email,
		grantedBy: casimir.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	const admin = await getAdminPB();
	await admin.collection('plaidConnections').create({
		owner: casimir.id,
		itemId: 'fake-item',
		institutionName: 'Fake bank',
		accessToken: 'fake-access-token'
	});
	const session = (await getUserPB(casimir.email)).authStore.token;
	const { id, secret } = await createKey(session, 'write');
	const plaidCollection = await admin.collections.getOne('plaidConnections');

	const accounts = '/api/collections/accounts/records';
	const filter = (expression: string) => `${accounts}?filter=${encodeURIComponent(expression)}`;
	const recipient = { recipientEmail: lotte.email, perspective: 'NORMAL' };
	const denied: [string, string, Record<string, unknown>?][] = [
		['GET', '/api/canutin/keys'],
		['POST', '/api/canutin/keys', { name: 'Second key' }],
		['DELETE', `/api/canutin/keys/${id}`],
		['GET', '/api/collections/apiKeys/records'],
		['POST', '/api/collections/apiKeys/records', {}],

		['GET', '/api/collections/users/records'],
		['GET', `/api/collections/users/records/${casimir.id}`],
		['PATCH', `/api/collections/users/records/${casimir.id}`, { name: 'Renamed' }],
		['DELETE', `/api/collections/users/records/${casimir.id}`],
		['GET', '/api/collections/users/auth-methods'],
		['POST', '/api/collections/users/auth-refresh'],
		[
			'POST',
			'/api/collections/users/auth-with-password',
			{ identity: casimir.email, password: DEFAULT_PASSWORD }
		],
		['POST', '/api/collections/users/request-email-change', { newEmail: `new.${casimir.email}` }],
		['POST', '/api/collections/users/request-password-reset', { email: casimir.email }],
		['POST', '/api/files/token'],

		['POST', '/api/shares/accounts', { accountId: account.id, ...recipient }],
		['POST', '/api/shares/assets', { assetId: asset.id, ...recipient }],
		['POST', '/api/collections/accountShares/records', {}],
		['PATCH', `/api/collections/accountShares/records/${share.id}`, { includeInNetWorth: false }],
		['DELETE', `/api/collections/accountShares/records/${share.id}`],
		['PATCH', '/api/collections/importSessions/records/abcdefghijklmno', {}],

		['GET', '/api/collections/plaidConnections/records'],
		['GET', `/api/collections/${plaidCollection.id}/records`],
		['POST', '/api/canutin/plaid/link-token', {}],
		['POST', '/api/canutin/plaid/exchange', {}],
		['POST', '/api/canutin/plaid/connections/abcdefghijklmno/sync'],
		['DELETE', '/api/canutin/plaid/connections/abcdefghijklmno'],

		['GET', '/api/collections/transactionRules/records'],
		['POST', '/api/collections/transactionRules/records', {}],
		['POST', '/api/canutin/transaction-rules/preview', { descriptionContains: 'uber' }],
		['POST', '/api/canutin/transaction-rules/apply', { descriptionContains: 'uber' }],

		['GET', '/api/realtime'],
		['POST', '/api/realtime', {}],
		[
			'POST',
			'/api/batch',
			{ requests: [{ method: 'DELETE', url: `/api/collections/users/records/${casimir.id}` }] }
		],
		['GET', '/api/settings'],
		['GET', '/api/collections'],
		['GET', '/'],

		// Relations must not lead to the collections denied above
		['GET', `${accounts}?expand=owner`],
		['GET', `${accounts}?expand=balanceType,connection`],
		['GET', `${accounts}?expand=balanceType.owner`],
		['GET', `${accounts}?expand=accountShares_via_account.recipient`],
		['PATCH', `${accounts}/${account.id}?expand=connection`, { name: 'Checking' }],
		['GET', `${accounts}?sort=-connection.institutionName`],
		['GET', filter("connection.institutionName~'Fake'")],
		['GET', filter("name!='' // it's\n && owner.plaidConnections_via_owner.itemId!=''")],
		['GET', filter("owner.APIKEYS_via_owner.name~'Script'")],
		['GET', filter("strftime('%Y', connection.lastSyncedAt)='2026'")],

		// The recipient's email must not leak through a search or an ordering either
		['GET', '/api/collections/accountShares/records?sort=recipientEmail'],
		[
			'GET',
			`/api/collections/accountShares/records?filter=${encodeURIComponent("recipientEmail:lower~'lotte'")}`
		],
		['GET', filter("accountShares_via_account.recipientEmail?~'lotte'")]
	];
	for (const [method, path, body] of denied) {
		const response = await send(secret, method, path, body);
		expect(response.status, `${method} ${path}`).toBe(403);
	}

	// Nothing above took effect, and the public reference stays readable
	await expect(getUserPB(casimir.email)).resolves.toBeTruthy();
	expect(await recordExists('accountShares', share.id)).toBe(true);
	const { items } = await (await send(session, 'GET', '/api/canutin/keys')).json();
	expect(items).toHaveLength(1);
	expect((await send(secret, 'GET', '/api/canutin/skill')).status).toBe(200);
});

test('unknown, expired and orphaned keys are rejected on the next request', async () => {
	const anselm = await seedUser('anselm');
	const session = (await getUserPB(anselm.email)).authStore.token;
	const admin = await getAdminPB();
	const expiring = await createKey(session, 'read');
	const orphaned = await createKey(session, 'read');
	const status = async (token: string, path: string) => (await send(token, 'GET', path)).status;
	const accounts = '/api/collections/accounts/records';

	// A bad key never falls back to anonymous access, not even on a public route
	for (const path of [accounts, '/api/canutin/config']) {
		expect(await status(`canutin_${'x'.repeat(43)}`, path)).toBe(401);
	}

	expect(await status(expiring.secret, accounts)).toBe(200);
	await admin.collection('apiKeys').update(expiring.id, { expiresAt: '2020-01-01 00:00:00.000Z' });
	expect(await status(expiring.secret, accounts)).toBe(401);

	// A new password ends sessions, while keys last until they are revoked
	const password = `${DEFAULT_PASSWORD}-new`;
	await admin.collection('users').update(anselm.id, { password, passwordConfirm: password });
	expect(await status(session, accounts)).toBe(401);
	expect(await status(orphaned.secret, accounts)).toBe(200);
	await admin.collection('users').delete(anselm.id);
	await expect(admin.collection('users').getOne(anselm.id)).rejects.toMatchObject({ status: 404 });
	expect(await status(orphaned.secret, accounts)).toBe(401);
	await expect(admin.collection('apiKeys').getOne(orphaned.id)).rejects.toMatchObject({
		status: 404
	});
});

test('stored keys are out of reach for sessions, relations and live updates', async () => {
	const ragnhild = await seedUser('ragnhild');
	const pb = await getUserPB(ragnhild.email);
	const { id } = await createKey(pb.authStore.token, 'read');

	const keys = pb.collection('apiKeys');
	await expect(keys.getFullList()).rejects.toMatchObject({ status: 403 });
	await expect(keys.getOne(id)).rejects.toMatchObject({ status: 403 });
	await expect(keys.update(id, { scope: 'write' })).rejects.toMatchObject({ status: 403 });
	await expect(keys.delete(id)).rejects.toMatchObject({ status: 403 });
	await expect(
		pb.collection('accounts').getFullList({ filter: "owner.apiKeys_via_owner.name~'Script'" })
	).rejects.toMatchObject({ status: 400 });

	// The account event arrives after the key events would have
	const authorization = pb.authStore.token;
	const connection = new AbortController();
	const stream = await fetch(`${PB_URL}/api/realtime`, {
		headers: { authorization },
		signal: connection.signal
	});
	try {
		if (!stream.body) throw new Error('Realtime response has no body');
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
		const subscriptions = ['apiKeys/*', 'accounts/*'];
		const subscribed = await send(authorization, 'POST', '/api/realtime', {
			clientId,
			subscriptions
		});
		expect(subscribed.status).toBe(204);

		const second = await createKey(authorization, 'read');
		await send(authorization, 'DELETE', `/api/canutin/keys/${second.id}`);
		await seedAccount({
			name: 'Rainy day fund',
			owner: ragnhild.id,
			balanceGroup: AccountsBalanceGroupOptions.CASH,
			balanceType: 'Savings'
		});
		await readUntil('Rainy day fund');
		expect(received).not.toContain('apiKeys');
	} finally {
		// An open stream would outlive a failed assertion.
		connection.abort();
	}
});
