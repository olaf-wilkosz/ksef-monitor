/**
 * background.js – KSeF Monitor Service Worker (MV3)
 *
 * Odpowiedzialności:
 *  - Utrzymanie alarmów chrome.alarms (per NIP: ksef-poll-{nip})
 *  - Pełny cykl pollingu dla każdego NIP-a: auth → zapytanie → powiadomienie
 *  - Badge = zagregowana liczba nowych faktur ze wszystkich NIP-ów
 *  - Obsługa 429 z backoffem
 *  - Obsługa wygasłej sesji: needsPin = true, ZERO backoffu
 */

import { decryptToken, encryptToken } from './crypto-utils.js';
import { KSeFClient, KSeFError, authenticate, isLoginRefusal, observeApiContact } from './ksef-api.js';
import { certificateRejectionAdvice, parseKsefToken, tokenRejectionAdvice, tokenValidUntil } from './ksef-token.js';
import {
	migrateToMultiNip,
	getConfig,
	getAccount,
	saveAccount,
	addAccount,
	removeAccount,
	getNipList,
	hasAnyAccount,
	getActiveNip,
	setActiveNip,
	getEncryptedToken,
	hasToken,
	getAuthState,
	saveAuthState,
	clearAuthState,
	getKsefTokenPlain,
	saveKsefTokenPlain,
	clearKsefTokenPlain,
	getPollState,
	savePollState,
	recordPollSuccess,
	recordPollError,
	recordNeedsPin,
	recordNeedsNewToken,
	recordRateLimit,
	recordTransientError,
	getInvoiceState,
	saveInvoiceState,
	updateInvoices,
	initializeArchive,
	markNoticed,
	undoNoticed,
	markAllNoticed,
	dismissFromArchive,
	undoDismissArchive,
	isContentUnlocked,
	unlockContent,
	lockContent,
	recordKsefContact,
} from './storage.js';
import { showNotification, newInvoicesText } from './notifications.js';

const ALARM_PREFIX = 'ksef-poll-';
const RETRY_ALARM_PREFIX = 'ksef-retry-';

// Every request to KSeF feeds the availability indicator in the popup
observeApiContact((contact) => {
	recordKsefContact(contact).catch(() => {});
});

// ─── Start ────────────────────────────────────────────────────────────────────

// Runs every time the background starts. The browser forgets the badge when the extension is
// reloaded or updated, so it is set here and not only at browser startup.
const ready = (async () => {
	await migrateToMultiNip();
	await setupAlarms();
	await applyLockInterval();
	await updateTotalBadge();
})();

// The listener makes the browser start the background after an install or update
chrome.runtime.onInstalled.addListener(() => ready);

chrome.runtime.onStartup.addListener(async () => {
	await ready;
	for (const nip of await getNipList()) await runPoll(nip);
});

// ─── Blokada treści ───────────────────────────────────────────────────────────

const DEFAULT_LOCK_AFTER_MINUTES = 30;

// "idle": no mouse or keyboard input for the configured time, in any program.
// "locked": the screen was locked (Chrome only; Firefox does not report it).
chrome.idle.onStateChanged.addListener(async (state) => {
	if (state !== 'active') await lockContent();
});

async function applyLockInterval() {
	const { lockAfterMinutes = DEFAULT_LOCK_AFTER_MINUTES } = await getConfig();
	chrome.idle.setDetectionInterval(lockAfterMinutes * 60);
}

// ─── Alarm helpers ────────────────────────────────────────────────────────────

function alarmName(nip) {
	return `${ALARM_PREFIX}${nip}`;
}

function retryAlarmName(nip) {
	return `${RETRY_ALARM_PREFIX}${nip}`;
}

function nipFromAlarm(name) {
	const prefix = [ALARM_PREFIX, RETRY_ALARM_PREFIX].find((p) => name.startsWith(p));
	return prefix ? name.slice(prefix.length) : null;
}

async function setupAlarms() {
	if (!(await hasAnyAccount())) return;
	const config = await getConfig();
	const nips = await getNipList();
	for (const nip of nips) {
		const account = await getAccount(nip);
		await ensureAlarm(nip, config.pollIntervalMinutes, account.pollOffset ?? 0);
	}
}

