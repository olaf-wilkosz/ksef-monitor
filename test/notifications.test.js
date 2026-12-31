import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installChrome } from './helpers/chrome.js';
import { showNotification, newInvoicesText } from '../extension/notifications.js';

const items = [
	{ title: 'Dostawca A', message: 'FV/1/2026' },
	{ title: 'Dostawca B', message: 'FV/2/2026' },
];

test('Firefox gets a basic notification without requireInteraction, so it does not throw (#2)', async () => {
	const chrome = installChrome({ firefox: true });
	assert.equal(await showNotification('pin', { title: 'KSeF', message: 'Wprowadź PIN', sticky: true }), true);
	assert.deepEqual(chrome.notifications, [
		{ id: 'pin', type: 'basic', iconUrl: 'icons/icon48.png', title: 'KSeF', message: 'Wprowadź PIN' },
	]);
});

test('Firefox shows the invoice list folded into the message', async () => {
	const chrome = installChrome({ firefox: true });
	await showNotification('new', { title: '2 nowe faktury', message: 'Dostawca A', items });
	assert.equal(chrome.notifications[0].type, 'basic');
	assert.equal(chrome.notifications[0].message, 'Dostawca A – FV/1/2026\nDostawca B – FV/2/2026');
});

test('Chrome gets a list notification that can stay on screen', async () => {
	const chrome = installChrome();
	await showNotification('new', { title: '2 nowe faktury', message: 'Dostawca A', items, sticky: true });
	assert.equal(chrome.notifications[0].type, 'list');
	assert.deepEqual(chrome.notifications[0].items, items);
	assert.equal(chrome.notifications[0].requireInteraction, true);
});

test('a notification that cannot be shown does not throw', async () => {
	installChrome();
	globalThis.chrome.notifications.create = async () => {
		throw new Error('notifications are blocked');
	};
	assert.equal(await showNotification('x', { title: 't', message: 'm' }), false);
});

test('the invoice count uses Polish plural forms', () => {
	assert.deepEqual([1, 2, 4, 5, 12, 22, 25].map(newInvoicesText), [
		'1 nowa faktura',
		'2 nowe faktury',
		'4 nowe faktury',
		'5 nowych faktur',
		'12 nowych faktur',
		'22 nowe faktury',
		'25 nowych faktur',
	]);
});
