/**
 * popup.js – logika interfejsu popup
 *
 * Stan faktur (v1.1 multi-NIP):
 *   accounts    – lista kont z pollState i invoiceState per NIP
 *   activeNip   – aktywny NIP (wybrany przez użytkownika)
 *   config      – globalna konfiguracja (interwał, powiadomienia, threshold)
 *
 * Renderowanie: NipSelector u góry viewMain, lista faktur dla activeNip
 * Badge = zagregowana liczba pending ze wszystkich NIP-ów
 */

// ─── Stan ─────────────────────────────────────────────────────────────────────

let config = {};
let accounts = []; // [{ nip, companyName, pendingCount, pollState }]
let activeNip = null;
let contentLocked = true;

// Skróty do danych aktywnego konta
const activeAccount = () => accounts.find((a) => a.nip === activeNip) ?? null;
const activeInvoices = () => activeAccount()?.invoiceState ?? { pendingInvoices: [], recentArchive: [] };
const activePollState = () => activeAccount()?.pollState ?? {};

// Toast
let toastTimer = null;
let toastInvoiceId = null;
let toastInvoiceType = null;
let toastBulkSnapshot = null;

// Reaguj na zmiany storage gdy popup jest otwarty
chrome.storage.onChanged.addListener(async (changes, area) => {
	// The computer went idle or its screen was locked while the popup was open
	if (area === 'session' && changes.contentUnlocked && !changes.contentUnlocked.newValue) {
		contentLocked = true;
		determineAndShowView();
		return;
	}
	if (area !== 'local') return;
	if (changes.ksefStatus) renderKsefStatus(changes.ksefStatus.newValue);
	if (!changes.accounts) return;

	// Reaguj tylko gdy zmienia się lista NIP-ów (dodanie/usunięcie konta),
	// nie przy każdej aktualizacji pollState/invoiceState
	const prevNips = new Set(Object.keys(changes.accounts.oldValue ?? {}));
	const currNips = new Set(Object.keys(changes.accounts.newValue ?? {}));
	const nipListChanged = prevNips.size !== currNips.size || [...currNips].some((n) => !prevNips.has(n));

	if (!nipListChanged) {
		// A new token or certificate given in the wizard, or a refusal while the popup is open:
		// the view depends on these flags of the active company
		const flags = (accounts) => {
			const ps = accounts?.[activeNip]?.pollState ?? {};
			return `${Boolean(ps.needsNewToken)}|${Boolean(ps.needsPin)}`;
		};
		if (flags(changes.accounts.oldValue) !== flags(changes.accounts.newValue)) {
			await loadState();
			determineAndShowView();
			return;
		}
		// A poll finished or KSeF asked for a wait while the popup is open: the status row follows
		const status = (accounts) => {
			const ps = accounts?.[activeNip]?.pollState ?? {};
			return `${ps.lastSuccessTime}|${ps.backoffUntil}|${ps.consecutiveErrors}|${ps.transientErrors}`;
		};
		if (status(changes.accounts.oldValue) !== status(changes.accounts.newValue)) {
			await loadState();
			document.getElementById('lastCheck').textContent = lastCheckText(activePollState());
			renderStatusBadge();
		}
		return;
	}

	const wasEmpty = prevNips.size === 0;
	await loadState();
	// Pierwsze konto – idź do głównego widoku (użytkownik skończył onboarding)
	// Kolejne zmiany (dodanie/usunięcie) – zostań w ustawieniach
	if (wasEmpty || contentLocked || activePollState().needsPin || activePollState().needsNewToken) {
		determineAndShowView();
	} else {
		renderMainView();
		showSettingsView();
	}
});

// ─── Init ─────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
	// Not invoice data, so it shows in every view, the PIN lock included
	chrome.storage.local.get('ksefStatus').then(({ ksefStatus }) => renderKsefStatus(ksefStatus));
	await loadState();
	determineAndShowView();
	bindEvents();
});

// Odśwież stan gdy popup odzyska focus (np. po zamknięciu okna onboardingu)
window.addEventListener('focus', async () => {
	const prevNips = accounts.map((a) => a.nip).join(',');
	const wasEmpty = accounts.length === 0;
	const wasLocked = contentLocked;
	await loadState();
	const currNips = accounts.map((a) => a.nip).join(',');
	// The browser also sends focus while the popup is opening, before the first render
	if (currNips === prevNips && wasLocked === contentLocked) return;
	if (wasEmpty || wasLocked !== contentLocked) {
		determineAndShowView();
	} else {
		showSettingsView();
	}
});

