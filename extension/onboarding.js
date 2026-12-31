/**
 * onboarding.js – KSeF Monitor
 * 3-krokowy onboarding: login method (token or certificate) + NIP → test+PIN → pobieranie
 *
 * Tryby:
 *   ?mode=add  – dodawanie kolejnego NIP-a (weryfikacja istniejącego PIN-u)
 *   ?mode=renew&nip=… – a new token or certificate for one company: after KSeF refused the old one,
 *                       before a certificate ends, or to switch methods from the settings
 *   (brak)     – pierwsze uruchomienie (ustawienie nowego PIN-u)
 */

import { encryptToken } from './crypto-utils.js';
import { fetchCompanyName } from './company-lookup.js';
import { packCertificateLogin } from './ksef-api.js';
import { getAccount, getNipList } from './storage.js';
import { certificateRejectionAdvice, parseKsefToken, tokenRejectionAdvice, tokenValidUntil } from './ksef-token.js';
import { keyMatchesCertificate, readCertificate, readPrivateKey } from './xades.js';

const params = new URLSearchParams(window.location.search);
/** Renew mode replaces the login of one company already in the extension */
const renewNip = params.get('mode') === 'renew' ? params.get('nip') : null;
/** Both modes confirm the PIN set with the first company instead of setting one */
const isAddMode = params.get('mode') === 'add' || Boolean(renewNip);

const pendingConfig = {
	/** @type {'token' | 'certificate' | null} */
	method: null,
	nip: null,
	companyName: null,
	pollIntervalMinutes: 60,
	/** The login secret: the KSeF token, or the certificate packed with its decrypted key */
	secret: '',
	certificateValidTo: null,
	pin: '',
};

const PROGRESS = { 1: 20, 2: 60, 3: 100, final: 100 };

// ── Nawigacja ─────────────────────────────────────────────────────────────────

function goToStep(step) {
	document.querySelectorAll('.step-page').forEach((p) => p.classList.remove('active'));
	const id = step === 'final' ? 'stepFinal' : 'step' + step;
	document.getElementById(id).classList.add('active');
	document.getElementById('progress').style.width = (PROGRESS[step] || 0) + '%';
	window.scrollTo({ top: 0, behavior: 'smooth' });

	if (step === 1) {
		['bodyHowTo', 'bodyHowToCert', 'bodyAdvanced'].forEach((id) => {
			document.getElementById(id)?.classList.remove('open');
		});
		['arrowHowTo', 'arrowHowToCert', 'arrowAdvanced'].forEach((id) => {
			document.getElementById(id)?.classList.remove('open');
		});
	}

	const focusMap = {
		1: { certificate: 'inputCertFile', token: 'inputToken' }[pendingConfig.method],
		2: 'pinBox0',
	};
	const targetId = focusMap[step];
	if (targetId) requestAnimationFrame(() => document.getElementById(targetId)?.focus());
}

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', () => {
	// Tryb add: dostosuj nagłówki i etykiety PIN
	if (isAddMode) {
		applyAddModeUI();
	}
	if (renewNip) {
		certificateNip = renewNip;
		// The interval is the extension's own setting, not this company's
		document.getElementById('btnAdvanced').closest('.collapsible').hidden = true;
	}

	// No focus on start: a focused option would look already chosen

	// Collapsibles
	bindCollapsible('btnHowTo', 'bodyHowTo', 'arrowHowTo');
	bindCollapsible('btnHowToCert', 'bodyHowToCert', 'arrowHowToCert');
	bindCollapsible('btnAdvanced', 'bodyAdvanced', 'arrowAdvanced');

	// Login method: choosing one hides the list until "Zmień metodę"
	document.getElementById('btnMethodToken').addEventListener('click', () => selectMethod('token'));
	document.getElementById('btnMethodCertificate').addEventListener('click', () => selectMethod('certificate'));
	document.getElementById('btnChangeMethod').addEventListener('click', () => selectMethod(null));
	document.getElementById('inputCertFile').addEventListener('change', onCertificateFile);
	document.getElementById('inputKeyFile').addEventListener('change', onKeyFile);
	document.getElementById('inputKeyPassword').addEventListener('input', () => {
		document.getElementById('certError').textContent = '';
		updateNextButton();
	});
	document.getElementById('inputNip').addEventListener('input', onCertificateNipInput);
	document.getElementById('inputToken').addEventListener('input', onTokenInput);

	// Edycja nazwy firmy
	document.getElementById('companyEditHint').addEventListener('click', function () {
		const el = document.getElementById('companyBadge');
		if (!el.readOnly) {
			pendingConfig.companyName = el.value.trim() || null;
			el.readOnly = true;
			el.style.cursor = 'default';
			this.textContent = '✏️';
		} else {
			el.readOnly = false;
			el.style.cursor = 'text';
			el.focus();
			el.select();
			this.textContent = '✓';
		}
	});
	document.getElementById('companyEditHint').addEventListener('keydown', function (e) {
		if (e.key === 'Enter' || e.key === ' ') {
			e.preventDefault();
			this.click();
		}
	});
	document.getElementById('companyBadge').addEventListener('keydown', function (e) {
		if (e.key === 'Enter') {
			e.preventDefault();
			pendingConfig.companyName = this.value.trim() || null;
			this.readOnly = true;
			this.style.cursor = 'default';
			const hint = document.getElementById('companyEditHint');
			if (hint) hint.textContent = '✏️';
		}
	});
	document.getElementById('companyBadge').addEventListener('input', function () {
		if (!this.readOnly) pendingConfig.companyName = this.value.trim() || null;
	});

	// Nawigacja
	document.getElementById('btn1Next').addEventListener('click', validateStep1);
	document.getElementById('btn2Back').addEventListener('click', () => goToStep(1));
	document.getElementById('btnRetryTest').addEventListener('click', () => {
		try {
			chrome.runtime.sendMessage({ type: 'CLEAR_BACKOFF' });
		} catch {}
		resetTestUI();
		runTokenTest();
	});
	document.getElementById('btnConfirmPin').addEventListener('click', confirmPin);

	// OTP boxes
	initOtpBoxes();

	// Toggle powiadomień
	document.addEventListener('change', (e) => {
		if (e.target.id === 'toggleNotificationsOnboarding') {
			const on = e.target.checked;
			document.getElementById('notifSlider').style.background = on ? '#013f71' : '#ccc';
			document.getElementById('notifThumb').style.transform = on ? 'translateX(18px)' : '';
		}
	});

	// Toggle podglądu PIN
	document.getElementById('pinToggle').addEventListener('click', () => {
		const toggle = document.getElementById('pinToggle');
		const boxes = otpBoxes();
		const isHidden = boxes[0].type === 'password';
		boxes.forEach((b) => (b.type = isHidden ? 'text' : 'password'));
		toggle.style.color = isHidden ? '#1565c0' : '#aaa';
		toggle.setAttribute('aria-pressed', isHidden ? 'true' : 'false');
		toggle.setAttribute('aria-label', isHidden ? 'Ukryj PIN' : 'Pokaż PIN');
	});

	// Zamknij / dodaj kolejny NIP
	document.getElementById('btnClose').addEventListener('click', async () => {
		const notifEnabled = document.getElementById('toggleNotificationsOnboarding')?.checked ?? false;
		if (notifEnabled) {
			const result = await chrome.storage.local.get('config');
			const cfg = result.config ?? {};
			cfg.notificationsEnabled = true;
			await chrome.storage.local.set({ config: cfg });
		}
		window.close();
	});

	document.getElementById('btnAddAnother')?.addEventListener('click', () => {
		chrome.runtime.sendMessage({ type: 'OPEN_ONBOARDING', mode: 'add' });
		window.close();
	});
});

