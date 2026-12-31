import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from './helpers/chrome.js';
import { invoice } from './helpers/ksef-server.js';

installChrome();
const storage = await import('../extension/storage.js');

const NIP = '1234567890';

test('an invoice from the API keeps its KSeF number, seller and amount', () => {
	const raw = invoice({ nip: NIP, sellerName: 'ACME', sellerNip: '5260250274' });
	const inv = storage.normalizeInvoice(raw);
	assert.equal(inv.id, raw.ksefNumber);
	assert.equal(inv.ksefRef, raw.ksefNumber);
	assert.equal(inv.sellerName, 'ACME');
	assert.equal(inv.sellerNip, '5260250274');
	assert.equal(inv.grossAmount, 123);
	assert.equal(inv.currency, 'PLN');
});

test('the invoice number comes from invoiceNumber, the field the OpenAPI defines', () => {
	const inv = storage.normalizeInvoice(invoice({ nip: NIP, number: 'FV/7/12/2026' }));
	assert.equal(inv.invoiceNumber, 'FV/7/12/2026');
});

test('the invoice date is the issue date, not the date KSeF received it', () => {
	const inv = storage.normalizeInvoice(
		invoice({ nip: NIP, issueDate: '2026-11-28', invoicingDate: '2026-12-02T08:00:00Z' }),
	);
	assert.equal(inv.issueDate, '2026-11-28');
});

test('a poll counts only invoices it has not seen before', async () => {
	await storage.addAccount(NIP, {
		encryptedToken: { ciphertext: 'x', iv: 'y', salt: 'z' },
		companyName: 'Test',
		intervalMs: 3_600_000,
	});
	const first = invoice({ nip: NIP });
	const second = invoice({ nip: NIP });
	assert.equal(await storage.updateInvoices(NIP, [first]), 1);
	assert.equal(await storage.updateInvoices(NIP, [first, second]), 1);
	assert.equal(await storage.updateInvoices(NIP, [first, second]), 0);
	const state = await storage.getInvoiceState(NIP);
	assert.deepEqual(
		state.pendingInvoices.map((i) => i.id),
		[first.ksefNumber, second.ksefNumber],
	);
});

test('marking an invoice as noticed moves it to the archive and undo brings it back', async () => {
	const { pendingInvoices } = await storage.getInvoiceState(NIP);
	const id = pendingInvoices[0].id;
	await storage.markNoticed(NIP, id);
	let state = await storage.getInvoiceState(NIP);
	assert.ok(!state.pendingInvoices.some((i) => i.id === id));
	assert.ok(state.recentArchive.some((i) => i.id === id));
	await storage.undoNoticed(NIP, id);
	state = await storage.getInvoiceState(NIP);
	assert.ok(state.pendingInvoices.some((i) => i.id === id));
});

test('a poll stores the HWM as the next start and keeps the old one when the query returns none', async () => {
	await storage.updateInvoices(NIP, [], '2026-12-01T10:00:00.000Z');
	assert.equal((await storage.getInvoiceState(NIP)).syncCursor, '2026-12-01T10:00:00.000Z');
	await storage.updateInvoices(NIP, [], null);
	assert.equal((await storage.getInvoiceState(NIP)).syncCursor, '2026-12-01T10:00:00.000Z');
});

test('invoices saved before the field fix get their number and issue date on the next poll', async () => {
	const nip = '5555555555';
	await storage.addAccount(nip, {
		encryptedToken: { ciphertext: 'x', iv: 'y', salt: 'z' },
		companyName: 'Stara',
		intervalMs: 3_600_000,
	});
	const raw = invoice({
		nip,
		number: 'FV/1/12/2026',
		issueDate: '2026-11-28',
		invoicingDate: '2026-12-02T08:00:00Z',
	});
	const saved = {
		...storage.normalizeInvoice(raw),
		invoiceNumber: '',
		issueDate: '2026-12-02T08:00:00Z',
		fetchedAt: '2026-12-02T09:00:00.000Z',
	};
	await storage.saveInvoiceState(nip, {
		allSeenIds: [saved.id],
		pendingInvoices: [saved],
		recentArchive: [],
		lastQueryTime: null,
	});
	assert.equal(await storage.updateInvoices(nip, [raw]), 0);
	const [inv] = (await storage.getInvoiceState(nip)).pendingInvoices;
	assert.equal(inv.invoiceNumber, 'FV/1/12/2026');
	assert.equal(inv.issueDate, '2026-11-28');
	assert.equal(inv.fetchedAt, '2026-12-02T09:00:00.000Z');
});

