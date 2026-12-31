// In-memory stand-in for the chrome.* APIs the extension uses. Installed on globalThis before
// the extension modules are imported. `firefox: true` makes notifications.create reject the
// options Firefox does not support, the way Firefox does.

const clone = (value) => (value === undefined ? undefined : structuredClone(value));

/** Like the real API: returns a promise, and also calls a trailing callback when one is given. */
const dual =
	(fn) =>
	(...args) => {
		const callback = typeof args.at(-1) === 'function' ? args.pop() : null;
		const result = Promise.resolve(fn(...args));
		if (callback) result.then(callback);
		return result;
	};

function storageArea() {
	const data = {};
	return {
		data,
		get: dual((keys) => {
			if (keys == null) return clone(data);
			if (typeof keys === 'string') keys = [keys];
			if (Array.isArray(keys)) {
				return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, clone(data[k])]));
			}
			return Object.fromEntries(
				Object.entries(keys).map(([k, fallback]) => [k, k in data ? clone(data[k]) : fallback]),
			);
		}),
		set: dual((items) => void Object.assign(data, clone(items))),
		remove: dual((keys) => {
			for (const k of [].concat(keys)) delete data[k];
		}),
		clear: dual(() => {
			for (const k of Object.keys(data)) delete data[k];
		}),
		onChanged: { addListener() {} },
	};
}

const FIREFOX_NOTIFICATION_OPTIONS = new Set([
	'type',
	'iconUrl',
	'title',
	'message',
	'contextMessage',
	'priority',
	'eventTime',
	'buttons',
	'items',
	'imageUrl',
	'progress',
	'isClickable',
]);

export function installChrome({ firefox = false } = {}) {
	const listeners = {};
	const on = (name) => ({ addListener: (fn) => (listeners[name] = fn), removeListener() {} });
	const state = {
		listeners,
		badge: { text: '', color: null },
		notifications: [],
		alarms: new Map(),
		idleInterval: null,
		windowsCreated: [],
		popupsOpened: 0,
		canOpenPopup: true,
	};

	globalThis.chrome = {
		storage: { local: storageArea(), session: storageArea(), onChanged: on('storageChanged') },
		runtime: {
			id: 'ksef-monitor-test',
			getURL: (path) => `${firefox ? 'moz' : 'chrome'}-extension://ksef-monitor-test/${path}`,
			sendMessage: async () => undefined,
			onMessage: on('message'),
			onInstalled: on('installed'),
			onStartup: on('startup'),
		},
		alarms: {
			create: async (name, info) => void state.alarms.set(name, info),
			clear: async (name) => state.alarms.delete(name),
			clearAll: async () => void state.alarms.clear(),
			get: async (name) => (state.alarms.has(name) ? { name, ...state.alarms.get(name) } : undefined),
			getAll: async () => [...state.alarms].map(([name, info]) => ({ name, ...info })),
			onAlarm: on('alarm'),
		},
		idle: {
			setDetectionInterval: (seconds) => void (state.idleInterval = seconds),
			queryState: async () => 'active',
			onStateChanged: on('idle'),
		},
		action: {
			setBadgeText: async ({ text }) => void (state.badge.text = text),
			setBadgeBackgroundColor: async ({ color }) => void (state.badge.color = color),
			setBadgeTextColor: async () => {},
			setTitle: async () => {},
			openPopup: async () => {
				if (!state.canOpenPopup) throw new Error('openPopup requires a user gesture');
				state.popupsOpened++;
			},
		},
		notifications: {
			create: async (id, options) => {
				if (firefox) {
					const unexpected = Object.keys(options).find((key) => !FIREFOX_NOTIFICATION_OPTIONS.has(key));
					if (unexpected)
						throw new TypeError(
							`Type error for parameter options (Unexpected property "${unexpected}") for notifications.create.`,
						);
				}
				state.notifications.push({ id, ...options });
				return id;
			},
			clear: async () => true,
			onClicked: on('notificationClicked'),
			onButtonClicked: on('notificationButtonClicked'),
		},
		windows: {
			create: async (options) => void state.windowsCreated.push(options),
			getLastFocused: async () => ({ left: 0, top: 0, width: 1280, height: 800 }),
		},
		tabs: { create: async () => {} },
	};
	return state;
}
