// Fake KSeF API 2.0 behind globalThis.fetch, written from the official OpenAPI
// (https://api.ksef.mf.gov.pl/docs/v2), not from what the extension sends. Where the
// extension and the spec disagree, the tests show it.
import { readFileSync } from 'node:fs';

const BASE = 'https://api.ksef.mf.gov.pl/v2';
// dateRange limit since API 2.7.1 (production 23.09.2026); it was 3 months before
const RANGE_LIMIT_DAYS = 100;
// HWM trails the current time: invoices stored in the last moment may still be written
const HWM_LAG_MS = 60_000;
const fixture = JSON.parse(readFileSync(new URL('../fixtures/test-certificate.json', import.meta.url), 'utf8'));
const fromB64 = (b64) => Uint8Array.from(Buffer.from(b64, 'base64'));

const privateKey = await crypto.subtle.importKey('pkcs8', fromB64(fixture.privateKeyPkcs8Base64), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['decrypt']);

/** Unsigned JWT with an `exp` claim, enough for the extension to read the expiry. */
function jwt(kind, lifetimeMs) {
	const part = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
	const exp = Math.floor((Date.now() + lifetimeMs) / 1000);
	return `${part({ alg: 'none' })}.${part({ typ: kind, exp, jti: crypto.randomUUID() })}.sig`;
}

const tokenInfo = (kind, lifetimeMs) => ({ token: jwt(kind, lifetimeMs), validUntil: new Date(Date.now() + lifetimeMs).toISOString() });

