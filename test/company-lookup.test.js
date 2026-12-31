import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fetchCompanyName } from '../extension/company-lookup.js';

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

test('the company name comes from the White List at its current address', async () => {
	let requested;
	globalThis.fetch = async (url) => {
		requested = new URL(url);
		return Response.json({ result: { subject: { name: 'MINISTERSTWO FINANSÓW', nip: '5260250274' } } });
	};
	assert.equal(await fetchCompanyName('5260250274'), 'MINISTERSTWO FINANSÓW');
	assert.equal(
		requested.origin + requested.pathname,
		'https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/5260250274',
	);
	assert.match(requested.searchParams.get('date'), /^\d{4}-\d{2}-\d{2}$/);
});

test('an unlisted NIP, an error response and no network all leave the name empty', async () => {
	for (const reply of [
		() => Response.json({ result: { subject: null } }),
		() => Response.json({ code: 'WL-190' }, { status: 404 }),
		() => {
			throw new TypeError('Failed to fetch');
		},
	]) {
		globalThis.fetch = async () => reply();
		assert.equal(await fetchCompanyName('1234567890'), null);
	}
});

test('KSeF is the only host the extension asks permission for', () => {
	const manifest = JSON.parse(readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));
	assert.deepEqual(manifest.host_permissions, ['https://api.ksef.mf.gov.pl/*']);
});