async function ensureAlarm(nip, intervalMinutes, offsetMs = 0) {
	const existing = await chrome.alarms.get(alarmName(nip));
	if (existing) return;
	const delayMs = intervalMinutes * 60_000 + offsetMs;
	await chrome.alarms.create(alarmName(nip), {
		delayInMinutes: delayMs / 60_000,
		periodInMinutes: intervalMinutes,
	});
}

async function clearAlarm(nip) {
	await chrome.alarms.clear(alarmName(nip));
}

// ─── Alarm ────────────────────────────────────────────────────────────────────

chrome.alarms.onAlarm.addListener(async (alarm) => {
	const nip = nipFromAlarm(alarm.name);
	if (nip) await runPoll(nip);
});

// ─── Wiadomości ───────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
	(async () => {
		try {
			// Większość wiadomości operuje na activeNip – pobieramy go raz
			const activeNip = await getActiveNip();

			switch (message.type) {
				case 'POLL_NOW': {
					const nip = message.nip ?? activeNip;
					if (!nip) {
						sendResponse({ ok: false, error: 'Brak aktywnego NIP-a' });
						break;
					}
					await runPoll(nip);
					const psAfter = await getPollState(nip);
					sendResponse({ ok: !psAfter.needsPin && !psAfter.needsNewToken });
					break;
				}

				case 'TEST_TOKEN_PLAIN': {
					// The wizard's check of a login secret: a KSeF token or a packed certificate
					try {
						await authenticate(message.token, message.nip);
						sendResponse({ ok: true, message: 'Token prawidłowy. Możesz ustawić PIN.' });
					} catch (err) {
						const is450 = err.status === 450 || err.code === 'AUTH_FAILED_450';
						sendResponse({
							ok: false,
							error: err.message || 'Błąd autoryzacji',
							reason: err.reason,
							status: err.status,
							code: err.code || (is450 ? 'AUTH_FAILED_450' : 'AUTH_ERROR'),
						});
					}
					break;
				}

				case 'SETUP_TOKEN': {
					// Last onboarding step; ADD_ACCOUNT has already saved the encrypted token
					try {
						const result = await testConnection(message.nip, message.pin);
						sendResponse({ ok: true, ...result });
					} catch (err) {
						sendResponse({ ok: false, error: err.message });
					}
					break;
				}

				case 'ADD_ACCOUNT': {
					// Dodaje nowe konto i uruchamia dla niego alarm
					const { nip, encryptedToken, companyName, loginMethod, certificateValidTo, tokenValidTo } = message;
					// Blokuj duplikaty
					const existing = await getAccount(nip);
					if (existing) {
						sendResponse({ ok: false, error: `NIP ${nip} jest już skonfigurowany.` });
						break;
					}
					const cfg = await getConfig();
					await addAccount(nip, {
						encryptedToken,
						companyName,
						loginMethod,
						certificateValidTo,
						tokenValidTo,
						intervalMs: cfg.pollIntervalMinutes * 60_000,
					});
					// Ustaw ten NIP jako aktywny jeśli to pierwszy
					const nips = await getNipList();
					if (nips.length === 1) await setActiveNip(nip);
					const account = await getAccount(nip);
					await ensureAlarm(nip, cfg.pollIntervalMinutes, account.pollOffset ?? 0);
					sendResponse({ ok: true });
					break;
				}

				case 'REMOVE_ACCOUNT': {
					const { nip } = message;
					await clearAlarm(nip);
					await chrome.alarms.clear(retryAlarmName(nip));
					await clearKsefTokenPlain(nip);
					await clearAuthState(nip);
					const remaining = await removeAccount(nip);
					// Jeśli brak kont – wyczyść badge
					if (remaining.length === 0) {
						await chrome.action.setBadgeText({ text: '' });
					} else {
						await updateTotalBadge();
					}
					sendResponse({ ok: true, remaining });
					break;
				}

				case 'RENAME_ACCOUNT': {
					await saveAccount(message.nip, { companyName: message.companyName });
					sendResponse({ ok: true });
					break;
				}

				case 'OPEN_ONBOARDING': {
					const { mode, nip } = message;
					// add: another company; renew: a new token or certificate for one company KSeF refused
					const query =
						mode === 'add'
							? '?mode=add'
							: mode === 'renew'
								? `?mode=renew&nip=${encodeURIComponent(nip)}`
								: '';
					const url = chrome.runtime.getURL(`onboarding.html${query}`);
					const W = 580,
						H = 680,
						MARGIN = 16;
					let left = 100,
						top = 60;
					try {
						const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
						if (win) {
							left = (win.left ?? 0) + (win.width ?? 1200) - W - MARGIN;
							top = (win.top ?? 0) + MARGIN;
						}
					} catch {}
					await chrome.windows.create({ url, type: 'popup', width: W, height: H, left, top, focused: true });
					sendResponse({ ok: true });
					break;
				}

				case 'SET_ACTIVE_NIP': {
					await setActiveNip(message.nip);
					sendResponse({ ok: true });
					break;
				}

				case 'UPDATE_INTERVAL': {
					// Sent after every settings change; the config itself is already saved by the popup
					await applyLockInterval();
					if (!message.intervalChanged) {
						sendResponse({ ok: true });
						break;
					}
					// Przelicz alarmy dla wszystkich NIP-ów
					const nips = await getNipList();
					for (const nip of nips) {
						await clearAlarm(nip);
					}
					await setupAlarms();
					sendResponse({ ok: true });
					break;
				}

				case 'CLEAR_BACKOFF': {
					const nip = message.nip ?? activeNip;
					if (!nip) {
						sendResponse({ ok: true });
						break;
					}
					const ps = await getPollState(nip);
					// The wait KSeF asked for stays: a new login or a click does not lift its limit
					const backoffActive = ps.backoffUntil && new Date(ps.backoffUntil) > new Date();
					await savePollState(nip, {
						...ps,
						consecutiveErrors: 0,
						backoffUntil: backoffActive ? ps.backoffUntil : null,
						needsPin: false,
						lastError: null,
					});
					sendResponse({ ok: true });
					break;
				}

				case 'UNLOCK': {
					sendResponse(await unlock(message.pin));
					break;
				}

				case 'VERIFY_PIN': {
					// Check only, no side effects: onboarding confirms the shared PIN before adding a NIP
					const matches = await pinOpensStoredToken(message.pin);
					sendResponse(matches === false ? { ok: false, error: 'INVALID_PIN' } : { ok: true });
					break;
				}

				case 'UPDATE_TOKEN': {
					// A new login secret after KSeF refused the old one: a token from the popup, or a token
					// or certificate from the wizard in renew mode
					const {
						token: newKsefToken,
						pin: tokenPin,
						nip: msgNip,
						loginMethod = 'token',
						certificateValidTo = null,
					} = message;
					const nip = msgNip ?? activeNip;
					if (!newKsefToken || !tokenPin || !nip) {
						sendResponse({ ok: false, error: 'Brak tokenu, PIN-u lub NIP-a.' });
						break;
					}
					if (!(await getAccount(nip))) {
						sendResponse({ ok: false, error: `NIP ${nip} nie jest dodany do rozszerzenia.` });
						break;
					}
					// A token names its company: one for another NIP would log in there and fix nothing here
					const tokenNip = loginMethod === 'token' ? parseKsefToken(newKsefToken)?.nip : null;
					if (tokenNip && tokenNip !== nip) {
						sendResponse({
							ok: false,
							code: 'OTHER_NIP',
							error: `Ten token jest dla NIP-u ${tokenNip}, a nie ${nip}.`,
						});
						break;
					}
					// One PIN covers every NIP, so the stored secrets, the refused one included, open with it.
					// Checking only other NIPs let a mistyped PIN become the new PIN of a single company.
					if ((await pinOpensStoredToken(tokenPin)) === false) {
						sendResponse({ ok: false, code: 'INVALID_PIN', error: 'Nieprawidłowy PIN.' });
						break;
					}
					await clearAuthState(nip);
					try {
						await loginWithToken(nip, newKsefToken);
					} catch (err) {
						const is450 = err.status === 450 || err.code === 'AUTH_FAILED_450';
						let error = err.message;
						if (is450)
							error = `KSeF odrzucił ten token: ${err.reason.replace(/\.$/, '')}. ${tokenRejectionAdvice(err.reason).advice}`;
						else if (loginMethod === 'certificate' && isLoginRefusal(err))
							error = `KSeF odrzucił ten certyfikat: ${err.reason.replace(/\.$/, '')}. ${certificateRejectionAdvice(err.status).advice}`;
						sendResponse({ ok: false, status: err.status, error });
						break;
					}
					await saveAccount(nip, {
						encryptedToken: await encryptToken(newKsefToken, tokenPin),
						loginMethod,
						certificateValidTo: loginMethod === 'certificate' ? certificateValidTo : null,
						tokenValidTo: loginMethod === 'certificate' ? null : tokenValidUntil(newKsefToken),
					});
					await unlockContent();
					const ps = await getPollState(nip);
					await savePollState(nip, { ...ps, needsNewToken: false, needsPin: false });
					// The "!" goes at once, not after the next poll
					await updateTotalBadge();
					sendResponse({ ok: true });
					break;
				}

				case 'REINITIALIZE_ARCHIVE': {
					const nip = message.nip ?? activeNip;
					if (!nip) {
						sendResponse({ ok: false, error: 'Brak aktywnego NIP-a' });
						break;
					}
					const { count } = await reinitializeArchive(nip);
					await updateTotalBadge();
					sendResponse({ ok: true, count });
					break;
				}

				case 'UNDO_DISMISS_ARCHIVE': {
					const nip = message.nip ?? activeNip;
					await undoDismissArchive(nip, message.invoiceId);
					sendResponse({ ok: true });
					break;
				}

				case 'DISMISS_ARCHIVE': {
					const nip = message.nip ?? activeNip;
					await dismissFromArchive(nip, message.invoiceId);
					sendResponse({ ok: true });
					break;
				}

				case 'MARK_NOTICED': {
					const nip = message.nip ?? activeNip;
					await markNoticed(nip, message.invoiceId);
					await updateTotalBadge();
					sendResponse({ ok: true });
					break;
				}

				case 'UNDO_NOTICED': {
					const nip = message.nip ?? activeNip;
					await undoNoticed(nip, message.invoiceId);
					await updateTotalBadge();
					sendResponse({ ok: true });
					break;
				}

				case 'MARK_ALL_NOTICED': {
					const nip = message.nip ?? activeNip;
					await markAllNoticed(nip);
					await updateTotalBadge();
					sendResponse({ ok: true });
					break;
				}

				case 'UNDO_MARK_ALL': {
					const nip = message.nip ?? activeNip;
					const invState = await getInvoiceState(nip);
					const restored = message.invoices ?? [];
					const restoredIds = new Set(restored.map((i) => i.id));
					await saveInvoiceState(nip, {
						...invState,
						pendingInvoices: [...restored, ...invState.pendingInvoices],
						recentArchive: invState.recentArchive.filter((i) => !restoredIds.has(i.id)),
					});
					await updateTotalBadge();
					sendResponse({ ok: true });
					break;
				}

				// Zwraca listę NIP-ów z ich pollState i liczbą pending – dla popup NipSelector
				case 'GET_ACCOUNTS_SUMMARY': {
					// Czytamy raz atomicznie – eliminuje race condition
					const result = await chrome.storage.local.get(['accounts', 'activeNip']);
					const stored = result.accounts ?? {};
					const currentActiveNip = result.activeNip ?? null;
					const summary = Object.entries(stored)
						.filter(([, account]) => account !== null && account !== undefined)
						.map(([nip, account]) => ({
							nip,
							companyName: account.companyName ?? null,
							loginMethod: account.loginMethod ?? 'token',
							certificateValidTo: account.certificateValidTo ?? null,
							tokenValidTo: account.tokenValidTo ?? null,
							pendingCount: account.invoiceState?.pendingInvoices?.length ?? 0,
							pollState: account.pollState ?? {},
							authState: account.authState ?? {},
							invoiceState: account.invoiceState ?? {
								allSeenIds: [],
								pendingInvoices: [],
								recentArchive: [],
								lastQueryTime: null,
							},
						}));
					sendResponse({ ok: true, accounts: summary, activeNip: currentActiveNip });
					break;
				}

				default:
					sendResponse({ ok: false, error: 'Nieznany typ wiadomości' });
			}
		} catch (err) {
			console.error('[KSeF Monitor] Błąd obsługi wiadomości:', err);
			sendResponse({
				ok: false,
				error: [err.message, err.code ? `[${err.code}]` : '', err.status ? `HTTP ${err.status}` : '']
					.filter(Boolean)
					.join(' '),
				code: err.code,
				status: err.status,
			});
		}
	})();
	return true;
});