// ── Tryb add: dostosowanie UI ─────────────────────────────────────────────────

function applyAddModeUI() {
	// Nagłówek kroku 1
	const title1 = document.getElementById('step1title');
	if (title1) title1.textContent = renewNip ? '🔑 Nowe logowanie do KSeF' : '🔑 Dodaj kolejną firmę';
	// The company stays in the title whichever method is chosen
	if (title1 && renewNip)
		renewCompanyName.then((name) => (title1.textContent = `🔑 Nowe logowanie: ${name ?? `NIP ${renewNip}`}`));
	const sub1 = document.getElementById('step1subtitle');
	if (sub1)
		sub1.textContent = renewNip
			? `Wybierz, czym rozszerzenie ma się logować dla tej firmy (NIP ${renewNip}).`
			: 'Wybierz, czym rozszerzenie ma się logować do KSeF dla tej firmy.';

	// Etykieta PIN – zamiast "Ustaw PIN" pokazujemy "Potwierdź PIN"
	// (etykieta aktualizowana dynamicznie w onTokenTestSuccess)
}

// ── Login method ──────────────────────────────────────────────────────────────

/** What step 1 has read so far, shown together in the summary box */
const readState = {
	/** @type {{ nip: string, createdAt: string, validTo: string | null } | null} */
	token: null,
	/** @type {{ owner: string, notAfter: Date } | null} */
	certificate: null,
};

