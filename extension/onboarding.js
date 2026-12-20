/**
 * onboarding.js – KSeF Monitor
 * 3-krokowy onboarding: login method (token or certificate) + NIP → test+PIN → pobieranie
 *
 * Tryby:
 *   ?mode=add  – dodawanie kolejnego NIP-a (weryfikacja istniejącego PIN-u)
 *   (brak)     – pierwsze uruchomienie (ustawienie nowego PIN-u)
 */

import { encryptToken } from './crypto-utils.js';
import { fetchCompanyName } from './company-lookup.js';
import { packCertificateLogin } from './ksef-api.js';
import { certificateRejectionAdvice, parseKsefToken, tokenRejectionAdvice } from './ksef-token.js';
import { keyMatchesCertificate, readCertificate, readPrivateKey } from './xades.js';

const isAddMode = new URLSearchParams(window.location.search).get('mode') === 'add';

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
/** NIP typed for the certificate, kept while the user looks at the token option */
let certificateNip = '';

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

	// No focus on start: a focused option would look already chosen

	// Collapsibles
	bindCollapsible('btnHowTo', 'bodyHowTo', 'arrowHowTo');
	bindCollapsible('btnHowToCert', 'bodyHowToCert', 'arrowHowToCert');
	bindCollapsible('btnAdvanced', 'bodyAdvanced', 'arrowAdvanced');

	// Login method: one option open at a time, a second click closes it
	document.getElementById('btnMethodToken').addEventListener('click', () => selectMethod('token'));
	document.getElementById('btnMethodCertificate').addEventListener('click', () => selectMethod('certificate'));
	document.getElementById('inputCertFile').addEventListener('change', showCertificateInfo);
	for (const id of ['inputCertFile', 'inputKeyFile', 'inputKeyPassword']) {
		document.getElementById(id).addEventListener('input', () => {
			document.getElementById('certError').textContent = '';
			updateNextButton();
		});
	}
	document.getElementById('inputNip').addEventListener('input', onCertificateNipInput);

	// Token: ekstrakcja NIP live
	document.getElementById('inputToken').addEventListener('input', function () {
		const btn1 = document.getElementById('btn1Next');
		const nipInput = document.getElementById('inputNip');
		const nipError = document.getElementById('nipError');
		const token = this.value.trim();

		const progressEl = document.getElementById('progress');
		if (progressEl) {
			progressEl.style.width = token.length >= 20 ? '30%' : '20%';
		}

		const parsed = parseKsefToken(token);
		if (parsed) {
			pendingConfig.nip = parsed.nip;
			pendingConfig.companyName = null;
			nipInput.value = parsed.nip;
			nipInput.style.color = '#013f71';
			nipInput.style.background = '#edf2f7';
			nipInput.style.borderColor = '#b0c8e0';
			nipError.textContent = '';

			const tokenDateEl = document.getElementById('tokenDate');
			tokenDateEl.textContent =
				`Token wygenerowany: ${parsed.createdAt}` + (parsed.validTo ? `, ważny do: ${parsed.validTo}` : '');
			tokenDateEl.style.opacity = '1';

			if (btn1) btn1.disabled = false;
			lookupCompanyName(parsed.nip);
		} else {
			pendingConfig.nip = null;
			pendingConfig.companyName = null;
			nipInput.value = '';
			document.getElementById('tokenDate').textContent = '';
			document.getElementById('tokenDate').style.opacity = '0';
			nipInput.style.color = '#aaa';
			nipInput.style.background = 'transparent';
			nipInput.style.borderColor = 'transparent';
			const wrap = document.getElementById('companyBadgeWrap');
			if (wrap) wrap.style.visibility = 'hidden';
			document.getElementById('companyBadge').value = '';
			if (token.length >= 20) {
				nipError.textContent = /\|nip-\d{10}\|/.test(token)
					? 'Nieprawidłowy format tokenu – sprawdź czy skopiowałeś go w całości'
					: 'Token nie zawiera NIPu – sprawdź czy token pochodzi z portalu KSeF';
				if (btn1) btn1.disabled = true;
			} else {
				nipError.textContent = '';
				if (btn1) btn1.disabled = token.length < 10;
			}
		}
	});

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
	if (title1) title1.textContent = '🔑 Dodaj kolejną firmę';
	const sub1 = document.getElementById('step1subtitle');
	if (sub1) sub1.textContent = 'Wybierz, czym rozszerzenie ma się logować do KSeF dla tej firmy.';

	// Etykieta PIN – zamiast "Ustaw PIN" pokazujemy "Potwierdź PIN"
	// (etykieta aktualizowana dynamicznie w onTokenTestSuccess)
}