// ─── Polling ──────────────────────────────────────────────────────────────────

const pollsInProgress = new Map();

/** One poll at a time per NIP: an alarm and "Sprawdź teraz" share the one already running. */
function runPoll(nip) {
	if (!pollsInProgress.has(nip)) {
		pollsInProgress.set(
			nip,
			pollOnce(nip).finally(() => pollsInProgress.delete(nip)),
		);
	}
	return pollsInProgress.get(nip);
}

async function pollOnce(nip) {
	if (!(await hasToken(nip))) return;

	const ps = await getPollState(nip);
	if (ps.needsPin || ps.needsNewToken) return;
	if (ps.backoffUntil && new Date(ps.backoffUntil) > new Date()) return;

	const account = await getAccount(nip);
	const client = new KSeFClient();

	try {
		const accessToken = await getAccessToken(nip, client);

		// Start at the HWM of the previous query. Without one (first poll after 1.2.0, which
		// switched from issue date to PermanentStorage) look back over the whole window once,
		// so invoices missed by the old query show up as new.
		const invState = await getInvoiceState(nip);
		const since = invState.syncCursor ? new Date(invState.syncCursor) : new Date(0);

		const { invoices, hwm } = await client.queryInvoiceMetadata(accessToken, since);
		const newCount = await updateInvoices(nip, invoices, hwm);

		const updated = await getInvoiceState(nip);

		await updateTotalBadge();

		if (newCount > 0) {
			await maybeNotify(nip, newCount, updated.pendingInvoices.slice(-newCount), account.companyName);
		}

		await recordPollSuccess(nip);
		await chrome.alarms.clear(retryAlarmName(nip));
		await maybeRemindSessionEnd(nip, account.companyName);
		await maybeRemindLoginEnd(nip, account);
	} catch (err) {
		await handlePollError(nip, err, account.companyName);
	}
}

