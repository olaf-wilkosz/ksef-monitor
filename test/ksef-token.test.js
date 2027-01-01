import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseKsefToken, tokenRejectionAdvice, tokenValidUntil } from '../extension/ksef-token.js';

const REFERENCE = '20270105-EC-0123456789-ABCDEF0123-4F';
const SECRET = 'ab'.repeat(32);
// Copied from the official OpenAPI (GenerateTokenResponseRev2.token), narrowed to tokens of a NIP
const OFFICIAL =
	/^((?:20[2-9][0-9]|2[1-9][0-9]{2}|[3-9][0-9]{3})(?:0[1-9]|1[0-2])(?:0[1-9]|[1-2][0-9]|3[0-1])-EC-[0-9A-F]{10}-[0-9A-F]{10}-[0-9A-F]{2})\|(nip-[0-9]{10})(?:\|exp-([0-9]{8}))?((?:\|[a-z][a-z0-9]*-[!-{}~]+)*)\|[0-9a-f]{64}$/;

for (const [name, segments, validTo] of [
	['a token issued before 2027', '', null],
	['a token with an expiry date', '|exp-20280104', '04.01.2028'],
	['a token with segments we do not know', '|exp-20280104|scope-read/only|v2-x', '04.01.2028'],
	['an unknown segment and no expiry date', '|v2-x', null],
]) {
	test(`${name} is read`, () => {
		const token = `${REFERENCE}|nip-5265877635${segments}|${SECRET}`;
		assert.match(token, OFFICIAL);
		assert.deepEqual(parseKsefToken(token), { nip: '5265877635', createdAt: '05.01.2027', validTo });
	});
}

test('a token works until the end of its exp day, in local time', () => {
	const end = new Date(tokenValidUntil(`${REFERENCE}|nip-5265877635|exp-20280104|${SECRET}`));
	assert.deepEqual(
		[end.getFullYear(), end.getMonth(), end.getDate(), end.getHours(), end.getMinutes()],
		[2028, 0, 4, 23, 59],
	);
	assert.equal(tokenValidUntil(`${REFERENCE}|nip-5265877635|${SECRET}`), null);
});

test('an incomplete token and a token of an internal identifier are refused', () => {
	for (const token of [
		'',
		REFERENCE,
		`${REFERENCE}|nip-5265877635`,
		`${REFERENCE}|nip-5265877635|`,
		`${REFERENCE}|nip-5265877635|exp-20280104`,
		`${REFERENCE}|nip-5265877635|exp-20280104|`,
		`0105-EC-0123456789-ABCDEF0123-4F|nip-5265877635|${SECRET}`,
		`${REFERENCE}|internalid-5265877635-12345|${SECRET}`,
	]) {
		assert.equal(parseKsefToken(token), null, token);
	}
});

// The reasons listed for status 450 in the official OpenAPI (API 2.11.0), and the last one as the test environment sent it
for (const [reason, expected, retry] of [
	['Token poza okresem ważności', /Termin tokenu/, false],
	['Token unieważniony', /Wygeneruj nowy token/, false],
	// Awaiting approval and approval expired give the same reason (TEST, 2.01.2027)
	['Token nieaktywny', /czeka na zatwierdzenie.*wygeneruj nowy/s, false],
	['Nieprawidłowy token', /w całości/, false],
	['Nieprawidłowe kodowanie tokena', /w całości/, false],
	['Token nie może być użyty w kontekście 5265877635', /tej firmy/, false],
	['Nieprawidłowy czas tokena', /Spróbuj ponownie/, true],
	['Nieprawidłowe wyzwanie autoryzacyjne', /Spróbuj ponownie/, true],
	['Nieprawidłowe szyfrowanie tokena', /Spróbuj ponownie/, true],
	[`Token o numerze referencyjnym ${REFERENCE} nie został znaleziony.`, /w całości/, false],
	['Powód, którego jeszcze nie ma w dokumentacji', /Sprawdź token/, false],
]) {
	test(`advice for "${reason}"`, () => {
		const result = tokenRejectionAdvice(reason);
		assert.match(result.advice, expected);
		assert.equal(result.retry, retry);
	});
}
