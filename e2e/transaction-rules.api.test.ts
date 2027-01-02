import { expect, test } from '@playwright/test';

import {
	AccountsBalanceGroupOptions,
	type TransactionLabelsResponse,
	type TransactionsResponse,
	type TypedPocketBase
} from '../src/lib/pocketbase.schema';
import { IMPORT_PATH } from './import.helpers';
import { setPlaidItem, type FakePlaidTransaction } from './plaid.helpers';
import {
	getUserPB,
	listAccountBalances,
	PB_URL,
	pbSend,
	recordExists,
	seedAccount,
	seedAccountShare,
	seedTransaction,
	seedTransactionLabel,
	seedUser,
	updateAccount
} from './pocketbase.helpers';

const PREVIEW_PATH = '/api/canutin/transaction-rules/preview';
const APPLY_PATH = '/api/canutin/transaction-rules/apply';

function seedChecking(owner: string, name: string) {
	return seedAccount({
		name,
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner
	});
}

async function labelsByDescription(pb: TypedPocketBase) {
	const transactions = await pb
		.collection('transactions')
		.getFullList<TransactionsResponse<{ labels?: TransactionLabelsResponse[] }>>({
			expand: 'labels'
		});
	return Object.fromEntries(
		transactions.map(({ description, expand }) => [
			description,
			(expand?.labels ?? []).map(({ name }) => name).sort()
		])
	);
}

async function excludedDescriptions(pb: TypedPocketBase) {
	const transactions = await pb
		.collection('transactions')
		.getFullList({ filter: 'excluded != ""' });
	return transactions.map(({ description }) => description).sort();
}

async function importTransactions(
	email: string,
	transactions: {
		accountName: string;
		description: string;
		labels?: string[];
		value?: number;
		excluded?: boolean;
	}[]
) {
	const response = await pbSend(
		IMPORT_PATH,
		{
			sessionLabel: 'rules',
			transactions: transactions.map((transaction) => ({
				date: '2026-05-10',
				value: -10,
				...transaction
			}))
		},
		email
	);
	expect(response.status).toBe(200);
	return response.json();
}

test('an import adds the label of every active matching rule to new transactions only', async () => {
	const rosaura = await seedUser('rosaura');
	const pb = await getUserPB(rosaura.email);
	const checking = await seedChecking(rosaura.id, 'Checking');
	await seedChecking(rosaura.id, 'Savings');
	const transport = await seedTransactionLabel({ name: 'Transport', owner: rosaura.id });
	const rides = await seedTransactionLabel({ name: 'Rides', owner: rosaura.id });
	const food = await seedTransactionLabel({ name: 'Food', owner: rosaura.id });
	const coffee = await seedTransactionLabel({ name: 'Coffee', owner: rosaura.id });
	const rules = pb.collection('transactionRules');
	const addRule = (rule: Record<string, unknown>) => rules.create({ owner: rosaura.id, ...rule });
	const uberRule = await addRule({ descriptionContains: '  uber ', label: transport.id });
	expect(uberRule.descriptionContains).toBe('uber');
	await addRule({ descriptionContains: 'Uber Trip', account: checking.id, label: rides.id });
	await addRule({ descriptionContains: 'uber', label: food.id, paused: true });
	await addRule({ descriptionContains: '7-eleven #1', label: food.id });
	await addRule({ descriptionContains: '100%_', label: food.id });
	await addRule({ descriptionContains: 'café', label: coffee.id });
	const existing = await seedTransaction({
		account: checking.id,
		owner: rosaura.id,
		date: '2026-05-10T12:00:00.000Z',
		description: 'UBER ONE',
		value: -10
	});

	const rows = [
		{ accountName: 'Checking', description: 'UBER   TRIP 42', labels: ['Transport', 'Bank'] },
		{ accountName: 'Savings', description: 'UBER TRIP 43' },
		{ accountName: 'Checking', description: 'UBER ONE' },
		{ accountName: 'Checking', description: '7-ELEVEN #12' },
		{ accountName: 'Checking', description: '7 ELEVEN 12' },
		{ accountName: 'Checking', description: '100%_ ORGANIC' },
		{ accountName: 'Checking', description: '100 PERCENT' },
		{ accountName: 'Checking', description: 'CAFÉ CENTRAL' }
	];
	const result = await importTransactions(rosaura.email, rows);
	expect(result.transactions).toEqual({ created: 7, existing: 0, skipped: 1 });
	const imported = {
		'UBER   TRIP 42': ['Bank', 'Rides', 'Transport'],
		'UBER TRIP 43': ['Transport'],
		'UBER ONE': [],
		'7-ELEVEN #12': ['Food'],
		'7 ELEVEN 12': [],
		'100%_ ORGANIC': ['Food'],
		'100 PERCENT': [],
		'CAFÉ CENTRAL': ['Coffee']
	};
	expect(await labelsByDescription(pb)).toEqual(imported);

	await addRule({ descriptionContains: 'e', label: food.id });
	const repeated = await importTransactions(rosaura.email, rows);
	expect(repeated.transactions).toEqual({ created: 0, existing: 0, skipped: 8 });
	await pb.collection('transactions').update(existing.id, { notes: 'Yearly' });
	await pb.collection('transactions').create({
		account: checking.id,
		owner: rosaura.id,
		date: '2026-05-11T12:00:00.000Z',
		description: 'UBER TRIP by hand',
		value: -5
	});
	expect(await labelsByDescription(pb)).toEqual({ ...imported, 'UBER TRIP by hand': [] });
});

