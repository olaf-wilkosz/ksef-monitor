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
await storage.addAccount(NIP, {
	encryptedToken: await encryptToken(TOKEN, PIN),
	companyName: 'Test',
	intervalMs: HOUR,
});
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
	assert.equal((await storage.getInvoiceState(NIP)).recentArchive.length, 0, 'a new invoice is not listed twice');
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

test('sessions of two companies ending together ask for the PIN once', async () => {
	const other = '7777777777';
	await storage.addAccount(other, {
		encryptedToken: await encryptToken(TOKEN, PIN),
		companyName: 'Druga',
		intervalMs: HOUR,
	});
	await restartBrowser();
	await storage.saveAuthState(NIP, {
		...(await storage.getAuthState(NIP)),
		accessToken: null,
		refreshTokenExpiry: 0,
	});
	const asked = () => chrome.notifications.filter((n) => n.id.startsWith('ksef-needs-pin')).length;
	const before = asked();
	await Promise.all([NIP, other].map((nip) => chrome.listeners.alarm({ name: `ksef-poll-${nip}` })));
	assert.equal((await storage.getPollState(NIP)).needsPin, true);
	assert.equal((await storage.getPollState(other)).needsPin, true);
	assert.equal(asked() - before, 1);
	await storage.removeAccount(other);
	await send({ type: 'UNLOCK', pin: PIN });
});

test('an idle computer, a locked screen and a browser restart lock the list, but not polling or the badge', async () => {
	for (const lock of [() => chrome.listeners.idle('idle'), () => chrome.listeners.idle('locked'), restartBrowser]) {
		await send({ type: 'UNLOCK', pin: PIN });
		assert.equal(await storage.isContentUnlocked(), true);
		await lock();
		assert.equal(await storage.isContentUnlocked(), false);
	}
	await chrome.listeners.idle('active');
	assert.equal(await storage.isContentUnlocked(), false, 'coming back does not unlock');

	server.invoices.push(invoice({ nip: NIP, sellerName: 'Tajny Dostawca', invoicingDate: new Date().toISOString() }));
	await poll();
	assert.equal(chrome.badge.text, '2');
});

test('a notification names the seller only while the list is unlocked', async () => {
	const last = () => JSON.stringify(chrome.notifications.filter((n) => n.id.startsWith('ksef-new-invoices')).at(-1));
	assert.match(last(), /1 nowa faktura/);
	assert.doesNotMatch(last(), /Tajny Dostawca/);

	await send({ type: 'UNLOCK', pin: PIN });
	server.invoices.push(invoice({ nip: NIP, sellerName: 'Jawny Dostawca', invoicingDate: new Date().toISOString() }));
	await poll();
	assert.match(last(), /Jawny Dostawca/);
});

test('unlocking again within 15 minutes does not query KSeF', async () => {
	const queries = () => server.calls.filter((c) => c.path === '/invoices/query/metadata').length;
	const before = queries();
	await send({ type: 'UNLOCK', pin: PIN });
	assert.equal(queries(), before);
});

test('the lock time comes from the settings and changing it does not restart the poll alarm', async () => {
	assert.equal(chrome.idleInterval, 30 * 60);
	const alarm = chrome.alarms.get(`ksef-poll-${NIP}`);
	await storage.saveConfig({ ...(await storage.getConfig()), lockAfterMinutes: 15 });
	await send({ type: 'UPDATE_INTERVAL', intervalChanged: false });
	assert.equal(chrome.idleInterval, 15 * 60);
	assert.equal(chrome.alarms.get(`ksef-poll-${NIP}`), alarm);
});

test('without network the poll is tried again after 1, 5 and 15 minutes, logged once and recovers by itself', async () => {
	const retry = () => chrome.alarms.get(`ksef-retry-${NIP}`)?.delayInMinutes;
	const logged = (await storage.getErrorLog()).length;
	server.offline = true;
	const delays = [];
	for (let i = 0; i < 4; i++) {
		await chrome.listeners.alarm({ name: `ksef-retry-${NIP}` });
		delays.push(retry());
	}
	assert.deepEqual(delays, [1, 5, 15, 60]);
	const ps = await pollState();
	assert.equal(ps.needsPin, false);
	assert.equal(ps.backoffUntil, null);
	assert.equal((await storage.getErrorLog()).length, logged + 1);

	server.offline = false;
	await chrome.listeners.alarm({ name: `ksef-retry-${NIP}` });
	assert.equal((await pollState()).transientErrors, 0);
	assert.equal(retry(), undefined);
});

test('an alarm and "Sprawdź teraz" at the same time make one query', async () => {
	const queries = () => server.calls.filter((c) => c.path === '/invoices/query/metadata').length;
	const before = queries();
	await Promise.all([poll(), send({ type: 'POLL_NOW' }), poll()]);
	assert.equal(queries(), before + 1);
});