// Minutes to the next try after a failure that should pass by itself; later ones wait an hour
const RETRY_AFTER_MINUTES = [1, 5, 15];

async function handlePollError(nip, err, companyName) {
	const status = err instanceof KSeFError ? err.status : null;
	const message = err.message ?? 'Nieznany błąd';

	if (isLoginRefusal(err)) {
		await clearAuthState(nip);
		// The popup is not a module, so the advice for a refused certificate is stored with the reason
		const certificate = (await getAccount(nip))?.loginMethod === 'certificate';
		await recordNeedsNewToken(
			nip,
			message,
			err.code,
			certificate ? certificateRejectionAdvice(err.status).advice : null,
		);
	} else if (status === 401 || status === 403) {
		if (await recordNeedsPin(nip)) await maybeNotifyNeedsPin();
	} else if (status === 429) {
		await recordRateLimit(nip, err.retryAfter ?? 3600);
		await rescheduleAlarmAfterBackoff(nip, err.retryAfter ?? 3600);
	} else if (status === 0 || status >= 500) {
		const failures = await recordTransientError(nip, err.code, message);
		await chrome.alarms.create(retryAlarmName(nip), { delayInMinutes: RETRY_AFTER_MINUTES[failures - 1] ?? 60 });
	} else {
		await recordPollError(nip, err.code ?? 'UNKNOWN', message);
		const { consecutiveErrors } = await getPollState(nip);
		const { notificationsEnabled } = await getConfig();
		if (consecutiveErrors === 3 && notificationsEnabled) {
			await notifyError('❌ KSeF Monitor: błąd połączenia', message.substring(0, 80));
		}
	}
	await updateTotalBadge();
}