/** Shows the fields of the chosen method only; null brings back the choice. Typed values are kept. */
function selectMethod(method) {
	pendingConfig.method = method;
	document.getElementById('methodChoice').hidden = Boolean(method);
	document.getElementById('methodChosen').hidden = !method;
	document.getElementById('panelToken').hidden = method !== 'token';
	document.getElementById('panelCertificate').hidden = method !== 'certificate';
	document.getElementById('methodName').textContent =
		method === 'certificate' ? '📄 Certyfikat KSeF' : method === 'token' ? '🔑 Token KSeF' : '';
	if (method === 'certificate') document.getElementById('inputNip').value = certificateNip;
	const subtitle = document.getElementById('step1subtitle');
	subtitle.dataset.choice ??= subtitle.textContent;
	subtitle.textContent =
		{
			token: renewNip
				? `Wklej nowy token tej firmy (NIP ${renewNip}) z portalu KSeF.`
				: 'Wklej token z portalu KSeF – NIP odczytamy z niego sam.',
			certificate: renewNip
				? 'Wskaż nowe pliki z portalu KSeF i hasło do klucza (nie zapisujemy go).'
				: 'Wskaż pliki z portalu KSeF, hasło do klucza (nie zapisujemy go) i NIP.',
		}[method] ?? subtitle.dataset.choice;
	updateNip();
	const focus = { token: 'inputToken', certificate: 'inputCertFile' }[method] ?? 'btnMethodToken';
	requestAnimationFrame(() => document.getElementById(focus)?.focus());
}

/** The NIP comes from the token, or is typed for a certificate, which names a person, not a company. */
function updateNip() {
	let nip = null;
	if (pendingConfig.method === 'token') nip = readState.token?.nip ?? null;
	if (pendingConfig.method === 'certificate') {
		const typed = document.getElementById('inputNip').value.replace(/[\s-]/g, '');
		nip = renewNip ?? (isValidNip(typed) ? typed : null);
	}
	if (nip !== pendingConfig.nip) {
		pendingConfig.nip = nip;
		pendingConfig.companyName = null;
		document.getElementById('companyBadge').value = '';
		// Renewing keeps the name the user gave this company, so it is shown instead of the White List one
		if (nip && nip === renewNip)
			renewCompanyName.then((name) => (name ? setCompanyBadge(name) : lookupCompanyName(nip)));
		else if (nip) lookupCompanyName(nip);
	}
	renderSummary();
	updateNextButton();
}

/** The saved name of the company whose login is renewed */
const renewCompanyName = renewNip
	? getAccount(renewNip).then((account) => account?.companyName ?? null)
	: Promise.resolve(null);

/** Companies already in the extension, so a second one is refused in step 1, not after the PIN */
let knownNips = [];
getNipList().then((nips) => (knownNips = nips));

/** Token or certificate details under its field, and the company row shared by both methods. */
function renderSummary() {
	const method = pendingConfig.method;
	const t = method === 'token' ? readState.token : null;
	document.getElementById('tokenInfo').textContent = t
		? `Token wygenerowany ${t.createdAt}` + (t.validTo ? `, ważny do ${t.validTo}` : '')
		: '';

	const c = method === 'certificate' ? readState.certificate : null;
	const certInfo = document.getElementById('certInfo');
	const expired = c ? c.notAfter < new Date() : false;
	certInfo.textContent = c
		? `${c.owner}, certyfikat ważny do ${formatDate(c.notAfter)}` + (expired ? ' – już wygasł' : '')
		: '';
	certInfo.classList.toggle('warn', expired);

	const nipInput = document.getElementById('inputNip');
	// In renew mode the company is fixed: its NIP is shown, not typed
	const typing = method === 'certificate' && !renewNip;
	nipInput.readOnly = !typing;
	nipInput.placeholder = typing ? '10 cyfr' : '—';
	if (!typing) nipInput.value = method === 'certificate' ? renewNip : (t?.nip ?? '');
	nipInput.classList.toggle('from-token', Boolean(t) || (method === 'certificate' && Boolean(renewNip)));
	nipInput.classList.toggle('valid', typing && Boolean(pendingConfig.nip));

	const note = document.getElementById('nipNote');
	const typed = nipInput.value.replace(/[\s-]/g, '');
	let text = typing
		? 'Certyfikat nie zawiera NIP-u – wpisz NIP firmy, której faktury chcesz śledzić.'
		: 'NIP odczytamy z tokenu.';
	if (t) text = 'NIP odczytany z tokenu.';
	if (renewNip && method === 'certificate') text = 'Odnawiasz logowanie dla tej firmy.';
	if (typing && typed.length >= 10 && !pendingConfig.nip) text = 'To nie jest poprawny NIP – sprawdź cyfry.';
	const problem = nipProblem();
	if (problem) text = problem;
	note.textContent = text;
	note.classList.toggle('warn', Boolean(problem) || (typing && typed.length >= 10 && !pendingConfig.nip));

	// Renewing keeps the company's saved name, so it is not edited here
	document.getElementById('companyEditHint').hidden = !pendingConfig.nip || Boolean(renewNip);
	if (!pendingConfig.nip) {
		const badge = document.getElementById('companyBadge');
		badge.readOnly = true;
		badge.placeholder = '—';
	}
}

