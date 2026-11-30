export const BOARD_SIZE = 15;
export const CENTER = 7;
export const RACK_SIZE = 7;
export const BINGO_BONUS = 50;
export const BLANK = '?';

/**
 * Cases bonus : LD = lettre ×2, LT = lettre ×3, MD = mot ×2, MT = mot ×3.
 * Chaque entrée est définie sur un huitième du plateau puis reproduite
 * par symétrie (axes et diagonales), ce qui donne un plateau régulier.
 */
const PREMIUM_SEEDS = [
  [0, 0, 'LD'],
  [0, 3, 'MT'],
  [0, 7, 'LD'],
  [1, 1, 'LD'],
  [1, 5, 'MD'],
  [2, 2, 'MD'],
  [2, 7, 'LD'],
  [3, 5, 'LT'],
  [4, 4, 'MD'],
  [4, 7, 'LT'],
  [6, 6, 'LD'],
  [CENTER, CENTER, 'MD'],
];

function buildPremiumGrid() {
  const grid = Array.from({ length: BOARD_SIZE }, () => Array(BOARD_SIZE).fill(null));
  const last = BOARD_SIZE - 1;
  for (const [r, c, type] of PREMIUM_SEEDS) {
    const variants = [
      [r, c], [c, r],
      [r, last - c], [last - c, r],
      [last - r, c], [c, last - r],
      [last - r, last - c], [last - c, last - r],
    ];
    for (const [vr, vc] of variants) grid[vr][vc] = type;
  }
  return grid;
}

export const PREMIUMS = buildPremiumGrid();

export function premiumAt(row, col) {
  return PREMIUMS[row][col];
}

/** Répartition et valeur des lettres (102 jetons, dont 2 jokers). */
export const LETTERS = {
  A: { count: 9, value: 1 },
  B: { count: 2, value: 3 },
  C: { count: 3, value: 2 },
  D: { count: 3, value: 2 },
  E: { count: 14, value: 1 },
  F: { count: 2, value: 4 },
  G: { count: 2, value: 3 },
  H: { count: 2, value: 4 },
  I: { count: 8, value: 1 },
  J: { count: 1, value: 7 },
  K: { count: 1, value: 10 },
  L: { count: 5, value: 1 },
  M: { count: 3, value: 2 },
  N: { count: 6, value: 1 },
  O: { count: 5, value: 1 },
  P: { count: 2, value: 3 },
  Q: { count: 1, value: 7 },
  R: { count: 6, value: 1 },
  S: { count: 7, value: 1 },
  T: { count: 6, value: 1 },
  U: { count: 6, value: 1 },
  V: { count: 2, value: 4 },
  W: { count: 1, value: 10 },
  X: { count: 1, value: 9 },
  Y: { count: 1, value: 9 },
  Z: { count: 1, value: 10 },
  [BLANK]: { count: 2, value: 0 },
};

export function letterValue(letter) {
  return LETTERS[letter]?.value ?? 0;
}

/** Valeur d'un jeton tel qu'il est posé ou sur le chevalet (joker = 0). */
export function tileValue(tile) {
  return tile.blank || tile.letter === BLANK ? 0 : letterValue(tile.letter);
}

/** Configuration publique envoyée à l'interface. */
export function publicConfig() {
  return {
    boardSize: BOARD_SIZE,
    center: CENTER,
    rackSize: RACK_SIZE,
    bingoBonus: BINGO_BONUS,
    premiums: PREMIUMS,
    letters: LETTERS,
  };
}
