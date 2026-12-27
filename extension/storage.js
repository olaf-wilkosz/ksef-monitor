/**
 * storage.js – warstwa dostępu do chrome.storage.local
 *
 * Schemat v1.1 (multi-NIP):
 *
 *   accounts: {
 *     [nip: string]: {
 *       encryptedToken:  { ciphertext, iv, salt } – the login secret under the PIN: a KSeF token,
 *                        or a KSeF certificate with its key (packCertificateLogin in ksef-api.js)
 *       loginMethod:     'token' | 'certificate' (absent before 2.0.0: token)
 *       certificateValidTo: ms – end of the certificate's validity, for the reminder; the
 *                        certificate itself (it names the person) stays encrypted
 *       tokenValidTo:    ms | null – end of the token, from its exp segment (null: the token does not
 *                        say; absent: saved before 2.0.0, read from the token after the next PIN)
 *       companyName:     string | null
 *       pollOffset:      number   – ms offset od pełnej godziny (rozłożenie pollingu)
 *       authState:       { refreshToken, refreshTokenExpiry }
 *       pollState:       { lastPollTime, lastSuccessTime, consecutiveErrors, transientErrors, backoffUntil, needsPin, needsNewToken, lastError,
 *                          loginReminder: { validTo, days } – the last reminder sent for the end of the token or certificate }
 *       invoiceState:    { allSeenIds, pendingInvoices, recentArchive, lastQueryTime, syncCursor }
 *                        syncCursor: PermanentStorage HWM from the last query, where the next one starts
 *     }
 *   }
 *   activeNip:   string | null
 *   config:      { pollIntervalMinutes, notificationsEnabled, pendingDaysThreshold, lockAfterMinutes }
 *   pinLockout:  { attempts, lockedUntil }
 *   errorLog:    Array<{ time, code, message }>
 *   archiveUndoBuffer: { nip, invoice } | null
 *   ksefStatus:  { lastOkAt, lastOkMs, failingSince, lastFailAt, lastFailure } – availability of KSeF
 *                seen in the extension's own requests (no extra host); absent until the first request
 *
 * Migracja v0.x/v1.0.x → v1.1:
 *   Stare klucze (encryptedToken, authState, pollState, invoiceState) przepisywane
 *   do accounts[nip] przy pierwszym starcie.
 */

const KEYS = {
	ACCOUNTS: 'accounts',
	ACTIVE_NIP: 'activeNip',
	CONFIG: 'config',
	ERROR_LOG: 'errorLog',
	ARCHIVE_UNDO_BUFFER: 'archiveUndoBuffer',
	PIN_LOCKOUT: 'pinLockout',
	KSEF_STATUS: 'ksefStatus',
	// Legacy keys (v1.0.x) – używane tylko przy migracji
	_ENCRYPTED_TOKEN: 'encryptedToken',
	_AUTH_STATE: 'authState',
	_POLL_STATE: 'pollState',
	_INVOICE_STATE: 'invoiceState',
};

const ARCHIVE_TTL_MS = 100 * 24 * 60 * 60 * 1000; // as far back as KSeF lets one query reach

// ─── Primitives ───────────────────────────────────────────────────────────────

/** @returns {Promise<any>} */
async function get(key) {
	const result = await chrome.storage.local.get(key);
	return result[key] ?? null;
}

async function set(key, value) {
	await chrome.storage.local.set({ [key]: value });
}

async function remove(key) {
	await chrome.storage.local.remove(key);
}

// ─── Migracja v1.0.x → v1.1 ──────────────────────────────────────────────────

/**
 * Sprawdza czy dane są w starym formacie i przepisuje do accounts[nip].
 * Wywołać raz przy starcie background.js przed jakimkolwiek odczytem.
 */