/** Why the NIP cannot be used: a company already added, or in renew mode another company than the refused one. */
function nipProblem() {
	const nip = pendingConfig.nip;
	if (!nip) return null;
	if (renewNip) return nip === renewNip ? null : `To NIP innej firmy – odnawiasz logowanie dla NIP-u ${renewNip}.`;
	return knownNips.includes(nip) ? 'Ta firma jest już dodana do rozszerzenia.' : null;
}

function onTokenInput() {
	const token = document.getElementById('inputToken').value.trim();
	const tokenError = document.getElementById('tokenError');
	const progressEl = document.getElementById('progress');
	if (progressEl) progressEl.style.width = token.length >= 20 ? '30%' : '20%';
	readState.token = parseKsefToken(token);
	if (readState.token || token.length < 20) tokenError.textContent = '';
	else
		tokenError.textContent = /\|nip-\d{10}\|/.test(token)
			? 'Nieprawidłowy format tokenu – sprawdź czy skopiowałeś go w całości'
			: 'Token nie zawiera NIPu – sprawdź czy token pochodzi z portalu KSeF';
	updateNip();
}

/** NIP checksum (weights 6 5 7 2 3 4 5 6 7, mod 11). */
function isValidNip(nip) {
	if (!/^\d{10}$/.test(nip)) return false;
	const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
	const sum = weights.reduce((acc, w, i) => acc + w * Number(nip[i]), 0);
	return sum % 11 === Number(nip[9]);
}

function onCertificateNipInput() {
	if (pendingConfig.method === 'certificate') certificateNip = document.getElementById('inputNip').value;
	updateNip();
}

/** NIP typed for the certificate, kept while the user looks at the token option */
let certificateNip = '';

/** "Dalej": a token with a NIP, or both files, the password and a valid NIP. */
function updateNextButton() {
	const btn = document.getElementById('btn1Next');
	if (nipProblem()) btn.disabled = true;
	else if (pendingConfig.method === 'token') btn.disabled = !readState.token;
	else if (pendingConfig.method === 'certificate')
		btn.disabled = !(
			readState.certificate &&
			document.getElementById('inputKeyFile').files.length > 0 &&
			document.getElementById('inputKeyPassword').value.length > 0 &&
			pendingConfig.nip
		);
	else btn.disabled = true;
}

const formatDate = (date) => date.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Shows the chosen file's name on its button. */
function markFileButton(buttonId, labelId, file, emptyLabel) {
	document.getElementById(buttonId).classList.toggle('chosen', Boolean(file));
	document.getElementById(labelId).textContent = file ? `✓ ${file.name}` : emptyLabel;
}

/** Reads the owner and validity as soon as the .crt file is picked. */
async function onCertificateFile() {
	const file = document.getElementById('inputCertFile').files[0];
	const errorEl = document.getElementById('certError');
	markFileButton('certFileBtn', 'certFileLabel', file, '📄 Certyfikat (.crt)');
	readState.certificate = null;
	errorEl.textContent = '';
	if (file) {
		try {
			const cert = readCertificate(await file.arrayBuffer());
			const owner =
				cert.subject.commonName ?? [cert.subject.givenName, cert.subject.surname].filter(Boolean).join(' ');
			readState.certificate = { owner: owner || 'Certyfikat', notAfter: cert.notAfter };
		} catch {
			errorEl.textContent = 'To nie jest plik certyfikatu (.crt) z portalu KSeF.';
		}
	}
	renderSummary();
	updateNextButton();
}

function onKeyFile() {
	markFileButton('keyFileBtn', 'keyFileLabel', document.getElementById('inputKeyFile').files[0], '🔐 Klucz (.key)');
	document.getElementById('certError').textContent = '';
	updateNextButton();
}

const KEY_ERRORS = {
	NOT_A_CERTIFICATE: 'Plik certyfikatu nie jest certyfikatem – wybierz plik .crt z portalu KSeF.',
	NOT_A_KEY: 'Plik klucza nie jest kluczem prywatnym – wybierz plik .key zapisany przy generowaniu certyfikatu.',
	UNSUPPORTED_KEY: 'Ten rodzaj klucza nie jest obsługiwany. Wygeneruj certyfikat w portalu KSeF.',
	WRONG_KEY_PASSWORD: 'Złe hasło do klucza.',
	KEY_DOES_NOT_MATCH: 'Klucz nie pasuje do certyfikatu – wybierz pliki z tego samego wniosku.',
};