// ─── Auth ─────────────────────────────────────────────────────────────────────

// Access without the PIN, in this order: the access token, the refresh token (up to 7 days
// after the last login; KSeF does not renew it), then the KSeF token kept in session memory
// since the last PIN entry (lost when the browser closes). Only when all three are gone
// does the user have to enter the PIN.
async function getAccessToken(nip, client) {
	const auth = await getAuthState(nip);

	if (auth.accessToken && auth.accessTokenExpiry > Date.now() + 60_000) {
		return auth.accessToken;
	}

	if (auth.refreshToken && auth.refreshTokenExpiry > Date.now() + 60_000) {
		try {
			const newAuth = await client.refreshAccessToken(auth.refreshToken, auth.refreshTokenExpiry);
			await saveAuthState(nip, newAuth);
			return newAuth.accessToken;
		} catch (err) {
			// A rejected refresh token is not the end: the session token below may still log in
			if (!(err instanceof KSeFError && (err.status === 401 || err.status === 403))) throw err;
		}
	}

	const sessionToken = await getKsefTokenPlain(nip);
	if (sessionToken) {
		try {
			return await loginWithToken(nip, sessionToken);
		} catch (err) {
			if (err instanceof KSeFError && (err.status === 401 || err.status === 403)) {
				await clearKsefTokenPlain(nip);
			} else {
				throw err;
			}
		}
	}

	throw new KSeFError(401, 'AUTH_REQUIRED', 'Sesja wygasła. Otwórz rozszerzenie i wprowadź PIN.');
}

