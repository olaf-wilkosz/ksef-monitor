/**
 * ksef-token.js – KSeF Monitor
 *
 * Reads the text of a KSeF token: {reference}|nip-{NIP}|{secret}. Tokens issued under the rules
 * from 1 January 2027 may carry more segments before the secret, such as exp-YYYYMMDD
 * (OpenAPI: GenerateTokenResponseRev2.token). Segments we do not know are accepted and ignored.
 */

const TOKEN_RE =
	/^(\d{4})(\d{2})(\d{2})-[A-Z0-9]{2}-[A-F0-9]{10}-[A-F0-9]{10}-[A-Z0-9]{2}\|nip-(\d{10})((?:\|[a-z][a-z0-9]*-[!-{}~]+)*)\|[a-f0-9]+$/;

/**
 * Dates are ready to show (DD.MM.YYYY). `validTo` is null when the token does not say it,
 * which does not mean that the token never expires.
 * @param {string} token
 * @returns {{ nip: string, createdAt: string, validTo: string | null } | null} null for anything that is not a whole token of a NIP
 */
export function parseKsefToken(token) {
	const match = TOKEN_RE.exec(token);
	if (!match) return null;
	const [, year, month, day, nip, extra] = match;
	const exp = /\|exp-(\d{4})(\d{2})(\d{2})(?:\||$)/.exec(extra);
	return { nip, createdAt: `${day}.${month}.${year}`, validTo: exp ? `${exp[3]}.${exp[2]}.${exp[1]}` : null };
}

/**
 * When the token stops working, from its exp segment. OpenAPI (POST /tokens/rev2) says a token is
 * valid "do końca" its last day, without a time zone; the users are in Poland, so the end of that
 * day in local time.
 * @param {string} token
 * @returns {number | null} ms, or null when the token does not carry its end
 */
export function tokenValidUntil(token) {
	const validTo = parseKsefToken(token)?.validTo;
	if (!validTo) return null;
	const [day, month, year] = validTo.split('.').map(Number);
	return new Date(year, month - 1, day, 23, 59, 59, 999).getTime();
}

/**
 * What the user can do about a refused login (status 450). `reason` is the sentence from KSeF:
 * the documented ones are listed in OpenAPI under AuthenticationOperationStatusResponse, and
 * "nie został znaleziony" is what the API answers to a token it does not know.
 * @param {string} reason
 * @returns {{ advice: string, retry: boolean }} retry: the token itself may be fine
 */
export function tokenRejectionAdvice(reason) {
	if (/poza okresem ważności/i.test(reason))
		return {
			advice: 'Termin tokenu minął albo jeszcze się nie zaczął. Użyj ważnego tokenu z portalu KSeF.',
			retry: false,
		};
	if (/unieważniony/i.test(reason)) return { advice: 'Wygeneruj nowy token w portalu KSeF.', retry: false };
	// A rev2 token generated in a portal session opened with a KSeF token awaits approval for 24 h;
	// KSeF says "Token nieaktywny" both then and once that time ran out (checked on TEST 2.01.2027)
	if (/nieaktywny/i.test(reason))
		return {
			advice: 'Token czeka na zatwierdzenie w portalu KSeF (masz na to 24 godziny od wygenerowania). Jeśli ten czas minął, wygeneruj nowy po zalogowaniu do portalu przez login.gov.pl albo certyfikatem: taki token działa od razu.',
			retry: false,
		};
	if (/nie został znaleziony|nieprawidłowy token|kodowanie/i.test(reason))
		return {
			advice: 'Skopiuj token jeszcze raz, w całości. Jeśli to nie pomoże, wygeneruj nowy w portalu KSeF.',
			retry: false,
		};
	if (/w kontekście/i.test(reason))
		return { advice: 'Wygeneruj token po zalogowaniu do portalu KSeF w kontekście tej firmy.', retry: false };
	if (/czas token|wyzwanie|szyfrowanie/i.test(reason))
		return { advice: 'Token może być poprawny. Spróbuj ponownie.', retry: true };
	return { advice: 'Sprawdź token w portalu KSeF albo wygeneruj nowy.', retry: false };
}

/**
 * What to do after KSeF refused a certificate login: statuses from the OpenAPI status table,
 * or HTTP 400 for a document it could not accept.
 * @param {number} status
 * @returns {{ advice: string, retry: boolean }}
 */
export function certificateRejectionAdvice(status) {
	if (status === 415)
		return {
			advice: 'Właściciel certyfikatu nie ma uprawnień w tej firmie. Sprawdź NIP albo uprawnienia w portalu KSeF.',
			retry: false,
		};
	if (status === 460)
		return {
			advice: 'Certyfikat jest nieważny, odwołany albo nie służy do logowania. Wygeneruj nowy w portalu KSeF z przeznaczeniem „Uwierzytelnienie w systemie KSeF".',
			retry: false,
		};
	if (status === 400)
		return {
			advice: 'Sprawdź, czy certyfikat ma przeznaczenie „Uwierzytelnienie w systemie KSeF", a nie „Podpis linku".',
			retry: false,
		};
	return { advice: 'Sprawdź certyfikat w portalu KSeF albo spróbuj ponownie.', retry: true };
}
