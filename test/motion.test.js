// Mouvements : les outils purs du module du navigateur (public/motion.js), importé sans DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const hadDocument = 'document' in globalThis;
const hadMatchMedia = 'matchMedia' in globalThis;
const motion = await import('../public/motion.js');
const {
  readingOrder,
  staggerDelays,
  revealDelays,
  flipDelta,
  isSingleNewMove,
  countValue,
  easeOut,
  EASE,
  DUR,
} = motion;

test('le module se charge sans document ni matchMedia, et n’en crée aucun', () => {
  assert.equal('document' in globalThis, hadDocument);
  assert.equal('matchMedia' in globalThis, hadMatchMedia);
  assert.equal(hadDocument, false);
  // Sans matchMedia, aucune préférence n'est lue.
  assert.equal(motion.reducedMotion(), false);
  assert.equal(motion.forcedColors(), false);
});

test('ordre de lecture : un mot horizontal de gauche à droite, un vertical de haut en bas', () => {
  const horizontal = [
    { row: 7, col: 9 },
    { row: 7, col: 7 },
    { row: 7, col: 8 },
  ];
  assert.deepEqual(
    readingOrder(horizontal).map((c) => c.col),
    [7, 8, 9],
  );
  const vertical = [
    { row: 9, col: 4 },
    { row: 6, col: 4 },
    { row: 8, col: 4 },
  ];
  assert.deepEqual(
    readingOrder(vertical).map((c) => c.row),
    [6, 8, 9],
  );
  // L'original n'est pas trié sur place.
  assert.equal(horizontal[0].col, 9);
  assert.deepEqual(readingOrder(undefined), []);
});

test('cascade : sept lettres à 35 ms d’écart, de 0 à 210 ms', () => {
  assert.deepEqual(staggerDelays(7, 35), [0, 35, 70, 105, 140, 175, 210]);
  assert.deepEqual(staggerDelays(0, 35), []);
});

test('classement révélé du dernier au premier : le dernier part à 0', () => {
  assert.deepEqual(revealDelays(4, 80), [240, 160, 80, 0]);
  assert.deepEqual(revealDelays(1, 80), [0]);
});

test('FLIP : écart de centre à centre et rapport de tailles', () => {
  const from = { left: 100, top: 400, width: 54, height: 54 };
  const to = { left: 300, top: 120, width: 36, height: 36 };
  const { dx, dy, s } = flipDelta(from, to);
  assert.equal(dx, 127 - 318);
  assert.equal(dy, 427 - 138);
  assert.equal(s, 1.5);
  assert.deepEqual(flipDelta(to, to), { dx: 0, dy: 0, s: 1 });
  assert.equal(flipDelta(from, { left: 0, top: 0, width: 0, height: 0 }).s, 1);
});

test('un seul coup nouveau : jamais au premier état, après un saut ou sans coup de plus', () => {
  const history = [{ n: 1 }, { n: 2 }, { n: 3 }];
  assert.equal(isSingleNewMove(2, history), true);
  assert.equal(isSingleNewMove(null, history), false);
  assert.equal(isSingleNewMove(undefined, history), false);
  assert.equal(isSingleNewMove(1, history), false, 'saut de deux coups');
  assert.equal(isSingleNewMove(3, history), false, 'aucun coup de plus');
  assert.equal(isSingleNewMove(5, history), false, 'numéro qui recule');
  assert.equal(isSingleNewMove(0, []), false);
});

test('compteur : toujours croissant, exact à t = 1, borné hors de [0, 1]', () => {
  let previous = -Infinity;
  for (let i = 0; i <= 100; i++) {
    const value = countValue(12, 61, i / 100);
    assert.ok(value >= previous, `croissant à t = ${i / 100}`);
    previous = value;
  }
  assert.equal(countValue(12, 61, 1), 61);
  assert.equal(countValue(12, 61, 0), 12);
  assert.equal(countValue(12, 61, -0.5), 12);
  assert.equal(countValue(12, 61, 3), 61);
  // EASE.out démarre vite : plus de la moitié du chemin au premier tiers.
  assert.ok(easeOut(1 / 3) > 0.5);
  assert.equal(easeOut(1), 1);
  assert.equal(easeOut(0), 0);
});

test('jetons : courbes CSS et durées sous le budget de 500 ms (sauf la fête)', () => {
  assert.equal(EASE.out, 'cubic-bezier(0.23, 1, 0.32, 1)');
  assert.equal(EASE.inOut, 'cubic-bezier(0.77, 0, 0.175, 1)');
  assert.equal(EASE.settle, 'cubic-bezier(0.34, 1.56, 0.64, 1)');
  for (const [name, ms] of Object.entries(DUR)) {
    if (name === 'burst') assert.ok(ms <= 1200, name);
    else assert.ok(ms < 500, name);
  }
  // Sept lettres en cascade : la dernière finit avant 500 ms.
  assert.ok(staggerDelays(7, DUR.stagger).at(-1) + DUR.pose < 500);
  // Quatre joueurs : le premier du classement finit avant 500 ms.
  assert.ok(revealDelays(4, DUR.revealStep)[0] + DUR.reveal < 500);
});
