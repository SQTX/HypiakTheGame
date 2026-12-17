# Kolejna edycja: zablokowane kategorie i piosenki inaczej punktowane — projekt

Data: 2026-12-17 · Status: zatwierdzony przez twórcę w rozmowie · Uzupełnia [projekt gry](2026-11-27-hypiak-game-design.md)

## Po co
Kolejne gry w tym samym gronie nie mają być powtórką poprzednich.

## Zakładka admina „Kolejna edycja” (D18)

**Zablokowane kategorie — słowa kluczowe**
- Słowo blokuje każdą kategorię, która ma je w nazwie („wesel” → „Na wesele”, „Weselne hity”). Wielkość liter, polskie znaki i interpunkcja bez znaczenia. Słowo: 3–40 znaków.
- Gracz widzi listę słów przy zgłaszaniu; przy próbie dostaje komunikat, które słowo przeszkadza.
- Edycja przed startem i w trakcie zgłaszania kategorii. Słowa zostają po resecie.
- Kategorie zgłoszone, zanim dodano słowo, zostają (gracz może zapisać resztę); panel je wypisuje, admin odrzuca ręcznie.

**Piosenki inaczej punktowane — osobno dla każdej wybranej kategorii**
- Admin oznacza piosenkę (wyszukiwarka, wpis ręczny albo lista z poprzednich edycji) i mnożnik 0–2, domyślnie 0,5. Oznaczenie nie dodaje piosenki do gry.
- Edycja od wyboru kategorii do końca zgłaszania piosenek.
- Rozpoznawanie po tytule i pierwszym wykonawcy, więc obejmuje inne wydania (remaster, live, wersja radiowa), ale nie remiksy.
- Punkty piosenki × mnożnik, przed ustaleniem miejsc i podziałem wspólnej piosenki.
- Gracz widzi „punkty × 0,5” przy wyszukiwaniu i przy swojej wybranej piosence. **W głosowaniu oznaczenia nie ma.** W wynikach, CSV i gali jest.

**Archiwum**
- Reset gry w fazie „zakończona” zapisuje edycję: piosenki, kategorie, zgłaszających, miejsca i punkty. Widzi ją tylko admin. Edycję (np. próbną) można usunąć z archiwum. Reset w innej fazie nic nie archiwizuje.

## Poza zakresem
Tryby gry, kategorie wpisane z góry, dodawanie piosenek przez admina do konkursu, import list spoza gry.

## Warianty
1. **Mnożnik liczony z osobnej tabeli przy liczeniu wyników (wybrany)** — jedno miejsce liczenia, głosy zostają surowe, zmiana mnożnika nie rusza danych graczy.
2. Mnożnik zapisany przy zgłoszeniu gracza — zmiana przez admina wymagałaby poprawiania zgłoszeń.