/** Full login with the KSeF token or certificate (see authenticate); starts a new 7-day session. */
async function loginWithToken(nip, ksefToken) {
	const newAuth = await authenticate(ksefToken, nip);
	await saveAuthState(nip, newAuth);
	await saveKsefTokenPlain(nip, ksefToken);
	return newAuth.accessToken;
}

// A PIN entry renews the session when less than this is left of its 7 days, so a user who
// enters the PIN at least every few days never sees the session run out
const RENEW_SESSION_BELOW_MS = 6 * 24 * 3_600_000;
const MIN_POLL_GAP_MS = 15 * 60_000;

/**
 * One PIN covers every NIP. Decrypts each KSeF token, keeps it in session memory so polling
 * can log in again silently until the browser closes, renews sessions that are getting old
 * and polls. A wrong PIN changes nothing.
 * @returns {Promise<{ ok: boolean, code?: string }>}
 */
async function unlock(pin) {
	const tokens = new Map();
	for (const nip of await getNipList()) {
		const encrypted = await getEncryptedToken(nip);
		if (!encrypted) continue;
		try {
			tokens.set(nip, await decryptToken(encrypted, pin));
		} catch {
			// Wrong PIN for this token
		}
	}
	if (tokens.size === 0) return { ok: false, code: 'INVALID_PIN' };
	await unlockContent();

	for (const [nip, ksefToken] of tokens) {
		await saveKsefTokenPlain(nip, ksefToken);
		const auth = await getAuthState(nip);
		const ps = await getPollState(nip);
		const sessionLeft = (auth.refreshTokenExpiry ?? 0) - Date.now();
		const renewed = ps.needsPin || !auth.refreshToken || sessionLeft < RENEW_SESSION_BELOW_MS;
		if (renewed) {
			try {
				await loginWithToken(nip, ksefToken);
			} catch (err) {
				await handlePollError(nip, err, (await getAccount(nip)).companyName);
				continue;
			}
		}
		// The list is unlocked many times a day; KSeF recommends at least 15 minutes between queries
		const sinceSuccess = Date.now() - (Date.parse(ps.lastSuccessTime) || 0);
		if (!renewed && sinceSuccess < MIN_POLL_GAP_MS) continue;
		await savePollState(nip, { ...(await getPollState(nip)), needsPin: false, backoffUntil: null });
		await runPoll(nip);
	}
	await updateTotalBadge();
	return { ok: true };
}

/**
 * Whether the PIN decrypts a stored login secret (token or certificate).
 * @returns {Promise<boolean | null>} null when there is no secret to check against
 */
async function pinOpensStoredToken(pin) {
	for (const nip of await getNipList()) {
		const encrypted = await getEncryptedToken(nip);
		if (!encrypted) continue;
		return decryptToken(encrypted, pin).then(
			() => true,
			() => false,
		);
	}
	return null;
}

/** Reminds once, a day ahead, when the session will end and only the PIN can renew it. */
async function maybeRemindSessionEnd(nip, companyName) {
	if (await getKsefTokenPlain(nip)) return;
	const { refreshTokenExpiry } = await getAuthState(nip);
	if (!refreshTokenExpiry || refreshTokenExpiry - Date.now() > 24 * 3_600_000) return;
	const ps = await getPollState(nip);
	if (ps.sessionReminderFor === refreshTokenExpiry) return;
	await savePollState(nip, { ...ps, sessionReminderFor: refreshTokenExpiry });

	const config = await getConfig();
	if (!config.notificationsEnabled) return;
	await showNotification('ksef-session-ending', {
		title: companyName
			? `🔑 KSeF Monitor (${companyName}): sesja kończy się jutro`
			: '🔑 KSeF Monitor: sesja kończy się jutro',
		message: 'Kliknij ikonę rozszerzenia i wpisz PIN, żeby faktury dalej się sprawdzały.',
	});
}