test('refreshing keeps what the user did with each invoice', async () => {
	const nip = '5555555555';
	await storage.addAccount(nip, { encryptedToken: null, companyName: 'Odświeżana', intervalMs: 3_600_000 });
	const today = new Date().toISOString().slice(0, 10);
	const [unread, reviewed, hidden, unknown] = Array.from({ length: 4 }, () => invoice({ nip, issueDate: today }));
	const unreadOld = invoice({ nip, issueDate: '2026-01-05' });
	const unknownOld = invoice({ nip, issueDate: '2026-01-06' });
	const gone = invoice({ nip, issueDate: '2026-01-07' });
	await storage.updateInvoices(nip, [unread, reviewed, hidden, unreadOld, gone], 'hwm-1');
	await storage.markNoticed(nip, reviewed.ksefNumber);
	await storage.markNoticed(nip, hidden.ksefNumber);
	await storage.dismissFromArchive(nip, hidden.ksefNumber);

	const refresh = () => storage.initializeArchive(nip, [unread, reviewed, hidden, unknown, unreadOld, unknownOld]);
	const numbers = (list) => list.map((inv) => inv.id).sort();
	const ids = (...list) => list.map((raw) => raw.ksefNumber).sort();
	for (const round of ['first', 'second']) {
		assert.equal(await refresh(), 4, round);
		const state = await storage.getInvoiceState(nip);
		assert.deepEqual(numbers(state.pendingInvoices), ids(unread, unknown, unreadOld, gone), round);
		assert.deepEqual(numbers(state.recentArchive), ids(reviewed, hidden, unknownOld), round);
		assert.equal(state.syncCursor, 'hwm-1', round);
	}
	assert.equal(await storage.updateInvoices(nip, [gone, hidden]), 0, 'nothing comes back as new afterwards');
	await storage.removeAccount(nip);
});

test('changes made at the same time do not overwrite each other', async () => {
	const nip = '6666666666';
	await storage.addAccount(nip, { encryptedToken: null, companyName: 'Stara nazwa', intervalMs: 3_600_000 });
	const [a, b] = [invoice({ nip }), invoice({ nip })];
	await storage.updateInvoices(nip, [a]);
	await Promise.all([
		storage.markNoticed(nip, a.ksefNumber),
		storage.updateInvoices(nip, [b]),
		storage.saveAccount(nip, { companyName: 'Nowa nazwa' }),
		storage.recordPollSuccess(nip),
	]);
	const state = await storage.getInvoiceState(nip);
	assert.deepEqual(
		state.pendingInvoices.map((i) => i.id),
		[b.ksefNumber],
	);
	assert.deepEqual(
		state.recentArchive.map((i) => i.id),
		[a.ksefNumber],
	);
	assert.equal((await storage.getAccount(nip)).companyName, 'Nowa nazwa');
	assert.ok((await storage.getPollState(nip)).lastSuccessTime);
});

test('a result saved after the NIP was removed does not bring the account back', async () => {
	await storage.removeAccount('6666666666');
	await storage.recordPollSuccess('6666666666');
	assert.equal(await storage.getAccount('6666666666'), null);
});

test('a new NIP shows as new the invoices of this month, whatever an older config says', async () => {
	const nip = '6666666666';
	await storage.saveConfig({ ...(await storage.getConfig()), pendingDaysThreshold: 7 });
	await storage.addAccount(nip, { encryptedToken: null, companyName: 'Nowa', intervalMs: 3_600_000 });
	const day = (d) =>
		`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	const now = new Date();
	const first = invoice({ nip, issueDate: day(new Date(now.getFullYear(), now.getMonth(), 1)) });
	const lastMonth = invoice({ nip, issueDate: day(new Date(now.getFullYear(), now.getMonth(), 0)) });
	assert.equal(await storage.initializeArchive(nip, [first, lastMonth]), 1);
	const state = await storage.getInvoiceState(nip);
	assert.deepEqual(
		state.pendingInvoices.map((inv) => inv.id),
		[first.ksefNumber],
	);
	assert.deepEqual(
		state.recentArchive.map((inv) => inv.id),
		[lastMonth.ksefNumber],
	);
	await storage.removeAccount(nip);
});