test('matching rules combine their labels and exclusions without undoing any', async () => {
	const casilda = await seedUser('casilda');
	const pb = await getUserPB(casilda.email);
	const checking = await seedAccount({
		name: 'Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: casilda.id,
		autoCalculated: new Date().toISOString()
	});
	const savings = await seedChecking(casilda.id, 'Savings');
	const card = await seedTransactionLabel({ name: 'Card', owner: casilda.id });
	const rules = pb.collection('transactionRules');
	const addRule = (rule: Record<string, unknown>) => rules.create({ owner: casilda.id, ...rule });
	await addRule({ descriptionContains: 'payment', label: card.id });
	await addRule({ descriptionContains: 'card payment', excludeFromTotals: true });
	const both = await addRule({
		descriptionContains: 'transfer',
		account: checking.id,
		label: card.id,
		excludeFromTotals: true
	});
	await addRule({ descriptionContains: 'grocer', excludeFromTotals: true, paused: true });
	await addRule({ descriptionContains: 'grocer', excludeFromTotals: true, account: savings.id });

	const rows = [
		{ accountName: 'Checking', description: 'CARD PAYMENT', value: -500 },
		{ accountName: 'Checking', description: 'RENT PAYMENT', value: -40 },
		{ accountName: 'Checking', description: 'TRANSFER OUT', value: -300, labels: ['Bank'] },
		{ accountName: 'Savings', description: 'TRANSFER IN', value: 300 },
		{ accountName: 'Checking', description: 'GROCER', value: -7 },
		{ accountName: 'Checking', description: 'REFUND PAYMENT', value: 9, excluded: true }
	];
	const { sessionId, transactions } = await importTransactions(casilda.email, rows);
	expect(transactions).toEqual({ created: 6, existing: 0, skipped: 0 });
	expect(await labelsByDescription(pb)).toEqual({
		'CARD PAYMENT': ['Card'],
		'RENT PAYMENT': ['Card'],
		'TRANSFER OUT': ['Bank', 'Card'],
		'TRANSFER IN': [],
		GROCER: [],
		'REFUND PAYMENT': ['Card']
	});
	const excluded = ['CARD PAYMENT', 'REFUND PAYMENT', 'TRANSFER OUT'];
	expect(await excludedDescriptions(pb)).toEqual(excluded);
	expect((await listAccountBalances(pb, checking.id))[0].value).toBe(-47);

	await rules.update(both.id, { descriptionContains: 'rent', excludeFromTotals: true });
	const repeated = await importTransactions(casilda.email, rows);
	expect(repeated.transactions).toEqual({ created: 0, existing: 0, skipped: 6 });
	expect(await excludedDescriptions(pb)).toEqual(excluded);

	const revert = await pbSend('/api/canutin/import/revert', { sessionId }, casilda.email);
	expect(revert.status).toBe(200);
	expect(await pb.collection('transactions').getFullList()).toEqual([]);
	expect(await rules.getFullList()).toHaveLength(5);
});