export async function migrateToMultiNip() {
	const accounts = await get(KEYS.ACCOUNTS);
	if (accounts !== null) return; // już zmigrowane

	const oldToken = await get(KEYS._ENCRYPTED_TOKEN);
	if (!oldToken) return; // brak danych do migracji (świeża instalacja)

	const oldConfig = await get(KEYS.CONFIG);
	const oldAuth = await get(KEYS._AUTH_STATE);
	const oldPoll = await get(KEYS._POLL_STATE);
	const oldInvoice = await get(KEYS._INVOICE_STATE);

	const nip = oldConfig?.nip ?? null;
	if (!nip) return; // nie da się zmigrować bez NIP-a

	const newAccounts = {
		[nip]: {
			encryptedToken: oldToken,
			companyName: oldConfig?.companyName ?? null,
			pollOffset: 0,
			authState: oldAuth ?? { refreshToken: null, refreshTokenExpiry: 0 },
			pollState: oldPoll ?? defaultPollState(),
			invoiceState: migrateInvoiceStateSchema(oldInvoice),
		},
	};

	await set(KEYS.ACCOUNTS, newAccounts);
	await set(KEYS.ACTIVE_NIP, nip);

	// Nowy config bez pól per-NIP
	const newConfig = {
		pollIntervalMinutes: oldConfig?.pollIntervalMinutes ?? 60,
		notificationsEnabled: oldConfig?.notificationsEnabled ?? false,
		pendingDaysThreshold: oldConfig?.pendingDaysThreshold ?? 'month',
	};
	await set(KEYS.CONFIG, newConfig);

	// Wyczyść stare klucze
	await chrome.storage.local.remove([KEYS._ENCRYPTED_TOKEN, KEYS._AUTH_STATE, KEYS._POLL_STATE, KEYS._INVOICE_STATE]);
}

function migrateInvoiceStateSchema(raw) {
	if (!raw) return defaultInvoiceState();
	if (raw.allSeenIds !== undefined) return raw; // v0.3 – OK
	// v0.2.0 / v0.1.x
	return {
		allSeenIds: raw.lastSeenIds ?? [],
		pendingInvoices: raw.pendingInvoices ?? [],
		recentArchive: [],
		lastQueryTime: raw.lastQueryTime ?? null,
	};
}

// ─── Kolejka zapisów ──────────────────────────────────────────────────────────

/**
 * All accounts live under one storage key, so every write is read-modify-write of the whole
 * object. Run those one after another, or a poll saving its result would undo a click on ✓
 * made in the meantime, and two NIPs polled together would overwrite each other.
 */
function queue() {
	let last = Promise.resolve();
	/** @template {(...args: any[]) => Promise<any>} F @param {F} fn @returns {F} */
	return (fn) =>
		/** @type {any} */ (
			(...args) => {
				const run = last.then(() => fn(...args));
				last = run.catch(() => {});
				return run;
			}
		);
}
const oneAtATime = queue();
// Invoice changes read the state, then save it through saveAccount, so they need their own queue
const oneInvoiceChangeAtATime = queue();
const onePinRequestAtATime = queue();

// ─── Accounts ─────────────────────────────────────────────────────────────────

async function getAccounts() {
	return (await get(KEYS.ACCOUNTS)) ?? {};
}

async function saveAccounts(accounts) {
	await set(KEYS.ACCOUNTS, accounts);
}

/** Zwraca dane konta dla danego NIP-a lub null jeśli nie istnieje. */
export async function getAccount(nip) {
	const accounts = await getAccounts();
	return accounts[nip] ?? null;
}

/** Zapisuje dane konta dla danego NIP-a. */
export const saveAccount = oneAtATime(async (nip, data) => {
	const accounts = await getAccounts();
	// A poll that ends after its NIP was removed must not bring it back
	if (!accounts[nip]) return;
	accounts[nip] = { ...accounts[nip], ...data };
	await saveAccounts(accounts);
});

/** Zwraca listę wszystkich NIP-ów. */
export async function getNipList() {
	const accounts = await getAccounts();
	return Object.keys(accounts);
}

/** Zwraca czy istnieje co najmniej jeden NIP. */
export async function hasAnyAccount() {
	const nips = await getNipList();
	return nips.length > 0;
}

