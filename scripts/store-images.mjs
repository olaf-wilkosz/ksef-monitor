// Store screenshots and tiles from store/screenshots/*.html, with real captures of the popup and wizard.
// 1. Captures the extension on made-up data in a headless Chromium with no network
//    (store/screenshots/captures/*.png, 2x).
// 2. Renders each slide and tile: <name>.png at 2x for README, <name>-store.png at 1x for the stores.
//    Chromium screenshots have no alpha channel, as the Chrome Web Store asks.
// Run: npm run store:images   (BROWSER=path to another Chromium that accepts --load-extension)
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const BROWSER = process.env.BROWSER ?? 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
const DIR = resolve('store/screenshots');
const CAPTURES = join(DIR, 'captures');
const DAY = 864e5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(port, args) {
	const profile = mkdtempSync(join(tmpdir(), 'ksef-store-'));
	const browser = spawn(
		BROWSER,
		[
			'--headless=new',
			// GPU raster differs slightly between launches; software raster gives the same PNG every run
			'--disable-gpu',
			`--remote-debugging-port=${port}`,
			`--user-data-dir=${profile}`,
			'--no-first-run',
			'--lang=pl',
			...args,
			'about:blank',
		],
		{ stdio: 'ignore' },
	);
	const origin = `http://127.0.0.1:${port}`;
	for (let i = 0; i < 80; i++) {
		if (
			await fetch(`${origin}/json/version`).then(
				(r) => r.ok,
				() => false,
			)
		)
			break;
		await sleep(250);
	}
	/** Opens a tab at url, sized width×height CSS px at the given scale */
	async function open(url, width, height, scale) {
		const target = await (
			await fetch(`${origin}/json/new?${encodeURIComponent(url)}`, {
				method: 'PUT',
			})
		).json();
		const ws = new WebSocket(target.webSocketDebuggerUrl);
		await new Promise((ok, fail) => Object.assign(ws, { onopen: ok, onerror: fail }));
		let next = 0;
		const pending = new Map();
		ws.onmessage = ({ data }) => {
			const message = JSON.parse(data);
			pending.get(message.id)?.(message);
		};
		const call = (method, params = {}) =>
			new Promise((ok) => {
				const id = ++next;
				pending.set(id, ok);
				ws.send(JSON.stringify({ id, method, params }));
			});
		const run = async (code) => {
			const { result } = await call('Runtime.evaluate', {
				expression: `(async()=>{${code}})()`,
				awaitPromise: true,
				returnByValue: true,
			});
			if (result?.exceptionDetails)
				throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
			return result?.result?.value;
		};
		await call('Emulation.setDeviceMetricsOverride', {
			width,
			height,
			deviceScaleFactor: scale,
			mobile: false,
		});
		await call('Page.reload');
		await sleep(1500);
		/** Saves the element (default: the whole page) as a PNG */
		const shot = async (file, selector = 'body') => {
			await run('await document.fonts.ready');
			await sleep(300);
			const clip = await run(
				`const b = document.querySelector('${selector}').getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height, scale: 1 }`,
			);
			const { result } = await call('Page.captureScreenshot', {
				format: 'png',
				clip,
			});
			writeFileSync(file, Buffer.from(result.data, 'base64'));
			console.log('saved', file);
		};
		const close = () => fetch(`${origin}/json/close/${target.id}`);
		return { run, shot, close };
	}
	const stop = async () => {
		browser.kill();
		await sleep(1500);
		rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
	};
	return { origin, open, stop };
}

/** A made-up invoice as the KSeF metadata query returns it */
const invoice = (sellerName, sellerNip, invoiceNumber, issueDate, grossAmount) => ({
	ksefNumber: `${sellerNip}-${issueDate.replaceAll('-', '')}-${invoiceNumber.replace(/\W/g, '').padStart(12, '0').slice(-12)}-AB`,
	invoiceNumber,
	issueDate,
	invoicingDate: `${issueDate}T10:00:00.000Z`,
	acquisitionDate: `${issueDate}T10:00:00.000Z`,
	permanentStorageDate: `${issueDate}T10:00:00.000Z`,
	seller: { nip: sellerNip, name: sellerName },
	buyer: { identifier: { type: 'Nip', value: '0' }, name: 'Nabywca' },
	netAmount: Math.round((grossAmount / 1.23) * 100) / 100,
	grossAmount,
	currency: 'PLN',
	invoicingMode: 'Online',
	invoiceType: 'Vat',
});

