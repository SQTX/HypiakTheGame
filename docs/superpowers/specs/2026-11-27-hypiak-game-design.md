# Hypiak The Game — projekt gry

Data: 2026-11-27 · Status: do akceptacji (po recenzji)

Oznaczenia: **D#** — decyzja ustalona z twórcami, **S#** — sugestia przyjęta przez twórców,
**B#** — decyzja budującego (do sprawdzenia przy czytaniu), **P#** — pytanie otwarte.

## 1. Po co to jest

Prywatna gra muzyczna dla zamkniętej grupy znajomych (8–12 osób). Gracze wspólnie wymyślają
kategorie muzyczne, wybierają najlepsze, dopasowują do nich piosenki i głosują rankingiem.
Każdy etap trwa około tygodnia, więc gra toczy się „w tle” przez kilka tygodni, głównie z telefonu.
Wyniki zna tylko organizator (admin) — gracze dowiadują się ich poza aplikacją
(np. na wspólnym spotkaniu), aplikacja tylko odlicza do tego momentu.

### Cele
- Prosta, czytelna gra przez przeglądarkę, dostępna z internetu (VPS OVH, adres IP / domena).
- Pięć faz z terminami, które przełączają się same.
- Wygodne wyszukiwanie piosenek z bazy Spotify.
- Pełna kontrola adminów: konta, terminy, moderacja, wybór dodatkowych kategorii, wyniki, eksport CSV.

### Nie-cele
- Odsłuch piosenek (D3).
- Rejestracja otwarta dla każdego — konta zakłada admin (D1).
- Wiele równoległych gier / historia edycji — gra jednorazowa (D12).
- Komunikacja w czasie rzeczywistym (WebSocket) — fazy trwają tygodnie (S2).
- Logowanie graczy kontem Spotify.

### Anty-cele (porażka, nawet jeśli „działa”)
- Gracz w jakikolwiek sposób widzi wyniki/punkty przed adminami — przez UI, API, kod strony czy odpowiedź sieciową (D11).
- Gracz traci zgłoszenia/głosy (np. po restarcie serwera).
- Gra niewygodna na telefonie (S11).

## 2. Ograniczenia
- Stos: HTML + CSS + czysty JavaScript w przeglądarce, Node.js 24 na serwerze (istniejący szkielet repo).
- Jeden proces Node na jednym VPS (PM2 + nginx, katalog `deploy/`).
- Dane w jednym pliku SQLite (S2), przez wbudowany moduł `node:sqlite` (bez kompilacji natywnej).
- 8–12 graczy + kilku adminów — brak wymagań wydajnościowych.
- Polski interfejs, strefa czasowa Europe/Warsaw.

## 3. Warianty budowy

| | Wariant | Za | Przeciw |
|---|---|---|---|
| **W1 (wybrany)** | Statyczne strony HTML/CSS + mały JS na stronę, JSON API w Express, SQLite | Zostaje przy stosie twórców; cała logika (fazy, punkty, ukrywanie wyników) w jednym miejscu na serwerze | Trochę ręcznego kodu do renderowania list w JS |
| W2 | Strony renderowane na serwerze (EJS) | Mniej JS w przeglądarce | Przeciąganie i wyszukiwarka i tak wymagają JS → dwa sposoby robienia tego samego |
| W3 | Framework (Vue/Svelte) + Vite | Wygoda przy dużej aplikacji | Przerost przy kilku ekranach, odejście od czystego HTML/CSS/JS |

Odrzucone: zapis w plikach JSON zamiast bazy (ryzyko uszkodzenia przy równoczesnych zapisach przez tygodnie).

Twórcy wybrali **W1**.

## 4. Zasady gry

### Role
- **Gracz** — loguje się loginem + 4-cyfrowym PIN-em (D1), bierze udział we wszystkich fazach.
- **Admin** — zwykłe konto gracza z flagą admina (D13): gra jak inni i ma dostęp do panelu admina.
  Widzi autorów kategorii i wszystkie zgłoszone piosenki (moderacja), ale **wyniki fazy 4 widzi dopiero po zapisaniu
  własnych rankingów we wszystkich kategoriach** (wcześniej panel wyników pokazuje tylko, kto już zagłosował).
  Wyniki fazy 2 (punkty kategorii) widzi dopiero od stanu 2a.