async function loadState() {
	contentLocked = !(await chrome.storage.session.get('contentUnlocked')).contentUnlocked;

	// Globalna konfiguracja
	const cfgResult = await chrome.storage.local.get('config');
	config = cfgResult.config ?? {
		pollIntervalMinutes: 60,
		notificationsEnabled: false,
	};

	// Pobierz podsumowanie wszystkich kont z background
	const response = await chrome.runtime.sendMessage({ type: 'GET_ACCOUNTS_SUMMARY' }).catch(() => null);
	if (response?.ok) {
		accounts = response.accounts ?? [];
		activeNip = response.activeNip ?? accounts[0]?.nip ?? null;
	} else {
		// Fallback: SW nie żyje jeszcze (zimny start) – czytaj bezpośrednio z storage
		const raw = await chrome.storage.local.get(['accounts', 'activeNip']);
		const storedAccounts = raw.accounts ?? {};
		accounts = Object.entries(storedAccounts).map(([nip, account]) => ({
			nip,
			companyName: account.companyName,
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
		activeNip = raw.activeNip ?? accounts[0]?.nip ?? null;
	}
}

// ─── Dostępność KSeF ──────────────────────────────────────────────────────────

const FAILURE_TEXT = { timeout: 'przekroczony czas odpowiedzi', network: 'błąd sieci', server: 'błąd serwera KSeF' };

function statusTime(ts) {
	const d = new Date(ts);
	const today = d.toDateString() === new Date().toDateString();
	const opts = today
		? { hour: '2-digit', minute: '2-digit' }
		: { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' };
	return d.toLocaleString('pl-PL', /** @type {Intl.DateTimeFormatOptions} */ (opts));
}

/** Footer indicator from the outcome of the extension's own requests to KSeF (storage key ksefStatus). */
function renderKsefStatus(status) {
	const el = document.getElementById('ksefStatus');
	const text = document.getElementById('ksefStatusText');
	if (!el || !text) return;
	if (status?.failingSince) {
		el.dataset.state = 'down';
		text.textContent = 'Brak połączenia od ' + statusTime(status.failingSince);
		const lastOk = status.lastOkAt ? '. Ostatnia odpowiedź ' + statusTime(status.lastOkAt) : '';
		el.title =
			'Ostatnia próba ' +
			statusTime(status.lastFailAt) +
			': ' +
			(FAILURE_TEXT[status.lastFailure] ?? 'błąd') +
			lastOk;
	} else if (status?.lastOkAt) {
		el.dataset.state = 'up';
		text.textContent = 'KSeF działa';
		el.title = 'Ostatnia odpowiedź ' + statusTime(status.lastOkAt) + ' (' + status.lastOkMs + ' ms)';
	} else {
		el.dataset.state = 'unknown';
		text.textContent = 'KSeF: brak danych';
		el.title = 'Rozszerzenie jeszcze nie łączyło się z KSeF';
	}
}

// ─── Routing ──────────────────────────────────────────────────────────────────

// The list locks after the computer has been idle, its screen was locked (Chrome) or the browser
// was closed. The background sets the lock and goes on polling; UNLOCK checks the PIN there.

function determineAndShowView() {
	if (accounts.length === 0) {
		showView('viewSetup');
		return;
	}

	const ps = activePollState();

	if (ps.needsNewToken) {
		renderNewLoginView();
		showView('viewNewToken');
		return;
	}
	if (ps.needsPin || contentLocked) {
		showView('viewPin');
		return;
	}

	renderMainView();
}

/**
 * KSeF refused the login secret. A token can be pasted here; a certificate is replaced in the
 * wizard window, which can also switch the company to the other method.
 */
function renderNewLoginView() {
	const account = accounts.find((a) => a.nip === activeNip);
	const certificate = account?.loginMethod === 'certificate';
	const lastError = account?.pollState?.lastError;
	const reasonEl = document.getElementById('newLoginReason');
	const reason = lastError?.message?.replace(/^Autoryzacja odrzucona:\s*/, '');
	reasonEl.hidden = !reason;
	reasonEl.textContent = reason ? `Powód podany przez KSeF: ${reason}` : '';

	document.getElementById('newLoginTitle').textContent = certificate
		? '⚠️ KSeF odrzucił certyfikat'
		: '⚠️ Token unieważniony';
	document.getElementById('newLoginLastCheck').textContent = lastCheckText(account?.pollState ?? {});
	// With several companies the switcher shows which one this is; the line names it otherwise
	renderNipSelector('newLoginSelector');
	document.getElementById('newLoginCompany').textContent =
		accounts.length > 1
			? `NIP ${activeNip}`
			: account?.companyName
				? `${account.companyName} · NIP ${activeNip}`
				: `NIP ${activeNip}`;
	checkNewTokenNip();
	document.getElementById('newTokenForm').hidden = certificate;
	const hint = document.getElementById('newLoginHint');
	if (certificate) {
		hint.textContent =
			(lastError?.advice ?? 'Sprawdź certyfikat w portalu KSeF.') + ' Potem podaj nowy certyfikat albo token.';
	} else {
		hint.textContent = 'Wygeneruj nowy token w portalu KSeF, wklej go poniżej i potwierdź PIN-em.';
	}
	const renew = document.getElementById('btnRenewLogin');
	// The wizard offers both methods, so the button names neither
	renew.textContent = certificate ? 'Wybierz sposób logowania' : 'Albo wybierz inny sposób logowania';
	renew.className = certificate ? 'btn btn-primary' : 'btn btn-secondary';
}

/** The PIN view serves two cases: an ended KSeF session and a list that is only locked. */
function renderPinView() {
	const ended = Boolean(activePollState().needsPin);
	document.getElementById('pinTitle').textContent = ended ? '🔑 Sesja wygasła' : '🔒 Lista faktur jest zablokowana';
	document.getElementById('pinHint').textContent = ended
		? 'Wpisz PIN, aby ponownie połączyć się z KSeF.'
		: 'Wpisz PIN, aby zobaczyć faktury. Nowe faktury sprawdzają się cały czas.';
	document.getElementById('btnPinConfirm').textContent = ended ? 'Zaloguj ponownie' : 'Odblokuj';
}

function showView(id) {
	// Every way to the list and the settings ends here, so the lock does not depend on the callers
	if (contentLocked && accounts.length > 0 && (id === 'viewMain' || id === 'viewSettings')) id = 'viewPin';
	if (id === 'viewPin') renderPinView();
	document.querySelectorAll('.view').forEach((v) => {
		v.classList.remove('active');
		v.inert = true;
	});
	const activeView = document.getElementById(id);
	activeView?.classList.add('active');
	if (activeView) activeView.inert = false;

	// Auto-focus – kursor od razu w odpowiednim polu
	const focusMap = {
		viewPin: 'pinBox0',
		viewNewToken:
			accounts.find((a) => a.nip === activeNip)?.loginMethod === 'certificate'
				? 'btnRenewLogin'
				: 'newTokenInput',
		viewSettings: 'settingsStart',
	};
	const targetId = focusMap[id];
	if (targetId) {
		// rAF żeby poczekać na display:block zanim focus zadziała
		requestAnimationFrame(() => document.getElementById(targetId)?.focus());
	}
}

// ─── Widok główny ─────────────────────────────────────────────────────────────

function renderMainView() {
	if (contentLocked) {
		document.getElementById('invoiceList').innerHTML = '';
		showView('viewPin');
		return;
	}
	// Upewnij się że viewMain jest widoczny zanim zmierzymy layout (getBoundingClientRect)
	showView('viewMain');
	const inv = activeInvoices();
	const ps = activePollState();
	const pending = inv.pendingInvoices ?? [];
	const archive = inv.recentArchive ?? [];
	const count = pending.length;

	// NipSelector
	renderNipSelector();

	// Licznik
	const countEl = document.getElementById('invoiceCount');
	countEl.textContent = count;
	countEl.className = 'counter-num' + (count === 0 ? ' zero' : '');
	document.getElementById('counterSub').textContent = plural(
		count,
		'nieprzejrzana',
		'nieprzejrzane',
		'nieprzejrzanych',
	);

	// Czas ostatniego sprawdzenia
	document.getElementById('lastCheck').textContent = lastCheckText(ps);

	renderStatusBadge();

	// Ustaw wysokość listy używając znanych stałych (z logów):
	// header=42, footer=30, btnRow=53, mainWrap fixed parts (status+counter+padding+margins)=90
	// Cel: popup = 596px (Chrome limit 600px - 4px zapasu)
	{
		const HEADER = 42,
			FOOTER = 30,
			BTN_ROW = 51,
			WRAP_FIXED = 90,
			MAX_H = 600;
		const nipSel = document.getElementById('nipSelector');
		const nipH = nipSel && nipSel.style.display !== 'none' ? nipSel.getBoundingClientRect().height + 8 : 0;
		const list = document.getElementById('invoiceList');
		if (list) list.style.height = Math.max(150, MAX_H - HEADER - WRAP_FIXED - nipH - BTN_ROW - FOOTER) + 'px';
	}

	renderInvoiceList(pending, archive);
}

/** When invoices were last fetched; still true after KSeF refuses a later login. */
function lastCheckText(ps) {
	const qt = ps.lastSuccessTime;
	return qt
		? 'Sprawdzono ' +
				new Date(qt).toLocaleString('pl-PL', {
					day: '2-digit',
					month: '2-digit',
					hour: '2-digit',
					minute: '2-digit',
				})
		: 'Nigdy nie sprawdzono';
}

// ─── NipSelector ─────────────────────────────────────────────────────────────

function renderNipSelector(containerId = 'nipSelector') {
	const container = document.getElementById(containerId);
	if (!container) return;

	// Ukryj selector jeśli tylko jeden NIP
	if (accounts.length <= 1) {
		container.style.display = 'none';
		return;
	}

	container.style.display = 'flex';
	container.style.flexDirection = 'column';
	container.innerHTML = '';

	if (accounts.length <= 3) {
		// Do 3 NIP-ów → przyciski w kolumnie
		accounts.forEach((account) => {
			const btn = document.createElement('button');
			btn.className = 'nip-btn' + (account.nip === activeNip ? ' active' : '');
			const name = account.companyName || `NIP ${account.nip}`;
			const labelSpan = document.createElement('span');
			labelSpan.className = 'nip-btn-label';
			labelSpan.textContent = name;
			btn.appendChild(labelSpan);
			const refused = Boolean(account.pollState?.needsNewToken);
			// A token or certificate that ends soon or has ended: the lock of the settings, small
			const login = refused ? null : loginStatus(account);
			if (login && login.level !== 'ok') {
				const mark = document.createElement('span');
				mark.className = `nip-login-mark login-${login.level}`;
				mark.appendChild(iconFrom('tplLockIcon'));
				btn.appendChild(mark);
			}
			if (refused || account.pendingCount > 0) {
				const badgeSpan = document.createElement('span');
				badgeSpan.className = refused ? 'nip-badge refused' : 'nip-badge';
				badgeSpan.textContent = refused ? '!' : account.pendingCount;
				btn.appendChild(badgeSpan);
			}
			btn.setAttribute(
				'aria-label',
				`${name}, ${refused ? 'KSeF odrzucił logowanie' : newCountText(account.pendingCount)}${login && login.level !== 'ok' ? `. ${login.text}` : ''}`,
			);
			btn.setAttribute(
				'title',
				login && login.level !== 'ok' ? `NIP ${account.nip}. ${login.text}` : account.nip,
			);
			btn.addEventListener('click', () => switchNip(account.nip));
			container.appendChild(btn);
		});
	} else {
		// 3+ NIP-ów → dropdown
		const select = document.createElement('select');
		select.className = 'nip-select';
		select.setAttribute('aria-label', 'Wybierz NIP');
		accounts.forEach((account) => {
			const opt = document.createElement('option');
			opt.value = account.nip;
			const label = account.companyName
				? `${trunc(account.companyName, 20)} (${account.nip})`
				: `NIP ${account.nip}`;
			const login = loginStatus(account);
			const ending = !account.pollState?.needsNewToken && login.level !== 'ok' ? ` · 🔒 ${login.text}` : '';
			opt.textContent = account.pollState?.needsNewToken
				? `${label} · ⚠️ odrzucone logowanie`
				: (account.pendingCount > 0 ? `${label} · ${newCountText(account.pendingCount)}` : label) + ending;
			if (account.nip === activeNip) opt.selected = true;
			select.appendChild(opt);
		});
		select.addEventListener('change', () => switchNip(select.value));
		container.appendChild(select);
	}
}

async function switchNip(nip) {
	activeNip = nip;
	await chrome.runtime.sendMessage({ type: 'SET_ACTIVE_NIP', nip });
	renderedPendingCount = RENDER_PAGE;
	renderedArchiveCount = RENDER_PAGE;
	// A company whose login KSeF refused opens on its own view, not on a stale list
	determineAndShowView();
}

// ─── Status badge ─────────────────────────────────────────────────────────────

function renderStatusBadge() {
	const el = document.getElementById('pollStatus');
	const ps = activePollState();
	el.classList.remove('clickable', 's-ok', 's-warn', 's-err', 's-pin');
	el.title = '';
	el.setAttribute('aria-live', 'polite');
	clearInterval(_backoffTimer);
	const until = ps.backoffUntil ? new Date(ps.backoffUntil) : null;
	updateCheckNowButton(until > new Date() ? until : null);

	if (ps.needsPin) {
		el.textContent = 'Wymagany PIN →';
		el.classList.add('s-pin', 'clickable');
		el.onclick = () => showView('viewPin');
	} else if (until > new Date()) {
		// KSeF answered 429: the pill says why, the button counts down to the next check
		const at = until.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
		el.textContent = 'Wykorzystano limit zapytań';
		el.title = `KSeF przyjmuje tylko określoną liczbę zapytań na godzinę. Rozszerzenie sprawdzi faktury samo o ${at}.`;
		el.classList.add('s-warn');
		el.onclick = null;
		_backoffTimer = setInterval(
			() => (until <= Date.now() ? renderStatusBadge() : updateCheckNowButton(until)),
			1000,
		);
	} else if ((ps.transientErrors ?? 0) > 0) {
		el.textContent = 'Brak połączenia';
		el.title = 'Rozszerzenie samo spróbuje ponownie.';
		el.classList.add('s-warn');
		el.onclick = null;
	} else if ((ps.consecutiveErrors ?? 0) > 0) {
		el.textContent = `Błąd (${ps.consecutiveErrors}×)`;
		el.classList.add('s-err');
		el.onclick = null;
	} else if (loginEndsSoon()) {
		// A token or certificate that ends within 30 days: the pill opens the wizard to give a new one
		const account = accounts.find((a) => a.nip === activeNip);
		const certificate = account.loginMethod === 'certificate';
		const validTo = new Date(loginValidTo(account));
		const expired = validTo < new Date();
		const what = certificate ? 'Certyfikat' : 'Token';
		el.textContent = expired
			? `${what} wygasł →`
			: `${what} do ${validTo.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' })} →`;
		el.title = expired
			? `${what} KSeF wygasł. Kliknij, aby podać nowy albo zmienić sposób logowania.`
			: `${what} KSeF wygasa ${validTo.toLocaleDateString('pl-PL')}. Wygeneruj nowy w portalu KSeF i kliknij, aby go podać.`;
		el.classList.add(expired ? 's-err' : 's-warn', 'clickable');
		el.onclick = () => {
			chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'renew', nip: activeNip });
			window.close();
		};
	} else {
		el.textContent = 'OK';
		el.classList.add('s-ok');
		el.onclick = null;
	}
}

const LOGIN_WARNING_MS = 30 * 86_400_000;

/** When the company's token or certificate ends (ms), or null when that is not known. */
function loginValidTo(account) {
	return (account.loginMethod === 'certificate' ? account.certificateValidTo : account.tokenValidTo) ?? null;
}

/** The active company's token or certificate ends within 30 days or has ended. */
function loginEndsSoon() {
	const account = accounts.find((a) => a.nip === activeNip);
	const validTo = account ? loginValidTo(account) : null;
	return Boolean(validTo) && validTo - Date.now() <= LOGIN_WARNING_MS;
}

// ─── Lista faktur ─────────────────────────────────────────────────────────────

/**
 * A copy of an icon kept in a <template> of popup.html, so no markup goes through innerHTML.
 * @param {string} id
 */
function iconFrom(id) {
	return /** @type {HTMLTemplateElement} */ (document.getElementById(id)).content.firstElementChild.cloneNode(true);
}

// Persists collapse state across re-renders during the session
const sectionCollapsed = { pending: false, archive: false };

// Render counters – ile pozycji aktualnie wyrenderowanych (reset przy renderMainView)
let renderedPendingCount = 10;
let renderedArchiveCount = 10;
const RENDER_PAGE = 10;

function makeSectionLabel(text, type, bodyEl, bodyId) {
	const lbl = document.createElement('div');
	lbl.className = `list-section-label${type === 'pending' ? ' pending' : ''}`;
	if (sectionCollapsed[type]) lbl.classList.add('collapsed');

	// Tekst – przewija listę do tej sekcji
	const btnScroll = document.createElement('button');
	btnScroll.className = 'section-label-text';
	btnScroll.textContent = text;
	btnScroll.setAttribute('aria-label', `Przewiń do sekcji ${type === 'pending' ? 'Nowe' : 'Wcześniejsze'}`);
	btnScroll.addEventListener('click', () => {
		const list = document.getElementById('invoiceList');
		if (type === 'pending') {
			// "Nowe" jest sticky – przewijamy listę do góry żeby odsłonić treść sekcji
			list.scrollTo({ top: 0, behavior: 'smooth' });
		} else {
			lbl.scrollIntoView({ behavior: 'smooth', block: 'start' });
		}
	});

	// Chevron – zwija/rozwija
	const btnToggle = document.createElement('button');
	btnToggle.className = 'section-chevron';
	btnToggle.appendChild(iconFrom('tplChevron'));
	btnToggle.setAttribute('aria-expanded', sectionCollapsed[type] ? 'false' : 'true');
	if (bodyId) btnToggle.setAttribute('aria-controls', bodyId);
	btnToggle.setAttribute(
		'aria-label',
		`${sectionCollapsed[type] ? 'Rozwiń' : 'Zwiń'} sekcję ${type === 'pending' ? 'Nowe' : 'Wcześniejsze'}`,
	);

	const toggle = () => {
		sectionCollapsed[type] = !sectionCollapsed[type];
		lbl.classList.toggle('collapsed', sectionCollapsed[type]);
		bodyEl.classList.toggle('collapsed', sectionCollapsed[type]);
		btnToggle.setAttribute('aria-expanded', sectionCollapsed[type] ? 'false' : 'true');
		btnToggle.setAttribute(
			'aria-label',
			`${sectionCollapsed[type] ? 'Rozwiń' : 'Zwiń'} sekcję ${type === 'pending' ? 'Nowe' : 'Wcześniejsze'}`,
		);
	};
	btnToggle.addEventListener('click', toggle);

	lbl.appendChild(btnScroll);
	lbl.appendChild(btnToggle);
	return lbl;
}

function renderInvoiceList(pending, archive) {
	const list = document.getElementById('invoiceList');
	list.innerHTML = '';

	const hasPending = pending.length > 0;
	const hasArchive = archive.length > 0;

	if (!hasPending && !hasArchive) {
		const es = document.createElement('div');
		es.className = 'empty-state';
		es.innerHTML = `<div class="empty-state-icon"><svg width="36" height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="18" cy="18" r="17" stroke="#c5cae9" stroke-width="1.5"/><path d="M11 18.5l5 5 9-9" stroke="#1565c0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>`;
		const txt = document.createElement('div');
		txt.className = 'empty-state-text';
		txt.textContent = 'Wszystko przejrzane';
		const sub = document.createElement('div');
		sub.className = 'empty-state-sub';
		sub.textContent = 'Powiadomimy Cię o nowych fakturach';
		es.appendChild(txt);
		es.appendChild(sub);
		list.appendChild(es);
		return;
	}

	if (hasPending) {
		const sorted = [...pending].sort((a, b) =>
			(b.issueDate || b.fetchedAt || '').localeCompare(a.issueDate || a.fetchedAt || ''),
		);
		const visible = sorted.slice(0, renderedPendingCount);
		const remaining = sorted.length - visible.length;

		const body = document.createElement('div');
		body.className = 'section-body' + (sectionCollapsed.pending ? ' collapsed' : '');
		body.id = 'sectionBodyPending';
		const inner = document.createElement('div'); // wymagane przez grid-trick

		visible.forEach((inv) => inner.appendChild(buildInvoiceRow(inv, 'pending')));

		// Przyciski na dole sekcji Nowe
		const actionsRow = document.createElement('div');
		actionsRow.className = 'section-actions';

		if (remaining > 0) {
			const btnMore = document.createElement('button');
			btnMore.className = 'btn-section-action';
			btnMore.textContent = `Pokaż kolejne ${Math.min(RENDER_PAGE, remaining)} nowe (${remaining} oczekujących)`;
			btnMore.addEventListener('click', () => {
				renderedPendingCount += RENDER_PAGE;
				const inv = activeInvoices();
				renderInvoiceList(inv.pendingInvoices ?? [], inv.recentArchive ?? []);
			});
			actionsRow.appendChild(btnMore);
		}

		const btnAll = document.createElement('button');
		btnAll.className = 'btn-section-action btn-section-action--all';
		btnAll.textContent = `Oznacz wszystkie nowe (${sorted.length}) jako przejrzane`;
		btnAll.addEventListener('click', async () => {
			const snapshot = [...(activeInvoices().pendingInvoices ?? [])];
			if (snapshot.length === 0) return;
			await chrome.runtime.sendMessage({ type: 'MARK_ALL_NOTICED', nip: activeNip });
			// Aktualizuj lokalny stan konta
			const acc = activeAccount();
			if (acc) {
				acc.invoiceState.recentArchive = [...snapshot, ...(acc.invoiceState.recentArchive ?? [])];
				acc.invoiceState.pendingInvoices = [];
				acc.pendingCount = 0;
			}
			renderedPendingCount = RENDER_PAGE;
			renderMainView();
			showBulkToast(snapshot);
		});
		actionsRow.appendChild(btnAll);
		inner.appendChild(actionsRow);

		body.appendChild(inner);
		const pendingLabel = makeSectionLabel(`Nowe (${pending.length})`, 'pending', body, 'sectionBodyPending');
		list.appendChild(pendingLabel);
		list.appendChild(body);
		if (hasArchive) {
			// Ustaw top dla "Wcześniejsze" po wyrenderowaniu Nowe – sticky stacking
			requestAnimationFrame(() => {
				const h = pendingLabel.getBoundingClientRect().height;
				const archiveLabel = list.querySelector('.list-section-label:not(.pending)');
				if (archiveLabel) archiveLabel.style.top = `${h}px`;
			});
		}
	}

	if (hasArchive) {
		const sorted = [...archive].sort((a, b) =>
			(b.issueDate || b.fetchedAt || '').localeCompare(a.issueDate || a.fetchedAt || ''),
		);
		const visible = sorted.slice(0, renderedArchiveCount);
		const remaining = sorted.length - visible.length;

		const body = document.createElement('div');
		body.className = 'section-body' + (sectionCollapsed.archive ? ' collapsed' : '');
		body.id = 'sectionBodyArchive';
		const inner = document.createElement('div'); // wymagane przez grid-trick

		visible.forEach((inv) => inner.appendChild(buildInvoiceRow(inv, 'archive')));

		if (remaining > 0) {
			const actionsRow = document.createElement('div');
			actionsRow.className = 'section-actions';
			const btnMore = document.createElement('button');
			btnMore.className = 'btn-section-action';
			btnMore.textContent = `Pokaż kolejne ${Math.min(RENDER_PAGE, remaining)} wcześniejsze (${remaining} pozostałych)`;
			btnMore.addEventListener('click', () => {
				renderedArchiveCount += RENDER_PAGE;
				const inv = activeInvoices();
				renderInvoiceList(inv.pendingInvoices ?? [], inv.recentArchive ?? []);
			});
			actionsRow.appendChild(btnMore);
			inner.appendChild(actionsRow);
		}

		body.appendChild(inner);
		list.appendChild(makeSectionLabel(`Wcześniejsze (${archive.length})`, 'archive', body, 'sectionBodyArchive'));
		list.appendChild(body);
	}
}

function buildInvoiceRow(inv, type) {
	const item = document.createElement('div');
	item.className = `inv-item ${type}`;
	item.dataset.id = inv.id;

	const date = inv.issueDate
		? new Date(inv.issueDate).toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: '2-digit' })
		: '';
	const amount =
		inv.grossAmount != null
			? inv.grossAmount.toLocaleString('pl-PL', {
					style: 'currency',
					currency: inv.currency || 'PLN',
					maximumFractionDigits: 2,
				})
			: '';

	const portalTitle = inv.ksefRef
		? `Otwórz Aplikację Podatnika KSeF\n(numer ${inv.ksefRef} zostanie skopiowany do schowka)`
		: 'Otwórz Aplikację Podatnika KSeF';

	// Grid: seller + portal (wiersz 1), meta + akcje (wiersz 2)
	const seller = document.createElement('div');
	seller.className = 'inv-seller';
	seller.title = inv.sellerName ?? '';
	seller.textContent = trunc(inv.sellerName, 40);

	const portal = document.createElement('button');
	portal.className = 'inv-portal';
	portal.textContent = '↗';
	portal.title = portalTitle;
	portal.addEventListener('click', (e) => {
		e.stopPropagation();
		handleOpenInPortal(inv.ksefRef);
	});

	const meta = document.createElement('div');
	meta.className = 'inv-meta';

	const metaDate = document.createElement('span');
	metaDate.className = 'inv-meta-date';
	metaDate.textContent = date;

	const metaNum = document.createElement('span');
	metaNum.className = 'inv-meta-number';
	metaNum.title = inv.invoiceNumber ?? '';
	metaNum.textContent = trunc(inv.invoiceNumber, 30);

	const metaAmount = document.createElement('span');
	metaAmount.className = 'inv-meta-amount';
	metaAmount.textContent = amount;

	meta.appendChild(metaDate);
	meta.appendChild(metaNum);
	meta.appendChild(metaAmount);

	const actions = document.createElement('div');
	actions.className = 'inv-actions';

	if (type === 'pending') {
		const btnDone = document.createElement('button');
		btnDone.className = 'inv-act inv-act-done';
		btnDone.title = 'Oznacz jako przejrzaną';
		btnDone.textContent = '✓';
		btnDone.addEventListener('click', (e) => {
			e.stopPropagation();
			handleMarkNoticed(inv, item);
		});
		actions.appendChild(btnDone);
	} else {
		const btnStar = document.createElement('button');
		btnStar.className = 'inv-act inv-act-star';
		btnStar.title = 'Przywróć do nowych';
		btnStar.textContent = '★';
		btnStar.addEventListener('click', (e) => {
			e.stopPropagation();
			handleRestoreToPending(inv, item);
		});

		const btnHide = document.createElement('button');
		btnHide.className = 'inv-act inv-act-hide';
		btnHide.title = 'Ukryj z listy';
		btnHide.textContent = '✕';
		btnHide.addEventListener('click', (e) => {
			e.stopPropagation();
			handleDismissArchive(inv, item);
		});

		actions.appendChild(btnStar);
		actions.appendChild(btnHide);
	}

	item.appendChild(seller);
	item.appendChild(portal);
	item.appendChild(meta);
	item.appendChild(actions);

	return item;
}

