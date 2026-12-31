/**
 * xades.js – KSeF Monitor
 *
 * Login with a KSeF certificate: reads the certificate (.crt) and the private key (.key) the
 * KSeF portal issues, and signs the AuthTokenRequest document for POST /auth/xades-signature.
 *
 * The signature is XAdES-BASELINE-B, enveloped, as ksef-docs auth/podpis-xades.md allows:
 * exclusive C14N, SHA-256, RSASSA-PKCS1-v1_5 or ECDSA P-256 (R||S), SigningCertificateV2.
 * There is no XML library and no DOM (a service worker has none): every signed fragment is
 * written already in its exclusive C14N form, so the string that is hashed is the canonical form.
 * That holds only for the fixed markup below; the values put in it are checked before use.
 */

import { bufToB64, b64ToBuf } from './crypto-utils.js';

const DS = 'http://www.w3.org/2000/09/xmldsig#';
const XADES = 'http://uri.etsi.org/01903/v1.3.2#';
const EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const SHA256 = 'http://www.w3.org/2001/04/xmlenc#sha256';
const AUTH_NS = 'http://ksef.mf.gov.pl/auth/token/2.1';

// Pattern of Challenge in schemat_auth_v2-1.xsd
const CHALLENGE_RE = /^\d{8}-CR-[A-F0-9]{10}-[A-F0-9]{10}-[A-F0-9]{2}$/;

const OID = {
	rsa: '2a864886f70d010101',
	ec: '2a8648ce3d0201',
	p256: '2a8648ce3d030107',
	pbes2: '2a864886f70d01050d',
	pbkdf2: '2a864886f70d01050c',
};
const PRF = {
	'2a864886f70d0207': 'SHA-1',
	'2a864886f70d0209': 'SHA-256',
	'2a864886f70d020a': 'SHA-384',
	'2a864886f70d020b': 'SHA-512',
};
const AES_CBC = { '60864801650304012a': 256, '608648016503040116': 192, '608648016503040102': 128 };
const NAME = {
	550403: 'commonName',
	550405: 'serialNumber',
	'55042a': 'givenName',
	550404: 'surname',
	'55040a': 'organizationName',
	550461: 'organizationIdentifier',
};

/** Error with a code the UI turns into a message. */
export class CertificateError extends Error {
	/** @param {'NOT_A_CERTIFICATE' | 'NOT_A_KEY' | 'UNSUPPORTED_KEY' | 'WRONG_KEY_PASSWORD' | 'KEY_DOES_NOT_MATCH'} code */
	constructor(code, detail = '') {
		super(detail ? `${code}: ${detail}` : code);
		this.name = 'CertificateError';
		this.code = code;
	}
}

// ── DER ───────────────────────────────────────────────────────────────────────

/** Bytes on an ordinary ArrayBuffer, as WebCrypto takes them @typedef {Uint8Array<ArrayBuffer>} Bytes */
/** @typedef {{ tag: number, value: Bytes, raw: Bytes }} Der */

/** @param {Bytes} bytes @param {number} [at] @returns {Der} */
function der(bytes, at = 0) {
	if (at + 2 > bytes.length) throw new RangeError('DER: truncated');
	const tag = bytes[at];
	let pos = at + 1;
	let len = bytes[pos++];
	if (len & 0x80) {
		const n = len & 0x7f;
		if (n === 0 || n > 4) throw new RangeError('DER: bad length');
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + bytes[pos++];
	}
	if (pos + len > bytes.length) throw new RangeError('DER: truncated');
	return { tag, value: bytes.subarray(pos, pos + len), raw: bytes.subarray(at, pos + len) };
}

/** @param {Der} node @returns {Der[]} */
function children(node) {
	const out = [];
	for (let at = 0; at < node.value.length; at += out.at(-1).raw.length) out.push(der(node.value, at));
	return out;
}