### Fazy (D2)

| # | Faza | Co robi gracz | Koniec fazy |
|---|---|---|---|
| 1 | Zgłaszanie kategorii | Zgłasza do N kategorii (D4; N = `categoriesPerPlayer`, domyślnie 3) | termin |
| 2 | Głosowanie na kategorie | Ocenia każdą cudzą kategorię: 0 / 1 / 3 (D5, P1=A) | termin → stan „wybór adminów” |
| 2a | Wybór adminów (stan przejściowy) | Widzi „trwa wybór kategorii” | admin zatwierdza listę |
| 3 | Zgłaszanie piosenek | Do każdej zakwalifikowanej kategorii wybiera N różnych piosenek (D6; N = `songsPerCategory`, domyślnie 1) | termin |
| 4 | Głosowanie na piosenki | W każdej kategorii układa ranking piosenek przeciąganiem | termin |
| 5 | Zamknięte | Widzi tylko „faza zakończona” + timer do daty ogłoszenia (D11, S10) | — |

**Zasady gry (D4, D6):** limity są konfigurowalne — admin ustawia je w panelu „Start gry” przed startem gry
(faza `setup`): kategorii na gracza `categoriesPerPlayer` (1–10, domyślnie 3) i piosenek na kategorię
`songsPerCategory` (1–5, domyślnie 1). Po starcie są zablokowane; nie można też zejść poniżej danych już zapisanych w bazie.

**Harmonogram (D14):** admin na starcie gry wpisuje terminy końca wszystkich faz (podpowiedź: każda kolejna +7 dni)
plus datę ogłoszenia wyników; każdy termin można później zmienić (kolejność dat jest walidowana).

**Przełączanie faz (S1):** każda faza kończy się w swoim terminie z harmonogramu. Serwer sam
przełącza fazę po terminie (sprawdzanie co minutę i przy każdym żądaniu). Admin może w każdej chwili
przełączyć fazę ręcznie albo przesunąć termin. Wyjątek: z fazy 2 przechodzimy do stanu 2a,
a faza 3 startuje dopiero, gdy admin zatwierdzi listę kategorii; jeśli zaplanowany termin fazy 3 już minął
lub jest za blisko, panel wymaga podania nowego (i ewentualnie przesunięcia kolejnych).

**B1** — w trakcie fazy gracz może zmieniać swoje zgłoszenia i głosy aż do terminu; liczy się stan na koniec fazy.

**B11 — zmiany adminów w trakcie gry (nic nie jest kasowane fizycznie):**
- Cofnięcie fazy zachowuje wszystkie zapisane dane (zgłoszenia, głosy, kwalifikację); gracze mogą je dalej edytować.
- Usunięcie kategorii = oznaczenie jako `rejected`; jej piosenki i rankingi przestają się liczyć, ale zostają w bazie.
- Usunięcie gracza = dezaktywacja (nie może się zalogować); jego dotychczasowe zgłoszenia i głosy zostają i się liczą.
- Duplikaty kategorii w fazie 1: admin usuwa jedną z nich (bez scalania); autor może zgłosić inną do końca fazy.
- Jeśli po zapisaniu rankingu zmieni się zestaw piosenek w kategorii, piosenki usunięte są pomijane, a nowe dopisywane na koniec; punkty liczone od nowa wg aktualnego X.

**B2** — kto nie zrobi czegoś w fazie (nie zgłosi, nie zagłosuje), nie jest blokowany — po prostu nie ma wkładu. Admin widzi w panelu, kto czego jeszcze nie zrobił.