/** Made-up dates in the current month, so every invoice lands in "Nowe" */
function thisMonth(day) {
	const now = new Date();
	const d = new Date(now.getFullYear(), now.getMonth(), Math.min(day, now.getDate()));
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function lastMonth(day) {
	const now = new Date();
	const d = new Date(now.getFullYear(), now.getMonth() - 1, day);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const A = '5265877635';
const B = '6772272724';
const invoicesA = [
	invoice('Biuro Rachunkowe Nowak', '7251801126', 'FV/312/2026', thisMonth(28), 738),
	invoice('ACME Sp. z o.o.', '5213869320', 'FV/2026/0421', thisMonth(22), 12450),
	invoice('Hurtownia Papieru Kartka', '9512345675', 'F/2026/1187', thisMonth(15), 486.27),
	invoice('Serwis IT Bajt s.c.', '6762465329', '24/2026', thisMonth(4), 1845),
	invoice('Drukarnia Litera', '1132853869', 'FV/11/0098', lastMonth(27), 329.1),
];
const invoicesB = [
	invoice('Kancelaria Podatkowa Lex', '5272632498', 'FV/77/2026', thisMonth(19), 1230),
	invoice('Transport Szybki Kurier', '8992367273', 'TR/2026/552', thisMonth(11), 215.25),
];

/** Fills the extension's storage: two companies, the first logged in with a certificate ending in certificateDays */
const seed = (certificateDays) => `
	const st = await import('./storage.js');
	const cu = await import('./crypto-utils.js');
	await chrome.storage.local.clear();
	await st.saveConfig({ pollIntervalMinutes: 60, notificationsEnabled: true, lockAfterMinutes: 30 });
	const now = Date.now();
	const checked = new Date(now - ${DAY});
	checked.setHours(14, 5, 0, 0);
	const checkedAt = checked.getTime();
	await st.addAccount('${A}', { encryptedToken: await cu.encryptToken('demo', '0000'), companyName: 'Pracownia Projektowa Kowalski', intervalMs: 3600000 });
	await st.addAccount('${B}', { encryptedToken: await cu.encryptToken('demo', '0000'), companyName: 'Studio Zielona Sp. z o.o.', intervalMs: 3600000 });
	await st.saveAccount('${A}', { loginMethod: 'certificate', certificateValidTo: now + ${certificateDays} * ${DAY} });
	await st.saveAccount('${B}', { loginMethod: 'token', tokenValidTo: now + 80 * ${DAY} });
	await st.initializeArchive('${A}', ${JSON.stringify(invoicesA)}, 'demo');
	await st.initializeArchive('${B}', ${JSON.stringify(invoicesB)}, 'demo');
	const { pendingInvoices } = await st.getInvoiceState('${A}');
	await st.markNoticed('${A}', pendingInvoices.find((i) => i.invoiceNumber === '24/2026').id);
	for (const nip of ['${A}', '${B}']) {
		await st.saveAuthState(nip, { refreshToken: 'demo', refreshTokenExpiry: now + 5 * ${DAY} });
		const ps = await st.getPollState(nip);
		const at = new Date(checkedAt).toISOString();
		await st.savePollState(nip, { ...ps, lastPollTime: at, lastSuccessTime: at, lastError: null, transientErrors: 0, consecutiveErrors: 0, needsPin: false, needsNewToken: false, backoffUntil: null });
	}
	await chrome.storage.local.set({ ksefStatus: { lastOkAt: checkedAt, lastOkMs: 412, failingSince: null, lastFailAt: null, lastFailure: null }, errorLog: [] });
	await st.setActiveNip('${A}');
	await st.unlockContent();`;

async function capture() {
	mkdirSync(CAPTURES, { recursive: true });
	const b = await launch(9383, [
		`--load-extension=${resolve('extension')}`,
		'--disable-features=DisableLoadExtensionCommandLineSwitch',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
	]);
	try {
		let id;
		for (let i = 0; i < 80 && !id; i++) {
			await sleep(250);
			const targets = await (await fetch(`${b.origin}/json`)).json().catch(() => []);
			id = targets
				.find((t) => t.url.startsWith('chrome-extension://') && t.url.endsWith('background.js'))
				?.url.split('/')[2];
		}
		if (!id) throw new Error('The extension service worker did not start');
		await sleep(3000); // the first poll after install fails without network; the seed overwrites its result
		const page = (path, width, height) => b.open(`chrome-extension://${id}/${path}`, width, height, 2);
		const control = await page('onboarding.html', 400, 400);

		await control.run(seed(400));
		let popup = await page('popup.html', 380, 600);
		await popup.shot(join(CAPTURES, 'popup-list.png'));
		await popup.close();

		// The settings 7 days before the end, as the reminder notification on the same slide says
		await control.run(seed(7));
		popup = await page('popup.html', 380, 600);
		await popup.run(`document.getElementById('btnSettings').click()`);
		await sleep(600);
		await popup.run(
			`const lock = document.querySelector('.nip-list-login'); lock.focus(); lock.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));`,
		);
		await popup.shot(join(CAPTURES, 'popup-settings.png'));
		await popup.close();
		await control.close();

		const wizard = await page('onboarding.html', 560, 760);
		await wizard.shot(join(CAPTURES, 'wizard-method.png'), '#step1');
	} finally {
		await b.stop();
	}
}

const SLIDES = [1, 2, 3, 4, 5].map((n) => ({
	name: `screenshot-${n}`,
	html: `slide-${n}.html`,
	width: 1280,
	height: 800,
}));
const TILES = [
	{
		name: 'promo-1400x560',
		html: 'promo-1400x560.html',
		width: 1400,
		height: 560,
	},
	{
		name: 'promo-440x280',
		html: 'promo-440x280.html',
		width: 440,
		height: 280,
	},
];

async function render() {
	const b = await launch(9384, []);
	try {
		for (const { name, html, width, height } of [...SLIDES, ...TILES]) {
			const url = pathToFileURL(join(DIR, html)).href;
			for (const [scale, file] of [
				[2, `${name}.png`],
				[1, `${name}-store.png`],
			]) {
				const tab = await b.open(url, width, height, scale);
				await tab.shot(join(DIR, file), 'html');
				await tab.close();
			}
		}
	} finally {
		await b.stop();
	}
}

const step = process.argv[2];
if (step !== 'render') await capture();
if (step !== 'capture') await render();
