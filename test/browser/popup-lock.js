// Opens the real popup in a real Chromium browser and checks what the lock lets through.
// node:test with fakes cannot see popup focus and view timing, and a popup opened as a tab
// behaves differently. Uses a throwaway headless profile and no network.
// Run: npm run test:popup   (BROWSER=path to another Chromium that accepts --load-extension)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const BROWSER = process.env.BROWSER ?? 'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe';
const ORIGIN = 'http://127.0.0.1:9377';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (path, options) => (await fetch(ORIGIN + path, options)).json();

async function until(get, what) {
	for (let i = 0; i < 60; i++) {
		const value = await Promise.resolve(get()).catch(() => null);
		if (value) return value;
		await sleep(250);
	}
	throw new Error(`Timed out waiting for ${what}`);
}

async function connect(url) {
	const ws = new WebSocket(url);
	await new Promise((ok, fail) => Object.assign(ws, { onopen: ok, onerror: fail }));
	const pending = new Map();
	ws.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		pending.get(message.id)?.(message);
	};
	const call = (method, params = {}) =>
		new Promise((ok) => {
			const id = pending.size + 1;
			pending.set(id, ok);
			ws.send(JSON.stringify({ id, method, params }));
		});
	const run = async (code) => {
		const { result } = await call('Runtime.evaluate', {
			expression: `(async()=>{${code}})()`,
			awaitPromise: true,
			returnByValue: true,
		});
		if (result?.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description);
		return result?.result?.value;
	};
	return { call, run };
}

const profile = mkdtempSync(join(tmpdir(), 'ksef-popup-'));
const browser = spawn(
	BROWSER,
	[
		'--headless=new',
		'--remote-debugging-port=9377',
		`--user-data-dir=${profile}`,
		`--load-extension=${resolve('extension')}`,
		'--disable-features=DisableLoadExtensionCommandLineSwitch',
		'--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
		'--no-first-run',
		'about:blank',
	],
	{ stdio: 'ignore' },
);

try {
	const target = async (path) => (await getJson('/json/list')).find((t) => t.url.endsWith(path));
	const worker = await until(() => target('/background.js'), 'the service worker');
	const base = worker.url.replace('background.js', '');
	const page = await connect(
		(await getJson(`/json/new?${base}onboarding.html`, { method: 'PUT' })).webSocketDebuggerUrl,
	);
	await sleep(1000);

	const seed = (authState, pollState) =>
		page.run(`
			const { encryptToken } = await import('/crypto-utils.js');
			const invoice = { id: 'a', ksefRef: 'a', sellerName: 'Dostawca', invoiceNumber: 'FV/1', issueDate: '2026-12-01', grossAmount: 1, currency: 'PLN', fetchedAt: new Date().toISOString() };
			await chrome.storage.session.clear();
			await chrome.storage.local.clear();
			await chrome.storage.local.set({ activeNip: '5260250274', accounts: { 5260250274: {
				encryptedToken: await encryptToken('token', '2468'), companyName: 'Test', pollOffset: 0,
				authState: ${authState}, pollState: ${pollState},
				invoiceState: { allSeenIds: ['a'], pendingInvoices: [invoice], recentArchive: [], lastQueryTime: null } } } });`);

	/** Opens the popup the way a click on the icon does, runs the code in it and reports what it shows. */
	const popup = async (code = '') => {
		await page.call('Page.bringToFront');
		await page.run('await chrome.action.openPopup()');
		const opened = await until(() => target('/popup.html'), 'the popup');
		const inside = await connect(opened.webSocketDebuggerUrl);
		await sleep(800);
		const seen = await inside.run(`${code}
			return { view: document.querySelector('.view.active').id, rendered: document.getElementById('invoiceList').textContent.includes('Dostawca'), focused: document.hasFocus() };`);
		await inside.run('setTimeout(() => window.close(), 10)');
		await until(async () => !(await target('/popup.html')), 'the popup to close');
		assert.equal(seen.focused, true, 'the popup had focus, as when a user opens it');
		return { view: seen.view, rendered: seen.rendered };
	};
	const enterPin = (pin) =>
		`[...'${pin}'].forEach((c, i) => { document.getElementById('pinBox' + i).value = c; }); await handlePinConfirm();`;
	const idleState = async (state) => {
		const background = await connect(
			(await until(() => target('/background.js'), 'the service worker')).webSocketDebuggerUrl,
		);
		await background.run(
			`chrome.idle.onStateChanged.dispatch('${state}'); await new Promise((r) => setTimeout(r, 300));`,
		);
	};
	const LOCKED = { view: 'viewPin', rendered: false };
	const OPEN = { view: 'viewMain', rendered: true };
	const check = async (name, actual, expected) => {
		assert.deepEqual(await actual, expected, name);
		console.log(`ok - ${name}`);
	};

	await seed(
		`{ refreshToken: 'r', refreshTokenExpiry: Date.now() + 6.9 * 864e5 }`,
		`{ lastSuccessTime: new Date().toISOString() }`,
	);
	await check('locked after a browser start', popup(), LOCKED);
	await check('settings stay behind the lock', popup('showSettingsView();'), LOCKED);
	await check('a wrong PIN does not open the list', popup(enterPin('0000')), LOCKED);
	await check('the right PIN opens the list', popup(enterPin('2468')), OPEN);
	await check('the list stays open', popup(), OPEN);
	for (const state of ['locked', 'idle']) {
		await idleState(state);
		await check(`locked after the "${state}" state`, popup(), LOCKED);
		await check('and still locked when opened again', popup(), LOCKED);
		await check('the right PIN opens the list again', popup(enterPin('2468')), OPEN);
	}
	await seed('{ refreshToken: null, refreshTokenExpiry: 0 }', '{ needsPin: true }');
	await check('the right PIN opens the list even when KSeF cannot be reached', popup(enterPin('2468')), OPEN);
} finally {
	const { webSocketDebuggerUrl } = await getJson('/json/version').catch(() => ({}));
	if (webSocketDebuggerUrl) (await connect(webSocketDebuggerUrl)).call('Browser.close');
	await sleep(1500);
	browser.kill();
	rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit();