/** Reads both files, opens the key with its password and packs them as the login secret. */
async function prepareCertificate() {
	const errorEl = document.getElementById('certError');
	errorEl.textContent = '';
	try {
		const certificate = readCertificate(await document.getElementById('inputCertFile').files[0].arrayBuffer());
		if (certificate.notAfter < new Date()) {
			errorEl.textContent = `Certyfikat wygasł ${formatDate(certificate.notAfter)}. Wygeneruj nowy w portalu KSeF.`;
			return false;
		}
		const keyFile = await document.getElementById('inputKeyFile').files[0].arrayBuffer();
		const privateKey = await readPrivateKey(keyFile, document.getElementById('inputKeyPassword').value);
		if (!(await keyMatchesCertificate(privateKey, certificate))) {
			errorEl.textContent = KEY_ERRORS.KEY_DOES_NOT_MATCH;
			return false;
		}
		pendingConfig.secret = packCertificateLogin(certificate.der, privateKey);
		pendingConfig.certificateValidTo = certificate.notAfter.getTime();
		return true;
	} catch (err) {
		errorEl.textContent = KEY_ERRORS[err.code] ?? 'Nie udało się odczytać plików: ' + err.message;
		return false;
	}
}

// ── Collapsible ───────────────────────────────────────────────────────────────

function bindCollapsible(triggerId, bodyId, arrowId) {
	const trigger = document.getElementById(triggerId);
	trigger.addEventListener('click', () => {
		const body = document.getElementById(bodyId);
		const arrow = document.getElementById(arrowId);
		const open = body.classList.toggle('open');
		arrow.classList.toggle('open', open);
		trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
		if (open) body.removeAttribute('inert');
		else body.setAttribute('inert', '');
	});
}

// ── NIP lookup (Biała Lista MF) ───────────────────────────────────────────────

async function lookupCompanyName(nip) {
	setCompanyBadge('loading');
	const name = await fetchCompanyName(nip);
	// The token may have been changed or cleared while waiting
	if (pendingConfig.nip !== nip) return;
	pendingConfig.companyName = name;
	setCompanyBadge(name);
}

function setCompanyBadge(state) {
	const el = document.getElementById('companyBadge');
	const hint = document.getElementById('companyEditHint');
	if (!el) return;
	if (state === 'loading') {
		el.value = '';
		el.placeholder = 'Szukam nazwy firmy…';
	} else if (state) {
		el.value = state;
		el.readOnly = true;
		el.style.cursor = 'default';
		if (hint) hint.textContent = '✏️';
	} else {
		el.value = '';
		el.placeholder = 'Nazwa firmy (opcjonalnie)';
		el.readOnly = false;
		el.style.cursor = 'text';
		if (hint) hint.textContent = '✓';
	}
}

// ── Walidacja kroku 1 ─────────────────────────────────────────────────────────

async function validateStep1() {
	pendingConfig.pollIntervalMinutes = parseInt(document.getElementById('inputInterval').value, 10) || 60;
	if (pendingConfig.method === 'certificate') {
		const btn = document.getElementById('btn1Next');
		btn.disabled = true;
		const ready = await prepareCertificate();
		btn.disabled = false;
		if (ready) {
			goToStep(2);
			resetTestUI();
			runTokenTest();
		}
		return;
	}

	let valid = true;

	const token = document.getElementById('inputToken').value.trim();
	document.getElementById('tokenError').textContent = '';
	const NIP_PRESENT_RE = /\|nip-\d{10}\|/;

	if (!token) {
		document.getElementById('tokenError').textContent = 'Wklej token KSeF z portalu podatki.gov.pl';
		valid = false;
	} else if (!parseKsefToken(token)) {
		document.getElementById('tokenError').textContent = NIP_PRESENT_RE.test(token)
			? 'Token jest niekompletny – skopiuj go w całości z portalu KSeF'
			: 'Token nie zawiera NIPu – wklej token wygenerowany w portalu KSeF';
		valid = false;
	} else {
		pendingConfig.secret = token;
		pendingConfig.certificateValidTo = null;
	}

	if (valid) {
		goToStep(2);
		resetTestUI();
		runTokenTest();
	}
}

// ── Test tokenu ───────────────────────────────────────────────────────────────

function resetTestUI() {
	const backBtn = document.getElementById('btn2Back');
	if (backBtn) backBtn.style.display = '';
	const certificate = pendingConfig.method === 'certificate';
	document.getElementById('labelAuth').textContent = certificate
		? 'Logowanie certyfikatem (podpis XAdES)'
		: 'Logowanie tokenem';
	document.getElementById('step2title').textContent = certificate
		? '🔌 Weryfikacja certyfikatu'
		: '🔌 Weryfikacja tokenu';
	setPanel('testPanel', 'loading', 'Łączę z KSeF API...', '');
	setIcon('iconKey', '⏳');
	setIcon('iconAuth', '⏳');
	document.getElementById('hintsBox').style.display = 'none';
	document.getElementById('hintsList').innerHTML = '';
	document.getElementById('btnRetryTest').style.display = 'none';
	document.getElementById('btnConfirmPin').style.display = 'none';
	document.getElementById('pinSection').classList.remove('visible');
}