// ─── Mark as noticed + undo toast ─────────────────────────────────────────────

async function handleRestoreToPending(inv, itemEl) {
	itemEl.classList.add('dismissing');
	await chrome.runtime.sendMessage({ type: 'UNDO_NOTICED', invoiceId: inv.id, nip: activeNip });
	const acc = activeAccount();
	if (acc) {
		acc.invoiceState.pendingInvoices = [inv, ...(acc.invoiceState.pendingInvoices ?? [])];
		acc.invoiceState.recentArchive = (acc.invoiceState.recentArchive ?? []).filter((i) => i.id !== inv.id);
		acc.pendingCount = acc.invoiceState.pendingInvoices.length;
	}
	renderMainView();
}

async function handleDismissArchive(inv, itemEl) {
	itemEl.classList.add('dismissing');
	await chrome.runtime.sendMessage({ type: 'DISMISS_ARCHIVE', invoiceId: inv.id, nip: activeNip });
	const acc = activeAccount();
	if (acc) {
		acc.invoiceState._lastDismissed = inv; // zapamiętaj do undo
		acc.invoiceState.recentArchive = (acc.invoiceState.recentArchive ?? []).filter((i) => i.id !== inv.id);
	}
	renderMainView();
	showToast(inv, 'archive');
}

async function handleMarkNoticed(inv, itemEl) {
	// Animacja znikania
	itemEl.classList.add('dismissing');
	await chrome.runtime.sendMessage({ type: 'MARK_NOTICED', invoiceId: inv.id, nip: activeNip });
	// Aktualizuj lokalny stan
	const acc = activeAccount();
	if (acc) {
		acc.invoiceState.pendingInvoices = (acc.invoiceState.pendingInvoices ?? []).filter((i) => i.id !== inv.id);
		acc.invoiceState.recentArchive = [inv, ...(acc.invoiceState.recentArchive ?? [])];
		acc.pendingCount = acc.invoiceState.pendingInvoices.length;
	}
	renderMainView();
	showToast(inv);
}