test('bank sync labels new posted transactions and leaves later changes alone', async () => {
	const fermin = await seedUser('fermin');
	const pb = await getUserPB(fermin.email);
	const checking = await seedChecking(fermin.id, 'Checking');
	const label = await seedTransactionLabel({ name: 'Rides', owner: fermin.id });
	await pb.collection('transactionRules').create({
		owner: fermin.id,
		descriptionContains: 'uber',
		account: checking.id,
		label: label.id
	});
	await pb.collection('transactionRules').create({
		owner: fermin.id,
		descriptionContains: 'uber',
		excludeFromTotals: true
	});
	await seedTransaction({
		account: checking.id,
		owner: fermin.id,
		date: '2026-05-10T12:00:00.000Z',
		description: 'UBER ADOPTED',
		value: -7
	});

	const publicToken = `public-token-${fermin.id}`;
	const charge = (id: string, description: string, amount: number): FakePlaidTransaction => ({
		account_id: 'fake-checking',
		transaction_id: id,
		date: '2026-05-10',
		name: description,
		original_description: description,
		amount,
		personal_finance_category: { primary: 'TRANSPORTATION' }
	});
	const firstPage = {
		added: [
			charge('ride', 'UBER TRIP', 12),
			charge('adopted', 'UBER ADOPTED', 7),
			{ ...charge('pending', 'UBER PENDING', 9), pending: true },
			charge('parking', 'PARKING', 3)
		]
	};
	const bank = {
		publicToken,
		accounts: [
			{
				account_id: 'fake-checking',
				name: 'Checking',
				mask: '4321',
				type: 'depository',
				subtype: 'checking',
				balances: { current: 100, iso_currency_code: 'USD' }
			}
		]
	};
	await setPlaidItem({ ...bank, transactionPages: [firstPage] });
	const { connectionId } = await (
		await pbSend(
			'/api/canutin/plaid/exchange',
			{ publicToken, institutionName: 'Fake Bank' },
			fermin.email
		)
	).json();
	await pb
		.collection('accounts')
		.update(checking.id, { connection: connectionId, externalId: 'fake-checking' });
	const sync = async () =>
		(await pbSend(`/api/canutin/plaid/connections/${connectionId}/sync`, {}, fermin.email)).json();

	expect(await sync()).toMatchObject({ status: 'completed', failed: 0 });
	expect(await labelsByDescription(pb)).toEqual({
		'UBER TRIP': ['Rides', 'Transportation'],
		'UBER ADOPTED': [],
		PARKING: ['Transportation']
	});
	expect(await excludedDescriptions(pb)).toEqual(['UBER TRIP']);

	const ride = await pb.collection('transactions').getFirstListItem('description = "UBER TRIP"');
	await pb.collection('transactions').update(ride.id, { labels: [], excluded: '' });
	await setPlaidItem({
		...bank,
		transactionPages: [firstPage, { modified: [charge('ride', 'UBER TRIP CHANGED', 15)] }]
	});
	expect(await sync()).toMatchObject({ status: 'completed', created: 0 });
	expect(await labelsByDescription(pb)).toEqual({
		'UBER TRIP CHANGED': [],
		'UBER ADOPTED': [],
		PARKING: ['Transportation']
	});
	expect(await excludedDescriptions(pb)).toEqual([]);
});