// ── Login method ──────────────────────────────────────────────────────────────

/** Opens the fields of one method and closes the other; clicking the open one closes it. */
function selectMethod(method) {
	pendingConfig.method = pendingConfig.method === method ? null : method;
	for (const [name, box, button, panel] of [
		['token', 'methodToken', 'btnMethodToken', 'panelToken'],
		['certificate', 'methodCertificate', 'btnMethodCertificate', 'panelCertificate'],
	]) {
		const open = pendingConfig.method === name;
		document.getElementById(box).classList.toggle('open', open);
		document.getElementById(button).setAttribute('aria-expanded', open ? 'true' : 'false');
		document.getElementById(panel).hidden = !open;
	}
	document.getElementById('nipGroup').hidden = !pendingConfig.method;

	// The NIP comes from the token; for a certificate it is typed, as the certificate names a person
	const nipInput = document.getElementById('inputNip');
	if (pendingConfig.method === 'certificate') {
		setNipEditable(true);
		nipInput.value = certificateNip;
		onCertificateNipInput();
		requestAnimationFrame(() => document.getElementById('inputCertFile').focus());
	} else {
		setNipEditable(false);
		if (pendingConfig.method === 'token') {
			document.getElementById('inputToken').dispatchEvent(new Event('input'));
			requestAnimationFrame(() => document.getElementById('inputToken').focus());
		}
	}
	updateNextButton();
}

function setNipEditable(editable) {
	const nipInput = document.getElementById('inputNip');
	nipInput.readOnly = !editable;
	nipInput.setAttribute('aria-readonly', editable ? 'false' : 'true');
	nipInput.setAttribute('aria-label', editable ? 'NIP firmy' : 'NIP (wypełniany automatycznie z tokenu)');
	nipInput.placeholder = editable ? 'NIP firmy' : '—';
	nipInput.inputMode = editable ? 'numeric' : '';
	nipInput.maxLength = editable ? 13 : 524288;
	Object.assign(
		nipInput.style,
		editable
			? { color: '#1a1a2e', background: '#fafbff', borderColor: '#dde0ea', cursor: 'text' }
			: { color: '#aaa', background: 'transparent', borderColor: 'transparent', cursor: 'default' },
	);
	document.getElementById('nipHint').textContent = editable ? 'NIP firmy, której faktury chcesz śledzić' : '';
	document.getElementById('tokenDate').textContent = '';
	document.getElementById('tokenDate').style.opacity = '0';
	document.getElementById('nipError').textContent = '';
}

/** NIP checksum (weights 6 5 7 2 3 4 5 6 7, mod 11). */
function isValidNip(nip) {
	if (!/^\d{10}$/.test(nip)) return false;
	const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
	const sum = weights.reduce((acc, w, i) => acc + w * Number(nip[i]), 0);
	return sum % 11 === Number(nip[9]);
}

function onCertificateNipInput() {
	if (pendingConfig.method !== 'certificate') return;
	const input = document.getElementById('inputNip');
	const nip = input.value.replace(/[\s-]/g, '');
	certificateNip = input.value;
	const nipError = document.getElementById('nipError');
	const wrap = document.getElementById('companyBadgeWrap');
	if (isValidNip(nip)) {
		nipError.textContent = '';
		if (pendingConfig.nip !== nip) {
			pendingConfig.nip = nip;
			pendingConfig.companyName = null;
			lookupCompanyName(nip);
		}
	} else {
		pendingConfig.nip = null;
		pendingConfig.companyName = null;
		if (wrap) wrap.style.visibility = 'hidden';
		nipError.textContent = nip.length >= 10 ? 'To nie jest poprawny NIP – sprawdź cyfry' : '';
	}
	updateNextButton();
}