function showToast(inv, type = 'pending') {
	if (toastTimer) {
		clearTimeout(toastTimer);
		toastTimer = null;
	}
	toastInvoiceId = inv.id;
	toastInvoiceType = type;
	toastBulkSnapshot = null;
	document.getElementById('toastMsg').textContent = `✓ ${trunc(inv.sellerName || 'Faktura', 28)}`;
	document.getElementById('toastUndo').style.display = '';
	document.getElementById('toast').classList.add('visible');
	toastTimer = setTimeout(dismissToast, 4000);
}

function showInfoToast(msg) {
	if (toastTimer) {
		clearTimeout(toastTimer);
		toastTimer = null;
	}
	toastInvoiceId = null;
	toastInvoiceType = null;
	toastBulkSnapshot = null;
	document.getElementById('toastMsg').textContent = msg;
	document.getElementById('toastUndo').style.display = 'none';
	document.getElementById('toast').classList.add('visible');
	toastTimer = setTimeout(dismissToast, 3000);
}

function showBulkToast(snapshot) {
	if (toastTimer) {
		clearTimeout(toastTimer);
		toastTimer = null;
	}
	toastInvoiceId = '__bulk__';
	toastInvoiceType = 'bulk';
	toastBulkSnapshot = snapshot;
	const n = snapshot.length;
	document.getElementById('toastMsg').textContent = `✓ Oznaczono ${n} ${plural(n, 'fakturę', 'faktury', 'faktur')}`;
	document.getElementById('toastUndo').style.display = '';
	document.getElementById('toast').classList.add('visible');
	toastTimer = setTimeout(dismissToast, 4000);
}