const hex = (/** @type {Bytes} */ bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** PEM (any label) or raw DER, as text or bytes, to DER bytes and the PEM label. */
function toDer(/** @type {string | ArrayBuffer | Uint8Array} */ input) {
	const bytes = typeof input === 'string' ? null : new Uint8Array(input);
	const text = typeof input === 'string' ? input : bytes[0] === 0x30 ? null : new TextDecoder().decode(bytes);
	if (text === null) return { label: null, bytes };
	const pem = /-----BEGIN ([A-Z0-9 ]+)-----([\s\S]*?)-----END \1-----/.exec(text);
	if (pem) return { label: pem[1], bytes: new Uint8Array(b64ToBuf(pem[2])) };
	return { label: null, bytes: new Uint8Array(b64ToBuf(text.trim())) };
}

function derTime(/** @type {Der} */ node) {
	const s = new TextDecoder().decode(node.value);
	const full = node.tag === 0x17 ? (Number(s.slice(0, 2)) < 50 ? '20' : '19') + s : s;
	return new Date(
		`${full.slice(0, 4)}-${full.slice(4, 6)}-${full.slice(6, 8)}T${full.slice(8, 10)}:${full.slice(10, 12)}:${full.slice(12, 14)}Z`,
	);
}

// ── Certificate ───────────────────────────────────────────────────────────────

/** The TBSCertificate fields we use; the version field [0] is optional. */
function certificateParts(/** @type {Bytes} */ bytes) {
	const fields = children(children(der(bytes))[0]);
	const [, , , , validity, subject, spki] = fields[0].tag === 0xa0 ? fields : [null, ...fields];
	return { validity, subject, spki };
}

/**
 * @typedef {object} KsefCertificate
 * @property {Bytes} der
 * @property {Record<string, string>} subject  commonName, serialNumber (e.g. TINPL-1234567890), …
 * @property {Date} notBefore
 * @property {Date} notAfter
 * @property {'RSA' | 'EC'} keyType
 */

/**
 * @param {string | ArrayBuffer | Uint8Array} input  the .crt file, PEM or DER
 * @returns {KsefCertificate}
 */
export function readCertificate(input) {
	try {
		const { bytes } = toDer(input);
		const { validity, subject: subjectSeq, spki } = certificateParts(bytes);
		const [notBefore, notAfter] = children(validity).map(derTime);
		const subject = {};
		for (const rdn of children(subjectSeq)) {
			for (const atv of children(rdn)) {
				const [oid, value] = children(atv);
				const name = NAME[hex(oid.value)];
				if (name) subject[name] = new TextDecoder().decode(value.value);
			}
		}
		const algorithm = hex(children(children(spki)[0])[0].value);
		const keyType = algorithm === OID.rsa ? 'RSA' : algorithm === OID.ec ? 'EC' : null;
		if (!keyType || Number.isNaN(notAfter.getTime())) throw new Error('not a certificate of a supported key');
		return { der: new Uint8Array(der(bytes).raw), subject, notBefore, notAfter, keyType };
	} catch (err) {
		throw new CertificateError('NOT_A_CERTIFICATE', err.message);
	}
}

// ── Private key ───────────────────────────────────────────────────────────────

/**
 * Reads the .key file: PKCS#8, encrypted with a password (PBES2: PBKDF2 and AES-CBC) or not.
 * @param {string | ArrayBuffer | Uint8Array} input
 * @param {string} password  ignored for a key without a password
 * @returns {Promise<Bytes>} PKCS#8 DER of the private key
 */
export async function readPrivateKey(input, password) {
	let top;
	try {
		top = der(toDer(input).bytes);
	} catch (err) {
		throw new CertificateError('NOT_A_KEY', err.message);
	}
	const [first, second] = children(top);
	// PrivateKeyInfo starts with the version INTEGER, EncryptedPrivateKeyInfo with an AlgorithmIdentifier
	if (first?.tag === 0x02) return new Uint8Array(top.raw);
	if (first?.tag !== 0x30 || second?.tag !== 0x04) throw new CertificateError('NOT_A_KEY');

	const [scheme, params] = children(first);
	if (hex(scheme.value) !== OID.pbes2)
		throw new CertificateError('UNSUPPORTED_KEY', 'encryption ' + hex(scheme.value));
	const [kdf, cipher] = children(params);
	const [kdfOid, kdfParams] = children(kdf);
	if (hex(kdfOid.value) !== OID.pbkdf2)
		throw new CertificateError('UNSUPPORTED_KEY', 'key derivation ' + hex(kdfOid.value));
	const [salt, iterations, ...rest] = children(kdfParams);
	const prf = rest.find((node) => node.tag === 0x30);
	const hash = prf ? PRF[hex(children(prf)[0].value)] : 'SHA-1';
	const [cipherOid, iv] = children(cipher);
	const length = AES_CBC[hex(cipherOid.value)];
	if (!hash || !length) throw new CertificateError('UNSUPPORTED_KEY', 'cipher ' + hex(cipherOid.value));

	const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
		'deriveKey',
	]);
	const aes = await crypto.subtle.deriveKey(
		{ name: 'PBKDF2', salt: salt.value, iterations: parseInt(hex(iterations.value), 16), hash },
		base,
		{ name: 'AES-CBC', length },
		false,
		['decrypt'],
	);
	try {
		return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-CBC', iv: iv.value }, aes, second.value));
	} catch {
		throw new CertificateError('WRONG_KEY_PASSWORD');
	}
}

/** @param {Bytes} pkcs8 @param {boolean} extractable */
async function importSigningKey(pkcs8, extractable) {
	let algorithm;
	try {
		const [, keyAlgorithm] = children(der(pkcs8));
		const [oid, curve] = children(keyAlgorithm);
		if (hex(oid.value) === OID.rsa) algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
		else if (hex(oid.value) === OID.ec && curve && hex(curve.value) === OID.p256)
			algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
	} catch {}
	if (!algorithm) throw new CertificateError('UNSUPPORTED_KEY', 'only RSA and EC P-256 keys');
	return crypto.subtle.importKey('pkcs8', pkcs8, algorithm, extractable, ['sign']);
}