### Faza 1 — kategorie
- Do `categoriesPerPlayer` kategorii na gracza (domyślnie 3; nazwa, maks. ~80 znaków; **B3** opcjonalny krótki opis, maks. ~200 znaków).
- Gracz widzi tylko swoje zgłoszenia.
- Admin może edytować / usuwać kategorie (moderacja, np. duplikaty).

### Faza 2 — głosowanie na kategorie
- Gracz widzi wszystkie kategorie poza własnymi (S4), **bez autorów** (**B4** — anonimowo, żeby oceniać pomysł, nie osobę).
- Każdej przypisuje 0, 1 lub 3 punkty, bez limitów (P1 = A). Domyślnie 0.
- Wynik kategorii = suma punktów.
- Kwalifikacja (D5):
  - od każdego gracza przechodzi jego najwyżej oceniona kategoria (nawet jeśli ma 0 pkt);
  - remis u gracza → wygrywa ta z większą liczbą „3”; dalej remis → rozstrzyga admin (S5);
  - admin dobiera dowolną liczbę dodatkowych kategorii z pozostałych.
- Admin w stanie 2a widzi tabelę: kategoria, autor, suma, liczba „3”/„1”, status (auto / remis / do wyboru), zaznacza dodatkowe i zatwierdza.

### Faza 3 — piosenki
- Dla każdej zakwalifikowanej kategorii gracz wyszukuje piosenki (Spotify) i wybiera `songsPerCategory` różnych (D6, domyślnie 1); każdą może zmienić lub usunąć do końca fazy.
- Dozwolone jest zgłoszenie piosenki do kategorii pochodzącej od siebie.
- **B5** — ta sama piosenka może być w kilku kategoriach (różne konteksty), także od tego samego gracza.
- Ta sama piosenka zgłoszona w jednej kategorii przez kilku graczy (porównanie po Spotify ID) — dozwolone; w głosowaniu występuje **raz**, a jej punkty dzielone są po równo między zgłaszających (D7, S8), z ułamkami (S7).
- Gracz nie widzi, co zgłosili inni (**B6**).

### Faza 4 — głosowanie na piosenki
- Dla każdej kategorii gracz dostaje listę piosenek bez autorów, bez własnej piosenki (S4).
  Jeśli jego piosenka jest „wspólna” (D7), też jest wyłączona. Przy N > 1 wyłączone są wszystkie jego piosenki z tej kategorii.
- Układa ranking przeciąganiem (dotyk na telefonie) i zapisuje. Kategorie można zapisywać osobno.
- **B7** — dopóki gracz nie zapisze rankingu w danej kategorii, jego głos w niej się nie liczy.
  Kolejność początkowa listy losowa (stała dla danego gracza), żeby nie faworyzować pozycji.
- Punktacja (D8, S6): X = liczba piosenek, które ten gracz ocenia w tej kategorii.
  - 1. miejsce: X + 2
  - 2. miejsce: X − 1, 3. miejsce: X − 2, … ostatnie: 1
  - Przykład X = 8: 10, 7, 6, 5, 4, 3, 2, 1. Przykład X = 1: 3. X = 2: 4, 1.
- Punkty piosenki w kategorii = suma od wszystkich głosujących.

### Faza 5 — zamknięte (D11, S10)

> **Zmiana 2026-12-17 (D17):** po odliczaniu rusza gala na żywo i gracze widzą wyniki — patrz [projekt gali](2026-12-17-gala-design.md).

- Gracz nie widzi żadnych danych gry: tylko komunikat o zakończeniu i timer do daty ogłoszenia ustawionej przez admina.
- Po upływie timera: „Wyniki ogłoszone” — nadal bez danych.

### Wyniki (tylko admin)
- Ranking piosenek w każdej kategorii (punkty, kto zgłosił, podział przy duplikatach).
- Ranking graczy = suma punktów (po podziale) wszystkich ich piosenek.
- Podgląd na żywo także w trakcie fazy 4 („proces zliczania”, D9) + kto już zagłosował.
- Eksport CSV (D12): kategorie z wynikami fazy 2, piosenki z punktami per kategoria, ranking graczy,
  surowe głosy obu głosowań. **B8** — kodowanie UTF-8 z BOM i separator `;` (otwiera się poprawnie w polskim Excelu).

