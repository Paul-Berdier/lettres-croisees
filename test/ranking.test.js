// Classement final et faits marquants (module partagé avec le navigateur).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rankPlayers, gameHighlights } from '../public/ranking.js';

const player = (id, score, resigned = false) => ({ id, name: id, score, resigned });

test('un joueur qui abandonne en tête finit dernier, sans place', () => {
  const players = [player('alice', 9), player('bob', 14, true)];
  const ranking = rankPlayers(players, ['alice']);
  assert.deepEqual(
    ranking.map((p) => [p.id, p.position]),
    [
      ['alice', 1],
      ['bob', null],
    ],
  );
});

test('les abandons sont classés entre eux par score, après tous les joueurs en lice', () => {
  const players = [player('a', 30, true), player('b', 5), player('c', 50, true), player('d', 12)];
  const ranking = rankPlayers(players, ['d']);
  assert.deepEqual(
    ranking.map((p) => [p.id, p.position]),
    [
      ['d', 1],
      ['b', 2],
      ['c', null],
      ['a', null],
    ],
  );
});

test('deux gagnants à égalité partagent la première place', () => {
  const players = [player('a', 20), player('b', 40), player('c', 40)];
  const ranking = rankPlayers(players, ['b', 'c']);
  assert.deepEqual(
    ranking.map((p) => [p.id, p.position]),
    [
      ['b', 1],
      ['c', 1],
      ['a', 3],
    ],
  );
});

test('une partie bloquée garde l’ordre des scores', () => {
  const players = [player('a', 12), player('b', 31), player('c', 25), player('d', 25)];
  const ranking = rankPlayers(players, ['b']);
  assert.deepEqual(
    ranking.map((p) => [p.id, p.position]),
    [
      ['b', 1],
      ['c', 2],
      ['d', 2],
      ['a', 4],
    ],
  );
});

test('le classement ne modifie pas les joueurs reçus', () => {
  const players = [player('a', 3), player('b', 8)];
  const copy = structuredClone(players);
  const ranking = rankPlayers(players, ['b']);
  assert.deepEqual(players, copy);
  assert.equal(ranking[0].name, 'b');
});

test('si plus personne n’est en lice, tout le monde est classé', () => {
  const players = [player('a', 3, true), player('b', 8, true)];
  const ranking = rankPlayers(players, ['b']);
  assert.deepEqual(
    ranking.map((p) => [p.id, p.position]),
    [
      ['b', 1],
      ['a', 2],
    ],
  );
});

const play = (n, playerId, words, score, { bingo = false, turn = n } = {}) => ({
  n,
  turn,
  type: 'play',
  playerId,
  words: words.map((word, i) => ({ word, score: i === 0 ? score : 0 })),
  score,
  bingo,
});

test('faits marquants : coups, bonus 7 lettres, meilleur coup et moyenne par joueur', () => {
  const players = [player('alice', 0), player('bob', 0), player('chloe', 0)];
  const history = [
    play(1, 'alice', ['ZEBRE'], 30),
    play(2, 'bob', ['RIDEAUX', 'ZA'], 80, { bingo: true }),
    { n: 3, turn: 3, type: 'pass', playerId: 'chloe' },
    play(4, 'alice', ['ANTICONSTITUTION'], 20),
    { n: 5, turn: 5, type: 'exchange', playerId: 'bob', count: 3 },
    play(6, 'alice', ['OU'], 5),
    play(7, 'bob', ['PLATEAUX'], 64, { bingo: true }),
    { n: 8, turn: 8, type: 'resign', playerId: 'chloe' },
  ];
  const { perPlayer, topMove, longestWord } = gameHighlights(history, players);

  assert.deepEqual(perPlayer.alice, {
    moves: 3,
    bingos: 0,
    best: { words: ['ZEBRE'], score: 30, turn: 1 },
    average: 18, // (30 + 20 + 5) / 3 = 18,3
  });
  assert.deepEqual(perPlayer.bob, {
    moves: 2,
    bingos: 2,
    best: { words: ['RIDEAUX', 'ZA'], score: 80, turn: 2 },
    average: 72,
  });
  assert.deepEqual(perPlayer.chloe, { moves: 0, bingos: 0, best: null, average: 0 });
  assert.deepEqual(topMove, { playerId: 'bob', words: ['RIDEAUX', 'ZA'], score: 80, turn: 2 });
  assert.deepEqual(longestWord, { word: 'ANTICONSTITUTION', playerId: 'alice' });
});

test('faits marquants : à égalité, le premier coup joué reste le meilleur', () => {
  const history = [play(1, 'alice', ['MAISON'], 20), play(2, 'bob', ['JARDIN'], 20)];
  const { topMove, longestWord } = gameHighlights(history, [player('alice', 0), player('bob', 0)]);
  assert.equal(topMove.playerId, 'alice');
  assert.equal(longestWord.playerId, 'alice');
});

test('faits marquants : un historique vide donne des valeurs nulles', () => {
  const players = [player('alice', 0), player('bob', 0)];
  const result = gameHighlights([], players);
  assert.equal(result.topMove, null);
  assert.equal(result.longestWord, null);
  assert.deepEqual(result.perPlayer.alice, { moves: 0, bingos: 0, best: null, average: 0 });
  assert.deepEqual(gameHighlights(undefined, undefined), { perPlayer: {}, topMove: null, longestWord: null });
});
