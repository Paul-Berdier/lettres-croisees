import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMove, createBoard } from '../src/game/move.js';
import { PREMIUMS, BOARD_SIZE } from '../src/game/constants.js';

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

test('le plateau est symétrique et la case centrale est un mot ×2', () => {
  assert.equal(PREMIUMS[7][7], 'MD');
  for (let r = 0; r < BOARD_SIZE; r++) {
    for (let c = 0; c < BOARD_SIZE; c++) {
      assert.equal(PREMIUMS[r][c], PREMIUMS[c][r]);
      assert.equal(PREMIUMS[r][c], PREMIUMS[BOARD_SIZE - 1 - r][c]);
    }
  }
});

test('premier coup : passe par le centre et compte le mot ×2', () => {
  const result = analyzeMove(createBoard(), word('CHAT', 7, 6));
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.map((w) => w.word), ['CHAT']);
  // C2 + H4 + A1 + T1 = 8, case centrale mot ×2
  assert.equal(result.score, 16);
});

test('premier coup : refusé hors du centre', () => {
  const result = analyzeMove(createBoard(), word('CHAT', 0, 0));
  assert.equal(result.ok, false);
  assert.match(result.error, /case centrale/);
});

test('premier coup : une seule lettre est refusée', () => {
  const result = analyzeMove(createBoard(), [{ row: 7, col: 7, letter: 'A' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /deux lettres/);
});

test('lettres non alignées refusées', () => {
  const result = analyzeMove(createBoard(), [
    { row: 7, col: 7, letter: 'A' },
    { row: 8, col: 8, letter: 'B' },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.error, /alignées/);
});

test('mot avec un trou refusé', () => {
  const result = analyzeMove(createBoard(), [
    { row: 7, col: 7, letter: 'A' },
    { row: 7, col: 9, letter: 'B' },
  ]);
  assert.equal(result.ok, false);
  assert.match(result.error, /continu/);
});

test('un mot qui ne touche rien est refusé', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, word('LA', 0, 0));
  assert.equal(result.ok, false);
  assert.match(result.error, /toucher/);
});

test('case occupée refusée', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, [{ row: 7, col: 7, letter: 'E' }]);
  assert.equal(result.ok, false);
  assert.match(result.error, /occupée/);
});

test('rallonge : seul le bonus de la nouvelle lettre compte', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, [{ row: 7, col: 10, letter: 'S' }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.map((w) => w.word), ['CHATS']);
  // 8 + S1 sur lettre ×3 ; la case centrale déjà utilisée ne compte plus
  assert.equal(result.score, 11);
});

test('une lettre posée sous un mot forme un mot vertical', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, [{ row: 8, col: 6, letter: 'O' }]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.map((w) => w.word), ['CO']);
  // C2 + O1 sur lettre ×2
  assert.equal(result.score, 4);
});

test('mots transversaux comptés en plus du mot principal', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, word('ON', 8, 7));
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.map((w) => w.word).sort(), ['AN', 'HO', 'ON']);
  // ON = 1 + 1×2 = 3 ; HO = 4 + 1 = 5 ; AN = 1 + 1×2 = 3
  assert.equal(result.score, 11);
});

test('le mot principal inclut les lettres déjà posées entre les nouvelles', () => {
  const board = boardWith(word('A', 7, 7));
  const result = analyzeMove(board, [
    { row: 7, col: 6, letter: 'L' },
    { row: 7, col: 8, letter: 'S' },
  ]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.words.map((w) => w.word), ['LAS']);
});

test('un joker vaut zéro point', () => {
  const board = boardWith(word('CHAT', 7, 6));
  const result = analyzeMove(board, [{ row: 7, col: 10, letter: 'S', blank: true }]);
  assert.equal(result.score, 8);
});

test('mot ×3 appliqué', () => {
  const board = boardWith([{ row: 0, col: 4, letter: 'A' }]);
  const result = analyzeMove(board, [{ row: 0, col: 3, letter: 'L' }]);
  assert.equal(result.ok, true);
  assert.equal(result.score, 6);
});

test('bonus de 50 points pour sept lettres posées', () => {
  const result = analyzeMove(createBoard(), word('PARTIES', 7, 4));
  assert.equal(result.ok, true);
  assert.equal(result.bingo, true);
  // P3×3 + A + R + T + I + E + S1×3 = 17, ×2 au centre, +50
  assert.equal(result.score, 84);
});

test('mots absents du dictionnaire signalés', () => {
  const isWord = (w) => w === 'CHAT';
  const ok = analyzeMove(createBoard(), word('CHAT', 7, 6), { isWord });
  assert.equal(ok.ok, true);
  const bad = analyzeMove(createBoard(), word('XQZT', 7, 6), { isWord });
  assert.equal(bad.ok, false);
  assert.equal(bad.kind, 'dictionary');
  assert.deepEqual(bad.invalidWords, ['XQZT']);
  assert.ok(bad.score > 0, 'le score reste calculé pour l’aperçu');
});
