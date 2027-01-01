/**
 * ksef-api.js – Klient KSeF API 2.0
 *
 * Przepływ autoryzacji tokenem KSeF:
 *   1. GET  /security/public-key-certificates  → certyfikat DER (KsefTokenEncryption)
 *   2. POST /auth/challenge                    → challenge + timestampMs
 *   3. RSA-OAEP encrypt("token|timestampMs")
 *   4. POST /auth/ksef-token                   → authenticationToken + referenceNumber
 *   5. GET  /auth/{referenceNumber}            → polling do status 200
 *   6. POST /auth/token/redeem                 → accessToken JWT + refreshToken
 *   7. POST /invoices/query/metadata           → metadane faktur zakupowych
 *   8. POST /auth/token/refresh                → odświeżenie accessToken
 *
 * Login with a KSeF certificate replaces steps 1, 3 and 4: the AuthTokenRequest document with
 * the challenge is signed (XAdES, xades.js) and sent to POST /auth/xades-signature.
 */

import { b64ToBuf, bufToB64, encryptForKSeF } from './crypto-utils.js';
import { readCertificate, signAuthTokenRequest } from './xades.js';

const BASE_URL = 'https://api.ksef.mf.gov.pl/v2';

// KSeF accepts a dateRange of at most 100 days in UTC (API 2.7.1, production since 23.09.2026;
// before that 3 months). The hour of margin covers a computer clock that runs behind.
export const MAX_RANGE_MS = 100 * 24 * 3_600_000 - 3_600_000;
const REQUEST_TIMEOUT_MS = 30_000;
// The largest page the API allows (10–250)
const PAGE_SIZE = 250;
// One query stays within the 8/s and 16/min limits; 10 pages of 250 cover any realistic poll
const MAX_REQUESTS_PER_QUERY = 10;

// ── Klasa błędu ───────────────────────────────────────────────────────────────

export class KSeFError extends Error {
	constructor(status, code, message, retryAfter = null) {
		super(message);
		this.name = 'KSeFError';
		this.status = status;
		this.code = code;
		this.retryAfter = retryAfter;
		/** Why KSeF refused the login, in its own words (status.details) @type {string | null} */
		this.reason = null;
	}
}

// ── Dostępność KSeF ───────────────────────────────────────────────────────────

/**
 * @typedef {{ up: boolean, at: number, ms: number, failure?: 'timeout' | 'network' | 'server' }} ApiContact
 * up: KSeF answered (any 2xx/4xx, auth errors and 429 included); a timeout, a network error
 * or HTTP 5xx count as KSeF not answering.
 */

/** @type {((contact: ApiContact) => void) | null} */
let contactObserver = null;

/**
 * Lets the background record every request's outcome without the client knowing about storage.
 * @param {((contact: ApiContact) => void) | null} fn
 */
export function observeApiContact(fn) {
	contactObserver = fn;
}

/** @param {ApiContact} contact */
function reportContact(contact) {
	try {
		contactObserver?.(contact);
	} catch {
		/* the indicator must never break a request */
	}
}

// ── HTTP helper ───────────────────────────────────────────────────────────────