test('a label deleted while the bank answers does not cost the transaction', async () => {
	const leocricia = await seedUser('leocricia');
	const pb = await getUserPB(leocricia.email);
	const checking = await seedChecking(leocricia.id, 'Checking');
	const rides = await seedTransactionLabel({ name: 'Rides', owner: leocricia.id });
	const travel = await seedTransactionLabel({ name: 'Travel', owner: leocricia.id });
	const rule = { owner: leocricia.id, descriptionContains: 'uber' };
	await pb.collection('transactionRules').create({ ...rule, label: rides.id });
	await pb.collection('transactionRules').create({ ...rule, label: travel.id });
	const publicToken = `public-token-${leocricia.id}`;
	const bank = {
		publicToken,
		accounts: [],
		transactionPages: [
			{
				added: [
					{
						account_id: 'fake-checking',
						transaction_id: 'ride',
						date: '2026-05-10',
						name: 'UBER TRIP',
						amount: 12,
						personal_finance_category: { primary: 'TRANSPORTATION' }
					}
				]
			}
		]
	};
	await setPlaidItem({ ...bank, holdSync: true });
	const { connectionId } = await (
		await pbSend(
			'/api/canutin/plaid/exchange',
			{ publicToken, institutionName: 'Fake Bank' },
			leocricia.email
		)
	).json();
	await pb
		.collection('accounts')
		.update(checking.id, { connection: connectionId, externalId: 'fake-checking' });

	// The pending session is written right before the bank is asked for transactions
	const sync = pbSend(`/api/canutin/plaid/connections/${connectionId}/sync`, {}, leocricia.email);
	await expect
		.poll(() => pb.collection('importSessions').getFullList())
		.toMatchObject([{ status: 'pending' }]);
	await pb.collection('transactionLabels').delete(rides.id);
	await setPlaidItem(bank);

	expect(await (await sync).json()).toMatchObject({ created: 1, failed: 0 });
	expect(await labelsByDescription(pb)).toEqual({ 'UBER TRIP': ['Transportation', 'Travel'] });
});

test('reverting an import keeps a label while a rule uses it', async () => {
	const eulalia = await seedUser('eulalia');
	const pb = await getUserPB(eulalia.email);
	await seedChecking(eulalia.id, 'Checking');
	const label = await seedTransactionLabel({ name: 'Rides', owner: eulalia.id });
	const rule = await pb
		.collection('transactionRules')
		.create({ owner: eulalia.id, descriptionContains: 'uber', label: label.id, paused: true });
	const { sessionId } = await importTransactions(eulalia.email, [
		{ accountName: 'Checking', description: 'GROCER', labels: ['Groceries'] }
	]);
	expect(await pb.collection('transactionLabels').getFullList()).toHaveLength(2);

	const revert = await pbSend('/api/canutin/import/revert', { sessionId }, eulalia.email);
	expect(revert.status).toBe(200);
	expect(await pb.collection('transactionLabels').getFullList()).toMatchObject([{ id: label.id }]);
	expect(await recordExists('transactionRules', rule.id)).toBe(true);
});

test('deleting the account or label of a rule never leaves it wider or without an action', async () => {
	const ramiro = await seedUser('ramiro');
	const pb = await getUserPB(ramiro.email);
	await seedChecking(ramiro.id, 'Checking');
	const closing = await seedChecking(ramiro.id, 'Closing');
	const rides = await seedTransactionLabel({ name: 'Rides', owner: ramiro.id });
	const food = await seedTransactionLabel({ name: 'Food', owner: ramiro.id });
	const rule = { owner: ramiro.id, descriptionContains: 'uber' };
	const scoped = await pb
		.collection('transactionRules')
		.create({ ...rule, account: closing.id, label: rides.id });
	const labeled = await pb.collection('transactionRules').create({ ...rule, label: food.id });
	const excluding = await pb
		.collection('transactionRules')
		.create({ ...rule, label: food.id, excludeFromTotals: true });

	await pb.collection('accounts').delete(closing.id);
	expect(await recordExists('transactionRules', scoped.id)).toBe(false);
	expect(await recordExists('transactionRules', labeled.id)).toBe(true);

	await pb.collection('transactionLabels').delete(food.id);
	expect(await recordExists('transactionRules', labeled.id)).toBe(false);
	expect(await pb.collection('transactionRules').getOne(excluding.id)).toMatchObject({
		label: '',
		excludeFromTotals: true
	});

	await importTransactions(ramiro.email, [{ accountName: 'Checking', description: 'UBER TRIP' }]);
	expect(await labelsByDescription(pb)).toEqual({ 'UBER TRIP': [] });
});

