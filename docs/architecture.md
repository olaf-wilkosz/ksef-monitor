# Architektura

Stan na wersję 1.2.1.

## Pliki

| Plik                                         | Rola                                                                                                                                                                                                |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `extension/manifest.json`                    | MV3: uprawnienia `alarms`, `idle`, `notifications`, `storage`; host `api.ksef.mf.gov.pl`; sekcja `gecko` (id, minimum 142, `data_collection_permissions`)                                           |
| `extension/background.js`                    | Service worker: alarmy per NIP, odpytywanie, łańcuch logowania, plakietka, powiadomienia, obsługa wiadomości z popupu i kreatora                                                                    |
| `extension/ksef-api.js`                      | Klient KSeF API 2.0: logowanie tokenem, odświeżanie sesji, zapytanie o metadane faktur                                                                                                              |
| `extension/storage.js`                       | Schemat danych, migracja do multi-NIP, normalizacja faktur, podział na „Nowe” i „Wcześniejsze”                                                                                                      |
| `extension/crypto-utils.js`                  | AES-256-GCM, PBKDF2 (200 000 iteracji), RSA-OAEP (moduł ES)                                                                                                                                         |
| `extension/ksef-token.js`                    | Odczyt tokenu KSeF (NIP, data wydania, data ważności) i podpowiedź do powodu, z jakim KSeF go odrzucił                                                                                              |
| `extension/xades.js`                         | Logowanie certyfikatem KSeF (2.0.0, jeszcze niepodpięte): odczyt certyfikatu i klucza z hasłem, podpis XAdES dokumentu AuthTokenRequest bez bibliotek i bez DOM                                     |
| `extension/company-lookup.js`                | Nazwa firmy z Białej Listy (`wykazpodatnikowvat.mf.gov.pl`), tylko w kreatorze; bez uprawnienia do hosta, bo API pozwala na CORS                                                                    |
| `extension/notifications.js`                 | Powiadomienia systemowe działające w Chrome i Firefoksie; nigdy nie rzucają wyjątku                                                                                                                 |
| `extension/popup.html`, `popup.js`           | Widoki popupu (zwykły skrypt, nie moduł, więc kryptografia idzie przez wiadomości do tła)                                                                                                           |
| `extension/onboarding.html`, `onboarding.js` | Kreator w osobnym oknie; tryb `?mode=add` dodaje kolejny NIP, a `?mode=renew&nip=…` podmienia odrzucony token lub certyfikat jednej firmy (także na drugą metodę)                                   |
| `scripts/build.mjs`                          | Buduje `dist/chrome` (manifest bez sekcji `gecko`) i `dist/firefox` (`background.js` połączony przez esbuild w jeden skrypt, bo Firefox nie uruchamia service workera z modułami ES) oraz oba ZIP-y |

## KSeF API 2.0

Adres bazowy: `https://api.ksef.mf.gov.pl/v2`. Obsługiwana jest tylko produkcja.

### Logowanie tokenem KSeF

1. `GET /security/public-key-certificates`: certyfikat z `usage` KsefTokenEncryption.
2. `POST /auth/challenge`: `challenge` i `timestampMs`.
3. RSA-OAEP (SHA-256) z tekstu `token|timestampMs`, gdzie timestamp to liczba milisekund.
4. `POST /auth/ksef-token` z `contextIdentifier` (`nip`), zaszyfrowanym tokenem i `challenge`. Zwraca `referenceNumber` i `authenticationToken`.
5. `GET /auth/rev2/{referenceNumber}` z nagłówkiem Bearer `authenticationToken`, ponawiane do skutku (status 200, błąd od 400). Poprzednia rewizja `GET /auth/{referenceNumber}` działa do 15.06.2027, potem zwraca 410.
6. `POST /auth/token/redeem`: `accessToken` i `refreshToken`, oba jako `{token, validUntil}`.