async function runTokenTest() {
	const baseUrl = 'https://api.ksef.mf.gov.pl/v2';

	setPanel('testPanel', 'loading', 'Pobieranie klucza publicznego MF...', '');
	try {
		const probe = await fetch(baseUrl + '/security/public-key-certificates', {
			method: 'GET',
			headers: { Accept: 'application/json' },
		});
		if (!probe.ok) {
			setIcon('iconKey', '❌');
			showError(`Serwer KSeF zwrócił HTTP ${probe.status}`, `URL: ${baseUrl}/security/public-key-certificates`, [
				'Serwery KSeF mogą być chwilowo niedostępne – sprawdź ksef.podatki.gov.pl',
			]);
			return;
		}
	} catch {
		setIcon('iconKey', '❌');
		showError('Brak połączenia z KSeF', 'Sprawdź połączenie internetowe lub status serwisów MF.', [
			'Sprawdź połączenie internetowe',
			'Status serwisów: ksef.podatki.gov.pl',
		]);
		return;
	}
	setIcon('iconKey', '✅');

	const certificate = pendingConfig.method === 'certificate';
	setPanel('testPanel', 'loading', certificate ? 'Loguję się certyfikatem...' : 'Weryfikuję token...', '');
	try {
		const response = await chrome.runtime.sendMessage({
			type: 'TEST_TOKEN_PLAIN',
			token: pendingConfig.secret,
			nip: pendingConfig.nip,
		});

		if (response?.ok) {
			setIcon('iconAuth', '✅');
			onTokenTestSuccess();
		} else {
			setIcon('iconAuth', '❌');
			const is450 = response?.code === 'AUTH_FAILED_450';
			if (certificate) {
				const { advice, retry } = certificateRejectionAdvice(response?.status);
				const reason = response?.reason ?? response?.error ?? 'Błąd logowania';
				showError(
					'KSeF odrzucił certyfikat',
					`Powód podany przez KSeF: ${reason}`,
					[advice],
					retry ? 'retry' : 'back',
				);
			} else if (is450) {
				const { advice, retry } = tokenRejectionAdvice(response.reason);
				showError(
					'KSeF odrzucił token',
					`Powód podany przez KSeF: ${response.reason}`,
					[advice],
					retry ? 'retry' : 'back',
				);
			} else {
				showError(
					'Autoryzacja nieudana',
					response?.error || 'Błąd autoryzacji',
					[
						'Upewnij się, że token ma uprawnienie "przeglądanie faktur"',
						'Sprawdź czy NIP odpowiada właścicielowi tokenu',
					],
					'back',
				);
			}
		}
	} catch (err) {
		setIcon('iconAuth', '❌');
		showError('Błąd komunikacji z rozszerzeniem', err.message, [
			'Spróbuj ponownie – to może być chwilowy błąd service workera',
		]);
	}
}

function onTokenTestSuccess() {
	const certificate = pendingConfig.method === 'certificate';
	const what = certificate ? 'certyfikat z kluczem' : 'token';
	setPanel(
		'testPanel',
		'success',
		certificate ? '✅ Logowanie certyfikatem działa!' : '✅ Token zweryfikowany!',
		'Możesz teraz ustawić PIN.',
	);

	// W trybie add – "Potwierdź PIN", w normalnym – "Ustaw PIN"
	document.getElementById('step2title').textContent = isAddMode ? '🔒 Potwierdź PIN' : '🔒 Ustaw PIN';
	document.getElementById('step2subtitle').textContent = isAddMode
		? `Wprowadź istniejący PIN, aby zaszyfrować ${what}`
		: `Logowanie działa – zabezpiecz ${what} PIN-em`;
	document.getElementById('pinSectionText').textContent =
		`${certificate ? 'Certyfikat z kluczem zostanie zaszyfrowany' : 'Token zostanie zaszyfrowany'} kluczem z PIN-u (AES-256-GCM). ` +
		'PIN wpisujesz przy odblokowaniu listy i gdy wygaśnie sesja.';
	document.getElementById('step2indicator').textContent = 'Krok 2 z 3';
	const pinSectionTitle = document.getElementById('pinSectionTitle');
	if (pinSectionTitle) pinSectionTitle.textContent = isAddMode ? '🔒 Potwierdź PIN' : '🔒 Ustaw PIN';

	const pinSection = document.getElementById('pinSection');
	pinSection.classList.add('visible');
	setTimeout(() => document.getElementById('pinBox0').focus(), 350);
	document.getElementById('btnConfirmPin').style.display = 'inline-flex';
}

