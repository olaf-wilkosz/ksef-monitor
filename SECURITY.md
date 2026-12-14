# Bezpieczeństwo

## Zgłaszanie luk

Nie zakładaj publicznego zgłoszenia w sprawie bezpieczeństwa. Użyj prywatnego zgłoszenia na GitHubie:
[Zgłoś lukę](https://github.com/olaf-wilkosz/ksef-monitor/security/advisories/new).

Opisz, co znalazłeś, jak to odtworzyć i w której wersji rozszerzenia. Pierwsza odpowiedź przyjdzie w ciągu kilku dni.

## Zakres

Rozszerzenie przechowuje lokalnie token KSeF zaszyfrowany kluczem z 4-cyfrowego PIN-u, a także token odświeżający sesję KSeF. Szczególnie cenne są zgłoszenia o tym, jak te dane są przechowywane, przesyłane lub ujawniane (stronom, innym rozszerzeniom, w logach). Projekt i jego założone ograniczenia opisuje [docs/architecture.md](docs/architecture.md). PIN chroni listę faktur przed przypadkowym podglądem na prywatnym komputerze, a nie przed kimś z dostępem do profilu przeglądarki.

## Wspierane wersje

Poprawki trafiają tylko do najnowszego wydania.