/** Days before a token or certificate ends on which a reminder comes, once each */
const LOGIN_REMINDER_DAYS = [30, 7, 1];

/** Reminds that the login token or certificate ends soon, so a new one can be given before KSeF refuses it. */
async function maybeRemindLoginEnd(nip, account) {
	const certificate = account.loginMethod === 'certificate';
	let validTo = certificate ? account.certificateValidTo : account.tokenValidTo;
	// A token saved before 2.0.0: its end is read once from the text kept since the last PIN
	if (!certificate && validTo === undefined) {
		const token = await getKsefTokenPlain(nip);
		if (!token) return;
		validTo = tokenValidUntil(token);
		await saveAccount(nip, { tokenValidTo: validTo });
	}
	if (!validTo) return;
	if (validTo <= Date.now()) return;
	const daysLeft = calendarDaysUntil(validTo);
	const days = LOGIN_REMINDER_DAYS.filter((d) => daysLeft <= d).at(-1);
	if (days === undefined) return;
	const ps = await getPollState(nip);
	const last = ps.loginReminder;
	if (last?.validTo === validTo && last.days <= days) return;
	await savePollState(nip, { ...ps, loginReminder: { validTo, days } });

	const config = await getConfig();
	if (!config.notificationsEnabled) return;
	const when = endsWhen(validTo);
	const company = account.companyName ? ` (${account.companyName})` : '';
	// A new id each time: one that is still in the notification centre would be replaced silently
	await showNotification(`ksef-login-ending-${nip}-${Date.now()}`, {
		title: `${certificate ? '📄' : '🔑'} KSeF Monitor${company}: ${certificate ? 'certyfikat' : 'token'} wygasa ${when}`,
		message: certificate
			? 'Wygeneruj nowy w portalu KSeF, a potem kliknij tutaj i podaj go w rozszerzeniu.'
			: 'Wygeneruj nowy token w portalu KSeF, a potem kliknij tutaj i wklej go w rozszerzeniu.',
	});
}

/** Calendar days from today to the day of `time`, in local time: 0 today, 1 tomorrow. */
function calendarDaysUntil(time) {
	const day = (t) => {
		const d = new Date(t);
		return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	};
	return Math.round((day(time) - day(Date.now())) / 86_400_000);
}

