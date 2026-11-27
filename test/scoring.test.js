import test from 'node:test';
import assert from 'node:assert/strict';
import {
  rankPoints,
  normalizeRanking,
  scoreCategory,
  playerTotals,
  qualifyCategories,
  seededShuffle,
} from '../server/game/scoring.js';

test('rankPoints', () => {
  assert.deepEqual(rankPoints(8), [10, 7, 6, 5, 4, 3, 2, 1]);
  assert.deepEqual(rankPoints(1), [3]);
  assert.deepEqual(rankPoints(2), [4, 1]);
  assert.deepEqual(rankPoints(0), []);
});

test('normalizeRanking keeps saved order, appends missing sorted', () => {
  assert.deepEqual(normalizeRanking(['A', 'B', 'C'], ['B', 'C', 'D']), ['B', 'C', 'D']);
  assert.deepEqual(normalizeRanking(['C'], ['D', 'B', 'C']), ['C', 'B', 'D']);
});

const songs = [
  { spotifyId: 'A', submitters: [1] },
  { spotifyId: 'B', submitters: [2] },
  { spotifyId: 'C', submitters: [3, 4] },
];

test('scoreCategory excludes own songs and splits duplicates', () => {
  const res = scoreCategory({
    songs,
    rankings: [
      { voterId: 1, order: ['C', 'B'] },
      { voterId: 3, order: ['A', 'B'] },
    ],
  });
  const by = Object.fromEntries(res.map((r) => [r.spotifyId, r]));
  assert.equal(by.C.points, 4);
  assert.equal(by.C.pointsPerSubmitter, 2);
  assert.equal(by.A.points, 4);
  assert.equal(by.B.points, 2);
  assert.deepEqual(res.map((r) => r.spotifyId), ['A', 'C', 'B']);
});

test('scoreCategory normalizes stale rankings with X=3', () => {
  const s = [
    { spotifyId: 'B', submitters: [2] },
    { spotifyId: 'C', submitters: [3] },
    { spotifyId: 'D', submitters: [4] },
  ];
  const res = scoreCategory({ songs: s, rankings: [{ voterId: 1, order: ['A', 'B', 'C'] }] });
  const by = Object.fromEntries(res.map((r) => [r.spotifyId, r.points]));
  assert.deepEqual(by, { B: 5, C: 2, D: 1 });
});

test('scoreCategory: voter with no eligible songs contributes nothing', () => {
  const res = scoreCategory({
    songs: [{ spotifyId: 'A', submitters: [1] }],
    rankings: [{ voterId: 1, order: ['A'] }],
  });
  assert.equal(res[0].points, 0);
});

test('playerTotals sums pointsPerSubmitter', () => {
  const cat = scoreCategory({
    songs,
    rankings: [
      { voterId: 1, order: ['C', 'B'] },
      { voterId: 3, order: ['A', 'B'] },
    ],
  });
  const totals = playerTotals([cat, cat]);
  assert.deepEqual(totals, [
    { userId: 1, points: 8 },
    { userId: 2, points: 4 },
    { userId: 3, points: 4 },
    { userId: 4, points: 4 },
  ]);
});

test('qualifyCategories', () => {
  const cats = [
    { id: 1, authorId: 1 },
    { id: 2, authorId: 1 },
    { id: 3, authorId: 2 },
    { id: 4, authorId: 2 },
    { id: 5, authorId: 3 },
  ];
  const votes = [
    { categoryId: 1, points: 3 },
    { categoryId: 1, points: 1 },
    { categoryId: 1, points: 1 },
    { categoryId: 2, points: 1 },
    { categoryId: 2, points: 1 },
    { categoryId: 2, points: 1 },
    { categoryId: 2, points: 1 },
    { categoryId: 2, points: 1 },
    { categoryId: 3, points: 3 },
    { categoryId: 4, points: 3 },
    { categoryId: 5, points: 0 },
  ];
  const res = qualifyCategories(cats, votes);
  const by = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(by[1].total, 5);
  assert.equal(by[1].threes, 1);
  assert.equal(by[2].total, 5);
  assert.equal(by[2].threes, 0);
  assert.equal(by[2].ones, 5);
  assert.equal(by[1].qualification, 'auto');
  assert.equal(by[2].qualification, null);
  assert.equal(by[3].qualification, 'tie');
  assert.equal(by[4].qualification, 'tie');
  assert.equal(by[5].qualification, 'auto');
});

test('seededShuffle is deterministic and non-mutating', () => {
  const input = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const copy = [...input];
  const a = seededShuffle(input, 'a');
  assert.deepEqual(a, seededShuffle(input, 'a'));
  assert.notDeepEqual(a, seededShuffle(input, 'b'));
  assert.deepEqual(input, copy);
  assert.deepEqual([...a].sort((x, y) => x - y), copy);
});

test('normalizeRanking dedupes saved ids', () => {
  assert.deepEqual(normalizeRanking(['A', 'A', 'B'], ['A', 'B', 'C']), ['A', 'B', 'C']);
});

test('scoreCategory ignores duplicate ids in a ranking', () => {
  const s = [
    { spotifyId: 'A', submitters: [1] },
    { spotifyId: 'B', submitters: [2] },
    { spotifyId: 'C', submitters: [3] },
  ];
  const dup = scoreCategory({ songs: s, rankings: [{ voterId: 9, order: ['A', 'A', 'B', 'B'] }] });
  const clean = scoreCategory({ songs: s, rankings: [{ voterId: 9, order: ['A', 'B'] }] });
  assert.deepEqual(dup, clean);
  assert.ok(dup.every((r) => Number.isFinite(r.points)));
});