function dismissToast() {
	document.getElementById('toast').classList.remove('visible');
	toastInvoiceId = null;
	toastInvoiceType = null;
	toastBulkSnapshot = null;
	toastTimer = null;
}

async function handleUndoNoticed() {
	if (!toastInvoiceId) return;
	const id = toastInvoiceId;
	const type = toastInvoiceType;
	const snapshot = toastBulkSnapshot;
	dismissToast();

	if (type === 'bulk') {
		// Przywróć wszystkie z powrotem do pending
		await chrome.runtime.sendMessage({ type: 'UNDO_MARK_ALL', invoices: snapshot, nip: activeNip });
		const acc = activeAccount();
		if (acc) {
			acc.invoiceState.pendingInvoices = [...(snapshot ?? []), ...(acc.invoiceState.pendingInvoices ?? [])];
			acc.invoiceState.recentArchive = (acc.invoiceState.recentArchive ?? []).filter(
				(inv) => !(snapshot ?? []).find((s) => s.id === inv.id),
			);
			acc.pendingCount = acc.invoiceState.pendingInvoices.length;
		}
	} else if (type === 'archive') {
		await chrome.runtime.sendMessage({ type: 'UNDO_DISMISS_ARCHIVE', invoiceId: id, nip: activeNip });
		const acc = activeAccount();
		if (acc) {
			const restored = acc.invoiceState._lastDismissed;
			if (restored) {
				acc.invoiceState.recentArchive = [restored, ...(acc.invoiceState.recentArchive ?? [])].sort((a, b) =>
					(b.issueDate || b.fetchedAt || '').localeCompare(a.issueDate || a.fetchedAt || ''),
				);
				delete acc.invoiceState._lastDismissed;
			} else {
				await loadState();
			}
		}
	} else {
		// pending → przywróć z archiwum
		await chrome.runtime.sendMessage({ type: 'UNDO_NOTICED', invoiceId: id, nip: activeNip });
		const acc = activeAccount();
		if (acc) {
			const restored = (acc.invoiceState.recentArchive ?? []).find((i) => i.id === id);
			if (restored) {
				acc.invoiceState.pendingInvoices = [restored, ...(acc.invoiceState.pendingInvoices ?? [])];
				acc.invoiceState.recentArchive = (acc.invoiceState.recentArchive ?? []).filter((i) => i.id !== id);
				acc.pendingCount = acc.invoiceState.pendingInvoices.length;
			}
		}
	}

	renderMainView();
}

// ─── Zdarzenia ────────────────────────────────────────────────────────────────

function bindEvents() {
	document.getElementById('btnOpenOnboarding').addEventListener('click', () => {
		chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'setup' });
		window.close();
	});

	document.getElementById('btnPinConfirm').addEventListener('click', handlePinConfirm);
	document.getElementById('btnNewTokenConfirm').addEventListener('click', handleNewTokenConfirm);
	document.getElementById('btnRenewLogin').addEventListener('click', () => {
		chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'renew', nip: activeNip });
		window.close();
	});

	// Live NIP extraction from new token input
	document.getElementById('newTokenInput').addEventListener('input', checkNewTokenNip);

	// OTP boxes dla viewPin i viewNewToken
	initPopupOtp(['pinBox0', 'pinBox1', 'pinBox2', 'pinBox3'], 'pinToggle', handlePinConfirm);
	initPopupOtp(
		['newTokenPinBox0', 'newTokenPinBox1', 'newTokenPinBox2', 'newTokenPinBox3'],
		'newTokenPinToggle',
		handleNewTokenConfirm,
	);

	document.getElementById('btnCheckNow').addEventListener('click', handleCheckNow);
	document.getElementById('btnReinitArchive').addEventListener('click', handleReinitArchive);
	document.getElementById('btnSettings').addEventListener('click', showSettingsView);
	document.getElementById('selectInterval').addEventListener('change', autoSaveConfig);
	document.getElementById('selectLockAfter').addEventListener('change', autoSaveConfig);
	document.getElementById('toggleNotifications').addEventListener('change', autoSaveConfig);
	document.getElementById('btnBackFromSettings').addEventListener('click', async () => {
		await loadState();
		renderMainView();
	});
	document.getElementById('btnAddNip')?.addEventListener('click', () => {
		chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'add' });
		// Nie zamykamy popupa – czekamy na storage.onChanged gdy nowe konto zostanie dodane
	});
	document.getElementById('btnErrorBack').addEventListener('click', determineAndShowView);
	// The logs open from the settings, so going back returns there
	document.getElementById('btnLogsBack').addEventListener('click', showSettingsView);
	document.getElementById('footerVersion').textContent = 'v' + chrome.runtime.getManifest().version;
	document.getElementById('btnClearLogs').addEventListener('click', async () => {
		await chrome.storage.local.remove('errorLog');
		renderLogsList([]);
	});
	document.getElementById('lnkLogs').addEventListener('click', (e) => {
		e.preventDefault();
		showErrorLogs();
	});
	document.getElementById('lnkDiscussions').addEventListener('click', () => {
		window.open('https://github.com/olaf-wilkosz/ksef-monitor/discussions', '_blank', 'noopener');
	});
	document.getElementById('lnkContact').addEventListener('click', async (e) => {
		e.preventDefault();
		// Mailto z pre-wypełnionym tematem zawierającym wersję – ułatwia sortowanie zgłoszeń
		const manifest = chrome.runtime.getManifest();
		const subject = encodeURIComponent(`KSeF Monitor v${manifest.version} – feedback`);
		const body = encodeURIComponent('Cześć,\n\nChciałem zgłosić / zapytać o:\n\n');
		window.open(`mailto:ksef-monitor@pm.me?subject=${subject}&body=${body}`, '_blank');
	});
	document.getElementById('toastUndo').addEventListener('click', handleUndoNoticed);

	// Wstrzymaj odliczanie gdy kursor na toaście
	const toastEl = document.getElementById('toast');
	toastEl.addEventListener('mouseenter', () => {
		if (toastTimer) {
			clearTimeout(toastTimer);
			toastTimer = null;
		}
	});
	toastEl.addEventListener('mouseleave', () => {
		if (toastInvoiceId) toastTimer = setTimeout(dismissToast, 2000);
	});
}

// ─── PIN ──────────────────────────────────────────────────────────────────────

// ── OTP PIN helpers ───────────────────────────────────────────────────────────

function setPinError(errEl, msg) {
	if (!errEl) return;
	if (msg) {
		errEl.textContent = msg;
		const controls = document.querySelector('.pin-controls');
		if (controls && !controls.contains(errEl)) {
			const btnRow = controls.querySelector('.btn-row');
			controls.insertBefore(errEl, btnRow);
		}
		requestAnimationFrame(() => errEl.classList.add('visible'));
	} else {
		errEl.classList.remove('visible');
		setTimeout(() => {
			if (errEl && !errEl.classList.contains('visible') && errEl.parentNode) {
				const parking = document.getElementById('pinErrorParking');
				if (parking) parking.appendChild(errEl);
				errEl.textContent = '';
			}
		}, 200);
	}
}

