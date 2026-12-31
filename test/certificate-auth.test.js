// Login with a KSeF certificate against the fake server, which checks the XAdES signature itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CERTIFICATE_REFUSALS, installKsefServer } from './helpers/ksef-server.js';
import { KSeFClient, authenticateWithCertificate } from '../extension/ksef-api.js';
import { readCertificate, readPrivateKey } from '../extension/xades.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/ksef-certificates.json', import.meta.url), 'utf8'));
const NIP = '5265877635';
const DAY = 24 * 3_600_000;

const credentials = async (kind = 'ec') => ({
	certificate: readCertificate(fx[`${kind}Certificate`]),
	privateKey: await readPrivateKey(fx[`${kind}Key`], fx.password),
});

for (const kind of ['ec', 'rsa']) {
	test(`a ${kind.toUpperCase()} certificate logs in like a token: access token and 7-day refresh token`, async () => {
		const server = installKsefServer({ ksefToken: 'unused', nip: NIP });
		const auth = await authenticateWithCertificate({ nip: NIP, ...(await credentials(kind)) });

		assert.match(auth.accessToken, /^ey/);
		const days = (auth.refreshTokenExpiry - Date.now()) / DAY;
		assert.ok(days > 6.9 && days <= 7, `refresh token valid for ${days} days`);
		const sent = server.calls.find((c) => c.path === '/auth/xades-signature');
		assert.match(sent.body, /^<AuthTokenRequest xmlns="http:\/\/ksef\.mf\.gov\.pl\/auth\/token\/2\.1">/);
		assert.ok(
			!server.calls.some((c) => c.path === '/security/public-key-certificates'),
			'no MF public key is needed',
		);

		const { invoices } = await new KSeFClient().queryInvoiceMetadata(auth.accessToken, new Date(Date.now() - DAY));
		assert.deepEqual(invoices, []);
	});
}

test('a certificate without permissions in the NIP is refused with the KSeF reason', async () => {
	installKsefServer({ ksefToken: 'unused', nip: '1234567890' });
	await assert.rejects(authenticateWithCertificate({ nip: NIP, ...(await credentials()) }), {
		status: 415,
		code: 'AUTH_FAILED_415',
		reason: 'Brak przypisanych uprawnień',
	});
});

test('a revoked certificate is refused with the KSeF reason', async () => {
	const server = installKsefServer({ ksefToken: 'unused', nip: NIP });
	server.certificateRefusal = CERTIFICATE_REFUSALS.revoked;
	await assert.rejects(authenticateWithCertificate({ nip: NIP, ...(await credentials()) }), {
		status: 460,
		reason: 'Certyfikat odwołany',
	});
});

test('a key that does not belong to the certificate gives a signature KSeF rejects', async () => {
	installKsefServer({ ksefToken: 'unused', nip: NIP });
	const { certificate } = await credentials('ec');
	const { privateKey } = await credentials('rsa');
	await assert.rejects(authenticateWithCertificate({ nip: NIP, certificate, privateKey }), {
		status: 400,
		code: 9105,
		message: 'Nieprawidłowy podpis.',
	});
});