test('rules and previews stay within what their owner owns', async () => {
	const perla = await seedUser('perla');
	const evaristo = await seedUser('evaristo');
	const perlaPB = await getUserPB(perla.email);
	const evaristoPB = await getUserPB(evaristo.email);
	const shared = await seedChecking(perla.id, 'Shared');
	const own = await seedChecking(evaristo.id, 'Own');
	const perlaLabel = await seedTransactionLabel({ name: 'Perla', owner: perla.id });
	const evaristoLabel = await seedTransactionLabel({ name: 'Evaristo', owner: evaristo.id });
	await seedAccountShare({
		account: shared.id,
		recipient: evaristo.id,
		recipientEmail: evaristo.email,
		grantedBy: perla.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	await seedTransaction({
		account: shared.id,
		owner: perla.id,
		date: '2026-05-10T12:00:00.000Z',
		description: 'UBER SHARED',
		value: -10,
		labels: [perlaLabel.id]
	});
	await seedTransaction({
		account: own.id,
		owner: evaristo.id,
		date: '2026-05-10T12:00:00.000Z',
		description: 'UBER OWN',
		value: -10
	});

	const valid = { owner: evaristo.id, descriptionContains: 'uber', label: evaristoLabel.id };
	const rule = await evaristoPB.collection('transactionRules').create(valid);
	for (const [invalid, status] of [
		[{ label: perlaLabel.id }, 404],
		[{ account: shared.id }, 404],
		[{ label: '' }, 400],
		[{ descriptionContains: ' \u00a0 ' }, 400],
		[{ descriptionContains: 'x'.repeat(257) }, 400]
	] as const) {
		const rules = evaristoPB.collection('transactionRules');
		await expect(
			rules.create({ ...valid, ...invalid }),
			JSON.stringify(invalid)
		).rejects.toMatchObject({ status });
		await expect(rules.update(rule.id, invalid), JSON.stringify(invalid)).rejects.toMatchObject({
			status
		});
	}
	const foreignRule = { ...valid, owner: perla.id, label: perlaLabel.id };
	await expect(evaristoPB.collection('transactionRules').create(foreignRule)).rejects.toMatchObject(
		{ status: 400 }
	);
	await expect(
		evaristoPB.collection('transactionRules').update(rule.id, foreignRule)
	).rejects.toMatchObject({ status: 403 });
	expect(await evaristoPB.collection('transactionRules').getFullList()).toEqual([rule]);

	const perlaRules = perlaPB.collection('transactionRules');
	expect(await perlaRules.getFullList()).toEqual([]);
	await expect(perlaRules.getOne(rule.id)).rejects.toMatchObject({ status: 404 });
	await expect(perlaRules.update(rule.id, { paused: true })).rejects.toMatchObject({ status: 404 });
	await expect(perlaRules.delete(rule.id)).rejects.toMatchObject({ status: 404 });
	await importTransactions(perla.email, [{ accountName: 'Shared', description: 'UBER NEW' }]);
	expect(await labelsByDescription(perlaPB)).toEqual({
		'UBER SHARED': ['Perla'],
		'UBER NEW': []
	});

	const preview = await pbSend(PREVIEW_PATH, { descriptionContains: 'uber' }, evaristo.email);
	expect(await preview.json()).toMatchObject({
		total: 1,
		transactions: [{ description: 'UBER OWN' }]
	});

	// Before accounts and transactions had to share an owner, a transaction could end up on someone
	// else's account
	const moved = await seedChecking(evaristo.id, 'Moved');
	await seedTransaction({
		account: moved.id,
		owner: evaristo.id,
		date: '2026-05-11T12:00:00.000Z',
		description: 'UBER MOVED',
		value: -10
	});
	await updateAccount(moved.id, { owner: perla.id });
	const scoped = await pbSend(PREVIEW_PATH, { descriptionContains: 'uber' }, evaristo.email);
	expect(await scoped.json()).toMatchObject({
		total: 1,
		transactions: [{ description: 'UBER OWN' }]
	});

	const foreign = { descriptionContains: 'uber', account: shared.id };
	expect((await pbSend(PREVIEW_PATH, foreign, evaristo.email)).status).toBe(404);
	expect((await pbSend(PREVIEW_PATH, { descriptionContains: ' ' }, evaristo.email)).status).toBe(
		400
	);
	expect((await fetch(`${PB_URL}${PREVIEW_PATH}`, { method: 'POST' })).status).toBe(401);
});

test('a preview favors different descriptions and changes nothing', async () => {
	const maricruz = await seedUser('maricruz');
	const pb = await getUserPB(maricruz.email);
	const checking = await seedChecking(maricruz.id, 'Checking');
	const savings = await seedChecking(maricruz.id, 'Savings');
	const label = await seedTransactionLabel({ name: 'Rides', owner: maricruz.id });
	const seed = (description: string, day: number, account: string) =>
		seedTransaction({
			account,
			owner: maricruz.id,
			date: `2026-05-${String(day).padStart(2, '0')}T12:00:00.000Z`,
			description,
			value: -day,
			labels: [label.id]
		});
	for (let day = 10; day < 18; day++) await seed('UBER TRIP', day, checking.id);
	await seed('UBER EATS', 2, checking.id);
	await seed('Huber Books', 1, savings.id);
	await seed('LYFT', 20, checking.id);
	const before = await pb.collection('transactions').getFullList({ sort: 'id' });

	const all = await (
		await pbSend(PREVIEW_PATH, { descriptionContains: 'uber', account: '' }, maricruz.email)
	).json();
	expect(all.total).toBe(10);
	expect(all.transactions.map(({ description }: { description: string }) => description)).toEqual([
		'UBER TRIP',
		'UBER TRIP',
		'UBER TRIP',
		'UBER EATS',
		'Huber Books'
	]);
	expect(all.transactions[0].expand).toMatchObject({
		account: { name: 'Checking' },
		labels: [{ name: 'Rides' }]
	});

	const scoped = await (
		await pbSend(PREVIEW_PATH, { descriptionContains: 'uber', account: savings.id }, maricruz.email)
	).json();
	expect(scoped).toMatchObject({ total: 1, transactions: [{ description: 'Huber Books' }] });
	expect(await pb.collection('transactions').getFullList({ sort: 'id' })).toEqual(before);
});

async function previewAndApply(email: string, draft: Record<string, unknown>) {
	const preview = await (await pbSend(PREVIEW_PATH, draft, email)).json();
	const { fingerprint } = preview;
	return { preview, response: await pbSend(APPLY_PATH, { ...draft, fingerprint }, email) };
}

test('applying a draft adds its actions to every match that lacks them and nothing else', async () => {
	const filomena = await seedUser('filomena');
	const stranger = await seedUser('gumersindo');
	const pb = await getUserPB(filomena.email);
	const checking = await seedChecking(filomena.id, 'Checking');
	const savings = await seedChecking(filomena.id, 'Savings');
	const foreign = await seedChecking(stranger.id, 'Foreign');
	const rides = await seedTransactionLabel({ name: 'Rides', owner: filomena.id });
	const bank = await seedTransactionLabel({ name: 'Bank', owner: filomena.id });
	const excludedAt = '2026-01-02 03:04:05.000Z';
	const seed = (account: string, description: string, year: number, more: object) =>
		seedTransaction({
			account,
			owner: filomena.id,
			date: `${year}-03-04T12:00:00.000Z`,
			description,
			value: -10,
			...more
		});
	await seed(checking.id, 'UBER 1', 2019, {});
	await seed(checking.id, 'UBER 2', 2024, { labels: [bank.id] });
	await seed(savings.id, 'UBER 3', 2025, { excluded: excludedAt });
	await seed(savings.id, 'UBER 4', 2025, { labels: [rides.id] });
	await seed(checking.id, 'UBER 5', 2026, { labels: [bank.id, rides.id], excluded: excludedAt });
	await seed(checking.id, 'UBER 6', 2026, {});
	await seed(checking.id, 'LYFT', 2026, {});
	await importTransactions(filomena.email, [{ accountName: 'Checking', description: 'UBER 7' }]);
	const others = await seedTransaction({
		account: foreign.id,
		owner: stranger.id,
		date: '2026-03-04T12:00:00.000Z',
		description: 'UBER FOREIGN',
		value: -10
	});
	const rules = pb.collection('transactionRules');
	const rule = { owner: filomena.id, descriptionContains: 'uber', label: rides.id, paused: true };
	await rules.create(rule);
	const rulesBefore = await rules.getFullList();
	const before = await pb.collection('transactions').getFullList();
	const draft = {
		descriptionContains: 'uber',
		account: '',
		label: rides.id,
		excludeFromTotals: true
	};

	const { preview, response } = await previewAndApply(filomena.email, draft);
	expect(preview).toMatchObject({ total: 7, changes: 6, labelAdditions: 5, exclusions: 5 });
	expect(preview.transactions).toHaveLength(5);
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ updated: 6 });
	expect(await labelsByDescription(pb)).toEqual({
		'UBER 1': ['Rides'],
		'UBER 2': ['Bank', 'Rides'],
		'UBER 3': ['Rides'],
		'UBER 4': ['Rides'],
		'UBER 5': ['Bank', 'Rides'],
		'UBER 6': ['Rides'],
		'UBER 7': ['Rides'],
		LYFT: []
	});
	const after = await pb.collection('transactions').getFullList();
	const find = (list: typeof after, name: string) =>
		list.find(({ description }) => description === name);
	expect(find(after, 'UBER 3')?.excluded).toBe(excludedAt);
	for (const name of ['UBER 5', 'LYFT']) expect(find(after, name)).toEqual(find(before, name));
	expect(after.filter(({ excluded }) => excluded)).toHaveLength(7);
	expect(await rules.getFullList()).toEqual(rulesBefore);
	const strangerPB = await getUserPB(stranger.email);
	expect(await strangerPB.collection('transactions').getOne(others.id)).toEqual(others);

	const spent = { ...draft, fingerprint: preview.fingerprint };
	expect((await pbSend(APPLY_PATH, spent, filomena.email)).status).toBe(409);
	const again = await previewAndApply(filomena.email, draft);
	expect(again.preview).toMatchObject({ total: 7, changes: 0, labelAdditions: 0, exclusions: 0 });
	expect(await again.response.json()).toEqual({ updated: 0 });
	expect(await pb.collection('transactions').getFullList()).toEqual(after);
});

