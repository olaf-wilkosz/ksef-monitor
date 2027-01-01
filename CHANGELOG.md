# Historia zmian

Wersje według [Semantic Versioning](https://semver.org/lang/pl/). Datą wydania jest data tagu. Wpisy sprzed 1.2.0 zostały odtworzone z historii repozytorium.

## [Niewydane]

### Dodane

- W ustawieniach nowa sekcja „Pomoc” z przyciskami „Logi błędów” i „Pytania i pomysły”. Drugi otwiera Discussions na GitHubie, gdzie można zadać pytanie albo zaproponować funkcję, a odpowiedzi zostają widoczne dla innych.
- W stopce popupu widać numer wersji rozszerzenia.

### Zmienione

- Przy odrzuconym tokenie z powodem „Token nieaktywny” rozszerzenie podpowiada, że token czeka na zatwierdzenie w portalu KSeF (24 godziny), zamiast od razu radzić wygenerowanie nowego. Od 1 stycznia 2027 r. token wygenerowany po zalogowaniu do portalu tokenem trzeba zatwierdzić, zanim zacznie działać.
- Logowanie sprawdza stan w nowej wersji API KSeF. Ministerstwo Finansów wyłącza poprzednią 15 czerwca 2027 r., więc rozszerzenie będzie działać także po tej dacie.
- „Logi błędów” przeniesione ze stopki do ustawień; „Wróć” w logach wraca do ustawień. Logi mają tę samą wysokość co lista i ustawienia, a „Wróć” stoi zawsze na dole.
- Listy wyboru w ustawieniach mają jedną szerokość i strzałkę odsuniętą od krawędzi, tak samo w Chrome i Firefoksie.
- Przyciski popupu mają jedną wysokość, jednakowe odstępy i ten sam margines od krawędzi okna na każdym ekranie, także w Firefoksie, gdzie pasek przewijania nie zajmuje miejsca.

## [2.0.0] - 2026-12-30

Aktualizacja z 1.x zachowuje firmy, PIN, faktury i ich oznaczenia; logowanie tokenem działa jak dotąd. Uprawnienia się nie zmieniły.

### Dodane

- Logowanie certyfikatem KSeF obok tokenu. W pierwszym kroku kreatora wybierasz metodę; przy certyfikacie wskazujesz pliki `.crt` i `.key` z portalu KSeF, hasło do klucza i NIP firmy. Kreator od razu mówi, gdy hasło jest złe albo klucz nie pasuje do certyfikatu. Certyfikat z kluczem jest szyfrowany PIN-em jak token, a hasło do klucza nie jest zapisywane.
- Gdy KSeF odrzuci certyfikat, popup pokazuje powód i co zrobić, a przycisk „Wybierz sposób logowania” otwiera kreator, w którym podajesz nowy certyfikat albo token. Firmę z odrzuconym tokenem można tak samo przełączyć na certyfikat. Kreator przyjmuje wtedy tylko NIP tej firmy.
- Przypomnienie o końcu ważności certyfikatu: powiadomienie 30, 7 i 1 dzień przed końcem (jeśli powiadomienia są włączone), a w popupie od 30 dni przed końcem żółta pigułka „Certyfikat do DD.MM”, która otwiera kreator do podania nowego certyfikatu albo przejścia na token.
- To samo przypomnienie dla tokenów z datą ważności w treści (człon `exp`, tokeny wydawane od 2027 r.): token działa do końca tego dnia, a pigułka mówi „Token do DD.MM”. Przy kilku firmach przełącznik pokazuje przy firmie pomarańczową (kończy się) albo czerwoną (wygasło) kłódkę, więc widać to bez przełączania. Tokeny bez tej daty nie dostają przypomnienia; gdy wygasną, KSeF odrzuci logowanie i popup poprosi o nowy token.
- W ustawieniach przy każdej firmie jest kłódka logowania: szara, gdy wszystko gra, pomarańczowa z „!” przed końcem ważności certyfikatu albo tokenu, czerwona z „!”, gdy KSeF odrzucił logowanie albo ważność się skończyła. Dymek (po najechaniu albo z klawiatury) mówi, czym firma się loguje i do kiedy, a kliknięcie otwiera kreator.
- W nagłówku popupu widać, czy KSeF odpowiada: „KSeF działa” albo „Brak połączenia od HH:MM”, a po najechaniu myszą czas ostatniej odpowiedzi i przyczynę błędu. Wskaźnik korzysta wyłącznie z zapytań, które rozszerzenie i tak wysyła do KSeF; błędy logowania nie są traktowane jako awaria.
- Interwał sprawdzania co 15 albo co 30 minut, w ustawieniach i w kreatorze. Częściej MF nie zaleca odpytywać KSeF. Domyślnie nadal co godzinę.

### Poprawione

- Opis powiadomień w ustawieniach mówi „Nowe faktury i przypomnienia o logowaniu”, bo powiadomienia przypominają też o końcu ważności tokenu i certyfikatu.
- Po wykorzystaniu limitu zapytań do KSeF popup pokazuje „Wykorzystano limit zapytań”, a zamiast „Sprawdź teraz” jest wyłączony przycisk z odliczaniem do sprawdzenia, które przyjdzie samo („Ponowne sprawdzenie za 11:42”). Wcześniej kliknięcie kasowało to oczekiwanie i pytało KSeF od nowa. Po przerwie faktury sprawdzają się od razu, a nie dopiero po pełnym interwale.
- Popup po odrzuceniu tokenu: token innej firmy jest od razu odrzucany z wyjaśnieniem, a komunikaty o błędach (np. zły PIN) są wreszcie widoczne. Wcześniej token innej firmy przechodził bez słowa i niczego nie naprawiał.
- Przy kilku firmach widok odrzuconego logowania mówi, której firmy dotyczy, i ma ten sam przełącznik firm co lista faktur, więc łatwo przejść do pozostałych, które działają normalnie. Odrzucona firma ma na nim znak „!”.
- Firefox, Zen: przy wpisywaniu PIN-u w kreatorze przeglądarka nie podsuwa już wygenerowanego hasła.

### Usunięte

- Ustawienie „Nowe przez ostatnie”. Od 1.2.0 liczyło się tylko przy dodaniu NIP-u; teraz zawsze jest to bieżący miesiąc, a każda późniejsza faktura i tak trafia do „Nowych”.

## [1.2.1] - 2026-12-17

### Poprawione

- Kreator przyjmuje tokeny KSeF w formacie, który Ministerstwo Finansów wprowadza od 1 stycznia 2027 r. Wersja 1.2.0 uznaje je za niekompletne i nie pozwala dodać firmy.
- Gdy token zawiera datę ważności, kreator ją pokazuje.
- Gdy KSeF odrzuci token, kreator i popup podają powód z KSeF i co z nim zrobić. Wcześniej komunikat zawsze mówił o tokenie unieważnionym lub wygasłym, także gdy token był źle skopiowany.
- Z kreatora znikła informacja, że tokeny działają tylko do 31.12.2026. Ministerstwo Finansów planuje je utrzymać, z terminem ważności.

## [1.2.0] - 2026-12-17

### Poprawione

- Rozszerzenie pobiera wszystkie faktury, a nie tylko pierwszych 10 z każdego sprawdzenia. Przy wielu fakturach część z nich nie pojawiała się w popupie.
- Faktura wystawiona kilka dni wcześniej, a wysłana do KSeF po ostatnim sprawdzeniu, nie jest już pomijana. Rozszerzenie sprawdza datę zapisu faktury w KSeF zamiast daty wystawienia, tak jak zaleca Ministerstwo Finansów.
- Po aktualizacji pierwsze sprawdzenie przegląda ostatnie 100 dni i pokazuje jako nowe faktury, które wcześniej zostały pominięte.
- Na liście faktur widać numer faktury, a data to data wystawienia (wcześniej numer był pusty, a data była datą przyjęcia w KSeF). Zapisane już faktury zostaną uzupełnione przy pierwszym sprawdzeniu.
- Firefox: błąd „Unexpected property "requireInteraction"” nie przerywa już sprawdzania, a po wpisaniu PIN-u rozszerzenie nie prosi o niego w kółko (#2). Powiadomienie, którego nie da się pokazać, nie zatrzymuje pobierania faktur.
- Sprawdzanie faktur nie staje po cichu po tygodniu. Gdy potrzebny jest PIN, plakietka pokazuje „PIN”. Wpisanie PIN-u odnawia sesję KSeF, a dzień przed jej końcem przychodzi przypomnienie.
- Wpisanie PIN-u od razu sprawdza faktury dla wszystkich NIP-ów, a błędny PIN zawsze kończy się komunikatem o błędnym PIN-ie.
- Nowy token po unieważnieniu musi pasować do PIN-u pozostałych NIP-ów i jest od razu sprawdzany w KSeF.
- Błąd „'dateRange' must not exceed 3 months” (#1) nie występuje: KSeF przyjmuje teraz zakres do 100 dni i tyle rozszerzenie pobiera.
- Po wybudzeniu komputera albo chwilowym braku sieci rozszerzenie próbuje ponownie po 1, 5 i 15 minutach, a nie dopiero po godzinie lub kilku. Popup pokazuje wtedy „Brak połączenia”, a dziennik błędów nie zapełnia się wpisami „Failed to fetch”.
- Błędy z KSeF są w dzienniku czytelne: opis zamiast surowej odpowiedzi serwera.
- Nowa faktura nie pojawia się już jednocześnie w „Nowych” i „Wcześniejszych”, a ukryte faktury nie wracają na listę przy kolejnym sprawdzeniu.
- Oznaczenie faktury w trakcie sprawdzania nie ginie, a „Sprawdź teraz” nie dubluje trwającego sprawdzania.
- Licznik na ikonie nie znika po aktualizacji rozszerzenia.
- Poprawny PIN otwiera listę także wtedy, gdy nie ma połączenia z KSeF. Wcześniej pola na PIN potrafiły się wyczyścić bez żadnego komunikatu, jakby PIN był błędny.
- Gdy sesja kończy się dla kilku firm naraz, przychodzi jedno powiadomienie o PIN-ie, a nie osobne dla każdej.
- „Odśwież archiwum” nie oznacza już przejrzanych faktur jako nowych. Ukryte faktury wracają do „Wcześniejszych”.
- Nieudane „Odśwież archiwum” pokazuje powód błędu. Wcześniej komunikat był niewidoczny.
- Plakietka „!” pojawia się od razu po odrzuceniu tokenu przez KSeF.
- Powiadomienie o błędzie połączenia przychodzi tylko przy włączonych powiadomieniach i raz, a nie przy każdej próbie.
- Nazwa firmy znów uzupełnia się sama przy dodawaniu NIP-u. Ministerstwo Finansów przeniosło Białą Listę pod nowy adres i wyłączyło stary. Rozszerzenie nie potrzebuje już do tego osobnego uprawnienia.

### Dodane

- Lista faktur blokuje się PIN-em, gdy komputer jest bezczynny przez 30 minut (w ustawieniach do wyboru 15 minut, 30 minut, 1 godzina lub 4 godziny), po zablokowaniu ekranu (Chrome) i po zamknięciu przeglądarki. Licznik na ikonie i sprawdzanie faktur działają bez PIN-u. Powiadomienie przy zablokowanej liście podaje samą liczbę nowych faktur. Wymaga uprawnienia `idle`, przeglądarka nie pyta o nie osobno.

### Zmienione

- Wymagany Chrome 103 lub nowszy (wcześniej opis podawał 88, ale rozszerzenie na tak starej wersji nie działało).
- Kliknięcie powiadomienia otwiera listę faktur firmy, której dotyczy. W Brave na Windows może nie działać, bo przeglądarka nie przekazuje kliknięcia rozszerzeniu. Wtedy wystarczy kliknąć ikonę.
- Liczby faktur odmieniają się poprawnie („2 nieprzejrzane”, „22 nowe faktury”). Z nagłówka zniknął napis „PRD”.
- Polityka prywatności, README i opisy w sklepach mówią dokładnie, co jest szyfrowane, co chroni PIN i z jakimi serwerami łączy się rozszerzenie, także o Białej Liście.
- Ustawienia zapisują się od razu po zmianie, bez przycisku „Zapisz”. Główną akcją w ustawieniach jest „Odśwież archiwum”.

## [1.1.1] - 2026-04-21

### Zmienione

- Usunięto uprawnienia do środowisk demo i testowego KSeF, bo rozszerzenie łączy się tylko z produkcją.
- Firefox: wymagana wersja co najmniej 142.
- Listy w popupie są budowane bez `innerHTML`.
- Polityka prywatności i README nie zakładają jednej przeglądarki.

## [1.1.0] - 2026-04-20

### Dodane

- **Wiele NIP-ów:** kilka firm w jednym rozszerzeniu, z jednym PIN-em. Każdy NIP jest sprawdzany o innej porze, plakietka sumuje nowe faktury ze wszystkich. Przełącznik firm jest u góry popupu, a dodawanie i usuwanie NIP-ów w ustawieniach.
- Numer NIP w podpowiedzi przy nazwie firmy.

### Zmienione

- Ustawienia zaczynają się od listy NIP-ów. Usunięto wybór środowiska i sekcję bezpieczeństwa.
- Popup ma stałą wysokość: nie skacze przy przełączaniu widoków, a komunikaty nie przesuwają listy.
- Usunięcie NIP-u wymaga potwierdzenia w oknie dialogowym.
- Nieaktywne widoki są niedostępne dla klawiatury i czytników ekranu (`inert`).

## [1.0.3] - 2026-04-12

### Dodane

- **Firefox:** wersja dla Firefoksa (i Zen) w Firefox Add-ons.
- „Nowe” pokazują po 10 faktur, z przyciskiem „Pokaż kolejne”. „Wcześniejsze” znikają po 90 dniach zamiast po przekroczeniu limitu liczby.
- Nagłówki grup przyklejone przy przewijaniu. Kliknięcie nagłówka przewija do grupy, strzałka zwija ją.
- Obsługa czytników ekranu w popupie i kreatorze: etykiety, komunikaty na żywo, pułapka fokusu w oknach dialogowych, obsługa klawiaturą.

## [1.0.2] - 2026-03-27

### Poprawione

- Sesja w KSeF odświeża się w tle. Wcześniej popup prosił o PIN mniej więcej co 15 minut.
- Błędny PIN nie kasuje już zapisanej sesji.
- „Sprawdź teraz” zgłasza prawdziwy wynik sprawdzenia.

### Zmienione

- PIN jest zawsze weryfikowany kryptograficznie. Po 5 błędnych próbach następuje 30 sekund blokady z odliczaniem.
- Krótko żyjący token dostępu jest trzymany tylko w pamięci przeglądarki, a nie na dysku.
- Błąd 401/403 przy odświeżaniu sesji nie jest ponawiany.

## [1.0.1] - 2026-03-18

### Dodane

- Data wygenerowania tokenu w pierwszym kroku kreatora.
- Nazwa firmy do edycji w kreatorze i ustawieniach.
- Opcja włączenia powiadomień na końcu kreatora.

### Poprawione

- Sprawdzanie faktur zaraz po starcie przeglądarki, a nie dopiero przy następnym alarmie.
- Sprawdzanie w tle działa po zamknięciu popupu: odszyfrowany token jest trzymany w pamięci przeglądarki do jej zamknięcia.
- Prawidłowy czas ważności sesji.

## [1.0.0] - 2026-03-10

Pierwsze wydanie w Chrome Web Store:

- sprawdzanie faktur zakupowych w KSeF co godzinę,
- plakietka z liczbą nowych faktur i powiadomienia,
- lista „Nowe” i „Wcześniejsze” z cofaniem akcji,
- token KSeF zaszyfrowany 4-cyfrowym PIN-em.

[Niewydane]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v2.0.0...HEAD
[2.0.0]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.2.1...v2.0.0
[1.2.1]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.0.3...v1.1.0
[1.0.3]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/olaf-wilkosz/ksef-monitor/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/olaf-wilkosz/ksef-monitor/releases/tag/v1.0.0
