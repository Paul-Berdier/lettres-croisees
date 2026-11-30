import { BOARD_SIZE, CENTER, RACK_SIZE, BINGO_BONUS, premiumAt, tileValue } from './constants.js';

export function createBoard() {
  return Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
}

export function isBoardEmpty(board) {
  return board.every((row) => row.every((cell) => cell === null));
}

const inBounds = (row, col) => row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
const keyOf = (row, col) => `${row},${col}`;

function failure(error, kind = 'structure') {
  return { ok: false, kind, error, words: [], score: 0, bingo: false, invalidWords: [] };
}

/**
 * Analyse un coup sans modifier le plateau.
 *
 * @param {Array<Array<null|{letter:string, blank:boolean}>>} board
 * @param {Array<{row:number, col:number, letter:string, blank?:boolean}>} placements
 *   lettres posées ce tour (pour un joker, `letter` est la lettre choisie).
 * @param {{ isWord?: (word:string) => boolean }} [options]
 * @returns {{ ok:boolean, kind?:string, error:string|null, words:Array, score:number,
 *   bingo:boolean, invalidWords:string[] }}
 */
export function analyzeMove(board, placements, { isWord } = {}) {
  if (!Array.isArray(placements) || placements.length === 0) {
    return failure('Posez au moins une lettre.');
  }
  if (placements.length > RACK_SIZE) {
    return failure(`Vous ne pouvez pas poser plus de ${RACK_SIZE} lettres.`);
  }

  const placed = new Map();
  for (const p of placements) {
    if (!Number.isInteger(p.row) || !Number.isInteger(p.col) || !inBounds(p.row, p.col)) {
      return failure('Une lettre est hors du plateau.');
    }
    if (typeof p.letter !== 'string' || !/^[A-Z]$/.test(p.letter)) {
      return failure('Lettre invalide.');
    }
    const key = keyOf(p.row, p.col);
    if (placed.has(key)) return failure('Deux lettres sont posées sur la même case.');
    if (board[p.row][p.col]) return failure('Une case choisie est déjà occupée.');
    placed.set(key, { letter: p.letter, blank: Boolean(p.blank), isNew: true, row: p.row, col: p.col });
  }

  const tileAt = (row, col) => {
    if (!inBounds(row, col)) return null;
    const fresh = placed.get(keyOf(row, col));
    if (fresh) return fresh;
    const existing = board[row][col];
    return existing ? { ...existing, isNew: false, row, col } : null;
  };

  const firstMove = isBoardEmpty(board);
  const rows = new Set(placements.map((p) => p.row));
  const cols = new Set(placements.map((p) => p.col));

  let horizontal;
  if (placements.length === 1) {
    const { row, col } = placements[0];
    horizontal = Boolean(tileAt(row, col - 1) || tileAt(row, col + 1));
    if (!horizontal && !tileAt(row - 1, col) && !tileAt(row + 1, col)) horizontal = true;
  } else if (rows.size === 1) {
    horizontal = true;
  } else if (cols.size === 1) {
    horizontal = false;
  } else {
    return failure('Les lettres doivent être alignées sur une même ligne ou une même colonne.');
  }

  const [dr, dc] = horizontal ? [0, 1] : [1, 0];
  const along = (p) => (horizontal ? p.col : p.row);
  const sorted = [...placements].sort((a, b) => along(a) - along(b));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  for (let i = along(first); i <= along(last); i++) {
    const row = horizontal ? first.row : i;
    const col = horizontal ? i : first.col;
    if (!tileAt(row, col)) {
      return failure('Les lettres doivent former un mot continu, sans case vide.');
    }
  }

  if (firstMove) {
    if (!placed.has(keyOf(CENTER, CENTER))) {
      return failure('Le premier mot doit passer par la case centrale ★.');
    }
    if (placements.length < 2) {
      return failure('Le premier mot doit contenir au moins deux lettres.');
    }
  } else {
    const touches = placements.some(({ row, col }) =>
      [[-1, 0], [1, 0], [0, -1], [0, 1]].some(([r, c]) => {
        const neighbour = tileAt(row + r, col + c);
        return neighbour && !neighbour.isNew;
      }),
    );
    if (!touches) return failure('Votre mot doit toucher une lettre déjà posée.');
  }

  const readWord = (row, col, stepRow, stepCol) => {
    let r = row;
    let c = col;
    while (tileAt(r - stepRow, c - stepCol)) {
      r -= stepRow;
      c -= stepCol;
    }
    const cells = [];
    while (tileAt(r, c)) {
      cells.push(tileAt(r, c));
      r += stepRow;
      c += stepCol;
    }
    return cells;
  };

  const wordCells = [];
  const main = readWord(first.row, first.col, dr, dc);
  if (main.length >= 2) wordCells.push(main);
  for (const p of placements) {
    const cross = readWord(p.row, p.col, dc, dr);
    if (cross.length >= 2) wordCells.push(cross);
  }
  if (wordCells.length === 0) return failure('Formez un mot d’au moins deux lettres.');

  const words = wordCells.map((cells) => {
    let sum = 0;
    let multiplier = 1;
    for (const tile of cells) {
      let value = tileValue(tile);
      if (tile.isNew) {
        const premium = premiumAt(tile.row, tile.col);
        if (premium === 'LD') value *= 2;
        else if (premium === 'LT') value *= 3;
        else if (premium === 'MD') multiplier *= 2;
        else if (premium === 'MT') multiplier *= 3;
      }
      sum += value;
    }
    return {
      word: cells.map((t) => t.letter).join(''),
      score: sum * multiplier,
      cells: cells.map(({ row, col }) => ({ row, col })),
    };
  });

  const bingo = placements.length === RACK_SIZE;
  const score = words.reduce((total, w) => total + w.score, 0) + (bingo ? BINGO_BONUS : 0);
  const invalidWords = isWord ? [...new Set(words.map((w) => w.word).filter((w) => !isWord(w)))] : [];

  if (invalidWords.length > 0) {
    const plural = invalidWords.length > 1;
    return {
      ok: false,
      kind: 'dictionary',
      error: `${plural ? 'Mots absents' : 'Mot absent'} du dictionnaire : ${invalidWords.join(', ')}`,
      words,
      score,
      bingo,
      invalidWords,
    };
  }
  return { ok: true, error: null, words, score, bingo, invalidWords };
}