function showError(title, detail, hints, mode = 'retry') {
	setPanel('testPanel', 'error', title, detail);
	if (hints?.length) {
		const list = document.getElementById('hintsList');
		list.innerHTML = '';
		hints.forEach((h) => {
			const li = document.createElement('li');
			li.textContent = h;
			list.appendChild(li);
		});
		document.getElementById('hintsBox').style.display = 'block';
	}
	const retryBtn = document.getElementById('btnRetryTest');
	const backBtn = document.getElementById('btn2Back');
	if (mode === 'back') {
		retryBtn.textContent = pendingConfig.method === 'certificate' ? '← Zmień certyfikat' : '← Zmień token';
		retryBtn.onclick = () => goToStep(1);
		if (backBtn) backBtn.style.display = 'none';
	} else {
		retryBtn.textContent = '🔄 Spróbuj ponownie';
		retryBtn.onclick = null;
		if (backBtn) backBtn.style.display = '';
	}
	retryBtn.style.display = 'inline-flex';
}

// ── OTP PIN boxes ─────────────────────────────────────────────────────────────

function otpBoxes() {
	return [0, 1, 2, 3].map((i) => document.getElementById('pinBox' + i));
}

function initOtpBoxes() {
	const boxes = otpBoxes();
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
			} else if (e.key === 'ArrowRight' && i < 3) {
				boxes[i + 1].focus();
			} else if (e.key === 'Enter') {
				confirmPin();
			}
		});
		box.addEventListener('input', (e) => {
			const val = e.data?.replace(/\D/g, '') ?? '';
			box.value = val ? val[val.length - 1] : '';
			if (box.value) {
				box.classList.add('filled');
				if (i < 3) boxes[i + 1].focus();
				else confirmPin();
			} else {
				box.classList.remove('filled');
			}
		});
		box.addEventListener('focus', () => box.select());
		box.addEventListener('paste', (e) => {
			e.preventDefault();
			const digits = (e.clipboardData.getData('text') || '').replace(/\D/g, '').slice(0, 4);
			boxes.forEach((b, j) => {
				b.value = digits[j] || '';
				b.classList.toggle('filled', !!b.value);
			});
			const next = Math.min(digits.length, 3);
			boxes[next].focus();
			if (digits.length === 4) confirmPin();
		});
	});
}

// ── PIN confirm → szyfrowanie ─────────────────────────────────────────────────

async function confirmPin() {
	const errEl = document.getElementById('pinError');
	errEl.textContent = '';

	const pin = otpBoxes()
		.map((b) => b.value)
		.join('');
	if (pin.length < 4) {
		errEl.textContent = 'Wpisz 4-cyfrowy PIN';
		return;
	}
	if (!/^\d{4}$/.test(pin)) {
		errEl.textContent = 'PIN musi składać się z cyfr';
		return;
	}

	// W trybie add: weryfikuj istniejący PIN przed szyfrowaniem
	if (isAddMode) {
		const verify = await chrome.runtime.sendMessage({ type: 'VERIFY_PIN', pin });
		if (!verify.ok) {
			errEl.textContent = 'Nieprawidłowy PIN – to musi być PIN, który ustawiłeś przy pierwszym NIP-ie';
			otpBoxes().forEach((b) => {
				b.value = '';
				b.classList.remove('filled');
			});
			otpBoxes()[0].focus();
			return;
		}
	}

	pendingConfig.pin = pin;

	const btn = document.getElementById('btnConfirmPin');
	btn.disabled = true;
	btn.innerHTML = '<div class="spinner spinner-white"></div> Szyfrowanie...';

	try {
		const secret = pendingConfig.secret;
		const encrypted = await encryptToken(secret, pendingConfig.pin);
		pendingConfig.secret = ''; // wymaż plain text z pamięci
		document.getElementById('inputKeyPassword').value = '';

		if (renewNip) {
			await finishRenew(secret);
			return;
		}

		// Wyślij ADD_ACCOUNT do background – dodaje konto i ustawia alarm
		const addResponse = await chrome.runtime.sendMessage({
			type: 'ADD_ACCOUNT',
			nip: pendingConfig.nip,
			encryptedToken: encrypted,
			companyName: pendingConfig.companyName ?? null,
			loginMethod: pendingConfig.method,
			certificateValidTo: pendingConfig.certificateValidTo,
			tokenValidTo: pendingConfig.method === 'certificate' ? null : tokenValidUntil(pendingConfig.secret),
		});

		if (!addResponse?.ok) {
			errEl.textContent = addResponse?.error ?? 'Nie udało się dodać konta.';
			return;
		}

		goToStep(3);
		await runFetchInvoices();
	} catch (err) {
		errEl.textContent = 'Błąd szyfrowania: ' + err.message;
	} finally {
		btn.disabled = false;
		btn.textContent = 'Szyfruj i dalej →';
	}
}

// ── Krok 3: Pobieranie faktur ─────────────────────────────────────────────────

