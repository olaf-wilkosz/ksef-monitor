# KSeF Monitor

![Wersja](https://img.shields.io/github/manifest-json/v/olaf-wilkosz/ksef-monitor?filename=extension%2Fmanifest.json&branch=main&color=013f71&label=wersja) ![Licencja](https://img.shields.io/badge/licencja-MIT-green) ![Chrome](https://img.shields.io/badge/Chrome-103%2B-yellow) ![Firefox](https://img.shields.io/badge/Firefox-142%2B-orange)

Rozszerzenie przeglądarki, które monitoruje nowe faktury zakupowe w Krajowym Systemie e-Faktur i powiadamia Cię, gdy pojawi się coś nowego – bez logowania do portalu.

[![Dostępne w Chrome Web Store](store/cws-badge.png)](https://chromewebstore.google.com/detail/ksef-monitor/adfieckbhbajegaomloplmkiimcgamgk)
[![Get the Add-on for Firefox](store/amo-badge.png)](https://addons.mozilla.org/pl/firefox/addon/ksef-monitor/)

<br><img src="store/screenshots/promo-1400x560.png" width="900" alt="KSeF Monitor – monitoruj faktury w tle">

---

## Co robi

- Sprawdza KSeF w tle tak często, jak wybierzesz: od 15 minut do raz dziennie
- Pokazuje liczbę nieprzejrzanych faktur na ikonie w pasku przeglądarki
- Wyświetla listę nowych faktur z nazwą wystawcy, numerem i kwotą
- Wysyła powiadomienie push, gdy przyjdzie nowa faktura (opcjonalnie)
- Obsługuje **wiele NIP-ów** – przełączaj między działalnościami jednym kliknięciem
- Loguje się **tokenem albo certyfikatem KSeF** i przypomina, zanim stracą ważność

<br><img src="store/screenshots/screenshot-5.png" width="900" alt="Działa z Krajowym Systemem e-Faktur – KSeF API 2.0">

---

## Wymagania

- Przeglądarka Chrome, Edge lub Brave (wersja 103+) albo Firefox (wersja 142+)
- Token KSeF z uprawnieniem **„przeglądanie faktur"** – wygenerujesz go w [portalu KSeF](https://ksef.podatki.gov.pl) w zakładce _Zarządzaj tokenami_
- albo certyfikat KSeF (od wersji 2.0.0): pliki `.crt` i `.key` z zakładki _Certyfikaty_ w portalu, z przeznaczeniem „Uwierzytelnienie w systemie KSeF"

---

## Instalacja

### Ze sklepu Chrome Web Store

Kliknij **Dodaj do Chrome** na [stronie rozszerzenia](https://chromewebstore.google.com/detail/ksef-monitor/adfieckbhbajegaomloplmkiimcgamgk).

### Firefox Add-ons (AMO)

Kliknij **Dodaj do Firefox** na [stronie rozszerzenia](https://addons.mozilla.org/pl/firefox/addon/ksef-monitor/).

### Ręcznie (tryb deweloperski)

1. Pobierz i rozpakuj archiwum ZIP z rozszerzeniem
2. Otwórz `chrome://extensions` w przeglądarce
3. Włącz **Tryb dewelopera** (przełącznik w prawym górnym rogu)
4. Kliknij **Załaduj rozpakowane** i wskaż folder `extension/`
5. Ikona KSeF Monitor pojawi się w pasku – kliknij ją i przejdź przez konfigurację

---

## Pierwsze uruchomienie

Po kliknięciu ikony pojawi się kreator w 3 krokach:

**Krok 1 – Logowanie**
Wybierz token albo certyfikat KSeF; po wyborze pojawiają się pola tej metody, a wybór możesz zmienić. Przy tokenie NIP i nazwa firmy zostaną odczytane automatycznie. Przy certyfikacie wskaż pliki `.crt` i `.key`, wpisz hasło do klucza i NIP firmy.

**Krok 2 – PIN**
Ustaw PIN – to hasło, którym rozszerzenie szyfruje token lub certyfikat lokalnie. Zapamiętaj go, bo odblokowuje też listę faktur. Jeden PIN obejmuje wszystkie NIP-y.

**Krok 3 – Test połączenia**
Rozszerzenie sprawdza, czy logowanie działa, i pobiera listę ostatnich faktur jako punkt wyjścia.

<br><img src="store/screenshots/screenshot-2.png" width="900" alt="Kreator: logowanie tokenem albo certyfikatem KSeF">

---

## Codzienne użycie

<br><img src="store/screenshots/screenshot-1.png" width="900" alt="Lista faktur w KSeF Monitor"><br><br>

**Ikona w pasku** pokazuje liczbę faktur wymagających uwagi. Kliknij ją by otworzyć listę.

**Lista faktur** jest podzielona na dwie sekcje:

- **Nowe** – faktury, których jeszcze nie przejrzałeś, pogrubione. Przy dodaniu NIP-u trafiają tu faktury od początku bieżącego miesiąca, a potem każda nowa
- **Wcześniejsze** – starsze faktury zachowane jako kontekst

**Akcje na fakturze:**

- `✓` – oznacz jako przejrzaną (znika z licznika)
- `★` – przenieś z powrotem do nowych
- `✕` – ukryj z listy
- `↗` – otwórz portal KSeF (numer KSeF faktury trafia do schowka)

Po oznaczeniu możesz cofnąć akcję przez **Cofnij** (masz 4 sekundy).

**Sprawdź teraz** – wymusza natychmiastowe pobranie faktur poza harmonogramem. Gdy limit zapytań KSeF się wyczerpie, przycisk odlicza czas do sprawdzenia, które przyjdzie samo.

### Wiele NIP-ów

Jeśli prowadzisz kilka działalności, możesz dodać token albo certyfikat dla każdego NIP-u. Przełącznik w głównym widoku pozwala błyskawicznie zmieniać kontekst, a kłódka przy nazwie firmy ostrzega, że jej logowanie wkrótce wygaśnie. Każdy NIP ma niezależne faktury i historię, a jeden PIN zabezpiecza je wszystkie.

---

## Ustawienia

Otwórz rozszerzenie → ikona ⚙️ obok przycisku „Sprawdź teraz”.

<br><img src="store/screenshots/screenshot-3.png" width="900" alt="Przypomnienie o końcu ważności certyfikatu i kłódka przy firmie"><br>

| Ustawienie           | Opis                                                                   |
| -------------------- | ---------------------------------------------------------------------- |
| Podpięte NIP-y       | Lista kont; edycja nazwy firmy, logowanie, dodawanie i usuwanie NIP-ów |
| Interwał sprawdzania | Jak często rozszerzenie sprawdza KSeF: od 15 minut do raz dziennie     |
| Blokuj listę PIN-em  | Po jakiej bezczynności komputera lista wymaga PIN-u                    |
| Powiadomienia push   | Powiadomienia o nowych fakturach i przypomnienia o logowaniu           |
| Odśwież archiwum     | Uzupełnia listę z ostatnich 100 dni, przywraca też ukryte              |

Kłódka przy NIP-ie mówi, czym firma się loguje i do kiedy. Pomarańczowa ostrzega przed końcem ważności, czerwona – że logowanie już nie działa. Kliknięcie otwiera kreator zmiany tokenu albo certyfikatu.

---

## Bezpieczeństwo

<br><img src="store/screenshots/screenshot-4.png" width="900" alt="Bezpieczeństwo – dane zostają na Twoim komputerze"><br><br>

Token KSeF albo certyfikat z kluczem jest **szyfrowany lokalnie** algorytmem AES-256-GCM. Klucz szyfrowania pochodzi z Twojego PIN-u – rozszerzenie nigdy go nie zapisuje. Hasła do klucza certyfikatu rozszerzenie też nie zapisuje.

PIN chroni listę faktur przed przypadkowym podglądem: lista blokuje się, gdy komputer jest bezczynny. Nie zabezpiecza przed kimś, kto ma dostęp do profilu przeglądarki na Twoim komputerze, bo lista faktur i sesja KSeF (do 7 dni) są zapisane lokalnie bez szyfrowania.

Rozszerzenie łączy się tylko z serwerami Ministerstwa Finansów: `api.ksef.mf.gov.pl` (faktury) i `wykazpodatnikowvat.mf.gov.pl` (Biała Lista, jedno zapytanie o nazwę firmy przy dodawaniu NIP-u).

---

## Często zadawane pytania

**Czy muszę być cały czas zalogowany do portalu KSeF?**
Nie. Rozszerzenie loguje się samo tokenem albo certyfikatem i sprawdza faktury w tle, także gdy lista jest zablokowana.

**Kiedy potrzebny jest PIN?**
Żeby zobaczyć listę po bezczynności komputera (domyślnie 30 minut) albo po ponownym uruchomieniu przeglądarki. Sprawdzanie i licznik na ikonie działają bez PIN-u do 7 dni od ostatniego logowania do KSeF. Dzień przed końcem przychodzi przypomnienie (jeśli powiadomienia są włączone), a potem na ikonie pojawia się „PIN”. Wpisanie PIN-u odnawia te 7 dni.

**Dlaczego nie widzę faktur starszych niż X dni?**
KSeF pozwala pobrać listę z ostatnich 100 dni i tyle pokazuje rozszerzenie. Starsze faktury znajdziesz w portalu KSeF.

**Token czy certyfikat?**
Token można ograniczyć do samego „przeglądania faktur”, a to wszystko, czego rozszerzenie potrzebuje. Certyfikat daje wszystkie uprawnienia jego właściciela, np. także wystawianie faktur, choć rozszerzenie tylko je odczytuje. Wybierz certyfikat, jeśli i tak go używasz albo nie możesz wygenerować tokenu. Certyfikat jest ważny najwyżej 2 lata, a token wydany od 2027 r. domyślnie 90 dni (najwyżej rok). Rozszerzenie przypomni o końcu jednego i drugiego 30, 7 i 1 dzień wcześniej; przy tokenie, jeśli ma datę ważności w treści.

**Zmieniłem token albo certyfikat w portalu KSeF. Co robię?**
Wejdź w ustawienia i kliknij kłódkę przy NIP-ie. Kreator przyjmie nowy token albo certyfikat tej firmy, a faktury i oznaczenia zostaną. Gdy KSeF odrzuci logowanie, popup sam poprosi o nowe dane: nowy token wkleisz od razu w popupie, a kreator otworzysz przyciskiem pod spodem.

**Czy rozszerzenie działa na Firefoksie?**
Tak, od wersji 1.0.3 KSeF Monitor jest dostępny również w Firefox Add-ons.

---

## Zgłaszanie błędów

Jeśli coś nie działa, przed zgłoszeniem sprawdź **Logi błędów** (Ustawienia ⚙️ → Pomoc) – tam znajdziesz szczegóły ostatnich błędów komunikacji z KSeF.

Zgłoszenia przyjmujemy przez [Issues na GitHubie](https://github.com/olaf-wilkosz/ksef-monitor/issues) lub e-mailem na [ksef-monitor@pm.me](mailto:ksef-monitor@pm.me).

Pytania o instalację i działanie oraz pomysły na nowe funkcje zadawaj w [Discussions na GitHubie](https://github.com/olaf-wilkosz/ksef-monitor/discussions) (Ustawienia ⚙️ → Pomoc). Odpowiedzi zostają widoczne dla innych użytkowników.

---

## Prywatność

Rozszerzenie nie zbiera żadnych danych analitycznych. Wszystkie dane (token lub certyfikat, faktury, konfiguracja) są przechowywane wyłącznie lokalnie w przeglądarce. Rozszerzenie łączy się tylko z serwerami Ministerstwa Finansów.

Pełna [polityka prywatności](https://olaf-wilkosz.github.io/ksef-monitor/privacy-policy.html).
