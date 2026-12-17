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
 * What the user can do about a refused login (status 450). `reason` is the sentence from KSeF:
 * the documented ones are listed in OpenAPI under AuthenticationOperationStatusResponse, and
 * "nie został znaleziony" is what the API answers to a token it does not know.
 * @param {string} reason
 * @returns {{ advice: string, retry: boolean }} retry: the token itself may be fine
 */
export function tokenRejectionAdvice(reason) {
	if (/poza okresem ważności/i.test(reason))
		return { advice: 'Termin tokenu minął albo jeszcze się nie zaczął. Użyj ważnego tokenu z portalu KSeF.', retry: false };
	if (/unieważniony|nieaktywny/i.test(reason)) return { advice: 'Wygeneruj nowy token w portalu KSeF.', retry: false };
	if (/nie został znaleziony|nieprawidłowy token|kodowanie/i.test(reason))
		return { advice: 'Skopiuj token jeszcze raz, w całości. Jeśli to nie pomoże, wygeneruj nowy w portalu KSeF.', retry: false };
	if (/w kontekście/i.test(reason)) return { advice: 'Wygeneruj token po zalogowaniu do portalu KSeF w kontekście tej firmy.', retry: false };
	if (/czas token|wyzwanie|szyfrowanie/i.test(reason)) return { advice: 'Token może być poprawny. Spróbuj ponownie.', retry: true };
	return { advice: 'Sprawdź token w portalu KSeF albo wygeneruj nowy.', retry: false };
}