/** "Dalej" for a certificate needs both files, the password and a valid NIP. */
function updateNextButton() {
	if (pendingConfig.method !== 'certificate') {
		if (!pendingConfig.method) document.getElementById('btn1Next').disabled = true;
		return;
	}
	const ready =
		document.getElementById('inputCertFile').files.length > 0 &&
		document.getElementById('inputKeyFile').files.length > 0 &&
		document.getElementById('inputKeyPassword').value.length > 0 &&
		Boolean(pendingConfig.nip);
	document.getElementById('btn1Next').disabled = !ready;
}

const formatDate = (date) => date.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' });

/** Who the certificate is for and until when, as soon as the .crt file is picked. */
async function showCertificateInfo() {
	const info = document.getElementById('certInfo');
	const file = document.getElementById('inputCertFile').files[0];
	info.textContent = '';
	info.style.color = '';
	if (!file) return;
	try {
		const cert = readCertificate(await file.arrayBuffer());
		const owner =
			cert.subject.commonName ?? [cert.subject.givenName, cert.subject.surname].filter(Boolean).join(' ');
		const expired = cert.notAfter < new Date();
		info.textContent =
			`${owner || 'Certyfikat'}, ważny do ${formatDate(cert.notAfter)}` + (expired ? ' – już wygasł' : '');
		if (expired) info.style.color = '#e53935';
	} catch {
		info.textContent = 'To nie jest plik certyfikatu (.crt) z portalu KSeF';
		info.style.color = '#e53935';
	}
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
	const wrap = document.getElementById('companyBadgeWrap');
	if (!el) return;
	if (state === 'loading') {
		if (wrap) wrap.style.visibility = 'hidden';
	} else if (state) {
		el.value = state;
		el.readOnly = true;
		el.style.cursor = 'default';
		if (hint) hint.textContent = '✏️';
		if (wrap) wrap.style.visibility = 'visible';
	} else {
		el.value = '';
		el.placeholder = 'Nazwa firmy (opcjonalnie)';
		el.readOnly = false;
		el.style.cursor = 'text';
		if (hint) hint.textContent = '✓';
		if (wrap) wrap.style.visibility = 'visible';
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
				showError('KSeF odrzucił token', `Powód podany przez KSeF: ${response.reason}`, [advice], retry ? 'retry' : 'back');
			} else {
				showError(
					'Autoryzacja nieudana',
					response?.error || 'Błąd autoryzacji',
					[
						'Upewnij się, że token ma uprawnienie "przeglądanie faktur"',
						'Sprawdź czy NIP odpowiada właścicielowi tokenu',
					],
					'back'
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
			errEl.textContent = 'Nieprawidłowy PIN – to musi być PIN który ustawiłeś przy pierwszym NIP-ie';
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
		const encrypted = await encryptToken(pendingConfig.secret, pendingConfig.pin);
		pendingConfig.secret = ''; // wymaż plain text z pamięci
		document.getElementById('inputKeyPassword').value = '';

		// Wyślij ADD_ACCOUNT do background – dodaje konto i ustawia alarm
		const addResponse = await chrome.runtime.sendMessage({
			type: 'ADD_ACCOUNT',
			nip: pendingConfig.nip,
			encryptedToken: encrypted,
			companyName: pendingConfig.companyName ?? null,
			loginMethod: pendingConfig.method,
			certificateValidTo: pendingConfig.certificateValidTo,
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
				count > 0 ? `${count} nieprzejrzanych z bieżącego miesiąca.` : 'Brak faktur z bieżącego miesiąca.'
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
					'\n\nRozszerzenie zostało skonfigurowane. Użyj Odśwież archiwum w ustawieniach kiedy będziesz gotowy.'
			);
		}
	} catch {
		setPanel(
			'fetchPanel',
			'error',
			'Błąd połączenia',
			'Rozszerzenie zostało skonfigurowane. Spróbuj odświeżyć archiwum z poziomu ustawień.'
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
