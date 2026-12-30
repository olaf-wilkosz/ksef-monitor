# KSeF Monitor – teksty do sklepów z rozszerzeniami

Układ jak w panelu Chrome Web Store. Sklep nie obsługuje Markdownu, więc teksty w ramkach są gotowe do wklejenia bez zmian.

---

## CHROME WEB STORE – Informacje o aplikacji

**Podsumowanie z pakietu:** pole `description` z `extension/manifest.json` (do 132 znaków). W panelu nie da się go edytować:

```text
Powiadomienia o nowych fakturach w Krajowym Systemie e-Faktur (KSeF API 2.0)
```

**Opis** (tylko polski; drugi język wymaga folderu `_locales` w rozszerzeniu):

```text
KSeF Monitor to rozszerzenie przeglądarki, które sprawdza Krajowy System e-Faktur w tle i powiadamia Cię, gdy pojawi się nowa faktura zakupowa – bez konieczności logowania do portalu KSeF.

JAK TO DZIAŁA

Po jednorazowej konfiguracji (wklejenie tokenu KSeF albo wskazanie certyfikatu KSeF, ustawienie PIN-u) rozszerzenie działa samodzielnie. Loguje się do KSeF API, sprawdza nowe faktury według ustalonego harmonogramu i wyświetla ich liczbę na ikonie w pasku przeglądarki. Kliknięcie ikony pokazuje listę z nazwą wystawcy, numerem faktury i kwotą.

GŁÓWNE FUNKCJE

• Automatyczne sprawdzanie KSeF w tle – Ty wybierasz, jak często: od 15 minut do raz dziennie
• Licznik nieprzejrzanych faktur na ikonie rozszerzenia
• Lista faktur z nazwą wystawcy, numerem i kwotą brutto
• Oznaczanie faktur jako przejrzane z możliwością cofnięcia
• Opcjonalne powiadomienia systemowe przy nowej fakturze
• Obsługa wielu NIP-ów – monitoruj kilka działalności jednocześnie
• Logowanie tokenem albo certyfikatem KSeF
• Przypomnienie przed końcem ważności tokenu lub certyfikatu
• Stan połączenia z KSeF widoczny w okienku rozszerzenia

BEZPIECZEŃSTWO

Token albo certyfikat KSeF z kluczem prywatnym jest szyfrowany lokalnie algorytmem AES-256-GCM. Klucz pochodzi z Twojego PIN-u i nigdy nie jest zapisywany, a hasło do klucza certyfikatu służy tylko do jego odczytania przy konfiguracji. Lista faktur blokuje się PIN-em, gdy komputer jest bezczynny, a licznik nowych faktur działa dalej. Rozszerzenie łączy się tylko z serwerami Ministerstwa Finansów: KSeF (faktury) i Białą Listą podatników VAT (nazwa firmy przy dodawaniu NIP-u). Żadne dane nie trafiają do twórcy rozszerzenia ani innych podmiotów.

WYMAGANIA

• Przeglądarka Chrome 103+ lub Firefox 142+
• Token KSeF z uprawnieniem „przeglądanie faktur” albo certyfikat KSeF (oba do wygenerowania w portalu ksef.podatki.gov.pl)

KONTAKT I ZGŁASZANIE BŁĘDÓW

Pytania i sugestie: ksef-monitor@pm.me
Błędy: github.com/olaf-wilkosz/ksef-monitor/issues
```

**Kategoria:** Narzędzia. **Język:** polski.

---

## CHROME WEB STORE – Prywatność

Pola uprawnień pojawiają się po wgraniu paczki. Puste pole z gwiazdką blokuje przycisk „Prześlij do sprawdzenia”.

**Opis pojedynczego przeznaczenia**

```text
Monitorowanie nowych faktur zakupowych w Krajowym Systemie e-Faktur (KSeF) i powiadamianie użytkownika o ich pojawieniu się.
```

**alarms – uzasadnienie**

```text
Cykliczne uruchamianie sprawdzania faktur w tle co ustalony interwał czasowy.
```

**idle – uzasadnienie** (od 1.2.0)

```text
Zablokowanie listy faktur PIN-em, gdy komputer jest bezczynny albo jego ekran został zablokowany. Chroni to dane faktur przed wzrokiem osób postronnych. Stan bezczynności nie jest zapisywany ani nigdzie wysyłany.
```

**notifications – uzasadnienie**

```text
Opcjonalne powiadomienia systemowe o nowych fakturach zakupowych, o konieczności ponownego zalogowania do KSeF i o zbliżającym się końcu ważności tokenu lub certyfikatu.
```

**storage – uzasadnienie**

```text
Przechowywanie zaszyfrowanego tokenu albo certyfikatu KSeF, konfiguracji i listy faktur lokalnie w przeglądarce użytkownika.
```

**Uprawnienia dotyczące hosta – uzasadnienie**

```text
Komunikacja z KSeF API Ministerstwa Finansów (api.ksef.mf.gov.pl) – wymagana do autoryzacji tokenem albo certyfikatem KSeF i pobierania metadanych faktur zakupowych.
```

**Użycie danych:** zaznaczone „Informacje finansowe i dane karty” oraz „Informacje dotyczące uwierzytelniania”, a także wszystkie trzy oświadczenia.

**Polityka prywatności:** https://olaf-wilkosz.github.io/ksef-monitor/privacy-policy.html

---

## FIREFOX ADD-ONS

Opis polski jak w Chrome Web Store.

### Podsumowanie

**PL:**
Monitoruj nowe faktury w KSeF bez logowania do portalu. Powiadomienie gdy pojawi się nowa faktura.

**EN:**
Monitor new invoices in Poland's KSeF system without logging into the portal. Get notified instantly.

### Opis – English

```text
KSeF Monitor is a browser extension that checks Poland's National e-Invoice System (KSeF) in the background and notifies you when a new purchase invoice arrives – no need to log into the portal manually.

HOW IT WORKS

After a one-time setup (paste your KSeF token or choose your KSeF certificate, set a PIN), the extension works on its own. It authenticates with the KSeF API, checks for new invoices on a schedule, and displays the count on the extension icon. Click the icon to see a list with vendor name, invoice number, and amount.

KEY FEATURES

• Automatic KSeF checks in the background – you choose how often, from every 15 minutes to once a day
• Unread invoice counter on the extension icon
• Invoice list with vendor name, number, and gross amount
• Mark invoices as reviewed with undo support
• Optional system notifications for new invoices
• Multi-NIP support – monitor multiple businesses simultaneously
• Log in with a KSeF token or a KSeF certificate
• A reminder before your token or certificate expires
• KSeF connection status in the extension window

SECURITY

Your KSeF token, or KSeF certificate with its private key, is encrypted locally using AES-256-GCM. The encryption key is derived from your PIN and is never stored; the certificate key's password is only used to read the key during setup. The invoice list locks with the PIN when the computer is idle, while the new-invoice counter keeps working. The extension connects only to servers of the Polish Ministry of Finance: KSeF (invoices) and the VAT taxpayers register (company name when you add a tax number). No data goes to the developer or any other party.

REQUIREMENTS

• Chrome 103+ or Firefox 142+
• A KSeF token with "invoice viewing" permission or a KSeF certificate (both generated at ksef.podatki.gov.pl)

CONTACT AND BUG REPORTS

Questions and feedback: ksef-monitor@pm.me
Bug reports: github.com/olaf-wilkosz/ksef-monitor/issues
```