/** Dodaje nowe konto. Oblicza pollOffset na podstawie pozycji w kolejce. */
export const addAccount = oneAtATime(async (nip, { encryptedToken, companyName, intervalMs, loginMethod = 'token', certificateValidTo = null, tokenValidTo = null }) => {
	const accounts = await getAccounts();
	const count = Object.keys(accounts).length;
	const pollOffset = count * Math.floor(intervalMs / (count + 1));

	accounts[nip] = {
		encryptedToken,
		loginMethod,
		...(loginMethod === 'certificate' ? { certificateValidTo } : { tokenValidTo }),
		companyName: companyName ?? null,
		pollOffset,
		authState: { refreshToken: null, refreshTokenExpiry: 0 },
		pollState: defaultPollState(),
		invoiceState: defaultInvoiceState(),
	};

	// Przelicz offsety wszystkich kont równomiernie
	const nips = Object.keys(accounts);
	nips.forEach((n, i) => {
		accounts[n].pollOffset = i * Math.floor(intervalMs / nips.length);
	});

	await saveAccounts(accounts);
});

/** Usuwa konto. Zwraca listę pozostałych NIP-ów. */
export const removeAccount = oneAtATime(async (nip) => {
	const accounts = await getAccounts();
	delete accounts[nip];

	// Przelicz offsety pozostałych
	const cfg = await getConfig();
	const intervalMs = (cfg.pollIntervalMinutes ?? 60) * 60_000;
	const nips = Object.keys(accounts);
	nips.forEach((n, i) => {
		accounts[n].pollOffset = i * Math.floor(intervalMs / nips.length);
	});

	await saveAccounts(accounts);

	// Jeśli usunięto aktywny NIP, ustaw pierwszy dostępny
	const activeNip = await getActiveNip();
	if (activeNip === nip) {
		await setActiveNip(nips[0] ?? null);
	}

	return nips;
});

// ─── Active NIP ───────────────────────────────────────────────────────────────

export async function getActiveNip() {
	return await get(KEYS.ACTIVE_NIP);
}

export async function setActiveNip(nip) {
	await set(KEYS.ACTIVE_NIP, nip);
}

// ─── Config ───────────────────────────────────────────────────────────────────

export async function getConfig() {
	return (
		(await get(KEYS.CONFIG)) ?? {
			pollIntervalMinutes: 60,
			notificationsEnabled: false,
			pendingDaysThreshold: 'month',
		}
	);
}
export async function saveConfig(config) {
	await set(KEYS.CONFIG, config);
}

// ─── Blokada treści ───────────────────────────────────────────────────────────

// Session storage, so closing the browser locks the list too. Only the popup content is
// behind the lock; polling and the badge never depend on it.
const CONTENT_UNLOCKED = 'contentUnlocked';

export async function isContentUnlocked() {
	return Boolean((await chrome.storage.session.get(CONTENT_UNLOCKED))[CONTENT_UNLOCKED]);
}
export async function unlockContent() {
	await chrome.storage.session.set({ [CONTENT_UNLOCKED]: true });
}
export async function lockContent() {
	await chrome.storage.session.remove(CONTENT_UNLOCKED);
}

// ─── Token KSeF (per NIP) ─────────────────────────────────────────────────────

export async function getEncryptedToken(nip) {
	const account = await getAccount(nip);
	return account?.encryptedToken ?? null;
}
export async function saveEncryptedToken(nip, data) {
	await saveAccount(nip, { encryptedToken: data });
}
export async function hasToken(nip) {
	return (await getEncryptedToken(nip)) !== null;
}
export async function clearToken(nip) {
	await saveAccount(nip, { encryptedToken: null, authState: { refreshToken: null, refreshTokenExpiry: 0 } });
	await clearAuthStateSession(nip);
}

// ─── Auth state (per NIP) ────────────────────────────────────────────────────

const sessionKey = (nip) => `accessTokenState_${nip}`;

