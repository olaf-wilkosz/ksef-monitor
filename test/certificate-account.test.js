// A company that logs in with a KSeF certificate instead of a token, end to end in the service
// worker: the certificate and its key stay behind the PIN like a token, and polling, the PIN,
// session memory and renewal work the same. Tests run in order and share one browser profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { installChrome } from './helpers/chrome.js';
import { CERTIFICATE_REFUSALS, installKsefServer, invoice } from './helpers/ksef-server.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/ksef-certificates.json', import.meta.url), 'utf8'));
const NIP = '5265877635';
const PIN = '1357';
const HOUR = 3_600_000;

const chrome = installChrome();
const server = installKsefServer({ ksefToken: 'unused', nip: NIP });
const storage = await import('../extension/storage.js');
const { encryptToken } = await import('../extension/crypto-utils.js');
const { packCertificateLogin } = await import('../extension/ksef-api.js');
const { readCertificate, readPrivateKey } = await import('../extension/xades.js');
await import('../extension/background.js');

const certificate = readCertificate(fx.ecCertificate);
const secret = packCertificateLogin(certificate.der, await readPrivateKey(fx.ecKey, fx.password));

const send = (message) => new Promise((resolve) => chrome.listeners.message(message, {}, resolve));
const poll = () => chrome.listeners.alarm({ name: `ksef-poll-${NIP}` });
const pollState = () => storage.getPollState(NIP);
const certificateLogins = () => server.calls.filter((c) => c.path === '/auth/xades-signature').length;
const restartBrowser = () => globalThis.chrome.storage.session.clear();

test('the wizard check logs in with the packed certificate and passes on why KSeF refused it', async () => {
	assert.deepEqual(await send({ type: 'TEST_TOKEN_PLAIN', token: secret, nip: NIP }), {
		ok: true,
		message: 'Token prawidłowy. Możesz ustawić PIN.',
	});
	const refused = await send({ type: 'TEST_TOKEN_PLAIN', token: secret, nip: '1234567890' });
	assert.equal(refused.ok, false);
	assert.equal(refused.status, 415);
	assert.equal(refused.reason, 'Brak przypisanych uprawnień');
});

test('the wizard adds a company with a certificate and its last step logs in with it', async () => {
	// Issued today, so it is new whatever the month: the fake's default issue date is fixed
	const now = new Date();
	const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()]
		.map((n) => String(n).padStart(2, '0'))
		.join('-');
	server.invoices.push(
		invoice({ nip: NIP, issueDate: today, invoicingDate: new Date(now.getTime() - HOUR).toISOString() }),
	);
	const added = await send({
		type: 'ADD_ACCOUNT',
		nip: NIP,
		encryptedToken: await encryptToken(secret, PIN),
		companyName: 'Firma z certyfikatem',
		loginMethod: 'certificate',
		certificateValidTo: certificate.notAfter.getTime(),
	});
	assert.deepEqual(added, { ok: true });

	const setup = await send({ type: 'SETUP_TOKEN', nip: NIP, pin: PIN });
	assert.equal(setup.ok, true, setup.error);
	assert.equal(certificateLogins(), 3);
	assert.ok(!server.calls.some((c) => c.path === '/auth/ksef-token'));
	assert.equal(chrome.badge.text, '1');
});

test('the browser profile keeps neither the certificate nor the key in the clear', async () => {
	const account = await storage.getAccount(NIP);
	assert.equal(account.loginMethod, 'certificate');
	assert.equal(account.certificateValidTo, certificate.notAfter.getTime());
	const profile = JSON.stringify(await globalThis.chrome.storage.local.get(null));
	const packed = JSON.parse(secret);
	assert.ok(!profile.includes(packed.certificate.slice(0, 40)), 'certificate (it names the person) is encrypted');
	assert.ok(!profile.includes(packed.privateKey.slice(0, 40)), 'private key is encrypted');
	assert.ok(!profile.includes('TINPL-'));
});

test('a rejected refresh token falls back to the certificate kept since the last PIN', async () => {
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, accessTokenExpiry: 0, refreshToken: 'revoked' });
	const before = certificateLogins();
	await poll();
	assert.equal((await pollState()).needsPin, false);
	assert.equal(certificateLogins(), before + 1);
});

test('after a browser restart and the end of the session, the PIN logs in with the certificate again', async () => {
	await restartBrowser();
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, refreshTokenExpiry: Date.now() - HOUR });
	await poll();
	assert.equal((await pollState()).needsPin, true);
	assert.equal(chrome.badge.text, 'PIN');

	assert.deepEqual(await send({ type: 'UNLOCK', pin: PIN }), { ok: true });
	assert.equal((await pollState()).needsPin, false);
	assert.ok((await storage.getAuthState(NIP)).refreshTokenExpiry > Date.now() + 6 * 24 * HOUR);
});