test('applying a draft refuses invalid input and an outdated confirmation', async () => {
	const eustaquia = await seedUser('eustaquia');
	const stranger = await seedUser('hermenegildo');
	const pb = await getUserPB(eustaquia.email);
	const checking = await seedChecking(eustaquia.id, 'Checking');
	const label = await seedTransactionLabel({ name: 'Rides', owner: eustaquia.id });
	const foreignLabel = await seedTransactionLabel({ name: 'Rides', owner: stranger.id });
	const foreignAccount = await seedChecking(stranger.id, 'Foreign');
	const seed = (description: string, labels: string[]) =>
		seedTransaction({
			account: checking.id,
			owner: eustaquia.id,
			date: '2026-03-04T12:00:00.000Z',
			description,
			value: -10,
			labels
		});
	const unlabeled = await seed('UBER 1', []);
	const labeled = await seed('UBER 2', [label.id]);
	const transactions = pb.collection('transactions');
	const draft = { descriptionContains: 'uber', label: label.id };
	const preview = await (await pbSend(PREVIEW_PATH, draft, eustaquia.email)).json();
	const confirmed = { ...draft, fingerprint: preview.fingerprint };

	for (const [invalid, status] of [
		[{ descriptionContains: ' ' }, 400],
		[{ label: '' }, 400],
		[{ label: foreignLabel.id }, 404],
		[{ account: foreignAccount.id }, 404],
		[{ fingerprint: '' }, 409],
		[{ descriptionContains: 'uber 1' }, 409],
		[{ excludeFromTotals: true }, 409]
	] as const) {
		const response = await pbSend(APPLY_PATH, { ...confirmed, ...invalid }, eustaquia.email);
		expect(response.status, JSON.stringify(invalid)).toBe(status);
	}
	expect((await fetch(`${PB_URL}${APPLY_PATH}`, { method: 'POST' })).status).toBe(401);
	expect((await transactions.getOne(unlabeled.id)).labels).toEqual([]);

	await transactions.update(unlabeled.id, { labels: [label.id] });
	await transactions.update(labeled.id, { labels: [] });
	expect((await pbSend(APPLY_PATH, confirmed, eustaquia.email)).status).toBe(409);
	expect((await transactions.getOne(labeled.id)).labels).toEqual([]);

	await transactions.update(unlabeled.id, { labels: [] });
	const savings = await seedChecking(eustaquia.id, 'Savings');
	const exclusion = { ...draft, excludeFromTotals: true };
	for (const edit of [
		{ value: -1000 },
		{ date: '2025-03-04T12:00:00.000Z' },
		{ account: savings.id }
	]) {
		const reviewed = await (await pbSend(PREVIEW_PATH, exclusion, eustaquia.email)).json();
		expect(reviewed).toMatchObject({ total: 2, changes: 2, exclusions: 2 });
		await transactions.update(unlabeled.id, edit);
		const before = await transactions.getFullList();
		const { fingerprint } = reviewed;
		const response = await pbSend(APPLY_PATH, { ...exclusion, fingerprint }, eustaquia.email);
		expect(response.status, JSON.stringify(edit)).toBe(409);
		expect(await transactions.getFullList()).toEqual(before);
	}
	const fresh = await previewAndApply(eustaquia.email, exclusion);
	expect(await fresh.response.json()).toEqual({ updated: 2 });
	expect(await excludedDescriptions(pb)).toEqual(['UBER 1', 'UBER 2']);
});

