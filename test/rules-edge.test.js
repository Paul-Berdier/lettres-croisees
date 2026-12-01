// Cas limites du décompte et de la fin de partie, vérifiés à la main.
// Les valeurs attendues dépendent de la disposition des cases bonus (src/game/constants.js) :
// si elle change volontairement, mettez ces tests à jour.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMove, createBoard } from '../src/game/move.js';
import { Game } from '../src/game/game.js';
import { PREMIUMS, LETTERS } from '../src/game/constants.js';
import { seededRandom } from '../src/game/random.js';

const word = (text, row, col, horizontal = true) =>
  [...text].map((letter, i) => ({
    row: horizontal ? row : row + i,
    col: horizontal ? col + i : col,
    letter,
  }));

function boardWith(...words) {
  const board = createBoard();
  for (const placements of words) {
    for (const p of placements) board[p.row][p.col] = { letter: p.letter, blank: Boolean(p.blank) };
  }
  return board;
}

const scores = (result) => Object.fromEntries(result.words.map((w) => [w.word, w.score]));
const rackValue = (rack) => rack.reduce((sum, t) => sum + (t.letter === '?' ? 0 : LETTERS[t.letter].value), 0);

function threePlayers(seed) {
  const players = ['a', 'b', 'c'].map((id) => ({ id, name: id.toUpperCase() }));
  return new Game({ players, isWord: () => true, random: seededRandom(seed) });
}

test('deux mots ×2 sur le même mot se multiplient (×4)', () => {
  assert.equal(PREMIUMS[1][5], 'MD');
  assert.equal(PREMIUMS[1][9], 'MD');
  const result = analyzeMove(boardWith([{ row: 2, col: 7, letter: 'S' }]), word('TABLE', 1, 5));
  assert.equal(result.ok, true, result.error);
  // TABLE : (1 + 1 + 3 + 1 + 1) × 2 × 2 = 28 ; BS : 3 + 1 = 4, le S déjà posé ne compte pas son bonus.
  assert.deepEqual(scores(result), { TABLE: 28, BS: 4 });
  assert.equal(result.score, 32);
});

test('une lettre posée compte son bonus dans les deux mots', () => {
  assert.equal(PREMIUMS[8][6], 'LD');
  const board = boardWith(word('CHAT', 7, 6), [{ row: 8, col: 5, letter: 'L' }]);
  const result = analyzeMove(board, [{ row: 8, col: 6, letter: 'O' }]);
  assert.equal(result.ok, true, result.error);
  // LO : 1 + 1 × 2 = 3 ; CO : 2 + 1 × 2 = 4.
  assert.deepEqual(scores(result), { LO: 3, CO: 4 });
  assert.equal(result.score, 7);
});

test('à trois joueurs, la partie s’arrête au sixième tour blanc et chacun perd la valeur de son chevalet', () => {
  const game = threePlayers(1);
  for (let i = 0; i < 5; i++) game.pass(game.currentPlayer.id);
  assert.equal(game.status, 'playing');
  assert.equal(game.scorelessStreak, 5);

  const values = Object.fromEntries(game.players.map((p) => [p.id, rackValue(p.rack)]));
  game.pass(game.currentPlayer.id);
  assert.equal(game.status, 'ended');
  assert.equal(game.end.reason, 'blocked');
  assert.equal(game.end.finisherId, null);
  for (const p of game.players) {
    assert.ok(values[p.id] > 0, `chevalet de ${p.id} sans valeur`);
    assert.equal(p.endAdjustment, -values[p.id]);
    assert.equal(p.score, -values[p.id]);
  }
});

test('un abandon hors de son tour garde la main et remet les compteurs à zéro', () => {
  const game = threePlayers(2);
  const [a, b, c] = game.players;
  game.pass(a.id);
  game.pass(b.id);
  assert.equal(game.currentPlayer.id, c.id);
  assert.equal(game.scorelessStreak, 2);

  const bagBefore = game.bag.length;
  const rackSize = a.rack.length;
  game.resign(a.id);
  assert.equal(game.currentPlayer.id, c.id);
  assert.equal(game.scorelessStreak, 0);
  assert.equal(game.bag.length, bagBefore + rackSize);
  assert.deepEqual(a.rack, []);
  assert.equal(game.status, 'playing');

  // Deux joueurs encore en lice : quatre tours blancs suffisent.
  for (let i = 0; i < 3; i++) game.pass(game.currentPlayer.id);
  assert.equal(game.status, 'playing');
  game.pass(game.currentPlayer.id);
  assert.equal(game.status, 'ended');
  assert.equal(game.end.reason, 'blocked');
  assert.equal(a.endAdjustment, 0);
});