test('a certificate KSeF refuses stops polling until a new one is given, with the reason logged', async () => {
	server.certificateRefusal = CERTIFICATE_REFUSALS.revoked;
	const auth = await storage.getAuthState(NIP);
	await storage.saveAuthState(NIP, { ...auth, accessToken: null, refreshToken: 'revoked' });
	await poll();

	const ps = await pollState();
	assert.equal(ps.needsNewToken, true);
	assert.match(ps.lastError.message, /Certyfikat odwołany/);
	assert.equal(chrome.badge.text, '!');
	assert.equal((await storage.getErrorLog()).at(-1).code, 'AUTH_FAILED_460');
	assert.match(ps.lastError.advice, /Wygeneruj nowy/, 'the popup shows the advice for a refused certificate');
	const summary = await send({ type: 'GET_ACCOUNTS_SUMMARY' });
	assert.equal(summary.accounts[0].loginMethod, 'certificate');

	const before = certificateLogins();
	await poll();
	assert.equal(certificateLogins(), before, 'no more login attempts with a refused certificate');
	server.certificateRefusal = null;
});

test('a new certificate from the wizard in renew mode replaces the refused one and polling resumes', async () => {
	const wrongPin = await send({
		type: 'UPDATE_TOKEN',
		token: secret,
		pin: '0000',
		nip: NIP,
		loginMethod: 'certificate',
	});
	assert.equal(wrongPin.code, 'INVALID_PIN', 'a single company still checks the PIN against its refused secret');

	server.certificateRefusal = CERTIFICATE_REFUSALS.noPermissions;
	const refused = await send({ type: 'UPDATE_TOKEN', token: secret, pin: PIN, nip: NIP, loginMethod: 'certificate' });
	assert.equal(refused.ok, false);
	assert.equal(refused.status, 415);
	assert.match(refused.error, /KSeF odrzucił ten certyfikat: Brak przypisanych uprawnień\. Właściciel certyfikatu/);
	server.certificateRefusal = null;

	const validTo = certificate.notAfter.getTime();
	const renewed = await send({
		type: 'UPDATE_TOKEN',
		token: secret,
		pin: PIN,
		nip: NIP,
		loginMethod: 'certificate',
		certificateValidTo: validTo,
	});
	assert.deepEqual(renewed, { ok: true });
	const account = await storage.getAccount(NIP);
	assert.equal(account.loginMethod, 'certificate');
	assert.equal(account.certificateValidTo, validTo);
	assert.equal(account.pollState.needsNewToken, false);

	const before = certificateLogins();
	await poll();
	assert.equal((await pollState()).needsNewToken, false);
	assert.ok(certificateLogins() <= before + 1);
	assert.notEqual(chrome.badge.text, '!');
});

test('the end of the certificate is reminded 30, 7 and 1 day before, once each', async () => {
	await storage.saveConfig({ ...(await storage.getConfig()), notificationsEnabled: true });
	const reminders = () => chrome.notifications.filter((n) => n.id.startsWith(`ksef-login-ending-${NIP}-`));
	const endIn = (ms) => storage.saveAccount(NIP, { certificateValidTo: Date.now() + ms });
	// Noon in `days` calendar days: days × 24 h ends a day later when the clock changes in between
	const endInDays = (days) => {
		const end = new Date();
		end.setDate(end.getDate() + days);
		end.setHours(12, 0, 0, 0);
		return endIn(end - Date.now());
	};

	await endIn(40 * 24 * HOUR);
	await poll();
	assert.equal(reminders().length, 0, 'no reminder more than 30 days ahead');

	await endInDays(25);
	await poll();
	await poll();
	assert.equal(reminders().length, 1);
	assert.match(reminders()[0].title, /certyfikat wygasa za 25 dni/);

	await endIn(6 * 24 * HOUR);
	await poll();
	assert.equal(reminders().length, 2);

	// Tomorrow at noon, so the test says "jutro" at any hour it runs
	const noon = new Date();
	noon.setDate(noon.getDate() + 1);
	noon.setHours(12, 0, 0, 0);
	await endIn(noon - Date.now());
	await poll();
	await poll();
	assert.equal(reminders().length, 3);
	assert.match(reminders()[2].title, /certyfikat wygasa jutro/);

	// A new certificate starts the reminders over
	await endIn(25 * 24 * HOUR + HOUR);
	await poll();
	assert.equal(reminders().length, 4);
});