function clearPinBoxes(ids) {
	ids.forEach((id) => {
		const b = document.getElementById(id);
		if (b) {
			b.value = '';
			b.classList.remove('filled');
		}
	});
	const first = document.getElementById(ids[0]);
	if (first) first.focus();
}

let _lockoutTimer = null;
function showLockoutCountdown(errEl, lockedUntil) {
	if (_lockoutTimer) clearInterval(_lockoutTimer);
	const update = () => {
		const secs = Math.ceil((lockedUntil - Date.now()) / 1000);
		if (secs <= 0) {
			clearInterval(_lockoutTimer);
			_lockoutTimer = null;
			setPinError(errEl, '');
			return;
		}
		setPinError(errEl, `Zbyt wiele błędnych prób. Poczekaj ${secs}s.`);
	};
	update();
	_lockoutTimer = setInterval(update, 1000);
}

function getOtpValue(ids) {
	return ids.map((id) => document.getElementById(id)?.value ?? '').join('');
}

function initPopupOtp(ids, toggleId, onComplete) {
	const boxes = ids.map((id) => document.getElementById(id));
	if (boxes.some((b) => !b)) return; // view nie wyrenderowany jeszcze

	boxes.forEach((box, i) => {
		box.addEventListener('keydown', (e) => {
			if (e.key === 'Backspace') {
				if (box.value) {
					box.value = '';
					box.classList.remove('filled');
				} else if (i > 0) {
					boxes[i - 1].focus();
					boxes[i - 1].value = '';
					boxes[i - 1].classList.remove('filled');
				}
				e.preventDefault();
			} else if (e.key === 'ArrowLeft' && i > 0) {
				boxes[i - 1].focus();
			} else if (e.key === 'ArrowRight' && i < boxes.length - 1) {
				boxes[i + 1].focus();
			} else if (e.key === 'Enter') {
				onComplete();
			}
		});
		box.addEventListener('input', (e) => {
			const val = (e.data || '').replace(/\D/g, '');
			box.value = val ? val[val.length - 1] : '';
			box.classList.toggle('filled', !!box.value);
			if (box.value && i < boxes.length - 1) boxes[i + 1].focus();
			else if (box.value && i === boxes.length - 1) onComplete();
		});
		box.addEventListener('focus', () => box.select());
		box.addEventListener('paste', (e) => {
			e.preventDefault();
			const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, boxes.length);
			boxes.forEach((b, j) => {
				b.value = digits[j] || '';
				b.classList.toggle('filled', !!b.value);
			});
			const next = Math.min(digits.length, boxes.length - 1);
			boxes[next].focus();
			if (digits.length === boxes.length) onComplete();
		});
	});

	const toggle = document.getElementById(toggleId);
	if (toggle) {
		toggle.addEventListener('click', () => {
			const hidden = boxes[0].type === 'password';
			boxes.forEach((b) => (b.type = hidden ? 'text' : 'password'));
			toggle.classList.toggle('active', hidden);
			toggle.setAttribute('aria-pressed', hidden ? 'true' : 'false');
			toggle.setAttribute('aria-label', hidden ? 'Ukryj PIN' : 'Pokaż PIN');
		});
	}
}

// ─────────────────────────────────────────────────────────────────────────────

async function handlePinConfirm() {
	const pin = getOtpValue(['pinBox0', 'pinBox1', 'pinBox2', 'pinBox3']);
	const errEl = document.getElementById('pinError');
	if (pin.length < 4) {
		setPinError(errEl, 'Wpisz 4-cyfrowy PIN.');
		return;
	}

	// Sprawdź lockout
	const PIN_MAX_ATTEMPTS = 5;
	const PIN_LOCKOUT_MS = 30_000;
	const lockoutData = await chrome.storage.local.get('pinLockout');
	let lockout = lockoutData.pinLockout ?? { attempts: 0, lockedUntil: null };

	if (lockout.lockedUntil && Date.now() >= lockout.lockedUntil) {
		// Reset attempts gdy lockout już minął
		lockout = { attempts: 0, lockedUntil: null };
		await chrome.storage.local.remove('pinLockout');
	}
	if (lockout.lockedUntil && Date.now() < lockout.lockedUntil) {
		showLockoutCountdown(errEl, lockout.lockedUntil);
		return;
	}

	const btn = document.getElementById('btnPinConfirm');
	btn.disabled = true;
	btn.innerHTML = `<div class="spinner"></div> Autoryzuję...`;
	setPinError(errEl, '');

	try {
		// The background verifies the PIN by decrypting the token, renews the KSeF session when
		// needed and polls; a wrong PIN changes nothing there
		const response = await chrome.runtime.sendMessage({ type: 'UNLOCK', pin });

		if (response?.ok) {
			await chrome.storage.local.remove('pinLockout');
			clearPinBoxes(['pinBox0', 'pinBox1', 'pinBox2', 'pinBox3']);
			await loadState();
			determineAndShowView();
			if (activePollState().needsPin) {
				setPinError(errEl, 'PIN jest poprawny, ale nie udało się połączyć z KSeF. Spróbuj za chwilę.');
			}
		} else if (response?.code === 'INVALID_PIN') {
			const attempts = (lockout.attempts ?? 0) + 1;
			const lockedUntil = attempts >= PIN_MAX_ATTEMPTS ? Date.now() + PIN_LOCKOUT_MS : null;
			await chrome.storage.local.set({ pinLockout: { attempts, lockedUntil } });
			if (lockedUntil) {
				showLockoutCountdown(errEl, lockedUntil);
			} else {
				setPinError(errEl, `Nieprawidłowy PIN. Pozostało prób: ${PIN_MAX_ATTEMPTS - attempts}.`);
			}
			clearPinBoxes(['pinBox0', 'pinBox1', 'pinBox2', 'pinBox3']);
		} else {
			setPinError(errEl, `Błąd: ${response?.error ?? 'nieznany'}`);
		}
	} catch (err) {
		setPinError(errEl, 'Błąd połączenia: ' + err.message);
	} finally {
		btn.disabled = false;
		renderPinView();
	}
}

// ─── Nowy token (po unieważnieniu) ────────────────────────────────────────────

function extractNipFromToken(token) {
	const match = token.match(/\|nip-(\d{10})\|/);
	return match ? match[1] : null;
}

/** The new token must be for the company being fixed; another NIP is refused at once. */
function checkNewTokenNip() {
	const nip = extractNipFromToken(document.getElementById('newTokenInput').value.trim());
	const nipInfo = document.getElementById('newTokenNipConfirm');
	const other = Boolean(nip) && nip !== activeNip;
	nipInfo.textContent = !nip
		? ''
		: other
			? `To token innej firmy (NIP ${nip}). Wklej token tej firmy.`
			: `✓ Token tej firmy (NIP ${nip})`;
	nipInfo.classList.toggle('warn', other);
	// A new token makes an earlier error stale
	const errEl = document.getElementById('newTokenError');
	errEl.textContent = '';
	errEl.classList.remove('visible');
	document.getElementById('btnNewTokenConfirm').disabled = other;
}

async function handleNewTokenConfirm() {
	const token = document.getElementById('newTokenInput').value.trim();
	const pin = getOtpValue(['newTokenPinBox0', 'newTokenPinBox1', 'newTokenPinBox2', 'newTokenPinBox3']);
	const errEl = document.getElementById('newTokenError');
	const btn = document.getElementById('btnNewTokenConfirm');
	// .pin-error stays transparent without .visible, which hid every error of this view
	const setError = (text) => {
		errEl.textContent = text;
		errEl.classList.toggle('visible', Boolean(text));
	};
	setError('');

	if (!token || token.length < 20) {
		setError('Token jest za krótki – wklej pełny token z portalu KSeF.');
		return;
	}
	if (pin.length < 4) {
		setError('Wprowadź 4-cyfrowy PIN.');
		return;
	}

	const nipFromToken = extractNipFromToken(token);
	// The note under the token already says it, and the button is disabled
	if (nipFromToken && nipFromToken !== activeNip) return;
	btn.disabled = true;
	btn.innerHTML = `<div class="spinner"></div> Zapisuję...`;

	try {
		const response = await chrome.runtime.sendMessage({
			type: 'UPDATE_TOKEN',
			token,
			pin,
			nip: activeNip,
		});
		if (response.ok) {
			document.getElementById('newTokenInput').value = '';
			['newTokenPinBox0', 'newTokenPinBox1', 'newTokenPinBox2', 'newTokenPinBox3'].forEach((id) => {
				const b = document.getElementById(id);
				if (b) {
					b.value = '';
					b.classList.remove('filled');
				}
			});
			await chrome.runtime.sendMessage({ type: 'CLEAR_BACKOFF', nip: activeNip });
			const pollResp = await chrome.runtime.sendMessage({ type: 'POLL_NOW', nip: activeNip });
			await loadState();
			if (pollResp.ok) {
				renderMainView();
				determineAndShowView();
			} else {
				setError(`Token zapisany, ale połączenie nieudane: ${pollResp.error}`);
			}
		} else {
			setError(response.error ?? 'Nie udało się zapisać tokenu.');
		}
	} catch (err) {
		setError('Błąd: ' + err.message);
	} finally {
		btn.disabled = false;
		btn.textContent = 'Zapisz nowy token';
	}
}