export async function getAuthState(nip) {
	const account = await getAccount(nip);
	const local = account?.authState ?? { refreshToken: null, refreshTokenExpiry: 0 };
	const session = await chrome.storage.session
		.get(sessionKey(nip))
		.then((r) => /** @type {any} */ (r[sessionKey(nip)]) ?? { accessToken: null, accessTokenExpiry: 0 })
		.catch(() => ({ accessToken: null, accessTokenExpiry: 0 }));
	return {
		accessToken: session.accessToken,
		accessTokenExpiry: session.accessTokenExpiry,
		refreshToken: local.refreshToken,
		refreshTokenExpiry: local.refreshTokenExpiry,
	};
}

export async function saveAuthState(nip, state) {
	await saveAccount(nip, {
		authState: { refreshToken: state.refreshToken, refreshTokenExpiry: state.refreshTokenExpiry },
	});
	await chrome.storage.session.set({
		[sessionKey(nip)]: { accessToken: state.accessToken, accessTokenExpiry: state.accessTokenExpiry },
	});
}

export async function clearAuthState(nip) {
	await saveAccount(nip, { authState: { refreshToken: null, refreshTokenExpiry: 0 } });
	await clearAuthStateSession(nip);
}

async function clearAuthStateSession(nip) {
	await chrome.storage.session.remove(sessionKey(nip)).catch(() => {});
}

// ─── KSeF token plain (session, per NIP) ──────────────────────────────────────

const sessionTokenKey = (nip) => `ksefTokenPlain_${nip}`;

export async function getKsefTokenPlain(nip) {
	const r = await chrome.storage.session.get(sessionTokenKey(nip)).catch(() => ({}));
	return r[sessionTokenKey(nip)] ?? null;
}

export async function saveKsefTokenPlain(nip, token) {
	await chrome.storage.session.set({ [sessionTokenKey(nip)]: token });
}

export async function clearKsefTokenPlain(nip) {
	await chrome.storage.session.remove(sessionTokenKey(nip)).catch(() => {});
}

// ─── KSeF availability ───────────────────────────────────────────────────────

const oneStatusChangeAtATime = queue();

/**
 * Records one request's outcome (ApiContact in ksef-api.js). failingSince is the first failure
 * after the last success, so the popup can say since when KSeF does not answer.
 */
export const recordKsefContact = oneStatusChangeAtATime(
	/** @param {{ up: boolean, at: number, ms: number, failure?: string }} contact */
	async (contact) => {
		const cur = (await get(KEYS.KSEF_STATUS)) ?? {};
		const next = contact.up
			? { ...cur, lastOkAt: contact.at, lastOkMs: contact.ms, failingSince: null }
			: { ...cur, failingSince: cur.failingSince ?? contact.at, lastFailAt: contact.at, lastFailure: contact.failure ?? 'network' };
		await set(KEYS.KSEF_STATUS, next);
	}
);

export async function getKsefStatus() {
	return get(KEYS.KSEF_STATUS);
}

// ─── Poll state (per NIP) ────────────────────────────────────────────────────

function defaultPollState() {
	return {
		lastPollTime: null,
		lastSuccessTime: null,
		consecutiveErrors: 0,
		backoffUntil: null,
		needsPin: false,
		needsNewToken: false,
		lastError: null,
		transientErrors: 0,
	};
}

export async function getPollState(nip) {
	const account = await getAccount(nip);
	return account?.pollState ?? defaultPollState();
}

export async function savePollState(nip, state) {
	await saveAccount(nip, { pollState: state });
}

export async function recordPollSuccess(nip) {
	const cur = await getPollState(nip);
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		lastSuccessTime: new Date().toISOString(),
		transientErrors: 0,
		consecutiveErrors: 0,
		backoffUntil: null,
		needsPin: false,
		needsNewToken: false,
		lastError: null,
	});
}

/** Wygasła sesja – czeka na PIN. Zero backoffu, zero counter. */
/**
 * One PIN covers every NIP, so the user is asked once even when several sessions end together.
 * @returns {Promise<boolean>} whether no NIP was waiting for the PIN before
 */