/** Renew mode: the background checks the PIN, logs in with the new secret, saves it and polls. */
async function finishRenew(secret) {
	const errEl = document.getElementById('pinError');
	const response = await chrome.runtime.sendMessage({
		type: 'UPDATE_TOKEN',
		token: secret,
		pin: pendingConfig.pin,
		nip: renewNip,
		loginMethod: pendingConfig.method,
		certificateValidTo: pendingConfig.certificateValidTo,
	});
	pendingConfig.pin = '';
	if (!response?.ok) {
		errEl.textContent =
			response?.code === 'INVALID_PIN'
				? 'Nieprawidłowy PIN.'
				: (response?.error ?? 'Nie udało się zapisać logowania.');
		return;
	}
	goToStep(3);
	document.getElementById('step3title').textContent = '✅ Logowanie odnowione';
	document.getElementById('step3subtitle').textContent = 'Rozszerzenie znowu sprawdza faktury tej firmy.';
	setPanel('fetchPanel', 'loading', 'Sprawdzam faktury...', '');
	await chrome.runtime.sendMessage({ type: 'CLEAR_BACKOFF', nip: renewNip }).catch(() => {});
	const poll = await chrome.runtime.sendMessage({ type: 'POLL_NOW', nip: renewNip }).catch(() => null);
	if (poll?.ok)
		setPanel('fetchPanel', 'success', 'Gotowe', 'Nowe faktury pojawią się na ikonie w pasku przeglądarki.');
	else
		setPanel(
			'fetchPanel',
			'error',
			'Logowanie zapisane, ale sprawdzenie się nie udało',
			poll?.error ?? 'Spróbuj „Odśwież” w popupie.',
		);
	document.getElementById('btnClose').style.display = 'inline-flex';
}

async function runFetchInvoices() {
	setPanel('fetchPanel', 'loading', 'Pobieram faktury...', 'Archiwum z bieżącego miesiąca');

	try {
		const response = await chrome.runtime.sendMessage({
			type: 'SETUP_TOKEN',
			nip: pendingConfig.nip,
			pin: pendingConfig.pin,
		});
		pendingConfig.pin = '';

		if (response?.ok) {
			const count = response.invoiceCount ?? 0;
			setPanel(
				'fetchPanel',
				'success',
				`Pobrano ${count} ${pluralFaktury(count)}.`,
				count > 0 ? `${count} nieprzejrzanych z bieżącego miesiąca.` : 'Brak faktur z bieżącego miesiąca.',
			);
			await chrome.runtime.sendMessage({
				type: 'UPDATE_INTERVAL',
				minutes: pendingConfig.pollIntervalMinutes,
			});
		} else {
			setPanel(
				'fetchPanel',
				'error',
				'Nie udało się pobrać faktur',
				(response?.error || 'Nieznany błąd') +
					'\n\nRozszerzenie zostało skonfigurowane. Użyj Odśwież archiwum w ustawieniach, kiedy będziesz gotowy.',
			);
		}
	} catch {
		setPanel(
			'fetchPanel',
			'error',
			'Błąd połączenia',
			'Rozszerzenie zostało skonfigurowane. Spróbuj odświeżyć archiwum z poziomu ustawień.',
		);
	}

	const summary = document.getElementById('finalSummary');
	if (summary) summary.style.display = 'block';
	document.getElementById('step3title').textContent = '🎉 KSeF Monitor aktywny!';
	document.getElementById('step3subtitle').textContent = 'Rozszerzenie jest gotowe do pracy.';
	document.getElementById('finalInterval').textContent = pendingConfig.pollIntervalMinutes;
	document.getElementById('finalInterval2').textContent = pendingConfig.pollIntervalMinutes;
	document.getElementById('btnClose').style.display = 'inline-flex';
	document.getElementById('toolbarHint').style.display = 'block';

	// Pokaż przycisk "Dodaj kolejny NIP"
	const btnAddAnother = document.getElementById('btnAddAnother');
	if (btnAddAnother) btnAddAnother.style.display = 'inline-flex';
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function setPanel(panelId, type, title, detail) {
	const panel = document.getElementById(panelId);
	panel.className = 'status-panel ' + type;

	const iconEl = panel.querySelector('.status-icon');
	if (type === 'loading') {
		iconEl.innerHTML = '<div class="spinner"></div>';
	} else if (type === 'success') {
		iconEl.textContent = '✅';
	} else {
		iconEl.textContent = '❌';
	}

	const titleId = panelId === 'testPanel' ? 'testTitle' : 'fetchTitle';
	const detailId = panelId === 'testPanel' ? 'testDetail' : 'fetchDetail';
	document.getElementById(titleId).textContent = title;
	document.getElementById(detailId).textContent = detail;
	document.getElementById(detailId).style.whiteSpace = 'pre-line';
}

function setIcon(id, icon) {
	const el = document.getElementById(id);
	if (el) el.textContent = icon;
}

function pluralFaktury(n) {
	if (n === 1) return 'fakturę';
	if (n >= 2 && n <= 4) return 'faktury';
	return 'faktur';
}
