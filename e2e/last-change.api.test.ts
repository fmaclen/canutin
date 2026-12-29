import { expect, test } from '@playwright/test';

import { AccountsBalanceGroupOptions } from '../src/lib/pocketbase.schema';
import {
	getAdminPB,
	getUserPB,
	PB_URL,
	seedAccount,
	seedAccountShare,
	seedTransaction,
	seedUser
} from './pocketbase.helpers';

// Subscribes again on the same connection for every question, as the server then sends the latest
// change its user can read. Other tests writing at the same time change nothing for these users, as long
// as none writes an exchange rate without an owner, which everyone can read.
async function trackLastChange(email: string) {
	const pb = await getUserPB(email);
	const connection = await fetch(`${PB_URL}/api/realtime`);
	const events = connection.body!.pipeThrough(new TextDecoderStream()).getReader();
	let received = '';
	const nextEvent = async () => {
		while (!received.includes('\n\n')) received += (await events.read()).value ?? '';
		const [event, ...rest] = received.split('\n\n');
		received = rest.join('\n\n');
		return JSON.parse(event.split('data:')[1]);
	};
	const { clientId } = await nextEvent();
	const getLastChange = async () => {
		await pb.send('/api/realtime', {
			method: 'POST',
			body: { clientId, subscriptions: ['canutin/subscribed'] }
		});
		return (await nextEvent()).lastChange;
	};

	let previous = await getLastChange();
	return async () => {
		const current = await getLastChange();
		const hasChanged = current !== previous;
		previous = current;
		return hasChanged;
	};
}

test('only a write to something a user can read counts as a change for them', async () => {
	const rosamund = await seedUser('rosamund');
	const percival = await seedUser('percival');
	const admin = await getAdminPB();
	const own = await seedAccount({
		name: 'Pocket money',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: rosamund.id
	});
	const shared = await seedAccount({
		name: 'Family trip',
		balanceGroup: AccountsBalanceGroupOptions.CASH,
		balanceType: 'Checking',
		owner: rosamund.id
	});
	const hasChangedForRosamund = await trackLastChange(rosamund.email);
	const hasChangedForPercival = await trackLastChange(percival.email);

	// Reading and signing in write nothing
	await (await getUserPB(rosamund.email)).collection('accounts').getFullList();
	expect(await hasChangedForRosamund()).toBe(false);

	const purchase = { owner: rosamund.id, date: new Date().toISOString(), value: -20 };
	const privatePurchase = await seedTransaction({
		...purchase,
		account: own.id,
		description: 'Birthday present'
	});
	expect(await hasChangedForRosamund()).toBe(true);
	expect(await hasChangedForPercival()).toBe(false);

	const share = await seedAccountShare({
		account: shared.id,
		recipient: percival.id,
		recipientEmail: percival.email,
		grantedBy: rosamund.id,
		accessRole: 'VIEWER',
		perspective: 'NORMAL',
		includeInNetWorth: true
	});
	expect(await hasChangedForRosamund()).toBe(true);
	expect(await hasChangedForPercival()).toBe(true);

	const ticket = await seedTransaction({
		...purchase,
		account: shared.id,
		description: 'Train tickets'
	});
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('transactions').update(ticket.id, { value: -25 });
	expect(await hasChangedForPercival()).toBe(true);

	// Sharing one account does not reveal activity in the others
	await admin.collection('transactions').update(privatePurchase.id, { value: -30 });
	await admin.collection('accounts').update(own.id, { name: 'Secret savings' });
	expect(await hasChangedForPercival()).toBe(false);

	// Labels, securities and balance types only become visible through a shared record that uses them
	const label = await admin
		.collection('transactionLabels')
		.create({ name: 'Surprise party', owner: rosamund.id });
	const security = await admin
		.collection('securities')
		.create({ name: 'Private fund', symbol: 'PRIV', owner: rosamund.id });
	await admin.collection('balanceTypes').create({ name: 'Rainy day', owner: rosamund.id });
	await admin.collection('securities').update(security.id, { symbol: 'PRVT' });
	expect(await hasChangedForPercival()).toBe(false);
	expect(await hasChangedForRosamund()).toBe(true);
	await admin.collection('transactions').update(ticket.id, { labels: [label.id] });
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('transactionLabels').update(label.id, { name: 'Travel' });
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('balanceTypes').update(shared.balanceType, { name: 'Current' });
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('transactionLabels').delete(label.id);
	expect(await hasChangedForPercival()).toBe(true);

	// Losing sight of a record is a change too
	await admin.collection('transactions').update(ticket.id, { account: own.id });
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('transactions').update(ticket.id, { account: shared.id });
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('transactions').delete(ticket.id);
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('accountShares').delete(share.id);
	expect(await hasChangedForPercival()).toBe(true);
	await admin.collection('accounts').update(shared.id, { name: 'Trip fund' });
	expect(await hasChangedForPercival()).toBe(false);
});