const json = (status, body, headers = {}) =>
	new Response(body === undefined ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const exception = (status, code, description) =>
	json(status, { exception: { exceptionDetailList: [{ exceptionCode: code, exceptionDescription: description }], serviceCode: 'test', timestamp: new Date().toISOString() } });

const DATE_FIELD = { Issue: 'issueDate', Invoicing: 'invoicingDate', PermanentStorage: 'permanentStorageDate' };

/**
 * @param {object} options
 * @param {string} options.ksefToken  the token the server accepts
 * @param {string} options.nip
 * @param {object[]} [options.invoices]  InvoiceMetadata objects (see invoice())
 * @param {number} [options.truncateAt]  result cap per filter set; the real one is 10 000
 */
export function installKsefServer({ ksefToken, nip, invoices = [], truncateAt = 10_000 }) {
	const state = {
		invoices,
		calls: [],
		challenges: new Map(),
		authOperations: new Map(),
		accessTokens: new Set(),
		refreshTokens: new Set(),
		offline: false,
		unavailable: false,
		tokenRevoked: false,
		tokenRefusal: 'Token unieważniony',
		rateLimited: false,
	};

	const bearer = (req) => req.headers.get('Authorization')?.replace(/^Bearer /, '');

	const routes = {
		'GET /security/public-key-certificates': () =>
			json(200, [
				{
					certificate: fixture.certificateDerBase64,
					certificateId: 'test-cert',
					publicKeyId: 'test-key',
					validFrom: '2026-01-01T00:00:00Z',
					validTo: '2036-01-01T00:00:00Z',
					usage: ['KsefTokenEncryption'],
				},
			]),

		'POST /auth/challenge': () => {
			const challenge = `${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-CR-${crypto.randomUUID().slice(0, 18).toUpperCase()}`;
			const timestampMs = Date.now();
			state.challenges.set(challenge, timestampMs);
			return json(200, { challenge, timestamp: new Date(timestampMs).toISOString(), timestampMs, clientIp: '127.0.0.1' });
		},

		'POST /auth/ksef-token': async (_req, body) => {
			const { challenge, contextIdentifier, encryptedToken } = body ?? {};
			if (!challenge || !contextIdentifier?.type || !contextIdentifier?.value || !encryptedToken) return exception(400, 21405, 'Błąd walidacji danych wejściowych.');
			let plain = '';
			try {
				plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, fromB64(encryptedToken)));
			} catch {
				/* the status check reports it */
			}
			const ok = !state.tokenRevoked && state.challenges.has(challenge) && plain === `${ksefToken}|${state.challenges.get(challenge)}` && contextIdentifier.value === nip;
			const referenceNumber = `20260101-AU-${crypto.randomUUID().slice(0, 18).toUpperCase()}`;
			const authenticationToken = tokenInfo('OperationToken', 15 * 60_000);
			state.authOperations.set(referenceNumber, { ok, token: authenticationToken.token, contextType: contextIdentifier.type, redeemed: false });
			return json(202, { referenceNumber, authenticationToken });
		},

		'POST /auth/token/redeem': (req) => {
			const op = [...state.authOperations.values()].find((o) => o.token === bearer(req));
			if (!op?.ok || op.redeemed) return exception(400, 21301, 'Brak autoryzacji.');
			op.redeemed = true;
			const accessToken = tokenInfo('AccessToken', 15 * 60_000);
			const refreshToken = tokenInfo('RefreshToken', 7 * 24 * 3_600_000);
			state.accessTokens.add(accessToken.token);
			state.refreshTokens.add(refreshToken.token);
			return json(200, { accessToken, refreshToken });
		},

		'POST /auth/token/refresh': (req) => {
			if (!state.refreshTokens.has(bearer(req))) return exception(401, 401, 'Wymagane jest uwierzytelnienie.');
			const accessToken = tokenInfo('AccessToken', 15 * 60_000);
			state.accessTokens.add(accessToken.token);
			return json(200, { accessToken });
		},

		'POST /invoices/query/metadata': (req, body, url) => {
			if (!state.accessTokens.has(bearer(req))) return exception(401, 401, 'Wymagane jest uwierzytelnienie.');
			if (state.rateLimited) return json(429, { status: 429 }, { 'Retry-After': '120' });
			const pageOffset = Number(url.searchParams.get('pageOffset') ?? 0);
			const pageSize = Number(url.searchParams.get('pageSize') ?? 10);
			const sortOrder = url.searchParams.get('sortOrder') ?? 'Asc';
			if (pageSize < 10 || pageSize > 250 || pageOffset < 0) return exception(400, 21405, 'Błąd walidacji danych wejściowych.');
			const { subjectType, dateRange } = body ?? {};
			const field = DATE_FIELD[dateRange?.dateType];
			if (!subjectType || !field || !dateRange.from) return exception(400, 21405, 'Błąd walidacji danych wejściowych.');
			const from = new Date(dateRange.from);
			const to = dateRange.to ? new Date(dateRange.to) : new Date();
			if (to - from > RANGE_LIMIT_DAYS * 24 * 3_600_000) return exception(400, 21405, `'dateRange' must not exceed ${RANGE_LIMIT_DAYS} days.`);

			const hwm = dateRange.dateType === 'PermanentStorage' ? new Date(Math.min(to.getTime(), Date.now() - HWM_LAG_MS)).toISOString() : null;
			const matching = state.invoices
				.filter((inv) => subjectType !== 'Subject2' || inv.buyer.identifier.value === nip)
				.filter((inv) => new Date(inv[field]) >= from && new Date(inv[field]) <= to)
				.sort((a, b) => (sortOrder === 'Desc' ? -1 : 1) * (new Date(a[field]) - new Date(b[field])));
			const reachable = matching.slice(0, truncateAt);
			const page = reachable.slice(pageOffset, pageOffset + pageSize);
			return json(200, {
				// Past the cap there are more results, but only a narrower dateRange reaches them
				hasMore: pageOffset + pageSize < reachable.length || matching.length > truncateAt,
				isTruncated: matching.length > truncateAt,
				permanentStorageHwmDate: hwm,
				invoices: page,
			});
		},
	};

	globalThis.fetch = async (input, init = {}) => {
		const req = new Request(input, init);
		const url = new URL(req.url);
		const path = url.pathname.replace(/^\/v2/, '');
		const body = init.body ? JSON.parse(init.body) : undefined;
		state.calls.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), body });
		if (state.offline) throw new TypeError('Failed to fetch');
		// The proxy in front of KSeF answers with a web page, not JSON
		if (state.unavailable) return new Response('<html><head><META NAME="ROBOTS"></head></html>', { status: 503, headers: { 'Content-Type': 'text/html' } });
		if (!req.url.startsWith(BASE)) return json(404, { error: 'unknown host' });
		const statusMatch = path.match(/^\/auth\/([^/]+)$/);
		if (req.method === 'GET' && statusMatch && state.authOperations.has(statusMatch[1])) {
			const op = state.authOperations.get(statusMatch[1]);
			if (bearer(req) !== op.token) return exception(401, 401, 'Wymagane jest uwierzytelnienie.');
			return json(200, {
				startDate: new Date().toISOString(),
				authenticationMethod: 'Token',
				status: op.ok ? { code: 200, description: 'Uwierzytelnianie zakończone sukcesem' } : { code: 450, description: 'Uwierzytelnianie zakończone niepowodzeniem z powodu błędnego tokenu', details: [state.tokenRefusal] },
			});
		}
		const route = routes[`${req.method} ${path}`];
		return route ? route(req, body, url) : json(404, { error: `no route ${req.method} ${path}` });
	};
	return state;
}

let counter = 0;

/** An InvoiceMetadata object with every field the OpenAPI marks as required. */
export function invoice({ nip, sellerNip = '5260250274', sellerName = 'Dostawca Sp. z o.o.', issueDate, invoicingDate, permanentStorageDate, number } = {}) {
	counter += 1;
	const issued = issueDate ?? '2026-12-01';
	const received = invoicingDate ?? `${issued}T10:00:00.000Z`;
	return {
		ksefNumber: `${sellerNip}-${issued.replaceAll('-', '')}-${String(counter).padStart(12, '0')}-AB`,
		invoiceNumber: number ?? `FV/${counter}/2026`,
		issueDate: issued,
		invoicingDate: received,
		acquisitionDate: received,
		permanentStorageDate: permanentStorageDate ?? received,
		seller: { nip: sellerNip, name: sellerName },
		buyer: { identifier: { type: 'Nip', value: nip }, name: 'Nabywca' },
		netAmount: 100,
		grossAmount: 123,
		vatAmount: 23,
		currency: 'PLN',
		invoicingMode: 'Online',
		invoiceType: 'Vat',
		formCode: { systemCode: 'FA (3)', schemaVersion: '1-0E', value: 'FA' },
		isSelfInvoicing: false,
		hasAttachment: false,
		invoiceHash: 'mFGT0XzHHHzQZG5L0WGG9e0Sw5f4mf7hYAMR+0qNrN8=',
	};
}