## 5. Bezpieczeństwo i dostęp
- PIN przechowywany jawnie w bazie — admin musi go widzieć i zmieniać (S3). Świadome ryzyko przy grze dla znajomych; plik bazy z uprawnieniami tylko dla użytkownika aplikacji.
- **B9** — ochrona przed zgadywaniem PIN-u (10 000 kombinacji): po 5 błędnych próbach na login blokada 15 min + limit prób na IP.
- Sesja: losowy token w ciasteczku `HttpOnly`, `SameSite=Lax`, sesje w SQLite, ważność 30 dni.
- Każdy endpoint gracza sprawdza fazę i zwraca tylko dane dozwolone w tej fazie. Punkty i wyniki
  są liczone i zwracane wyłącznie przez endpointy admina (anty-cel nr 1).
- **D15** — gra działa po HTTP na samym adresie IP VPS (bez domeny, bez szyfrowania). Świadoma decyzja twórców: luźna gra, ryzyko akceptowane. Ciasteczko sesji bez flagi `Secure`. Jeśli kiedyś pojawi się domena — certbot jest już w skrypcie VPS.
- **D18 — kolejna edycja:** zablokowane słowa w kategoriach, mnożniki punktów dla oznaczonych piosenek, archiwum gier — patrz [projekt](2026-12-17-kolejna-edycja-design.md).
- **D16 — reset gry:** tylko admin, po wpisaniu `RESET`. Kasuje dane rozgrywki (kategorie, głosy, piosenki, rankingi,
  harmonogram, historię faz) i wraca do fazy `setup`; konta, PIN-y, sesje i zasady gry zostają. Przed kasowaniem serwer
  robi kopię bazy `backups/hypiak-przed-resetem-RRRR-MM-DD-GGmmss-<losowe>.db` (plik 0600, katalog 0700, nigdy nie
  nadpisuje istniejącej, zostaje 10 najnowszych). Do `setup` wraca się wyłącznie resetem (ręczna zmiana fazy na `setup` jest blokowana).
- Pierwsze konto admina zakładane komendą na serwerze: `npm run create-admin -- <login>` (wypisuje PIN).

## 6. Spotify (D3)
- Moduł `music` z jednym interfejsem: `search(query) → [{ spotifyId, title, artists, album, year, coverUrl }]`.
- Dwa dostawcy:
  - **mock** — ok. 60 przykładowych utworów (lorem ipsum / zmyślone nazwy), używany domyślnie;
  - **spotify** — Web API, flow *Client Credentials* (tylko klucze aplikacji na serwerze, gracze się nie logują), endpoint `/v1/search?type=track`, rynek PL, limit 10. Token cache'owany do wygaśnięcia. Włącza się, gdy w `.env` są `SPOTIFY_CLIENT_ID` i `SPOTIFY_CLIENT_SECRET`.
- Wyszukiwanie przez serwer (klucze nigdy w przeglądarce), w przeglądarce opóźnienie ~300 ms po pisaniu.
- Wybrany utwór zapisujemy w bazie jako kopię (tytuł, wykonawcy, okładka) — gra nie zależy później od API.
- Warunki i limity Spotify API zmieniają się — przed podłączeniem zweryfikować aktualne zasady trybu deweloperskiego.

## 7. Model danych (SQLite)

```
users            id, login UNIQUE, pin, display_name, is_admin, created_at
sessions         token PK, user_id, expires_at
login_attempts   login, ip, failed_count, locked_until
game             (jeden wiersz) phase, reveal_at, updated_at
phase_schedule   phase PK, ends_at                      (D14 — terminy wszystkich faz)
categories       id, author_id, name, description, status[submitted|auto|tie|extra|rejected], created_at
category_votes   voter_id, category_id, points ∈ {0,1,3}           PK(voter_id, category_id)
tracks           spotify_id PK, title, artists, album, year, cover_url
submissions      id, category_id, user_id, spotify_id, slot        UNIQUE(category_id, user_id, slot), UNIQUE(category_id, user_id, spotify_id)
song_rankings    voter_id, category_id, ranking (JSON: lista spotify_id), saved_at   PK(voter_id, category_id)
phase_log        id, from_phase, to_phase, by_user_id|NULL(auto), at
settings         key PK, value                      (D4/D6 — categoriesPerPlayer, songsPerCategory)
```

