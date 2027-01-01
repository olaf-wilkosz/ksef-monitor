# Wydanie wersji

Lista kroków do każdego wydania. Punkty oznaczone (auto) sprawdza `npm run check` w CI, a przy tagu workflow wydania sprawdza też zgodność tagu z wersją i pustą sekcję „Niewydane”.

## 1. PR „Release vX.Y.Z”

- [ ] (auto) Ta sama wersja w `extension/manifest.json`, `package.json` i nagłówku `CHANGELOG.md`.
- [ ] (auto) Sekcja `[Niewydane]` w CHANGELOG zamieniona na `[X.Y.Z] - RRRR-MM-DD`, a link porównania na dole zaktualizowany.
- [ ] Zmiany API MF od poprzedniego wydania: przejrzeć [api-changelog.md](https://github.com/CIRFMF/ksef-docs/blob/main/api-changelog.md) i sprawdzić, czy coś dotyczy rozszerzenia (wycofywane adresy, nowe pola, limity).
- [ ] README: wymagania, minimalne wersje przeglądarek, FAQ, zrzuty, jeśli zmienił się UI albo zachowanie.
- [ ] Polityka prywatności (`docs/privacy-policy.html`), jeśli zmieniły się uprawnienia, hosty, przechowywane dane albo ich zabezpieczenie.
- [ ] `store/listing.md`, jeśli zmieniły się funkcje.
- [ ] Manifest `gecko`: `strict_min_version` i `data_collection_permissions`, jeśli zmieniło się API albo dane.
- [ ] Nowe uprawnienie z ostrzeżeniem? Chrome wyłączy rozszerzenie u użytkowników do czasu akceptacji. Trzeba to opisać w CHANGELOG i rozważyć, czy jest konieczne.
- [ ] Test ręczny: Brave (rozpakowane z `extension/`) i Zen (`dist/firefox/`). Po wydaniu jeszcze Chrome z wersją ze sklepu.

## 2. Tag i automat

Po scaleniu PR:

```powershell
git switch main
git pull
git tag vX.Y.Z
git push origin vX.Y.Z
```

Workflow `release.yml` buduje ZIP-y Chrome i Firefox, tworzy wydanie na GitHubie i wysyła paczkę do AMO (`web-ext sign`, sekrety `AMO_ISSUER` i `AMO_SECRET`).

- [ ] Notatki wydania na GitHubie: wkleić sekcję z CHANGELOG.
- [ ] AMO: workflow nie wysyła notatek wydania ani notatek dla recenzenta. Jeśli są potrzebne, trzeba je uzupełnić ręcznie w panelu. Sprawdzić, czy wersja przeszła automatyczną weryfikację (zwykle kilka godzin).

## 3. Chrome Web Store (ręcznie)

Panel dewelopera, Pakiet, Prześlij nowy pakiet, wybrać ZIP Chrome z wydania na GitHubie.

- [ ] Opis z `store/listing.md`, jeśli zmieniły się funkcje.
- [ ] Zakładka Prywatność: uzasadnienia uprawnień i deklaracje danych, jeśli zmieniły się uprawnienia albo dane.
- [ ] Grafiki, jeśli zmienił się UI: `npm run store:images` robi zrzuty popupu i kreatora na przykładowych danych i renderuje slajdy (źródła HTML w `store/screenshots/`). Do sklepów idą pliki `*-store.png`: zrzuty 1280×800, kafelki 440×280 i 1400×560, 24 bity bez kanału alfa.
- [ ] Wysłać do recenzji. Trwa zwykle 1–7 dni, w święta dłużej. Póki wersja jest w recenzji, nie da się wgrać kolejnej. Można ją wycofać z recenzji, ale czekamy, chyba że trzeba pilnie wydać poprawkę.

Czasy recenzji w CWS (od wysłania do publikacji):

| Wersja | Wysłana    | Opublikowana      | Uwagi                                                   |
| ------ | ---------- | ----------------- | ------------------------------------------------------- |
| 1.2.0  | 17.12.2026 | 18.12.2026, 06:56 | poniżej doby                                            |
| 1.2.1  | 18.12.2026 | 18.12.2026, 09:26 | kilka godzin, te same uprawnienia co 1.2.0              |
| 2.0.0  | 30.12.2026 | 31.12.2026, 10:37 | poniżej doby, mimo ostrzeżenia o uprawnieniach do hosta |

## 4. Po publikacji

- [ ] AMO: polityka prywatności jest tam wklejona ręcznie, więc trzeba ją zaktualizować, jeśli zmieniła się w `docs/`. Pole przyjmuje Markdown, a nie HTML: nagłówki pogrubione (`**1. Tytuł**`), punktory od `- `. Samo `1.` na początku wiersza tworzy osobną listę i każdy punkt dostaje numer 1. Po zapisaniu sprawdzić [publiczną stronę](https://addons.mozilla.org/en-US/firefox/addon/ksef-monitor/privacy/).
- [ ] Zgłoszenia na GitHubie naprawione w tej wersji: jeden komentarz z numerem wersji i prośbą o sprawdzenie, potem zamknięcie.
- [ ] Wiadomości do użytkowników, którzy zgłaszali problemy mailem.

## Adresy

- Chrome Web Store: https://chromewebstore.google.com/detail/ksef-monitor/adfieckbhbajegaomloplmkiimcgamgk
- Firefox Add-ons: https://addons.mozilla.org/pl/firefox/addon/ksef-monitor/ (gecko id `ksef-monitor@pm.me`)
- Polityka prywatności: https://olaf-wilkosz.github.io/ksef-monitor/privacy-policy.html

## Pułapki

- Adres polityki prywatności jest wpisany w obu sklepach. Przeniesienie jej na inną stronę wymaga przekierowania ze starego adresu.
- Odrzucona wysyłka do AMO nie zatrzymuje workflow, więc świeci on na zielono. Wynik jest w logu kroku „Submit to AMO”. Przy 1.2.0 AMO wymagało zaakceptowania nowej umowy na stronie kluczy API; potem wystarczyło ponowić workflow i jeszcze raz wkleić notatki wydania.
- Workflow działa w wersji z otagowanego commitu. Zmiany w `release.yml` dodane po tagu zadziałają dopiero przy następnym wydaniu.
- Testowy tag (np. `v1.0.3-test`) zostawia szkic wydania na GitHubie, który trzeba usunąć ręcznie.
- Wersja w manifeście to tylko cyfry i kropki, bez `-rc1`.
