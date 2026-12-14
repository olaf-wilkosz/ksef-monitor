// KSeF client against the fake server written from the official OpenAPI.
// Tests marked `todo` describe the behaviour the docs require and the code does not have yet;
// they run but do not fail the suite. Remove `todo` when the fix lands.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { installKsefServer, invoice } from './helpers/ksef-server.js';
import { KSeFClient, authenticateWithToken } from '../extension/ksef-api.js';

const NIP = '1234567890';
const TOKEN = '20260101-EC-0123456789-ABCDEF0123-AB|nip-1234567890|0123456789abcdef';
const DAY = 24 * 3_600_000;
const daysAgo = (n) => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);

async function login(server) {
	const auth = await authenticateWithToken(TOKEN, NIP, 'production');
	return { auth, client: new KSeFClient('production'), server };
}

test('logging in with a KSeF token returns an access token and a 7-day refresh token', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth } = await login();
	assert.match(auth.accessToken, /^ey/);
	assert.ok(auth.refreshToken);
	const days = (auth.refreshTokenExpiry - Date.now()) / DAY;
	assert.ok(days > 6.9 && days <= 7, `refresh token valid for ${days} days`);
	const minutes = (auth.accessTokenExpiry - Date.now()) / 60_000;
	assert.ok(minutes > 14 && minutes <= 15, `access token valid for ${minutes} min`);
});

test('a wrong KSeF token ends in AUTH_FAILED_450', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	await assert.rejects(authenticateWithToken('revoked-token', NIP, 'production'), { status: 450, code: 'AUTH_FAILED_450' });
});

test('the context identifier type uses the spelling from the OpenAPI enum ("Nip")', { todo: 'the extension sends "nip"; production accepts it, the spec lists "Nip"' }, async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	await login();
	assert.equal(server.calls.find((c) => c.path === '/auth/ksef-token').body.contextIdentifier.type, 'Nip');
});

test('refreshing sends the refresh token as a Bearer header and returns a new access token', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	const refreshed = await client.refreshAccessToken(auth.refreshToken);
	const call = server.calls.at(-1);
	assert.equal(call.path, '/auth/token/refresh');
	assert.equal(call.body, undefined);
	assert.notEqual(refreshed.accessToken, auth.accessToken);
	assert.equal(refreshed.refreshToken, auth.refreshToken);
});

test('refreshing does not move the refresh token expiry (KSeF does not renew it)', { todo: 'refreshAccessToken sets the expiry to now + 7 days on every refresh' }, async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * DAY });
	try {
		const refreshed = await client.refreshAccessToken(auth.refreshToken);
		assert.equal(refreshed.refreshTokenExpiry, auth.refreshTokenExpiry);
	} finally {
		mock.timers.reset();
	}
});

test('a rate-limited query fails with RATE_LIMIT and the Retry-After seconds', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	server.rateLimited = true;
	await assert.rejects(client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 7 * DAY)), { status: 429, code: 'RATE_LIMIT', retryAfter: 120 });
});

test('no network gives NETWORK_ERROR', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	server.offline = true;
	await assert.rejects(client.queryInvoiceMetadata(auth.accessToken, new Date()), { code: 'NETWORK_ERROR' });
});

test('a query returns the purchase invoices from the requested period', async () => {
	installKsefServer({
		ksefToken: TOKEN,
		nip: NIP,
		invoices: [invoice({ nip: NIP, issueDate: daysAgo(3) }), invoice({ nip: NIP, issueDate: daysAgo(40) }), invoice({ nip: '9999999999', issueDate: daysAgo(3) })],
	});
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 10 * DAY));
	assert.equal(invoices.length, 1);
});

test('a query returns every invoice, not only the first page of 10', { todo: 'pageOffset/pageSize must go in the URL and the loop must follow hasMore' }, async () => {
	const many = Array.from({ length: 25 }, (_, i) => invoice({ nip: NIP, issueDate: daysAgo(30 - i) }));
	installKsefServer({ ksefToken: TOKEN, nip: NIP, invoices: many });
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 60 * DAY));
	assert.equal(invoices.length, 25);
});

test('the date range never exceeds 3 calendar months, also on 13 May (#1)', { todo: '90 days back from 13 May is 12 February, one day more than 3 months' }, async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	mock.timers.enable({ apis: ['Date'], now: new Date('2026-05-13T12:00:00Z') });
	try {
		await client.queryInvoiceMetadata(auth.accessToken, new Date('2025-01-01T00:00:00Z'));
	} finally {
		mock.timers.reset();
	}
});

test('incremental polling filters by PermanentStorage date, as the MF incremental-download guide requires', { todo: 'the query uses dateType Issue' }, async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - DAY));
	assert.equal(server.calls.at(-1).body.dateRange.dateType, 'PermanentStorage');
});