Odświeżenie sesji: `POST /auth/token/refresh` z refreshTokenem w nagłówku `Authorization: Bearer`. Odpowiedź zawiera tylko nowy `accessToken`. **refreshToken nie jest odnawiany** i wygasa najpóźniej 7 dni po pełnym logowaniu. accessToken żyje około 15 minut.

Token czyta `ksef-token.js`: NIP, data wydania i, jeśli token ją zawiera, data ważności (`exp-RRRRMMDD`). Wygasły token KSeF odrzuca kodem 450, tak samo jak unieważniony. Według OpenAPI (`POST /tokens/rev2`) token jest ważny do końca dnia z członu `exp`; strefy nie podano, więc liczymy koniec dnia w czasie lokalnym. Tę datę (`tokenValidTo`) zapisuje kreator, a przy tokenach zapisanych przed 2.0.0 tło odczytuje ją raz z tokenu po najbliższym PIN-ie. Przypomnienia o końcu tokenu i certyfikatu przychodzą 30, 7 i 1 dzień przed końcem (`pollState.loginReminder`).

Logowanie certyfikatem KSeF to zakres wersji 2.0.0, jako druga metoda obok tokenu. `authenticateWithCertificate` w `ksef-api.js` zastępuje kroki 1, 3 i 4: podpisany dokument z wyzwaniem (`xades.js`) idzie do `POST /auth/xades-signature`, a dalej wszystko jest jak przy tokenie. Kreator i przechowywanie klucza jeszcze z niego nie korzystają.

### Faktury

