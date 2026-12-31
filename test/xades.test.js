import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { keyMatchesCertificate, readCertificate, readPrivateKey, signAuthTokenRequest } from '../extension/xades.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/ksef-certificates.json', import.meta.url), 'utf8'));
const CHALLENGE = '20250625-CR-20F5EE4000-DA48AE4124-46';
const NIP = '5265877635';
const b64 = (s) => Uint8Array.from(Buffer.from(s, 'base64'));
const digest = async (text) =>
	Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('base64');

test('a certificate is read from PEM and from DER', () => {
	for (const input of [fx.ecCertificate, b64(fx.ecCertificateDerBase64)]) {
		const cert = readCertificate(input);
		assert.equal(cert.keyType, 'EC');
		assert.deepEqual(cert.subject, {
			givenName: 'Jan',
			surname: 'Testowy',
			serialNumber: 'TINPL-5265877635',
			commonName: 'Jan Testowy',
		});
		assert.ok(cert.notAfter > cert.notBefore);
		assert.deepEqual(cert.der, b64(fx.ecCertificateDerBase64));
	}
	assert.equal(readCertificate(fx.rsaCertificate).keyType, 'RSA');
});

test('a file that is not a certificate is refused', () => {
	for (const input of [fx.ecKey, 'certyfikat', new Uint8Array([0x30, 0x03, 0x02, 0x01])]) {
		assert.throws(() => readCertificate(input), { code: 'NOT_A_CERTIFICATE' });
	}
});

test('a password-protected key opens with its password and belongs to its certificate', async () => {
	for (const [key, certificate] of [
		[fx.ecKey, fx.ecCertificate],
		[fx.rsaKey, fx.rsaCertificate],
	]) {
		const pkcs8 = await readPrivateKey(key, fx.password);
		assert.equal(await keyMatchesCertificate(pkcs8, readCertificate(certificate)), true);
	}
	const plain = await readPrivateKey(fx.ecKeyPlain, '');
	assert.equal(await keyMatchesCertificate(plain, readCertificate(fx.ecCertificate)), true);
});

test('a key of another certificate does not match', async () => {
	const rsa = await readPrivateKey(fx.rsaKey, fx.password);
	const ec = await readPrivateKey(fx.ecKey, fx.password);
	assert.equal(await keyMatchesCertificate(rsa, readCertificate(fx.ecCertificate)), false);
	assert.equal(await keyMatchesCertificate(ec, readCertificate(fx.rsaCertificate)), false);
});

test('a wrong password, an old cipher and a file that is not a key are told apart', async () => {
	await assert.rejects(readPrivateKey(fx.ecKey, 'wrong'), { code: 'WRONG_KEY_PASSWORD' });
	await assert.rejects(readPrivateKey(fx.ecKeyTripleDes, fx.password), { code: 'UNSUPPORTED_KEY' });
	await assert.rejects(readPrivateKey(fx.ecCertificate, fx.password), { code: 'NOT_A_KEY' });
	await assert.rejects(readPrivateKey('klucz', fx.password), { code: 'NOT_A_KEY' });
});

for (const kind of ['ec', 'rsa']) {
	test(`the ${kind.toUpperCase()} signature covers the request and the signing certificate`, async () => {
		const certificate = readCertificate(fx[`${kind}Certificate`]);
		const privateKey = await readPrivateKey(fx[`${kind}Key`], fx.password);
		const xml = await signAuthTokenRequest({
			challenge: CHALLENGE,
			nip: NIP,
			certificate,
			privateKey,
			now: new Date('2026-12-18T10:00:00.123Z'),
		});

		const request = xml.replace(/<ds:Signature [\s\S]*<\/ds:Signature>/, '');
		assert.equal(
			request,
			`<AuthTokenRequest xmlns="http://ksef.mf.gov.pl/auth/token/2.1"><Challenge>${CHALLENGE}</Challenge><ContextIdentifier><Nip>${NIP}</Nip></ContextIdentifier><SubjectIdentifierType>certificateSubject</SubjectIdentifierType></AuthTokenRequest>`,
		);
		const signedInfo = xml.match(/<ds:SignedInfo [\s\S]*<\/ds:SignedInfo>/)[0];
		const properties = xml.match(/<xades:SignedProperties [\s\S]*<\/xades:SignedProperties>/)[0];
		const digests = [...signedInfo.matchAll(/<ds:DigestValue>([^<]+)</g)].map((m) => m[1]);
		assert.deepEqual(digests, [await digest(request), await digest(properties)]);
		assert.match(properties, /<xades:SigningTime>2026-12-18T10:00:00Z</);
		const certDigest = Buffer.from(await crypto.subtle.digest('SHA-256', certificate.der)).toString('base64');
		assert.ok(properties.includes(`>${certDigest}</ds:DigestValue>`));
		assert.ok(xml.includes(`<ds:X509Certificate>${Buffer.from(certificate.der).toString('base64')}<`));

		const signature = b64(xml.match(/<ds:SignatureValue>([^<]+)</)[1]);
		const spkiAlgorithm =
			kind === 'ec' ? { name: 'ECDSA', namedCurve: 'P-256' } : { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
		const verifyAlgorithm = kind === 'ec' ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5';
		const publicKey = await crypto.subtle.importKey(
			'jwk',
			await exportPublic(privateKey, spkiAlgorithm),
			spkiAlgorithm,
			false,
			['verify'],
		);
		if (kind === 'ec') assert.equal(signature.length, 64, 'ECDSA as R||S');
		assert.equal(
			await crypto.subtle.verify(verifyAlgorithm, publicKey, signature, new TextEncoder().encode(signedInfo)),
			true,
		);
	});
}

test('values that do not fit the schema are not put into the XML', async () => {
	const certificate = readCertificate(fx.ecCertificate);
	const privateKey = await readPrivateKey(fx.ecKey, fx.password);
	await assert.rejects(
		signAuthTokenRequest({ challenge: `${CHALLENGE}<x/>`, nip: NIP, certificate, privateKey }),
		TypeError,
	);
	await assert.rejects(
		signAuthTokenRequest({ challenge: CHALLENGE, nip: '526-587-76-35', certificate, privateKey }),
		TypeError,
	);
});

/** The public half of a private key, as a JWK the verify key can be made from. */
async function exportPublic(pkcs8, algorithm) {
	const {
		d: _d,
		p: _p,
		q: _q,
		dp: _dp,
		dq: _dq,
		qi: _qi,
		...jwk
	} = await crypto.subtle.exportKey('jwk', await crypto.subtle.importKey('pkcs8', pkcs8, algorithm, true, ['sign']));
	return { ...jwk, key_ops: ['verify'] };
}