let _backoffTimer = null;

/** After a 429 "Sprawdź teraz" is off and counts down to the check that comes by itself. */
function updateCheckNowButton(backoffUntil) {
	const btn = document.getElementById('btnCheckNow');
	if (!btn || btn.querySelector('.spinner')) return;
	btn.disabled = Boolean(backoffUntil);
	const left = backoffUntil ? Math.max(0, Math.ceil((backoffUntil - Date.now()) / 1000)) : 0;
	btn.textContent = backoffUntil
		? `⏳ Ponowne sprawdzenie za ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`
		: '🔄 Sprawdź teraz';
}

async function handleCheckNow() {
	const btn = document.getElementById('btnCheckNow');
	btn.disabled = true;
	btn.innerHTML = `<div class="spinner"></div> Sprawdzam...`;
	await chrome.runtime.sendMessage({ type: 'CLEAR_BACKOFF', nip: activeNip }).catch(() => {});

	try {
		const response = await chrome.runtime.sendMessage({ type: 'POLL_NOW', nip: activeNip });
		await loadState();
		if (response.ok) {
			renderMainView();
		} else if (
			response.status === 401 ||
			response.error?.includes('PIN') ||
			response.error?.includes('AUTH') ||
			response.error?.includes('Sesja')
		) {
			showView('viewPin');
		} else {
			showError('Błąd sprawdzania', response.error);
		}
	} catch (err) {
		showError('Błąd połączenia', err.message);
	} finally {
		btn.disabled = false;
		btn.innerHTML = '🔄 Sprawdź teraz';
		renderStatusBadge();
	}
}

// ─── Odśwież archiwum ─────────────────────────────────────────────────────────

async function handleReinitArchive() {
	const btn = document.getElementById('btnReinitArchive');
	const errEl = document.getElementById('reinitError');
	btn.disabled = true;
	btn.textContent = '⏳ Pobieranie...';
	errEl.textContent = '';

	try {
		const response = await chrome.runtime.sendMessage({ type: 'REINITIALIZE_ARCHIVE', nip: activeNip });
		if (response.ok) {
			await loadState();
			renderMainView();
			const count = response.count ?? 0;
			showInfoToast(`✓ Pobrano ${count} ${plural(count, 'fakturę', 'faktury', 'faktur')}`);
		} else if (response.status === 401 || response.error?.includes('PIN') || response.error?.includes('Sesja')) {
			errEl.textContent = 'Sesja wygasła. Wróć i użyj \u201eSprawdź teraz\u201d żeby ponownie się zalogować.';
		} else if (
			response.status === 429 ||
			response.error?.includes('RATE_LIMIT') ||
			response.error?.includes('429')
		) {
			const match = response.error?.match(/(\d+)s/);
			const wait = match ? `Odczekaj ${Math.ceil(match[1] / 60)} min.` : 'Odczekaj chwilę.';
			errEl.textContent = `Limit zapytań KSeF (HTTP 429). ${wait}`;
		} else {
			errEl.textContent = response.error ?? 'Nieznany błąd';
		}
	} catch (err) {
		errEl.textContent = 'Błąd połączenia: ' + err.message;
	} finally {
		btn.disabled = false;
		btn.textContent = '🔄 Odśwież archiwum faktur';
	}
}

// ─── Ustawienia ───────────────────────────────────────────────────────────────

// Scrollbars differ: Chrome reserves a gutter, Firefox on Windows 11 overlays the bar (0 px). Measure the gutter
// and size the right side so the content always ends 14 px from the edge, like the list view.
function fitRightEdge(el, prop, value) {
	el.style[prop] = '';
	const gutter = el.offsetWidth - el.clientWidth - el.clientLeft * 2;
	el.style[prop] = value(gutter) + 'px';
}

function showSettingsView() {
	document.getElementById('selectInterval').value = String(config.pollIntervalMinutes ?? 60);
	document.getElementById('selectLockAfter').value = String(config.lockAfterMinutes ?? 30);
	document.getElementById('toggleNotifications').checked = !!config.notificationsEnabled;
	renderNipList();

	showView('viewSettings');
	fitRightEdge(document.querySelector('.settings-wrap'), 'paddingRight', (g) => Math.max(0, 14 - g));
}

function renderNipList() {
	const container = document.getElementById('nipListSettings');
	if (!container) return;
	container.innerHTML = '';

	accounts.forEach((account) => {
		const row = document.createElement('div');
		row.className = 'nip-list-row';
		row.style.cssText = 'position:relative;margin-bottom:6px;display:flex;align-items:center;gap:6px;';

		// Jednolinijkowy input: 🏢 NIP · Nazwa
		const inputWrap = document.createElement('div');
		inputWrap.style.cssText = 'position:relative;flex:1;min-width:0;';

		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'nip-card-name-input';
		const buildLabel = (name) => `🏢 NIP ${account.nip}${name ? '  ·  ' + name : ''}`;
		input.value = buildLabel(account.companyName);
		input.readOnly = true;
		input.style.cursor = 'default';
		input.setAttribute('aria-label', `NIP ${account.nip}`);

		const hint = document.createElement('span');
		hint.style.cssText =
			'position:absolute;right:8px;top:50%;transform:translateY(-50%);font-size:12px;cursor:pointer;';
		hint.textContent = '✏️';
		hint.setAttribute('role', 'button');
		hint.setAttribute('tabindex', '0');
		hint.setAttribute('aria-label', 'Edytuj nazwę firmy');

		const saveName = async () => {
			// Pole w trybie edycji zawiera tylko nazwę – czytamy wprost
			const newName = input.value.trim() || null;
			account.companyName = newName;
			await chrome.runtime.sendMessage({ type: 'RENAME_ACCOUNT', nip: account.nip, companyName: newName });
			input.value = buildLabel(newName);
			input.readOnly = true;
			input.style.cursor = 'default';
			hint.textContent = '✏️';
			if (account.nip === activeNip) renderNipSelector();
		};

		const startEdit = () => {
			// W trybie edycji pole zawiera tylko nazwę (bez prefiksu)
			input.value = account.companyName ?? '';
			input.readOnly = false;
			input.style.cursor = 'text';
			input.focus();
			input.select();
			hint.textContent = '✓';
		};

		hint.addEventListener('click', () => (input.readOnly ? startEdit() : saveName()));
		hint.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				hint.click();
			}
		});
		input.addEventListener('keydown', (e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				saveName();
			}
			if (e.key === 'Escape') {
				input.value = buildLabel(account.companyName);
				input.readOnly = true;
				input.style.cursor = 'default';
				hint.textContent = '✏️';
			}
		});

		inputWrap.appendChild(input);
		inputWrap.appendChild(hint);

		const btnRemove = document.createElement('button');
		btnRemove.className = 'nip-list-remove';
		btnRemove.innerHTML = '🗑️';
		btnRemove.setAttribute('aria-label', `Usuń NIP ${account.nip}`);
		btnRemove.addEventListener('click', () => handleRemoveNip(account.nip));

		row.appendChild(inputWrap);
		row.appendChild(loginButton(account));
		row.appendChild(btnRemove);
		container.appendChild(row);
	});
}

/** What the lock button of a company says: its login method, validity and whether it needs attention. */
function loginStatus(account) {
	const validTo = loginValidTo(account) ? new Date(loginValidTo(account)) : null;
	const method = account.loginMethod === 'certificate' ? 'Certyfikat KSeF' : 'Token KSeF';
	if (account.pollState?.needsNewToken) return { level: 'error', text: `${method}: KSeF odrzucił logowanie` };
	if (validTo && validTo <= Date.now())
		return { level: 'error', text: `${method}: wygasł ${validTo.toLocaleDateString('pl-PL')}` };
	const date = validTo ? `, ważny do ${validTo.toLocaleDateString('pl-PL')}` : '';
	if (validTo && validTo - Date.now() <= LOGIN_WARNING_MS)
		return { level: 'warn', text: `${method}${date} (${endsWhen(validTo)})` };
	return { level: 'ok', text: method + date };
}