`POST /invoices/query/metadata` z `subjectType: Subject2` (firma jako nabywca). Limity: zakres dat najwyżej 100 dni w UTC (od API 2.7.1, na produkcji od 23.09.2026; wcześniej 3 miesiące, stąd zgłoszenie #1); 8 zapytań/s, 16/min i 20/h na podmiot i IP.

Pobieranie przyrostowe według dokumentów MF (opis endpointu w OpenAPI i `pobieranie-faktur/hwm.md`, scenariusz „do Teraz”):

- Filtr `dateType: PermanentStorage` (data trwałego zapisu w KSeF), `sortOrder=Asc`, bez `dateRange.to`.
- Stronicowanie parametrami URL `pageOffset` i `pageSize=250`, dopóki `hasMore`. Przy `isTruncated` (limit 10 000 wyników) zapytanie zaczyna się od nowa od daty ostatniego rekordu.
- Kolejne zapytanie zaczyna się od `permanentStorageHwmDate` z poprzedniego (`syncCursor`). Faktury powyżej HWM mogą przyjść ponownie i są odrzucane po numerze KSeF.
- Zakres sięga 100 dni wstecz, czyli tyle, na ile pozwala API (minus godzina zapasu na spóźniony zegar). Pierwsze sprawdzenie po aktualizacji do 1.2.0 nie ma kursora, więc przegląda całe 100 dni i pokazuje faktury pominięte przez dawne zapytanie po dacie wystawienia.

### Normalizacja faktury

Pola według `InvoiceMetadata` w OpenAPI, takie same dla JDG i spółek.

| Pole w rozszerzeniu       | Pole w API                  | Uwagi                                                                                    |
| ------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- |
| `id`, `ksefRef`           | `ksefNumber`                |                                                                                          |
| `invoiceNumber`           | `invoiceNumber`             | numer nadany przez wystawcę; do 1.1.1 czytany z nieistniejącego `invoiceReferenceNumber` |
| `issueDate`               | `issueDate`                 | sama data; do 1.1.1 brana z `invoicingDate` (przyjęcie w KSeF)                           |
| `sellerName`, `sellerNip` | `seller.name`, `seller.nip` | `name` może być puste, wtedy „Nieznany wystawca”                                         |
| `grossAmount`, `currency` | `grossAmount`, `currency`   |                                                                                          |

Faktury zapisane przed 1.2.0 dostają poprawny numer i datę, gdy API zwróci je ponownie (pierwsze sprawdzenie po aktualizacji przegląda 100 dni).

## Dane

### `storage.local`

```js
accounts: {
  [nip]: {
    encryptedToken: { ciphertext, iv, salt },   // token KSeF albo certyfikat z kluczem, zaszyfrowany kluczem z PIN-u
    loginMethod: 'token' | 'certificate',       // brak przed 2.0.0 = token
    certificateValidTo: number,                 // ms, tylko przy certyfikacie (sam certyfikat zawiera PESEL, więc jest zaszyfrowany)
    tokenValidTo: number | null,                // ms, koniec dnia z członu exp tokenu; null, gdy token go nie ma
    companyName: string | null,                 // z Białej Listy albo wpisana ręcznie
    pollOffset: number,                         // przesunięcie alarmu, rozkłada zapytania NIP-ów w czasie
    authState: { refreshToken, refreshTokenExpiry },
    pollState: { lastPollTime, lastSuccessTime, consecutiveErrors, transientErrors, backoffUntil,
                 needsPin, needsNewToken, lastError },
    invoiceState: {
      allSeenIds: string[],                     // deduplikacja, rośnie bez limitu (~40 B na fakturę)
      pendingInvoices: Invoice[],               // „Nowe”, wliczane do plakietki
      recentArchive: Invoice[],                 // „Wcześniejsze”, czas życia 100 dni
      lastQueryTime: string | null,             // czas ostatniego udanego zapytania
      syncCursor: string | null,                // HWM, od którego startuje następne zapytanie
    },
  },
}
activeNip: string | null
config: { pollIntervalMinutes, notificationsEnabled, lockAfterMinutes }   // pendingDaysThreshold usunięty w 2.0.0
pinLockout: { attempts, lockedUntil }
errorLog: Array<{ time, code, message }>        // najwyżej 50 wpisów
archiveUndoBuffer: { nip, invoice } | null
```

refreshToken jest zapisany jawnie, bo musi przetrwać restart przeglądarki. Tak samo musi go opisywać polityka prywatności.

### `storage.session` (pamięć, czyszczona po zamknięciu przeglądarki)

```js
accessTokenState_{nip}: { accessToken, accessTokenExpiry }
ksefTokenPlain_{nip}: string                    // odszyfrowany token (albo certyfikat z kluczem) do cichego ponownego logowania
```

`migrateToMultiNip()` uruchamia się przy każdym starcie service workera i jest idempotentna.

## Łańcuch logowania (per NIP)

`getAccessToken()` w `background.js`, bez PIN-u:

1. accessToken z `storage.session`, jeśli ważny jeszcze przez minutę.
2. refreshToken z `storage.local`: odświeżenie. KSeF nie odnawia refreshTokena, więc jego ważność zostaje taka jak przy logowaniu (do 7 dni). Odrzucenie (401/403) przechodzi do punktu 3.
3. Odszyfrowany token z `storage.session` (od ostatniego wpisania PIN-u do zamknięcia przeglądarki): pełne logowanie bez PIN-u.
4. W przeciwnym razie `needsPin = true`, plakietka „PIN” i jedno powiadomienie. Odpytywanie tego NIP-u czeka na PIN.

Wpisanie PIN-u (komunikat `UNLOCK`) odszyfrowuje tokeny wszystkich NIP-ów i trzyma je w `storage.session`. Nowa sesja startuje, gdy z 7 dni zostało mniej niż 6 albo gdy był `needsPin`. Potem tło od razu sprawdza faktury. Błędny PIN niczego nie zmienia. Dzień przed końcem sesji, gdy przeglądarka była zamknięta i nie ma tokenu w pamięci, przychodzi jedno przypomnienie.

Certyfikat KSeF przechodzi tę samą drogę co token. Kreator odszyfrowuje klucz hasłem z portalu i pakuje certyfikat z kluczem w jeden ciąg (`packCertificateLogin` w `ksef-api.js`), który dalej jest traktowany jak token: szyfrowany PIN-em, trzymany w `storage.session` po wpisaniu PIN-u i użyty przez `authenticate()` do logowania podpisem XAdES. Hasło do klucza nie jest zapisywane.

HTTP 450 (token unieważniony), a przy certyfikacie 415 (brak uprawnień w tej firmie) i 460 (błąd certyfikatu, np. odwołany) czyszczą stan logowania i ustawia `needsNewToken` (plakietka „!”, ważniejsza niż „PIN”). Popup pokazuje powód z KSeF; przy tokenie można wkleić nowy od razu, a przy certyfikacie `lastError.advice` podaje, co zrobić, i przycisk otwiera kreator w trybie `renew`, bo okno wyboru pliku zamyka popup w Firefoksie. Kreator zapisuje nowy sekret przez `UPDATE_TOKEN` razem z `loginMethod`. Nowy token musi otwierać się tym samym PIN-em co pozostałe NIP-y. 429 ustawia backoff według `Retry-After`: następne sprawdzenie przychodzi zaraz po nim (potem znów co interwał), a „Sprawdź teraz” i nowe logowanie go nie skracają. Popup pokazuje wtedy „Wykorzystano limit zapytań”, a wyłączone „Sprawdź teraz” odlicza czas do kolejnego sprawdzenia.

Brak sieci, 5xx i brak odpowiedzi przez 30 s to błędy przejściowe: kolejna próba po 1, 5 i 15 minutach, potem co godzinę (alarm `ksef-retry-{nip}`). Do dziennika trafia jeden wpis, przy trzecim błędzie z rzędu. Pozostałe błędy wydłużają przerwę od 1 do 24 godzin.

Na jeden NIP działa jedno sprawdzenie naraz (`runPoll`), a zapisy do `accounts` idą po kolei (kolejki w `storage.js`). Popup nie zapisuje `accounts` sam, tylko wysyła komunikaty do tła.

## Popup

| Widok          | Kiedy                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `viewSetup`    | brak NIP-ów                                                                                                                   |
| `viewPin`      | `needsPin` („Sesja wygasła”) albo blokada listy („Lista faktur jest zablokowana”): brak `contentUnlocked` w `storage.session` |
| `viewNewToken` | token unieważniony (HTTP 450)                                                                                                 |
| `viewMain`     | lista faktur aktywnego NIP-u, przełącznik NIP-ów od 2 kont                                                                    |
| `viewSettings` | NIP-y, interwał, próg „Nowe”, powiadomienia; zapis od razu po zmianie                                                         |
| `viewLogs`     | dziennik błędów                                                                                                               |
| `viewError`    | błąd krytyczny                                                                                                                |

Wysokość jest ograniczona do 600 px (limit Chrome). Wysokość listy liczy `renderMainView` ze stałych `HEADER`, `FOOTER`, `BTN_ROW`, `WRAP_FIXED` i wysokości przełącznika NIP-ów. Po zmianie odstępów trzeba zaktualizować stałe.

## Jak testować ręcznie

- **Chrome / Brave:** `chrome://extensions`, tryb dewelopera, „Załaduj rozpakowane” z `extension/`. Logi tła są pod linkiem „Service worker”, logi popupu przez „Zbadaj” na otwartym popupie.
- **Firefox / Zen:** `npm run dev:firefox` (przebudowuje `dist/firefox` przy każdej zmianie), potem `about:debugging` → „Załaduj tymczasowy dodatek” z `dist/firefox/manifest.json` i „Przeładuj” po zmianie. Dodatek znika po restarcie przeglądarki.
- **Blokada UI:** w konsoli tła ustaw `accounts[nip].pollState.lastSuccessTime` na ponad 4 h wstecz.
- **Blokada PIN-u:** 5 błędnych PIN-ów daje 30 s blokady z odliczaniem.