Fazy w kodzie: `categories_submit`, `categories_vote`, `categories_select`, `songs_submit`, `songs_vote`, `closed`.

Wyniki (punkty kategorii, piosenek, graczy) **liczone na żądanie** z głosów — nie przechowujemy ich osobno.
Logika punktacji w osobnym, czystym module (łatwe testy i późniejsza zmiana zasad).

## 8. Ekrany

Telefon najpierw (S11), działa też na komputerze.

**Gracz**
1. Logowanie — login + PIN (klawiatura numeryczna).
2. Strona główna — nazwa fazy, czas do końca, co gracz już zrobił; prowadzi do ekranu fazy.
3. Faza 1 — N pól kategorii (`categoriesPerPlayer`), zapis/edycja.
4. Faza 2 — lista kategorii, przy każdej przełącznik 0 / 1 / 3, licznik ocenionych.
5. Stan 2a — „Admini wybierają kategorie”.
6. Faza 3 — lista kategorii; w każdej N miejsc na piosenki: wyszukiwarka → wyniki z okładką → wybór; widać wybrane, „Zmień” / „Usuń”.
7. Faza 4 — lista kategorii (oznaczenie: zapisano / nie); w kategorii lista z uchwytami do przeciągania, podgląd punktów przy pozycjach, przycisk „Zapisz ranking”.
8. Faza 5 — komunikat + duży timer.

**Admin** (oddzielna sekcja `/admin`, osobny link po zalogowaniu)
0. Start gry — lista kontrolna przed startem: zasady (D4/D6), gracze, harmonogram, „Rozpocznij grę”.
1. Gracze — lista, dodaj (login, nazwa, PIN losowy lub ręczny), zmień PIN, nadaj/odbierz admina, usuń.
2. Gra — aktualna faza, terminy, przełącz fazę, przesuń termin, data ogłoszenia (timer).
3. Postęp — tabela: gracz × faza (co zrobił).
4. Kategorie — wszystkie zgłoszenia, edycja/usuwanie; w stanie 2a wyniki, remisy, wybór dodatkowych, „Zatwierdź i uruchom fazę 3”.
5. Piosenki — zgłoszenia per kategoria (z duplikatami).
6. Wyniki — na żywo; ranking per kategoria i ranking graczy.
7. Eksport CSV.

Przeciąganie: biblioteka SortableJS, plik dołączony do repo w `public/vendor/` (bez CDN).

## 9. Dane przykładowe i testy
- `npm run seed` — tworzy bazę deweloperską: 1 admin + 10 graczy (loginy i PIN-y przykładowe, wypisane w konsoli i w `seed-accounts.txt` poza gitem), kategorie z lorem ipsum.
- `npm run seed -- --phase=<faza>` — wypełnia dane do wskazanej fazy (np. gotowe zgłoszenia i część głosów), żeby szybko oglądać każdy ekran.
- Testy (`node:test`): punktacja (D8, S6, D7/S8), kwalifikacja kategorii (D5, S5), przejścia faz, ukrywanie danych przed graczem w każdej fazie, logowanie + blokada.
- Socket.io usuwamy ze szkieletu (S2).

## 10. Otwarte

Brak — P1–P4 rozstrzygnięte (P3 → D13, P4 → D14).

## 11. Zostawione budującemu
- Struktura plików, nazwy endpointów API, wygląd i kolory.
- Dokładne limity długości pól, komunikaty błędów, wersja SortableJS.
- Sposób losowania PIN-ów i format pliku z kontami przykładowymi.
