// KSeF availability indicator: the outcome of the extension's own requests, kept in storage.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from './helpers/chrome.js';
import { installKsefServer } from './helpers/ksef-server.js';

installChrome();
const storage = await import('../extension/storage.js');
const { observeApiContact, authenticateWithToken } = await import('../extension/ksef-api.js');

const NIP = '1234567890';
const TOKEN = '20260101-EC-0123456789-ABCDEF0123-AB|nip-1234567890|0123456789abcdef';

observeApiContact((contact) => storage.recordKsefContact(contact));

function failFetch(error) {
	globalThis.fetch = async () => {
		throw error;
	};
}
function answerFetch(status) {
	globalThis.fetch = async () => new Response('<html>Bad gateway</html>', { status });
}

beforeEach(async () => {
	await globalThis.chrome.storage.local.remove('ksefStatus');
});

async function statusAfter(promise) {
	await promise.catch(() => {});
	// The observer does not wait for the queued storage writes
	await new Promise((r) => setTimeout(r, 10));
	return storage.getKsefStatus();
}

test('no request yet leaves the status empty', async () => {
	assert.equal(await storage.getKsefStatus(), null);
});

test('a successful login marks KSeF as working and keeps the response time', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const status = await statusAfter(authenticateWithToken(TOKEN, NIP, 'production'));
	assert.equal(typeof status.lastOkAt, 'number');
	assert.equal(typeof status.lastOkMs, 'number');
	assert.equal(status.failingSince, null);
});

test('a revoked token (HTTP 450) is an auth error, not an outage', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const status = await statusAfter(authenticateWithToken('revoked-token', NIP, 'production'));
	assert.ok(status.lastOkAt);
	assert.equal(status.failingSince, null);
});

test('HTTP 401 and 429 mean KSeF answered', async () => {
	for (const code of [401, 429]) {
		answerFetch(code);
		const status = await statusAfter(authenticateWithToken(TOKEN, NIP, 'production'));
		assert.equal(status.failingSince, null, `HTTP ${code}`);
		assert.ok(status.lastOkAt, `HTTP ${code}`);
	}
});

test('a network error, a timeout and HTTP 5xx count as KSeF not answering', async () => {
	const cases = [
		[() => failFetch(new TypeError('Failed to fetch')), 'network'],
		[() => failFetch(Object.assign(new Error('timed out'), { name: 'TimeoutError' })), 'timeout'],
		[() => answerFetch(503), 'server'],
	];
	for (const [arrange, failure] of cases) {
		await globalThis.chrome.storage.local.remove('ksefStatus');
		arrange();
		const status = await statusAfter(authenticateWithToken(TOKEN, NIP, 'production'));
		assert.equal(status.lastFailure, failure);
		assert.equal(typeof status.failingSince, 'number');
		assert.equal(status.lastOkAt, undefined);
	}
});

test('the outage keeps its start time and ends with the next answer', async () => {
	await storage.recordKsefContact({ up: true, at: 1000, ms: 120 });
	await storage.recordKsefContact({ up: false, at: 2000, ms: 30000, failure: 'timeout' });
	await storage.recordKsefContact({ up: false, at: 3000, ms: 5, failure: 'network' });
	let status = await storage.getKsefStatus();
	assert.deepEqual(status, {
		lastOkAt: 1000,
		lastOkMs: 120,
		failingSince: 2000,
		lastFailAt: 3000,
		lastFailure: 'network',
	});

	await storage.recordKsefContact({ up: true, at: 4000, ms: 200 });
	status = await storage.getKsefStatus();
	assert.equal(status.failingSince, null);
	assert.equal(status.lastOkAt, 4000);
	assert.equal(status.lastOkMs, 200);
});

test('a failing observer does not break the request', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	observeApiContact(() => {
		throw new Error('boom');
	});
	try {
		await authenticateWithToken(TOKEN, NIP, 'production');
	} finally {
		observeApiContact((contact) => storage.recordKsefContact(contact));
	}
});