/**
 * Whether the private key belongs to the certificate (same public key).
 * @param {Bytes} pkcs8
 * @param {KsefCertificate} certificate
 */
export async function keyMatchesCertificate(pkcs8, certificate) {
	const privateJwk = await crypto.subtle.exportKey('jwk', await importSigningKey(pkcs8, true));
	const { spki } = certificateParts(certificate.der);
	const publicAlgorithm =
		certificate.keyType === 'RSA'
			? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
			: { name: 'ECDSA', namedCurve: 'P-256' };
	const publicKey = await crypto.subtle.importKey('spki', spki.raw, publicAlgorithm, true, ['verify']);
	const publicJwk = await crypto.subtle.exportKey('jwk', publicKey);
	return certificate.keyType === 'RSA'
		? privateJwk.n === publicJwk.n && privateJwk.e === publicJwk.e
		: privateJwk.x === publicJwk.x && privateJwk.y === publicJwk.y;
}

// ── Signature ─────────────────────────────────────────────────────────────────

const sha256 = async (/** @type {string | Bytes} */ data) =>
	bufToB64(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data));

/**
 * The signed AuthTokenRequest for POST /auth/xades-signature (Content-Type: application/xml).
 * The subject is identified by the certificate (certificateSubject), the context by the NIP.
 * @param {{ challenge: string, nip: string, certificate: KsefCertificate, privateKey: Bytes, now?: Date }} input
 * @returns {Promise<string>}
 */
export async function signAuthTokenRequest({ challenge, nip, certificate, privateKey, now = new Date() }) {
	if (!CHALLENGE_RE.test(challenge)) throw new TypeError('Unexpected challenge format');
	if (!/^\d{10}$/.test(nip)) throw new TypeError('NIP must be 10 digits');
	const key = await importSigningKey(privateKey, false);
	const ecdsa = key.algorithm.name === 'ECDSA';

	const request = (/** @type {string} */ signature) =>
		`<AuthTokenRequest xmlns="${AUTH_NS}"><Challenge>${challenge}</Challenge><ContextIdentifier><Nip>${nip}</Nip></ContextIdentifier><SubjectIdentifierType>certificateSubject</SubjectIdentifierType>${signature}</AuthTokenRequest>`;

	const signingTime = now.toISOString().replace(/\.\d+Z$/, 'Z');
	const signedProperties =
		`<xades:SignedProperties xmlns:xades="${XADES}" Id="SignedProperties"><xades:SignedSignatureProperties>` +
		`<xades:SigningTime>${signingTime}</xades:SigningTime><xades:SigningCertificateV2><xades:Cert><xades:CertDigest>` +
		`<ds:DigestMethod xmlns:ds="${DS}" Algorithm="${SHA256}"></ds:DigestMethod><ds:DigestValue xmlns:ds="${DS}">${await sha256(certificate.der)}</ds:DigestValue>` +
		`</xades:CertDigest></xades:Cert></xades:SigningCertificateV2></xades:SignedSignatureProperties></xades:SignedProperties>`;

	const reference = (
		/** @type {string} */ attributes,
		/** @type {string[]} */ transforms,
		/** @type {string} */ digest,
	) =>
		`<ds:Reference ${attributes}><ds:Transforms>${transforms.map((t) => `<ds:Transform Algorithm="${t}"></ds:Transform>`).join('')}</ds:Transforms>` +
		`<ds:DigestMethod Algorithm="${SHA256}"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference>`;

	const signedInfo =
		`<ds:SignedInfo xmlns:ds="${DS}"><ds:CanonicalizationMethod Algorithm="${EXC_C14N}"></ds:CanonicalizationMethod>` +
		`<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#${ecdsa ? 'ecdsa' : 'rsa'}-sha256"></ds:SignatureMethod>` +
		// The enveloped-signature transform removes the signature, so the digest is over the request without it
		reference('URI=""', [DS + 'enveloped-signature', EXC_C14N], await sha256(request(''))) +
		reference(
			'Type="http://uri.etsi.org/01903#SignedProperties" URI="#SignedProperties"',
			[EXC_C14N],
			await sha256(signedProperties),
		) +
		'</ds:SignedInfo>';

	// WebCrypto gives ECDSA as R||S, the form XML Signature 1.1 requires
	const value = await crypto.subtle.sign(
		ecdsa ? { name: 'ECDSA', hash: 'SHA-256' } : 'RSASSA-PKCS1-v1_5',
		key,
		new TextEncoder().encode(signedInfo),
	);

	return request(
		`<ds:Signature xmlns:ds="${DS}" Id="Signature">${signedInfo}<ds:SignatureValue>${bufToB64(value)}</ds:SignatureValue>` +
			`<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${bufToB64(certificate.der)}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>` +
			`<ds:Object><xades:QualifyingProperties xmlns:xades="${XADES}" Target="#Signature">${signedProperties}</xades:QualifyingProperties></ds:Object></ds:Signature>`,
	);
}