export const recordNeedsPin = onePinRequestAtATime(async (nip) => {
	const first = !Object.values(await getAccounts()).some((account) => account?.pollState?.needsPin);
	const cur = await getPollState(nip);
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		needsPin: true,
		needsNewToken: false,
		backoffUntil: null,
		consecutiveErrors: 0,
		lastError: null,
	});
	return first;
});

/** KSeF refused the token (450) or the certificate (415, 460): a new one is needed. */
export async function recordNeedsNewToken(nip, message, code = 'AUTH_FAILED_450', advice = null) {
	const cur = await getPollState(nip);
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		needsNewToken: true,
		needsPin: false,
		backoffUntil: null,
		consecutiveErrors: 0,
		lastError: { code: 'TOKEN_INVALID', advice, message, time: new Date().toISOString() },
	});
	await appendErrorLog({ code, message, nip });
}

/** Błąd sieciowy/serwera. Backoff: 1h → 2h → 4h → max 24h. */
export async function recordPollError(nip, code, message) {
	const cur = await getPollState(nip);
	const errors = (cur.consecutiveErrors ?? 0) + 1;
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		consecutiveErrors: errors,
		backoffUntil: new Date(Date.now() + Math.min(24, Math.pow(2, errors - 1)) * 3_600_000).toISOString(),
		needsPin: false,
		lastError: { code, message, time: new Date().toISOString() },
	});
	await appendErrorLog({ code, message, nip });
}

/**
 * No network or KSeF down: nothing is wrong with the account, so no backoff and no PIN.
 * Logged once, at the third failure in a row; a computer waking up recovers before that.
 * @returns {Promise<number>} failures in a row
 */
export async function recordTransientError(nip, code, message) {
	const cur = await getPollState(nip);
	const transientErrors = (cur.transientErrors ?? 0) + 1;
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		transientErrors,
		needsPin: false,
		lastError: { code, message, time: new Date().toISOString() },
	});
	if (transientErrors === 3) await appendErrorLog({ code, message, nip });
	return transientErrors;
}
export async function recordRateLimit(nip, seconds) {
	const cur = await getPollState(nip);
	await savePollState(nip, {
		...cur,
		lastPollTime: new Date().toISOString(),
		backoffUntil: new Date(Date.now() + seconds * 1000).toISOString(),
		lastError: { code: 429, message: `Rate limit – retry after ${seconds}s`, time: new Date().toISOString() },
	});
}

// ─── Invoice state (per NIP) ─────────────────────────────────────────────────

function defaultInvoiceState() {
	return {
		allSeenIds: [],
		pendingInvoices: [],
		recentArchive: [],
		lastQueryTime: null,
	};
}

export async function getInvoiceState(nip) {
	const account = await getAccount(nip);
	return account?.invoiceState ?? defaultInvoiceState();
}

export async function saveInvoiceState(nip, state) {
	await saveAccount(nip, { invoiceState: state });
}

/** Normalizuje surowy obiekt faktury z KSeF API.
 *
 * Fields per InvoiceMetadata in the official OpenAPI (the same for every context type):
 *   ID:      ksefNumber
 *   Seller:  seller.name (nullable), seller.nip
 *   Numer:   invoiceNumber (assigned by the seller)
 *   Data:    issueDate (date only; invoicingDate is when KSeF received it)
 *   Kwota:   grossAmount, currency
 */
export function normalizeInvoice(raw) {
	const ref = raw.ksefNumber || '';

	const sellerName = raw.seller?.name || 'Nieznany wystawca';
	const sellerNip = raw.seller?.nip || '';

	const invoiceNumber = raw.invoiceNumber || '';
	const issueDate = raw.issueDate || '';

	return {
		id: ref,
		ksefRef: ref,
		sellerName,
		sellerNip,
		invoiceNumber,
		issueDate,
		grossAmount: raw.grossAmount ?? null,
		currency: raw.currency || 'PLN',
		fetchedAt: new Date().toISOString(),
	};
}

