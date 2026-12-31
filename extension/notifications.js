/**
 * notifications.js – system notifications that work in Chrome and Firefox
 *
 * Firefox throws on options it does not know (requireInteraction) and shows only basic
 * notifications, so it gets a basic one with the list folded into the message. A notification
 * is a side effect: it never throws, so it can never abort a poll (issue #2).
 */

const ICON = 'icons/icon48.png';

const isFirefox = () => chrome.runtime.getURL('').startsWith('moz-extension:');

/**
 * @param {string} id
 * @param {{ title: string, message: string, items?: { title: string, message: string }[], sticky?: boolean }} content
 *   sticky: stays on screen until dismissed (Chrome only)
 * @returns {Promise<boolean>} whether the notification was shown
 */
export async function showNotification(id, { title, message, items = [], sticky = false }) {
	const list = items.length > 1;
	/** @type {chrome.notifications.NotificationCreateOptions} */
	const basic = {
		type: 'basic',
		iconUrl: ICON,
		title,
		message: list
			? items.map((item) => [item.title, item.message].filter(Boolean).join(' – ')).join('\n')
			: message,
	};
	/** @type {chrome.notifications.NotificationCreateOptions} */
	const rich = {
		...basic,
		...(list ? { type: 'list', message, items } : {}),
		...(sticky ? { requireInteraction: true } : {}),
	};

	for (const options of isFirefox() ? [basic] : [rich, basic]) {
		try {
			await chrome.notifications.create(id, options);
			return true;
		} catch (err) {
			console.warn('[KSeF Monitor] Powiadomienie nie zostało pokazane:', err?.message ?? err);
		}
	}
	return false;
}

const plural = new Intl.PluralRules('pl');

/** "1 nowa faktura", "3 nowe faktury", "5 nowych faktur", "22 nowe faktury" */
export function newInvoicesText(count) {
	const form = plural.select(count);
	const noun = form === 'one' ? 'nowa faktura' : form === 'few' ? 'nowe faktury' : 'nowych faktur';
	return `${count} ${noun}`;
}