/** "dziś o 13:45", "jutro" or "za 12 dni", in calendar days (the same wording as the reminders). */
function endsWhen(time) {
	const day = (t) => {
		const d = new Date(t);
		return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
	};
	const days = Math.round((day(time) - day(Date.now())) / 86_400_000);
	if (days === 0)
		return `dziś o ${new Date(time).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}`;
	return days === 1 ? 'jutro' : `za ${days} dni`;
}

/**
 * The lock before the bin: its colour and a "!" show a login that needs attention (colour is never
 * the only cue), the tooltip shows the method and validity, a click opens the wizard to change it.
 */
function loginButton(account) {
	const status = loginStatus(account);
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = `nip-list-login login-${status.level}`;
	btn.appendChild(iconFrom('tplLockIcon'));
	btn.setAttribute('aria-label', `Zmień logowanie NIP ${account.nip}`);
	// The status is the button's description, so it is read without the visual tooltip
	const description = document.createElement('span');
	description.className = 'sr-only';
	description.id = `loginStatus-${account.nip}`;
	description.textContent = status.text;
	btn.append(description);
	btn.setAttribute('aria-describedby', description.id);
	bindTooltip(btn, `${status.text}. Kliknij, aby zmienić.`);
	btn.addEventListener('click', () => {
		chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'renew', nip: account.nip });
		window.close();
	});
	return btn;
}

/**
 * One tooltip for the popup (WCAG 1.4.13): shown on hover and on keyboard focus, stays while the
 * pointer is over it, Escape hides it. Placed in the viewport, so the scrolling settings never cut it.
 */
function bindTooltip(target, text) {
	const tip = document.getElementById('popupTooltip');
	const show = () => {
		tip.textContent = text;
		tip.hidden = false;
		const r = target.getBoundingClientRect();
		const width = tip.offsetWidth;
		tip.style.left =
			Math.max(8, Math.min(r.right - width, document.documentElement.clientWidth - width - 8)) + 'px';
		const below = r.bottom + 6;
		tip.style.top =
			(below + tip.offsetHeight > window.innerHeight - 8 ? r.top - tip.offsetHeight - 6 : below) + 'px';
	};
	const hide = () => (tip.hidden = true);
	target.addEventListener('mouseenter', show);
	target.addEventListener('focus', () => target.matches(':focus-visible') && show());
	target.addEventListener('mouseleave', (e) => !tip.contains(e.relatedTarget) && hide());
	target.addEventListener('blur', hide);
	target.addEventListener('keydown', (e) => e.key === 'Escape' && !tip.hidden && (e.stopPropagation(), hide()));
	tip.onmouseleave = hide;
}

async function autoSaveConfig() {
	const previousInterval = config.pollIntervalMinutes;
	config.pollIntervalMinutes = parseInt(document.getElementById('selectInterval').value, 10);
	// The "Nowe przez ostatnie" setting is gone (2.0.0): its value leaves the stored config
	delete config.pendingDaysThreshold;
	config.lockAfterMinutes = parseInt(document.getElementById('selectLockAfter').value, 10);
	config.notificationsEnabled = document.getElementById('toggleNotifications').checked;
	await chrome.storage.local.set({ config });
	await chrome.runtime.sendMessage({
		type: 'UPDATE_INTERVAL',
		intervalChanged: config.pollIntervalMinutes !== previousInterval,
	});
}

async function handleRemoveNip(nip) {
	if (!nip) return;

	const modal = document.getElementById('confirmModal');
	const btnOk = document.getElementById('confirmOk');
	const btnCxl = document.getElementById('confirmCancel');
	const titleEl = document.getElementById('confirmModalTitle');
	const descEl = document.getElementById('confirmModalDesc');
	const isLast = accounts.length === 1;

	if (titleEl) titleEl.textContent = isLast ? 'Usuń token i konfigurację?' : `Usuń NIP ${nip}?`;
	if (descEl)
		descEl.textContent = isLast
			? 'Rozszerzenie przestanie działać. Będziesz musiał przejść onboarding od nowa.'
			: `Faktury i historia dla NIP ${nip} zostaną usunięte.`;

	modal.style.display = 'flex';
	btnCxl.focus();

	const confirmed = await new Promise((resolve) => {
		const cleanup = (result) => {
			modal.style.display = 'none';
			btnOk.removeEventListener('click', onOk);
			btnCxl.removeEventListener('click', onCxl);
			modal.removeEventListener('click', onOverlay);
			document.removeEventListener('keydown', onKey);
			document.removeEventListener('keydown', trapFocus);
			resolve(result);
		};
		const trapFocus = (e) => {
			if (e.key !== 'Tab') return;
			if (e.shiftKey) {
				if (document.activeElement === btnCxl) {
					e.preventDefault();
					btnOk.focus();
				}
			} else {
				if (document.activeElement === btnOk) {
					e.preventDefault();
					btnCxl.focus();
				}
			}
		};
		const onOk = () => cleanup(true);
		const onCxl = () => cleanup(false);
		const onOverlay = (e) => {
			if (e.target === modal) cleanup(false);
		};
		const onKey = (e) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				cleanup(false);
			}
		};
		btnOk.addEventListener('click', onOk);
		btnCxl.addEventListener('click', onCxl);
		modal.addEventListener('click', onOverlay);
		document.addEventListener('keydown', onKey);
		document.addEventListener('keydown', trapFocus);
	});

	if (!confirmed) return;

	const response = await chrome.runtime.sendMessage({ type: 'REMOVE_ACCOUNT', nip });
	if (response.ok && response.remaining.length === 0) {
		try {
			await chrome.action.setBadgeText({ text: '' });
		} catch {}
		accounts = [];
		activeNip = null;
		config = {};
		showView('viewSetup');
	} else {
		await loadState();
		renderMainView();
		showSettingsView();
	}
}

// ─── Logi ─────────────────────────────────────────────────────────────────────

async function showErrorLogs() {
	const result = await chrome.storage.local.get('errorLog');
	renderLogsList(result.errorLog ?? []);
	showView('viewLogs');
	fitRightEdge(document.getElementById('logsList'), 'marginRight', (g) => -g);
}

function renderLogsList(logs) {
	const listEl = document.getElementById('logsList');
	const emptyEl = document.getElementById('logsEmpty');
	listEl.innerHTML = '';
	if (logs.length === 0) {
		listEl.style.display = 'none';
		emptyEl.style.display = 'block';
		return;
	}
	listEl.style.display = 'flex';
	emptyEl.style.display = 'none';
	logs.slice(0, 20).forEach((e) => {
		const entry = document.createElement('div');
		entry.className = 'log-entry error';

		const timeEl = document.createElement('div');
		timeEl.className = 'log-time';
		timeEl.textContent = new Date(e.time).toLocaleString('pl-PL');

		const codeRow = document.createElement('div');
		const codeEl = document.createElement('span');
		codeEl.className = 'log-code';
		codeEl.textContent = e.code ?? 'ERR';
		codeRow.appendChild(codeEl);
		if (e.nip) {
			const nipEl = document.createElement('span');
			nipEl.style.color = '#888';
			nipEl.textContent = ` (${e.nip})`;
			codeRow.appendChild(nipEl);
		}

		const msgEl = document.createElement('div');
		msgEl.className = 'log-msg';
		msgEl.textContent = e.message ?? '';

		entry.appendChild(timeEl);
		entry.appendChild(codeRow);
		entry.appendChild(msgEl);
		listEl.appendChild(entry);
	});
}

// ─── Error view ───────────────────────────────────────────────────────────────

function showError(title, message) {
	document.getElementById('errorTitle').textContent = title;
	document.getElementById('errorMessage').textContent = message;
	showView('viewError');
}

// ─── Utils ────────────────────────────────────────────────────────────────────

const pluralRules = new Intl.PluralRules('pl');

/** plural(22, 'fakturę', 'faktury', 'faktur') → 'faktury' */
function plural(n, one, few, many) {
	return { one, few }[pluralRules.select(n)] ?? many;
}

const newCountText = (n) => `${n} ${plural(n, 'nowa', 'nowe', 'nowych')}`;

function trunc(str, max) {
	if (!str) return '';
	return str.length <= max ? str : str.substring(0, max - 1) + '…';
}

/**
 * Kopiuje numer KSeF do schowka i otwiera portal.
 * Nie istnieją publiczne deep linki do konkretnych faktur w portalu MF.
 */
function handleOpenInPortal(ksefRef) {
	if (ksefRef) {
		navigator.clipboard.writeText(ksefRef).catch(() => {});
	}
	chrome.tabs.create({ url: 'https://ap.ksef.mf.gov.pl' });
}
