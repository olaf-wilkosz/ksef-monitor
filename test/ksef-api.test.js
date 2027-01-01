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
	return { auth, client: new KSeFClient(), server };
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
	await assert.rejects(authenticateWithToken('revoked-token', NIP, 'production'), {
		status: 450,
		code: 'AUTH_FAILED_450',
		reason: 'Token unieważniony',
		message: 'Autoryzacja odrzucona: Token unieważniony',
	});
});

test('the login status comes from GET /auth/rev2, not the revision MF switches off on 15.06.2027', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	await login();
	const statusCalls = server.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/auth/'));
	assert.ok(statusCalls.length > 0);
	assert.ok(
		statusCalls.every((c) => c.path.startsWith('/auth/rev2/')),
		statusCalls.map((c) => c.path).join(', '),
	);
});

test('the context identifier type uses the spelling from the OpenAPI enum ("Nip")', async () => {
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

test('refreshing does not move the refresh token expiry (KSeF does not renew it)', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	mock.timers.enable({ apis: ['Date'], now: Date.now() + 3 * DAY });
	try {
		const refreshed = await client.refreshAccessToken(auth.refreshToken, auth.refreshTokenExpiry);
		assert.equal(refreshed.refreshTokenExpiry, auth.refreshTokenExpiry);
	} finally {
		mock.timers.reset();
	}
});

test('a rate-limited query fails with RATE_LIMIT and the Retry-After seconds', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	server.rateLimited = true;
	await assert.rejects(client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 7 * DAY)), {
		status: 429,
		code: 'RATE_LIMIT',
		retryAfter: 120,
	});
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
		invoices: [
			invoice({ nip: NIP, issueDate: daysAgo(3) }),
			invoice({ nip: NIP, issueDate: daysAgo(40) }),
			invoice({ nip: '9999999999', issueDate: daysAgo(3) }),
		],
	});
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 10 * DAY));
	assert.equal(invoices.length, 1);
});

test('a query returns every invoice, not only the first page', async () => {
	const many = Array.from({ length: 600 }, (_, i) => invoice({ nip: NIP, issueDate: daysAgo(60 - (i % 60)) }));
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP, invoices: many });
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 80 * DAY));
	assert.equal(invoices.length, 600);
	const queries = server.calls.filter((c) => c.path === '/invoices/query/metadata');
	assert.deepEqual(
		queries.map((c) => c.query.pageOffset),
		['0', '250', '500'],
	);
	assert.ok(queries.every((c) => c.query.pageSize === '250' && c.query.sortOrder === 'Asc'));
});

test('a truncated result restarts from the last record instead of paging past the cap', async () => {
	const many = Array.from({ length: 30 }, (_, i) => invoice({ nip: NIP, issueDate: daysAgo(40 - i) }));
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP, invoices: many, truncateAt: 20 });
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - 50 * DAY));
	assert.equal(invoices.length, 30);
	const restarted = server.calls.filter((c) => c.path === '/invoices/query/metadata' && c.query.pageOffset === '0');
	assert.ok(restarted.length >= 2, 'the range was narrowed and paging started again');
});

test('the date range stays within the KSeF limit, also on 13 May (#1)', async () => {
	installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	mock.timers.enable({ apis: ['Date'], now: new Date('2026-05-13T12:00:00Z') });
	try {
		await client.queryInvoiceMetadata(auth.accessToken, new Date('2025-01-01T00:00:00Z'));
	} finally {
		mock.timers.reset();
	}
});

test('incremental polling filters by PermanentStorage date and returns the HWM to resume from', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { auth, client } = await login();
	const { hwm } = await client.queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - DAY));
	assert.equal(server.calls.at(-1).body.dateRange.dateType, 'PermanentStorage');
	assert.ok(hwm && Date.parse(hwm) <= Date.now());
});

test('an invoice issued days ago but sent to KSeF after the last poll is found', async () => {
	const lastPoll = new Date(Date.now() - 3_600_000);
	const late = invoice({
		nip: NIP,
		issueDate: daysAgo(5),
		invoicingDate: new Date(Date.now() - 600_000).toISOString(),
	});
	installKsefServer({ ksefToken: TOKEN, nip: NIP, invoices: [late] });
	const { auth, client } = await login();
	const { invoices } = await client.queryInvoiceMetadata(auth.accessToken, lastPoll);
	assert.deepEqual(
		invoices.map((i) => i.ksefNumber),
		[late.ksefNumber],
	);
});

test('an error page instead of JSON gives only the status, a KSeF error gives its code and details', async () => {
	const server = installKsefServer({ ksefToken: TOKEN, nip: NIP });
	const { client } = await login();
	await assert.rejects(client.queryInvoiceMetadata('bad token', new Date()), {
		status: 401,
		code: 401,
		message: 'Wymagane jest uwierzytelnienie.',
	});
	server.unavailable = true;
	await assert.rejects(client.getChallenge(), { status: 503, code: 'HTTP_503', message: 'Błąd HTTP 503' });
});
