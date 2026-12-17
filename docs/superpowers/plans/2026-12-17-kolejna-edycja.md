# Kolejna edycja Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Zakładka admina z blokadą kategorii po słowach i mnożnikami punktów dla piosenek w wybranych kategoriach.
**Architecture:** Nowe tabele `blocked_words`, `special_songs`, `editions`, `past_songs`. Moduł `server/game/edition.js` (bez Expressa) i `server/game/text.js` (normalizacja); trasy w `server/routes/edition.js`. Mnożnik wchodzi w `computeResults` → `scoreCategory`.
**Tech Stack:** Node 24, Express 5, node:sqlite, node:test, czysty JS/CSS.
**Spec:** docs/superpowers/specs/2026-12-17-kolejna-edycja-design.md

## Global Constraints
Teksty po polsku i tylko węzły tekstowe; telefon od 360 px; istniejąca baza na VPS dostaje tabele przez `CREATE TABLE IF NOT EXISTS`.

## Review Focus
1. Głosowanie zdradza mnożnik → `GET /api/rankings` bez pola `multiplier`.
2. Ta sama piosenka w innym wydaniu omija mnożnik; inna piosenka o podobnym tytule go dostaje.
3. Słowo dodane po zgłoszeniu blokuje graczowi zapis niezwiązanych zmian.
4. Reset kasuje archiwum/słowa albo nie przechodzi przez klucze obce; reset nieukończonej gry zaśmieca archiwum.
5. Mnożnik 0 i ułamki: miejsca i podział punktów się zgadzają z tabelą w gali.

### Task 1: `text.js` (`fold(s)`, `songKey({title, artists})`) + słowa (`listWords`, `addWord`, `removeWord`, `findBlocked(db, name)`) + `PUT /api/categories/mine` → 400 `blocked_word` `{ word, name }`
### Task 2: `special_songs` (`listSpecials`, `setSpecial`, `updateSpecial`, `removeSpecial`, `multiplierLookup(db, categoryId) → (track) => number`), `computeResults`, gala, CSV, `/songs/mine`, `/music/search?category=`
### Task 3: archiwum przy resecie (`archiveEdition(db, now)`, `listEditions`, `removeEdition`)
### Task 4: `public/js/admin/edition.js`, ekrany gracza, wyniki, gala; próba w przeglądarce
