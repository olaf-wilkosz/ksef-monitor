// The service worker end to end: chrome.* and the KSeF API are fakes, the rest is the real code.
// Tests run in order and share one browser profile, like a user over several days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from './helpers/chrome.js';
import { installKsefServer, invoice } from './helpers/ksef-server.js';

const NIP = '1234567890';
const TOKEN = '20260101-EC-0123456789-ABCDEF0123-AB|nip-1234567890|0123456789abcdef';
const PIN = '2468';
const HOUR = 3_600_000;

const chrome = installChrome();
const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
const storage = await import('../extension/storage.js');
const { encryptToken } = await import('../extension/crypto-utils.js');
await storage.addAccount(NIP, { encryptedToken: await encryptToken(TOKEN, PIN), companyName: 'Test', environment: 'production', intervalMs: HOUR });
await import('../extension/background.js');

const send = (message) => new Promise((resolve) => chrome.listeners.message(message, {}, resolve));
const poll = () => chrome.listeners.alarm({ name: `ksef-poll-${NIP}` });
const pollState = () => storage.getPollState(NIP);
/** Closing the browser empties storage.session (access token and the KSeF token from the last PIN). */
const restartBrowser = () => globalThis.chrome.storage.session.clear();

test('a wrong PIN is refused and changes nothing', async () => {
	assert.deepEqual(await send({ type: 'UNLOCK', pin: '0000' }), { ok: false, code: 'INVALID_PIN' });
	assert.equal((await storage.getAuthState(NIP)).refreshToken, null);
});

test('the PIN logs in, polls at once and the badge shows the new invoice', async () => {
	server.invoices.push(invoice({ nip: NIP, invoicingDate: new Date(Date.now() - HOUR).toISOString() }));
	assert.deepEqual(await send({ type: 'UNLOCK', pin: PIN }), { ok: true });
	assert.equal((await pollState()).needsPin, false);
	assert.equal((await storage.getInvoiceState(NIP)).pendingInvoices.length, 1);
	assert.equal(chrome.badge.text, '1');
});

test('after a browser restart polling goes on with the refresh token, without the PIN', async () => {
	await restartBrowser();
	await poll();
	const ps = await pollState();
	assert.equal(ps.needsPin, false);
	assert.ok(ps.lastSuccessTime);
});

test('a rejected refresh token falls back to the KSeF token kept since the last PIN', async () => {
	await send({ type: 'UNLOCK', pin: PIN });
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, accessTokenExpiry: 0, refreshToken: 'revoked' });
	await poll();
	assert.equal((await pollState()).needsPin, false);
	assert.notEqual((await storage.getAuthState(NIP)).refreshToken, 'revoked');
});

test('a day before the session ends, with no PIN since the restart, one reminder comes', async () => {
	await storage.saveConfig({ ...(await storage.getConfig()), notificationsEnabled: true });
	await restartBrowser();
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, refreshTokenExpiry: Date.now() + 12 * HOUR });
	await poll();
	await poll();
	assert.equal(chrome.notifications.filter((n) => n.id === 'ksef-session-ending').length, 1);
});

test('when the session has ended the badge says PIN, and the PIN starts a new 7-day session', async () => {
	await restartBrowser();
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, refreshTokenExpiry: Date.now() - HOUR });
	await poll();
	assert.equal((await pollState()).needsPin, true);
	assert.equal(chrome.badge.text, 'PIN');

	assert.deepEqual(await send({ type: 'UNLOCK', pin: PIN }), { ok: true });
	assert.equal((await pollState()).needsPin, false);
	assert.ok((await storage.getAuthState(NIP)).refreshTokenExpiry > Date.now() + 6 * 24 * HOUR);
	assert.equal(chrome.badge.text, '1');
});