test('a token saved before 2.0.0 gets its end from the token text, and its end is reminded', async () => {
	await storage.saveConfig({ ...(await storage.getConfig()), notificationsEnabled: true });
	const accounts = (await globalThis.chrome.storage.local.get('accounts')).accounts;
	delete accounts[NIP].tokenValidTo;
	await globalThis.chrome.storage.local.set({ accounts });
	await poll();
	assert.equal((await storage.getAccount(NIP)).tokenValidTo, null, 'this token has no exp segment');

	const reminders = () => chrome.notifications.filter((n) => n.id.startsWith(`ksef-login-ending-${NIP}-`));
	// Noon in 6 days: 6 × 24 h ends a day later when the clock changes in between and it runs after 23:00
	const inSixDays = new Date();
	inSixDays.setDate(inSixDays.getDate() + 6);
	inSixDays.setHours(12, 0, 0, 0);
	await storage.saveAccount(NIP, { tokenValidTo: inSixDays.getTime() });
	await poll();
	assert.equal(reminders().length, 1);
	assert.match(reminders()[0].title, /token wygasa za 6 dni/);
	assert.match(reminders()[0].message, /nowy token/);
	await storage.saveAccount(NIP, { tokenValidTo: null });
});

test('after a 429 the next poll waits for Retry-After only, and neither a click nor a new login skips it', async () => {
	await storage.saveConfig({ ...(await storage.getConfig()), pollIntervalMinutes: 60 });
	server.rateLimited = true;
	await poll();
	server.rateLimited = false;
	const ps = await pollState();
	assert.ok(new Date(ps.backoffUntil) > new Date(), 'the wait is recorded');
	const alarm = chrome.alarms.get(`ksef-poll-${NIP}`);
	const waitMs = alarm.when - Date.now();
	assert.ok(
		waitMs > 119_000 && waitMs <= 121_000,
		`Retry-After of 120 s, not the hour of the interval (${waitMs} ms)`,
	);
	assert.equal(alarm.periodInMinutes, 60);

	await send({ type: 'CLEAR_BACKOFF', nip: NIP });
	assert.equal((await pollState()).backoffUntil, ps.backoffUntil, '"Sprawdź teraz" keeps the wait');
	const calls = server.calls.length;
	await send({ type: 'POLL_NOW', nip: NIP });
	assert.equal(server.calls.length, calls, 'no request to KSeF before the wait is over');

	// The wait is over
	await storage.savePollState(NIP, {
		...(await pollState()),
		backoffUntil: new Date(Date.now() - 1000).toISOString(),
	});
	await poll();
	assert.ok(server.calls.length > calls);
	assert.equal((await pollState()).backoffUntil, null);
});

test('a token KSeF rejects shows "!" at once and polling waits for a new token', async () => {
	server.tokenRevoked = true;
	server.refreshTokens.clear();
	server.accessTokens.clear();
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, accessTokenExpiry: 0 });
	await poll();
	assert.equal((await pollState()).needsNewToken, true);
	assert.equal(chrome.badge.text, '!');
	const calls = server.calls.length;
	await poll();
	assert.equal(server.calls.length, calls);
});

test('a refused new token says why, in the wizard and in the popup', async () => {
	server.tokenRefusal = 'Token poza okresem ważności';
	const tested = await send({ type: 'TEST_TOKEN_PLAIN', token: TOKEN, nip: NIP });
	assert.deepEqual(
		[tested.ok, tested.code, tested.reason],
		[false, 'AUTH_FAILED_450', 'Token poza okresem ważności'],
	);
	const updated = await send({ type: 'UPDATE_TOKEN', token: TOKEN, pin: PIN, nip: NIP });
	assert.equal(updated.ok, false);
	assert.match(updated.error, /^KSeF odrzucił ten token: Token poza okresem ważności\. Termin tokenu/);
});

test('a new token for another company is refused before any login and changes nothing', async () => {
	server.tokenRefusal = null;
	const before = await storage.getAccount(NIP);
	const logins = server.calls.length;
	const otherToken = TOKEN.replace('nip-1234567890', 'nip-5265877635');
	const other = await send({ type: 'UPDATE_TOKEN', token: otherToken, pin: PIN, nip: NIP });
	assert.equal(other.code, 'OTHER_NIP');
	assert.match(other.error, /NIP-u 5265877635, a nie 1234567890/);
	const unknown = await send({ type: 'UPDATE_TOKEN', token: otherToken, pin: PIN, nip: '5265877635' });
	assert.equal(unknown.ok, false);
	assert.equal(server.calls.length, logins, 'KSeF is not contacted');
	assert.deepEqual(await storage.getAccount(NIP), before);
	assert.equal(await storage.getAccount('5265877635'), null);
});

test('a click on a notification opens the popup at its company, or a window where the popup cannot open', async () => {
	const other = '7777777777';
	await storage.addAccount(other, { encryptedToken: null, companyName: 'Druga', intervalMs: HOUR });
	await storage.setActiveNip(other);
	await chrome.listeners.notificationClicked(`ksef-new-invoices-${NIP}-${Date.now()}`);
	assert.equal(await storage.getActiveNip(), NIP);
	assert.equal(chrome.popupsOpened, 1);

	chrome.canOpenPopup = false;
	await chrome.listeners.notificationClicked('ksef-error');
	assert.equal(await storage.getActiveNip(), NIP);
	assert.match(chrome.windowsCreated.at(-1).url, /popup\.html$/);
	await storage.removeAccount(other);
});
