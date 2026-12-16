import test from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from './helpers/chrome.js';

const NIP = '5260250274';
const chrome = installChrome();
const storage = await import('../extension/storage.js');

test('after a reload or an update the badge shows the count again and the poll alarm is set', async () => {
	await storage.addAccount(NIP, { encryptedToken: null, companyName: 'Test', intervalMs: 3_600_000 });
	await storage.initializeArchive(NIP, [{ ksefNumber: 'A', issueDate: new Date().toISOString().slice(0, 10) }]);
	await import('../extension/background.js');
	await chrome.listeners.installed();
	assert.equal(chrome.badge.text, '1');
	assert.ok(chrome.alarms.has(`ksef-poll-${NIP}`));
});