test('applying a draft recalculates balances for exclusions only and survives a revert', async () => {
	const leandra = await seedUser('leandra');
	const pb = await getUserPB(leandra.email);
	const checking = await seedAccount({
		name: 'Checking',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: leandra.id,
		autoCalculated: new Date().toISOString()
	});
	const label = await seedTransactionLabel({ name: 'Rides', owner: leandra.id });
	const { sessionId } = await importTransactions(leandra.email, [
		{ accountName: 'Checking', description: 'UBER IMPORTED', value: -30 }
	]);
	await pb.collection('transactions').create({
		account: checking.id,
		owner: leandra.id,
		date: '2026-05-11T12:00:00.000Z',
		description: 'UBER MANUAL',
		value: -5
	});
	await pb.collection('transactions').create({
		account: checking.id,
		owner: leandra.id,
		date: '2026-05-11T12:00:00.000Z',
		description: 'PAYROLL',
		value: 100
	});
	const latest = async () => (await listAccountBalances(pb, checking.id))[0].value;
	await expect.poll(latest).toBe(65);
	await pb.collection('accountBalances').create({
		account: checking.id,
		owner: leandra.id,
		asOf: new Date().toISOString(),
		value: 500
	});
	const balances = await listAccountBalances(pb, checking.id);
	expect(balances[0].value).toBe(500);

	// A balance entered by hand stays the newest. Recalculations run in order, so once another account
	// has its own, this one would have had it too.
	const draft = { descriptionContains: 'uber' };
	const labeled = await previewAndApply(leandra.email, { ...draft, label: label.id });
	expect(await labeled.response.json()).toEqual({ updated: 2 });
	expect((await labelsByDescription(pb))['UBER MANUAL']).toEqual(['Rides']);
	const savings = await seedAccount({
		name: 'Savings',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: leandra.id,
		autoCalculated: new Date().toISOString()
	});
	await pb.collection('transactions').create({
		account: savings.id,
		owner: leandra.id,
		date: '2026-05-11T12:00:00.000Z',
		description: 'INTEREST',
		value: 1
	});
	await expect.poll(async () => (await listAccountBalances(pb, savings.id)).length).toBe(1);
	expect(await listAccountBalances(pb, checking.id)).toEqual(balances);

	const excluded = await previewAndApply(leandra.email, { ...draft, excludeFromTotals: true });
	expect(excluded.preview).toMatchObject({ changes: 2, labelAdditions: 0, exclusions: 2 });
	await expect.poll(latest).toBe(100);

	const revert = await pbSend('/api/canutin/import/revert', { sessionId }, leandra.email);
	expect(revert.status).toBe(200);
	expect(await excludedDescriptions(pb)).toEqual(['UBER MANUAL']);
	expect((await labelsByDescription(pb))['UBER MANUAL']).toEqual(['Rides']);
	expect(await latest()).toBe(100);
});
