# Gala wyników na żywo — projekt

Data: 2026-12-17 · Status: zatwierdzony przez twórcę w rozmowie · Uzupełnia [projekt gry](2026-11-27-hypiak-game-design.md)

## Po co
Wszyscy gracze mają przeżyć ogłoszenie wyników razem, jak finał Eurowizji — także zdalnie, każdy na swoim ekranie.

**D17 (zmienia D11, S10 i anty-cel nr 1):** gracze widzą wyniki, ale dopiero w trakcie gali i tylko to, co już odsłonięto.

## Jak to działa
- **Start:** termin „Ogłoszenie wyników” z harmonogramu. Odliczanie dobiega zera i gala rusza u każdego zalogowanego.
- **Na żywo:** bieżący moment wynika wyłącznie z zegara serwera. Spóźniony i odświeżający trafiają w bieżący moment. Bez pauzy i przewijania.
- **Kategoria (ok. 30 s):** nazwa → miejsca 5 i 4 → brąz (3) → srebro (2) → złoto (1) → tabela: punkty rosną, belki zamieniają się miejscami.
- **Odsłonięcie:** miejsce, okładka, tytuł, autor, kto zgłosił, punkty.
- **Tabela:** kolorowe belki z nazwą i sumą punktów; każdy gracz ma stały kolor, start od 0. Doliczają się też miejsca od 6. w dół, bez pokazywania piosenek.
- **Remisy:** to samo miejsce odsłania się razem (1, 1, 3); etap bez piosenek jest pomijany. Wspólna piosenka: widać wszystkich zgłaszających, punkty dzielone jak dotąd.
- **Finał:** podium graczy 3 → 2 → 1.
- **Po gali:** gracze na stałe widzą podium, końcową tabelę i piosenki z każdej kategorii.
- **Telefon:** piosenki nad tabelą; w chwili doliczania punktów i w finale tabela/podium wchodzi na górę.

## Nie-cele i anty-cele
- Bez dźwięku, odsłuchu, czatu, pauzy i sterowania przez admina. Panel admina bez zmian (admin może znać wyniki wcześniej, D13).
- Porażka: ktokolwiek widzi nieodsłonięty wynik (ekran, odpowiedź serwera); ktoś zostaje na zawieszonym ekranie.

## Warianty
1. **Zegar serwera + pytanie o następny etap w chwili jego odsłonięcia (wybrany)** — zwykłe żądania HTTP, przeżywa restart serwera, spóźnieni sami wskakują. Przesunięcie między ekranami: ułamek sekundy.
2. WebSocket / SSE — równie szybko, ale stałe połączenia, wznawianie i konfiguracja nginx.
3. Cały scenariusz wysłany z góry — najpłynniej, ale wyniki da się podejrzeć w przeglądarce.

## Decyzje budującego
- Ręczne zamknięcie gry przez admina po terminie ogłoszenia nie uruchamia gali: odliczania nie ma, dopóki admin nie ustawi nowego terminu.
- Przesunięcie terminu na później (także w trakcie) wraca do odliczania — tak powtarza się próbę lub przekłada galę.
- Kategorie bez piosenek są pomijane; brak kategorii z piosenkami = komunikat zamiast gali.
- Kolejność kategorii jak w panelu. Dezaktywowani gracze, których piosenki grały, są w tabeli (B11).
