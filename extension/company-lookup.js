/**
 * company-lookup.js – company name from the White List of VAT taxpayers (Biała Lista MF)
 *
 * The only request outside KSeF, sent once from onboarding and carrying only the NIP. The
 * API answers with `Access-Control-Allow-Origin: *`, so it needs no host permission.
 * The ministry switched the old address, wl-api.mf.gov.pl, off on 1.12.2026.
 */

const WHITE_LIST_URL = 'https://wykazpodatnikowvat.mf.gov.pl/api/search/nip/';
const TIMEOUT_MS = 10_000;

/**
 * @param {string} nip
 * @returns {Promise<string | null>} null when the NIP is not listed or the service is unavailable;
 *   the name is optional and can be typed by hand
 */
export async function fetchCompanyName(nip) {
	try {
		const date = new Date().toISOString().slice(0, 10);
		const res = await fetch(`${WHITE_LIST_URL}${nip}?date=${date}`, {
			headers: { Accept: 'application/json' },
			signal: AbortSignal.timeout(TIMEOUT_MS),
		});
		if (!res.ok) return null;
		return (await res.json())?.result?.subject?.name ?? null;
	} catch {
		return null;
	}
}
