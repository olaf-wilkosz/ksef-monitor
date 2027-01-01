# Decyzje projektowe i ustalenia

Wyciąg z rozmowy, w której powstawały wersje 0.1–1.1.1 (2 marca – 22 kwietnia 2026). Zawiera tylko to, co nadal obowiązuje albo co warto pamiętać, żeby nie wracać do odrzuconych pomysłów. Data w nawiasie to dzień ustalenia.

Ustalenia o API zostały sprawdzone 14.12.2026 z oficjalnym OpenAPI i dokumentacją MF ([CIRFMF/ksef-docs](https://github.com/CIRFMF/ksef-docs)). Oznaczenia: **zgodne** z dokumentacją, **niezgodne** z dokumentacją (do poprawki), **niepotwierdzone** (dokumentacja milczy).

## Produkt

- Rozszerzenie **powiadamia o fakturach zakupowych**, a nie jest archiwum ani menedżerem zadań. Nie ma statusów typu „do zapłaty”, podglądu XML ani faktur sprzedażowych (2026-03-02, 2026-03-29).
- Pobierane są tylko faktury, w których firma jest nabywcą (`Subject2`). Pomijane są faktury sprzedażowe, wystawione przez inne podmioty i takie, w których firma jest podmiotem upoważnionym (2026-03-29).
- **Zakres pobierania to 100 dni, czyli maksimum, na które pozwala API.** Wcześniej ok. 3 miesiące, zmiana razem z limitem MF (2026-12-16). To świadoma decyzja: monitor, nie archiwum, i mały rozmiar danych. Ustawienie „Nowe przez ostatnie” decyduje tylko o tym, do której grupy trafia faktura, a nie o zakresie pobierania (2026-03-04, 2026-04-21). W 2.0.0 ustawienie znika (ustalone 2026-12-17): od 1.2.0 „Odśwież archiwum” zachowuje oznaczenia, więc próg liczy się tylko przy dodaniu NIP-u. Na stałe zostaje bieżący miesiąc; późniejsze faktury i tak trafiają do „Nowych”, a wybór można dodać w kreatorze, gdy ktoś o niego poprosi.
- Domyślnie rozszerzenie sprawdza KSeF co godzinę (`chrome.alarms`). MF zaleca odstęp co najmniej 15 minut na podmiot (2026-03-02). Od 2.0.0 można wybrać także 15 i 30 minut; krótszego interwału nie ma, bo dokumentacja MF (`limity/limity-api.md`, „Częstotliwość odpytywania”) mówi, że na produkcji nie powinien być krótszy niż 15 minut (2026-12-29).
- Obsługiwane jest tylko środowisko produkcyjne. Środowiska demo i test są dla integratorów, a nie dla podatników. Wybór środowiska usunięto z UI (2026-04-19), a uprawnienia do tych hostów z manifestu (2026-04-20).
- Wydajemy wtedy, gdy działa, a nie gdy jest perfekcyjne. Przed sklepem odbywa się beta wśród znajomych (2026-03-04).

## PIN, sesja i bezpieczeństwo

- Token KSeF jest szyfrowany AES-256-GCM kluczem z PIN-u (PBKDF2). Sam PIN nie jest nigdzie zapisany (2026-03-02).
- Czterocyfrowy PIN to zabezpieczenie przed przypadkowym podglądem, a nie przed kimś z dostępem do profilu przeglądarki. Rozszerzenie działa lokalnie, na prywatnym komputerze (2026-03-06, potwierdzone 2026-12-14).
- Pole „powtórz PIN” zostało odrzucone. PIN wpisuje się w 4 polach w stylu kodu jednorazowego: automatyczne przejście do kolejnego pola, wklejanie, wysłanie po 4. cyfrze, przełącznik pokaż/ukryj (2026-03-06).
- PIN jest zawsze weryfikowany przez próbę odszyfrowania. Także przy blokadzie samego UI, przez komunikat `VERIFY_PIN` do tła (2026-03-05, 2026-03-23).
- Po 5 błędnych próbach następuje 30 s blokady z odliczaniem. Licznik przetrwa zamknięcie popupu i zeruje się po upływie blokady (2026-03-23).
- Kolejność uzyskiwania dostępu:
  1. accessToken z `storage.session`,
  2. refreshToken z `storage.local`,
  3. odszyfrowany token KSeF z `storage.session` (ciche ponowne logowanie),
  4. dopiero na końcu prośba o PIN (2026-03-13).
- **refreshToken leży w `storage.local` jawnie.** To świadoma decyzja, bo musi przetrwać restart przeglądarki. Dokumentacja MF mówi, że należy go traktować jak dane poufne, więc trzeba to uczciwie opisać w polityce prywatności (2026-03-23).
- Po błędzie 401/403 przy odświeżaniu sesja nie jest ponawiana. Ponawiane są tylko błędy sieci i 5xx: po 1, 5 i 15 minutach, potem co godzinę, bez wydłużania przerwy i bez powiadomień (1.2.0). Błąd `AUTH_REQUIRED` nie czyści stanu logowania; czyści go dopiero HTTP 450 albo usunięcie tokenu (2026-03-22, 2026-03-26).
- **Lista blokuje się po 30 min bezczynności komputera** (do wyboru 15 min, 30 min, 1 h, 4 h), po zablokowaniu ekranu i po zamknięciu przeglądarki. Firefox nie zgłasza blokady ekranu, więc tam działa sama bezczynność i restart. Blokada dotyczy tylko treści: sprawdzanie, plakietka i powiadomienia działają dalej, ale powiadomienie przy zablokowanej liście podaje samą liczbę faktur, bez wystawców (1.2.0, zastąpiła blokadę po 4 h od ostatniego sprawdzenia).
- Odblokowanie sprawdza faktury od razu, o ile od ostatniego sprawdzenia minęło 15 minut. Tyle zaleca MF (2026-12-16).
- **Plakietka „PIN” przy stanie „wymagany PIN”** (pomarańczowa; „!” zostaje dla unieważnionego tokenu). Wpisanie PIN-u odnawia sesję, gdy minął z niej ponad dzień, a dzień przed jej końcem przychodzi przypomnienie (1.2.0, projekt z 2026-12-14).

## Lista faktur

- Lista ma dwie grupy. „Nowe” (wliczane do plakietki) mają przyciski ✓ i opcję „Oznacz wszystkie”. „Wcześniejsze” mają ★ (przywróć do nowych) i ✕ („Ukryj z listy”, a nie „Usuń”) (2026-03-04).
- Kliknięcie w wiersz nic nie robi, działają tylko przyciski. Przypadkowe przeniesienia do archiwum zdarzały się przy klikalnym wierszu (2026-03-04).
- Cofnięcie akcji przez komunikat przez 4 s, wstrzymany po najechaniu myszą. Komunikat leży nad układem i go nie przesuwa (2026-03-04, 2026-04-20).
- Domyślny podział na „Nowe” to bieżący miesiąc, bo rozliczenia są miesięczne. Do wyboru też 7, 14 i 30 dni (2026-03-04/06).
- „Odśwież archiwum” uzupełnia listę, a nie buduje jej od zera: nieprzejrzane faktury zostają w „Nowych”, przejrzane i ukryte trafiają do „Wcześniejszych”, a próg „Nowe przez ostatnie” decyduje tylko o fakturach, których rozszerzenie jeszcze nie widziało (1.2.0). Wcześniej odświeżenie kasowało oznaczenia i podbijało licznik.
- „Nowe” pokazują po 10 pozycji, „Wcześniejsze” po 5, z przyciskami „Pokaż kolejne”. „Wcześniejsze” nie mają limitu liczby pozycji, tylko 90-dniowy czas życia (2026-03-29).
- Nagłówki grup są przyklejone przy przewijaniu. Kliknięcie etykiety przewija do grupy, a strzałka zwija ją (2026-03-31).
- Przycisk ↗ kopiuje numer KSeF i otwiera Aplikację Podatnika, bo nie ma publicznych linków do pojedynczej faktury (2026-03-04).

## Onboarding

- Onboarding ma 3 kroki w osobnym oknie, bo popup zamyka się po utracie fokusu (2026-03-07):
  1. token,
  2. test połączenia, potem PIN,
  3. pobranie faktur i podsumowanie.
- NIP jest odczytywany z tokenu, bo token zawsze jest powiązany z NIP-em. Ręczne pole NIP usunięto (2026-03-07).
- Nazwa firmy przychodzi z Białej Listy (`wykazpodatnikowvat.mf.gov.pl`; stary adres `wl-api.mf.gov.pl` MF wyłączyło 1.12.2026) i jest opcjonalna, bo usługa bywa niedostępna. Dla JDG zwraca imię i nazwisko właściciela, więc nazwę można edytować (2026-03-06/11).
- `openPopup()` po onboardingu nie działa, bo brakuje gestu użytkownika. Zamiast tego jest podpowiedź na ostatnim ekranie (2026-03-07).
- Powiadomienia są domyślnie wyłączone. Włącza się je na końcu onboardingu. Uprawnienie jest w manifeście, więc przeglądarka nie pyta osobno (2026-03-13).

## Wiele NIP-ów (1.1.0)

- Funkcja powstała na prośbę jednego użytkownika, który prowadzi kilka działalności (2026-04-12).
- Jeden PIN obejmuje wszystkie NIP-y i jest usuwany razem z ostatnim NIP-em (2026-04-12).
- Każdy NIP ma osobny alarm z przesunięciem o interwał/N, żeby zapytania nie szły naraz (2026-04-12).
- Interwał i próg „Nowe” są wspólne, a nazwa firmy jest osobna dla każdego NIP-u (2026-04-12).
- Popup pokazuje listę aktywnego NIP-u, a plakietka sumę ze wszystkich. Przy 2 NIP-ach są przyciski, przy 3 i więcej lista rozwijana (2026-04-19).
- Usunięcie NIP-u kasuje jego dane. Nie można dodać tego samego NIP-u dwa razy (2026-04-12/13).
- Ustawienia zapisują się od razu po zmianie, bez przycisku „Zapisz” (2026-04-21).

## Wygląd i dostępność

- Kolory KSeF to czerwony `#dc0032` i granatowy `#013f71`. Nagłówek ma gradient tylko w czerwieni, a granat służy elementom interaktywnym (2026-03-05/07).
- Popup ma najwyżej 600 px wysokości (twardy limit Chrome). Widok główny i ustawienia mają tę samą wysokość, a przewija się tylko lista (2026-04-19/20).
- Układ nie może skakać: rezerwujemy miejsce, `scrollbar-gutter: stable`, cienki pasek przewijania (2026-03-29, 2026-04-21).
- Cel to WCAG AA, nie AAA. Audyt ARIA z 28–29.03 obejmował modal z pułapką fokusu, komunikaty `aria-live` i `inert` na nieaktywnych widokach (2026-03-07, 2026-03-28/29).
- Ciemny motyw odrzucono na razie: dużo pracy, portal KSeF też jest jasny, nikt o niego nie prosił (2026-03-07).

## Firefox

- Jedna baza kodu i jeden manifest z sekcją `gecko`. Tło dla Firefoksa jest łączone przez esbuild, bo Firefox nie ma service workera z modułami ES (2026-03-31).
- Firefox wymaga wersji co najmniej 142 i `data_collection_permissions` z wartością `["none"]` (2026-04-20).
- Testy odbywają się w Zen Browser przez about:debugging (2026-04-12).

## Sklepy i wydania

- Konto CWS jest założone jako osoba fizyczna, z weryfikacją tożsamości (bez DUNS), a w pytaniu o status handlowca zaznaczona JDG. Kategoria: Narzędzia (2026-03-08/10).
- Zakładka Prywatność w CWS wymaga:
  - opisu jednego celu rozszerzenia,
  - uzasadnienia każdego uprawnienia,
  - deklaracji danych (dane uwierzytelniające, dane finansowe),
  - adresu polityki prywatności (GitHub Pages z `/docs`) (2026-03-10).
- Zrzuty do CWS mają dokładnie 1280×800, 24 bity, bez kanału alfa (2026-03-10).
- Recenzja CWS trwa zwykle ok. tygodnia. Nie da się wgrać paczki, gdy poprzednia jest w recenzji, ale można ją wycofać z recenzji (2026-03-24, 2026-03-31).
- AMO wymaga paczki ze źródłami, bo kod jest łączony przez esbuild. Politykę prywatności wkleja się tam ręcznie. Kolejne wersje przechodzą automatycznie w kilka godzin (2026-04-12/20).
- Wersja w manifeście to same cyfry i kropki, bez `-rc1`. Podnosimy ją tuż przed wydaniem, a nie przy każdej zmianie (2026-03-07, 2026-03-31).
- Odrzucono Google Analytics w CWS (2026-04-12). Odrzucono też odznaki z shields.io zamiast oficjalnych grafik sklepów, które trzymamy lokalnie (2026-03-18, 2026-04-20).
- Opisy w sklepach są tylko po polsku. Rozszerzenie jest dla polskich przedsiębiorców, a AMO bez angielskiej wersji pokazuje polską; nieużywane teksty angielskie usunięto ze `store/listing.md` (2026-12-31).
- Numer wersji: poprawka podnosi ostatnią liczbę (2.1.9 → 2.1.10), nowa funkcja środkową, a pierwszą tylko zmiana, która wymaga czegoś od użytkownika, np. ponownego logowania (2027-01-01).
- Wydajemy małymi porcjami, bo recenzja CWS trwała dotąd poniżej doby. Gdy CWS sprawdza jeszcze poprzednią wersję, czekamy zamiast wycofywać ją z recenzji, żeby oba sklepy miały tę samą, pełną historię wersji. Wyjątek: pilna poprawka (2027-01-01).
- Zmian API MF nie śledzimy przez subskrypcję repozytoriów CIRFMF. Przy każdym wydaniu przeglądamy changelog API od poprzedniego wydania (krok w `docs/release.md`) (2027-01-01).

## Kod

- Zostajemy przy JavaScripcie z typami w komentarzach JSDoc, sprawdzanymi przez `tsc --checkJs`, zamiast przechodzić na TypeScript. Kontrola typów jest ta sama, a Chrome i Brave dalej ładują `extension/` bez budowania. Sprawdzanie obejmie też popup i kreator, a potem stopniowo tryb `strict` (2027-01-01).
- Formatowanie: Prettier z tabami o szerokości 4, pojedynczymi cudzysłowami i wierszem do 120 znaków; formatuje hak przed commitem i edytor przy zapisie, a CI sprawdza (2026-12-31).

## Historia wersji (do CHANGELOG)

| Wersja    | Data          | Zakres                                                                                                                                                 |
| --------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0.1–0.8.9 | 2–7.03        | prototyp, szyfrowanie, PIN, onboarding, lista                                                                                                          |
| 1.0.0     | wysłana 10.03 | pierwsza wersja w CWS                                                                                                                                  |
| 1.0.1     | wysłana 18.03 | poprawki po audycie                                                                                                                                    |
| 1.0.2     | 25–27.03      | `storage.session`, blokada PIN-u, naprawione odświeżanie sesji                                                                                         |
| 1.0.3     | 12.04         | ARIA, stronicowanie listy, przyklejone nagłówki, Firefox                                                                                               |
| 1.1.0     | 20.04         | wiele NIP-ów                                                                                                                                           |
| 1.1.1     | 20.04         | bez demo/test, Firefox 142+, bez `innerHTML`, dokumenty neutralne wobec przeglądarki                                                                   |
| 1.2.0     | 17.12         | pobieranie wszystkich faktur (`PermanentStorage`, stronicowanie, 100 dni), blokada listy po bezczynności, plakietka „PIN”, ponawianie po błędach sieci |

## KSeF API: ustalenia z prób i błędów

| Ustalenie                                                                                                                                                                                                                                  | Stan                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Adres bazowy `https://api.ksef.mf.gov.pl/v2`                                                                                                                                                                                               | zgodne                                                                                                                                                                                                                                                                                                                                                                       |
| Token szyfrowany jako `token\|timestampMs` (ms jako liczba), RSA-OAEP SHA-256, certyfikat z `usage` KsefTokenEncryption                                                                                                                    | zgodne                                                                                                                                                                                                                                                                                                                                                                       |
| accessToken żyje ok. 15 min, refreshToken do 7 dni, a odświeżenie nie wydaje nowego refreshTokena                                                                                                                                          | zgodne                                                                                                                                                                                                                                                                                                                                                                       |
| Odświeżenie przyjmuje refreshToken w nagłówku `Authorization: Bearer`                                                                                                                                                                      | zgodne                                                                                                                                                                                                                                                                                                                                                                       |
| HTTP 450 oznacza błędny lub unieważniony token                                                                                                                                                                                             | zgodne. Dokładną przyczynę KSeF podaje w `status.details` (lista w OpenAPI) i to ją pokazujemy po 1.2.0. Nieznany token daje „Token o numerze referencyjnym … nie został znaleziony.” (sprawdzone na TEST 17.12.2026, w OpenAPI nie ma)                                                                                                                                      |
| Tokeny rev2 (od 1.01.2027): przy logowaniu tokenem czekającym na zatwierdzenie i po upływie 24 h na zatwierdzenie KSeF podaje ten sam powód „Token nieaktywny”, a przy tokenie z datą początku w przyszłości „Token poza okresem ważności” | sprawdzone na TEST 2.01.2027 (własny certyfikat testowy, tokeny unieważnione po sprawdzeniu). W OpenAPI oba powody są w tabeli statusów bez przypisania do stanów tokenu                                                                                                                                                                                                     |
| Limit zapytań o metadane: 8/s, 16/min, 20/h na podmiot i IP                                                                                                                                                                                | zgodne                                                                                                                                                                                                                                                                                                                                                                       |
| `pageSize: 100` w treści zapytania                                                                                                                                                                                                         | **niezgodne**: `pageOffset` i `pageSize` (10–250) to parametry URL, a domyślnie przychodzi 10 wyników. Poprawione w 1.2.0                                                                                                                                                                                                                                                    |
| Pobieranie przyrostowe po dacie wystawienia (`Issue`)                                                                                                                                                                                      | **niezgodne** z dokumentem MF o pobieraniu przyrostowym, który wymaga `PermanentStorage` i HWM. Poprawione w 1.2.0                                                                                                                                                                                                                                                           |
| Numer faktury w polu `invoiceReferenceNumber`                                                                                                                                                                                              | **niezgodne**: w OpenAPI jest `invoiceNumber`, a `invoiceReferenceNumber` nie istnieje. Poprawione w 1.2.0                                                                                                                                                                                                                                                                   |
| Data faktury z `invoicingDate`                                                                                                                                                                                                             | **niezgodne** z intencją: `invoicingDate` to przyjęcie w KSeF, a data wystawienia to `issueDate`. Poprawione w 1.2.0                                                                                                                                                                                                                                                         |
| Zakres dat w zapytaniu najwyżej 3 miesiące (błąd 21405, zgłoszenie #1)                                                                                                                                                                     | **nieaktualne**: od API 2.7.1 (produkcja 23.09.2026) limit to 100 dni w UTC                                                                                                                                                                                                                                                                                                  |
| Format tokenu `…\|nip-NNNNNNNNNN\|…`                                                                                                                                                                                                       | zgodne z wzorcem w OpenAPI (API 2.11.0). Nowe tokeny mogą mieć przed sekretem kolejne człony, np. `exp-RRRRMMDD`; nieznane pomijamy. Poprawione po 1.2.0                                                                                                                                                                                                                     |
| Logowanie certyfikatem KSeF: podpis XAdES dokumentu AuthTokenRequest (schema 2.1, `certificateSubject`), `POST /auth/xades-signature`                                                                                                      | sprawdzone 20.12.2026. Plik `.key` z portalu to PKCS#8 z hasłem (PBES2, PBKDF2 HMAC-SHA256, 100 000 iteracji, AES-256-CBC), klucz EC P-256. Logowanie na produkcji przeszło (200), a na TEST zły podpis daje błąd 9105 „Nieprawidłowy podpis.”. Odmowy po podpisie: 415 (brak uprawnień w kontekście) i 460 (błąd certyfikatu) z przyczyną w `status.details`                |
| Tokeny działają do 31.12.2026                                                                                                                                                                                                              | **w trakcie zmiany** (stan na 17.12.2026): tak mówi obowiązujące rozporządzenie (Dz.U. 2025 poz. 1815), ale projekt nowelizacji (RCL 12416152, Komisja Prawnicza 16.12.2026) utrzymuje tokeny: wydane przed 2027 r. do 30.11.2027, nowe najwyżej 365 dni. Zespół API potwierdza to w zgłoszeniu CIRFMF/ksef-api#834. Dlatego w interfejsie nie podajemy stałej daty końcowej |

## Otwarte pomysły z tamtego okresu

Przeniesione do backlogu albo świadomie odłożone:

- Wybór zakresu dat dla progu „Nowe”.
- Krótszy backoff po błędzie sieci.
- Wskaźnik dostępności KSeF.
- Automatyczna publikacja w CWS przez API.
- Odświeżenie zrzutów i opisów w sklepach po wprowadzeniu wielu NIP-ów.
- Sprawdzenie formatu tokenu dla spółek i pieczęci.
- FAQ „po reinstalacji brakuje faktur”.
- Wsparcie projektu (Ko-fi / GitHub Sponsors, pole na dotacje w AMO).
- Ciemny motyw, tylko jeśli ktoś poprosi.
