import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decryptToken, encryptForKSeF, encryptToken } from '../extension/crypto-utils.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/test-certificate.json', import.meta.url), 'utf8'));
const fromB64 = (b64) => Uint8Array.from(Buffer.from(b64, 'base64'));

test('a token encrypted with a PIN decrypts with the same PIN', async () => {
	const stored = await encryptToken('20260101-EC-ABC|nip-1234567890|deadbeef', '0420');
	assert.deepEqual(Object.keys(stored).sort(), ['ciphertext', 'iv', 'salt']);
	assert.equal(await decryptToken(stored, '0420'), '20260101-EC-ABC|nip-1234567890|deadbeef');
});

test('a wrong PIN fails with INVALID_PIN', async () => {
	const stored = await encryptToken('secret', '1111');
	await assert.rejects(decryptToken(stored, '2222'), { message: 'INVALID_PIN' });
});

test('every encryption uses a fresh salt and IV', async () => {
	const a = await encryptToken('secret', '1111');
	const b = await encryptToken('secret', '1111');
	assert.notEqual(a.salt, b.salt);
	assert.notEqual(a.iv, b.iv);
});

test('the KSeF token is RSA-OAEP encrypted as "token|timestampMs" with the key from an X.509 certificate', async () => {
	const encrypted = await encryptForKSeF('my-ksef-token', fixture.certificateDerBase64, '1765700000000');
	const key = await crypto.subtle.importKey(
		'pkcs8',
		fromB64(fixture.privateKeyPkcs8Base64),
		{ name: 'RSA-OAEP', hash: 'SHA-256' },
		false,
		['decrypt'],
	);
	const plain = new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, key, fromB64(encrypted)));
	assert.equal(plain, 'my-ksef-token|1765700000000');
});