/**
 * Fills the list from a full query: after onboarding and on "Odśwież archiwum".
 * An invoice the user has not reviewed stays new, a reviewed or hidden one goes to the archive,
 * and only for one never seen before does the issue date decide.
 * @param {string} nip
 * @param {object[]} rawInvoices
 * @param {string | null} [syncCursor]  HWM returned by the query
 * @returns {Promise<number>} liczba faktur w pending
 */
export const initializeArchive = oneInvoiceChangeAtATime(async (nip, rawInvoices, syncCursor = null) => {
	const cfg = await getConfig();
	const threshold = cfg.pendingDaysThreshold ?? 'month';
	const cutoff =
		threshold === 'month'
			? new Date(new Date().getFullYear(), new Date().getMonth(), 1)
			: new Date(Date.now() - Number(threshold) * 24 * 3_600_000);

	const state = await getInvoiceState(nip);
	const stillPending = new Set(state.pendingInvoices.map((inv) => inv.id));
	const seen = new Set(state.allSeenIds);

	const normalized = rawInvoices.map(normalizeInvoice).filter((inv) => inv.id);
	const returned = new Set(normalized.map((inv) => inv.id));
	// What KSeF no longer returns (older than the query window) stays where it was
	const kept = (list) => list.filter((inv) => !returned.has(inv.id));
	const isPending = (inv) =>
		stillPending.has(inv.id) || (!seen.has(inv.id) && Boolean(inv.issueDate) && new Date(inv.issueDate) >= cutoff);
	const newestFirst = (a, b) => (b.issueDate || b.fetchedAt || '').localeCompare(a.issueDate || a.fetchedAt || '');

	const pending = [...normalized.filter(isPending), ...kept(state.pendingInvoices)].sort(newestFirst);
	const older = [...normalized.filter((inv) => !isPending(inv)), ...kept(state.recentArchive)].sort(newestFirst);

	await saveInvoiceState(nip, {
		allSeenIds: [...new Set([...state.allSeenIds, ...returned])],
		pendingInvoices: pending,
		recentArchive: older,
		lastQueryTime: new Date().toISOString(),
		syncCursor: syncCursor ?? state.syncCursor ?? null,
	});

	return pending.length;
});

/**
 * Aktualizuje stan podczas regularnego pollingu.
 * @param {string} nip
 * @param {object[]} rawInvoices
 * @param {string | null} [syncCursor]  HWM returned by the query; null keeps the previous one
 * @returns {Promise<number>} liczba nowych faktur
 */
export const updateInvoices = oneInvoiceChangeAtATime(async (nip, rawInvoices, syncCursor = null) => {
	const state = await getInvoiceState(nip);
	const seenSet = new Set(state.allSeenIds);

	const normalized = rawInvoices.map(normalizeInvoice).filter((inv) => inv.id);
	const trulyNew = normalized.filter((inv) => !seenSet.has(inv.id));

	const newAllIds = [...new Set([...state.allSeenIds, ...normalized.map((inv) => inv.id)])];

	// Invoices saved before 1.2.0 lack the number and carry the receipt date; when the API
	// returns them again, take the fields from the fresh copy and keep when we first saw them
	const fresh = new Map(normalized.map((inv) => [inv.id, inv]));
	const refresh = (inv) => {
		const update = fresh.get(inv.id);
		return update ? { ...inv, ...update, fetchedAt: inv.fetchedAt } : inv;
	};

	const cutoff = Date.now() - ARCHIVE_TTL_MS;
	const prunedArchive = state.recentArchive
		.filter((inv) => new Date(inv.fetchedAt || inv.issueDate || 0).getTime() > cutoff)
		.map(refresh);

	await saveInvoiceState(nip, {
		allSeenIds: newAllIds,
		pendingInvoices: [...state.pendingInvoices.map(refresh), ...trulyNew],
		recentArchive: prunedArchive,
		lastQueryTime: new Date().toISOString(),
		syncCursor: syncCursor ?? state.syncCursor ?? null,
	});

	return trulyNew.length;
});