/** "dziś o 13:45", "jutro" or "za 12 dni": a certificate ends at an exact moment, not at midnight. */
function endsWhen(time) {
	const days = calendarDaysUntil(time);
	if (days === 0)
		return `dziś o ${new Date(time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
	return days === 1 ? 'jutro' : `za ${days} dni`;
}

// ─── Test połączenia (onboarding) ─────────────────────────────────────────────

async function testConnection(nip, pin) {
	const encrypted = await getEncryptedToken(nip);
	if (!encrypted) throw new Error('Brak zapisanego tokenu.');

	const ksefToken = await decryptToken(encrypted, pin);
	await unlockContent();
	const accessToken = await loginWithToken(nip, ksefToken);

	const client = new KSeFClient();
	const result = await client.queryInvoiceMetadata(accessToken, new Date(0));

	const pendingCount = await initializeArchive(nip, result.invoices, result.hwm);
	await updateTotalBadge();
	await recordPollSuccess(nip);

	return {
		authenticated: true,
		invoiceCount: pendingCount,
		message: `Połączono pomyślnie. Faktur z bieżącego miesiąca: ${pendingCount}`,
	};
}

// ─── Badge (zagregowany) ──────────────────────────────────────────────────────

async function updateTotalBadge() {
	const nips = await getNipList();
	let total = 0;
	let needsNewToken = false;
	let needsPin = false;

	for (const nip of nips) {
		const account = await getAccount(nip);
		needsNewToken ||= Boolean(account?.pollState?.needsNewToken);
		needsPin ||= Boolean(account?.pollState?.needsPin);
		total += account?.invoiceState?.pendingInvoices?.length ?? 0;
	}

	// A token KSeF rejected needs action most; then a PIN, without which no new invoice can arrive
	if (needsNewToken) {
		await setBadge(-1);
	} else if (needsPin) {
		await chrome.action.setBadgeText({ text: 'PIN' });
		await chrome.action.setBadgeBackgroundColor({ color: '#ef6c00' });
	} else {
		await setBadge(total);
	}
}

async function setBadge(count) {
	if (count < 0) {
		await chrome.action.setBadgeText({ text: '!' });
		await chrome.action.setBadgeBackgroundColor({ color: '#e53935' });
		return;
	}
	if (count === 0) {
		await chrome.action.setBadgeText({ text: '' });
		return;
	}
	await chrome.action.setBadgeText({ text: count > 99 ? '99+' : String(count) });
	await chrome.action.setBadgeBackgroundColor({ color: '#1565c0' });
}

// ─── Powiadomienia ────────────────────────────────────────────────────────────

async function maybeNotify(nip, count, invoices, companyName) {
	const config = await getConfig();
	if (!config.notificationsEnabled) return;

	const text = newInvoicesText(count);
	const title = companyName ? `📄 ${companyName}: ${text}` : `📄 KSeF: ${text}`;
	const id = `ksef-new-invoices-${nip}-${Date.now()}`;
	// Behind the lock the user learns that invoices came, not from whom
	if (!(await isContentUnlocked())) {
		await showNotification(id, { title, message: 'Otwórz rozszerzenie i wpisz PIN, żeby zobaczyć szczegóły.' });
		return;
	}
	const items = invoices.slice(0, 4).map((inv) => ({
		title: truncate(inv.sellerName, 40),
		message: inv.invoiceNumber || inv.issueDate?.substring(0, 10) || '',
	}));

	await showNotification(id, {
		title,
		message: items[0]?.title ?? 'Otwórz rozszerzenie, aby zobaczyć',
		items,
	});
}

async function maybeNotifyNeedsPin() {
	const config = await getConfig();
	if (!config.notificationsEnabled) return;
	await showNotification(`ksef-needs-pin-${Date.now()}`, {
		title: '🔑 KSeF Monitor: wymagane zalogowanie',
		message: 'Sesja wygasła. Kliknij ikonę rozszerzenia i wprowadź PIN.',
		sticky: true,
	});
}

// A click on a notification opens the popup at the company it was about
chrome.notifications.onClicked.addListener(async (id) => {
	chrome.notifications.clear(id);
	const nip = id.match(/\b\d{10}\b/)?.[0];
	if (nip && (await getAccount(nip))) await setActiveNip(nip);
	try {
		await chrome.action.openPopup();
		return;
	} catch (err) {
		console.warn('openPopup failed, focusing the browser window', err);
	}
	try {
		// Chromium opens the popup only in a focused window; a click in the system's notification
		// centre leaves the browser behind
		const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
		await chrome.windows.update(win.id, { focused: true });
		await chrome.action.openPopup({ windowId: win.id });
	} catch (err) {
		// Older browsers, no browser window at all, or no user gesture (Firefox)
		console.warn('openPopup failed again, opening a window', err);
		await chrome.windows.create({
			url: chrome.runtime.getURL('popup.html'),
			type: 'popup',
			width: 340,
			height: 640,
		});
	}
});

async function notifyError(title, message) {
	await showNotification('ksef-error', { title, message });
}

// ─── Alarm helpers ────────────────────────────────────────────────────────────

async function reinitializeArchive(nip) {
	const client = new KSeFClient();
	const token = await getAccessToken(nip, client);
	const result = await client.queryInvoiceMetadata(token, new Date(0));
	const pendingCount = await initializeArchive(nip, result.invoices, result.hwm);
	return { count: result.invoices.length, pendingCount };
}

async function rescheduleAlarmAfterBackoff(nip, retryAfterSeconds) {
	await clearAlarm(nip);
	const config = await getConfig();
	// The next poll comes a second after the wait KSeF asked for is over (not rounded up to a whole
	// minute), then at the usual interval
	await chrome.alarms.create(alarmName(nip), {
		when: Date.now() + (Math.max(30, retryAfterSeconds) + 1) * 1000,
		periodInMinutes: config.pollIntervalMinutes,
	});
}

function truncate(str, max) {
	if (!str) return '';
	return str.length <= max ? str : str.substring(0, max - 1) + '…';
}