async function apiRequest(baseUrl, path, options = {}) {
	const url = baseUrl + path;
	const headers = {
		'Content-Type': 'application/json',
		Accept: 'application/json',
		...(options.headers || {}),
	};

	let res;
	const started = Date.now();
	try {
		res = await fetch(url, {
			method: options.method || 'GET',
			headers,
			// A string is sent as is (the signed XML), an object as JSON
			body:
				typeof options.body === 'string'
					? options.body
					: options.body
						? JSON.stringify(options.body)
						: undefined,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (netErr) {
		const failure = netErr?.name === 'TimeoutError' ? 'timeout' : 'network';
		reportContact({ up: false, at: Date.now(), ms: Date.now() - started, failure });
		throw new KSeFError(
			0,
			'NETWORK_ERROR',
			'Błąd sieci – sprawdź połączenie i dostępność serwera KSeF. Szczegóły: ' + netErr.message,
		);
	}

	const ms = Date.now() - started;
	reportContact(
		res.status >= 500 ? { up: false, at: Date.now(), ms, failure: 'server' } : { up: true, at: Date.now(), ms },
	);

	if (!res.ok) {
		const rawText = await res.text().catch(() => '');
		let body = {};
		try {
			body = JSON.parse(rawText);
		} catch {
			/* ignore */
		}

		if (res.status === 429) {
			const retryAfter = parseInt(res.headers.get('Retry-After') || '3600', 10);
			throw new KSeFError(429, 'RATE_LIMIT', 'Limit zapytań. Retry-After: ' + retryAfter + 's', retryAfter);
		}

		// KSeF errors are { exception: { exceptionDetailList: [{ exceptionCode, exceptionDescription, details }] } }.
		// Anything else (an HTML page from the proxy in front of KSeF) gives only the status.
		const exception = body.exception?.exceptionDetailList?.[0];
		const detail = exception
			? [exception.exceptionDescription, ...(exception.details ?? [])].filter(Boolean).join(' ')
			: body.message || body.description || 'Błąd HTTP ' + res.status;

		throw new KSeFError(res.status, exception?.exceptionCode ?? 'HTTP_' + res.status, detail);
	}

	if (res.status === 204) return null;
	return res.json();
}

// ── Klient KSeF ───────────────────────────────────────────────────────────────

export class KSeFClient {
	baseUrl = BASE_URL;

	// 1. Klucz publiczny MF
	async getPublicKey() {
		let data;
		try {
			data = await apiRequest(this.baseUrl, '/security/public-key-certificates');
		} catch (err) {
			if (err.code === 'NETWORK_ERROR') {
				throw new KSeFError(
					0,
					'NO_KEY',
					'Nie można połączyć się z API KSeF (' +
						this.baseUrl +
						'). ' +
						'Sprawdź środowisko i dostępność serwerów MF.',
				);
			}
			throw err;
		}

		if (!Array.isArray(data) || data.length === 0) {
			throw new KSeFError(0, 'NO_KEY', 'Brak certyfikatów w odpowiedzi API.');
		}

		const cert = data.find((c) => Array.isArray(c.usage) && c.usage.includes('KsefTokenEncryption')) || data[0];

		if (!cert?.certificate) {
			throw new KSeFError(0, 'NO_KEY', "Brak pola 'certificate' w odpowiedzi.");
		}
		return cert.certificate;
	}

	// 2. Challenge
	async getChallenge() {
		return await apiRequest(this.baseUrl, '/auth/challenge', { method: 'POST' });
	}

	// 5. Polling statusu autoryzacji. The rev2 revision (API 2.10.0) has the same statuses as GET
	// /auth/{referenceNumber}, which MF switches off on 15.06.2027
	async waitForAuth(referenceNumber, authToken, maxAttempts = 12) {
		for (let i = 0; i < maxAttempts; i++) {
			const data = await apiRequest(this.baseUrl, '/auth/rev2/' + referenceNumber, {
				headers: { Authorization: 'Bearer ' + authToken },
			});
			const statusCode = data?.status?.code || data?.statusCode || data?.processingCode;

			if (!statusCode || statusCode === 200 || data?.sessionToken || data?.accessToken) {
				return data;
			}
			if (statusCode >= 400) {
				const reason = data?.status?.details?.join(' ') || data?.status?.description || String(statusCode);
				const refused = new KSeFError(
					statusCode,
					'AUTH_FAILED_' + statusCode,
					'Autoryzacja odrzucona: ' + reason,
				);
				refused.reason = reason;
				throw refused;
			}
			if (i < maxAttempts - 1) await sleep(3000);
		}
		throw new KSeFError(0, 'AUTH_TIMEOUT', 'Autoryzacja nie ukończyła się w czasie 36s.');
	}

	// 6. Odbierz access + refresh token
	async redeemToken(authToken, waitResult) {
		const sessionToken = waitResult?.sessionToken?.token || waitResult?.sessionToken || waitResult?.accessToken;
		if (sessionToken && typeof sessionToken === 'string' && sessionToken.startsWith('eyJ')) {
			return {
				accessToken: sessionToken,
				refreshToken: waitResult?.refreshToken?.token || waitResult?.refreshToken || null,
				accessTokenExpiry: getJWTExpiry(sessionToken),
				refreshTokenExpiry: Date.now() + 86_400_000,
			};
		}

		const data = await apiRequest(this.baseUrl, '/auth/token/redeem', {
			method: 'POST',
			headers: { Authorization: 'Bearer ' + authToken },
		});

		const access = data.accessToken?.token || data.accessToken;
		const refresh = data.refreshToken?.token || data.refreshToken;
		return {
			accessToken: access,
			refreshToken: refresh,
			accessTokenExpiry: getJWTExpiry(access),
			refreshTokenExpiry: data.refreshToken?.validUntil
				? new Date(data.refreshToken.validUntil).getTime()
				: Date.now() + 86_400_000,
		};
	}

	// Odświeżenie accessToken
	/**
	 * KSeF returns only a new access token; the refresh token and its expiry stay as they were
	 * (docs: uwierzytelnianie.md). The expiry is kept from the login unless the server sends one.
	 * @param {string} refreshToken
	 * @param {number | null} [refreshTokenExpiry]  ms, as saved at login
	 */
	async refreshAccessToken(refreshToken, refreshTokenExpiry = null) {
		const data = await apiRequest(this.baseUrl, '/auth/token/refresh', {
			method: 'POST',
			headers: { Authorization: 'Bearer ' + refreshToken },
		});
		return {
			accessToken: data.accessToken?.token ?? data.accessToken,
			accessTokenExpiry: data.accessToken?.validUntil
				? new Date(data.accessToken.validUntil).getTime()
				: getJWTExpiry(data.accessToken?.token ?? data.accessToken),
			refreshToken: refreshToken,
			refreshTokenExpiry: data.refreshToken?.validUntil
				? new Date(data.refreshToken.validUntil).getTime()
				: (refreshTokenExpiry ?? getJWTExpiry(refreshToken)),
		};
	}

	// 7. Metadane faktur zakupowych (Subject2 = nabywca)
	//
	// Incremental download as the MF describes it (OpenAPI for POST /invoices/query/metadata,
	// ksef-docs pobieranie-faktur/hwm.md, "scenario 2: up to now"): filter by PermanentStorage
	// date sorted Asc, follow hasMore page by page, and when the 10 000 record cap truncates the
	// result, restart from the last record's date. The caller keeps the returned HWM and starts
	// the next query there; invoices above the HWM may come again and are deduplicated by KSeF number.
	/**
	 * @param {string} accessToken
	 * @param {Date} since  start of the range; clamped to MAX_RANGE_MS back
	 * @returns {Promise<{ invoices: object[], totalCount: number, hwm: string | null }>}
	 */
	async queryInvoiceMetadata(accessToken, since) {
		const oldest = new Date(Date.now() - MAX_RANGE_MS);
		let from = since > oldest ? since : oldest;
		let pageOffset = 0;
		let hwm = null;
		let lastStored = null;
		let complete = false;
		const byNumber = new Map();

		for (let request = 0; request < MAX_REQUESTS_PER_QUERY; request++) {
			const params = new URLSearchParams({
				sortOrder: 'Asc',
				pageOffset: String(pageOffset),
				pageSize: String(PAGE_SIZE),
			});
			const data = await apiRequest(this.baseUrl, `/invoices/query/metadata?${params}`, {
				method: 'POST',
				headers: { Authorization: 'Bearer ' + accessToken },
				body: {
					subjectType: 'Subject2',
					dateRange: { dateType: 'PermanentStorage', from: from.toISOString() },
				},
			});

			const invoices = data?.invoices ?? [];
			for (const inv of invoices) byNumber.set(inv.ksefNumber, inv);
			hwm = data?.permanentStorageHwmDate ?? hwm;
			lastStored = invoices.at(-1)?.permanentStorageDate ?? lastStored;

			if (!data?.hasMore || invoices.length === 0) {
				complete = true;
				break;
			}
			if (data.isTruncated) {
				from = new Date(invoices.at(-1).permanentStorageDate);
				pageOffset = 0;
			} else {
				pageOffset += PAGE_SIZE;
			}
		}

		// Stopped at the request cap: the next query must resume after the last record, not at the HWM
		if (!complete) hwm = lastStored;
		const invoices = [...byNumber.values()];
		return { invoices, totalCount: invoices.length, hwm };
	}
}

// ── Pełny przepływ autoryzacji ────────────────────────────────────────────────

export async function authenticateWithToken(ksefToken, nip) {
	const client = new KSeFClient();
	const derB64 = await client.getPublicKey();
	const challenge = await client.getChallenge();

	// Payload: "token|timestampMs" – Unix timestamp w ms (nie ISO string!)
	// Źródło: CIRFMF/ksef-client-csharp → challenge.Timestamp.ToUnixTimeMilliseconds()
	const tsMs = String(challenge.timestampMs);
	const encryptedToken = await encryptForKSeF(ksefToken, derB64, tsMs);

	const authResponse = await apiRequest(client.baseUrl, '/auth/ksef-token', {
		method: 'POST',
		body: {
			contextIdentifier: { type: 'Nip', value: nip },
			encryptedToken,
			challenge: challenge.challenge,
		},
	});
	return finishLogin(client, authResponse);
}

/**
 * Login with a KSeF certificate (type Authentication) in the context of a NIP. The result is the
 * same as with a token; a refusal comes as KSeFError with the KSeF reason (415 no permissions,
 * 460 certificate error), and a document KSeF cannot accept as HTTP 400 with its description.
 * @param {{ nip: string, certificate: import('./xades.js').KsefCertificate, privateKey: Uint8Array<ArrayBuffer> }} login
 */
export async function authenticateWithCertificate({ nip, certificate, privateKey }) {
	const client = new KSeFClient();
	const { challenge } = await client.getChallenge();
	const signed = await signAuthTokenRequest({ challenge, nip, certificate, privateKey });
	const authResponse = await apiRequest(client.baseUrl, '/auth/xades-signature', {
		method: 'POST',
		headers: { 'Content-Type': 'application/xml' },
		body: signed,
	});
	return finishLogin(client, authResponse);
}

// ── Login secret ──────────────────────────────────────────────────────────────
//
// What the extension keeps behind the PIN (and in session memory after it) to log in again:
// a KSeF token as it is, or a KSeF certificate with its decrypted key packed as JSON. Both open
// the same session, so the PIN, the session memory and the session renewal treat them alike.

/**
 * @param {Uint8Array} certificateDer
 * @param {Uint8Array} pkcs8  the private key, already decrypted with its password
 */
export function packCertificateLogin(certificateDer, pkcs8) {
	return JSON.stringify({ certificate: bufToB64(certificateDer), privateKey: bufToB64(pkcs8) });
}

/** @param {string} secret */
export const isCertificateLogin = (secret) => secret.startsWith('{');

/** Logs in with a login secret, whichever method it holds. */
export async function authenticate(secret, nip) {
	if (!isCertificateLogin(secret)) return authenticateWithToken(secret, nip);
	const packed = JSON.parse(secret);
	return authenticateWithCertificate({
		nip,
		certificate: readCertificate(b64ToBuf(packed.certificate)),
		privateKey: new Uint8Array(b64ToBuf(packed.privateKey)),
	});
}

/**
 * Whether KSeF refused the login secret itself, so trying again cannot help: 450 (token),
 * 415 (the certificate owner has no permissions in the NIP) or 460 (certificate error).
 */
export const isLoginRefusal = (err) => err instanceof KSeFError && [415, 450, 460].includes(err.status);

/** Steps 5 and 6, common to every login method. */
async function finishLogin(client, authResponse) {
	const authTokenObj = authResponse.authenticationToken || authResponse.authToken;
	const authToken =
		authTokenObj && typeof authTokenObj === 'object'
			? authTokenObj.token || authTokenObj.value || String(authTokenObj)
			: authTokenObj;
	const refNo = authResponse.referenceNumber;

	const waitResult = await client.waitForAuth(refNo, authToken);
	return await client.redeemToken(authToken, waitResult);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function sleep(ms) {
	return new Promise((r) => setTimeout(r, ms));
}

function getJWTExpiry(jwt) {
	try {
		const payload = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
		return payload.exp ? payload.exp * 1000 : Date.now() + 900_000;
	} catch {
		return Date.now() + 900_000;
	}
}