/** Przenosi fakturę z pendingInvoices → recentArchive. */
export const markNoticed = oneInvoiceChangeAtATime(async (nip, invoiceId) => {
	const state = await getInvoiceState(nip);
	const invoice = state.pendingInvoices.find((inv) => inv.id === invoiceId);
	if (!invoice) return null;

	await saveInvoiceState(nip, {
		...state,
		pendingInvoices: state.pendingInvoices.filter((inv) => inv.id !== invoiceId),
		recentArchive: [invoice, ...state.recentArchive],
	});
	return invoice;
});

/** Cofa markNoticed. */
export const undoNoticed = oneInvoiceChangeAtATime(async (nip, invoiceId) => {
	const state = await getInvoiceState(nip);
	const invoice = state.recentArchive.find((inv) => inv.id === invoiceId);
	if (!invoice) return;

	await saveInvoiceState(nip, {
		...state,
		pendingInvoices: [invoice, ...state.pendingInvoices],
		recentArchive: state.recentArchive.filter((inv) => inv.id !== invoiceId),
	});
});

/** Usuwa fakturę z archiwum. */
export const dismissFromArchive = oneInvoiceChangeAtATime(async (nip, invoiceId) => {
	const state = await getInvoiceState(nip);
	const invoice = state.recentArchive.find((inv) => inv.id === invoiceId);
	if (invoice) await set(KEYS.ARCHIVE_UNDO_BUFFER, { nip, invoice });
	await saveInvoiceState(nip, {
		...state,
		recentArchive: state.recentArchive.filter((inv) => inv.id !== invoiceId),
	});
});

/** Cofa dismissFromArchive. */
export const undoDismissArchive = oneInvoiceChangeAtATime(async (nip, invoiceId) => {
	const undoBuffer = await get(KEYS.ARCHIVE_UNDO_BUFFER);
	if (!undoBuffer || undoBuffer.invoice?.id !== invoiceId || undoBuffer.nip !== nip) return;
	const state = await getInvoiceState(nip);
	const merged = [undoBuffer.invoice, ...state.recentArchive].sort((a, b) =>
		(b.issueDate || b.fetchedAt || '').localeCompare(a.issueDate || a.fetchedAt || '')
	);
	await saveInvoiceState(nip, { ...state, recentArchive: merged });
	await remove(KEYS.ARCHIVE_UNDO_BUFFER);
});

/** Oznacza wszystkie oczekujące jako przejrzane. */
export const markAllNoticed = oneInvoiceChangeAtATime(async (nip) => {
	const state = await getInvoiceState(nip);
	await saveInvoiceState(nip, {
		...state,
		pendingInvoices: [],
		recentArchive: [...state.pendingInvoices, ...state.recentArchive],
	});
});

// ─── Error log ────────────────────────────────────────────────────────────────

async function appendErrorLog(entry) {
	const log = (await get(KEYS.ERROR_LOG)) ?? [];
	log.unshift({ ...entry, time: new Date().toISOString() });
	if (log.length > 50) log.length = 50;
	await set(KEYS.ERROR_LOG, log);
}
export async function getErrorLog() {
	return (await get(KEYS.ERROR_LOG)) ?? [];
}

// ─── PIN lockout ──────────────────────────────────────────────────────────────

const PIN_MAX_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 30_000; // 30 sekund

export async function getPinLockout() {
	return (await get(KEYS.PIN_LOCKOUT)) ?? { attempts: 0, lockedUntil: null };
}

export async function recordPinFailure() {
	const state = await getPinLockout();
	const attempts = state.attempts + 1;
	const lockedUntil = attempts >= PIN_MAX_ATTEMPTS ? Date.now() + PIN_LOCKOUT_MS : null;
	await set(KEYS.PIN_LOCKOUT, { attempts, lockedUntil });
	return { attempts, lockedUntil };
}

export async function clearPinLockout() {
	await remove(KEYS.PIN_LOCKOUT);
}

export async function clearAll() {
	await chrome.storage.local.clear();
}
