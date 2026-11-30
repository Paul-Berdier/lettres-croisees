import { randomInt } from 'node:crypto';

/** Générateur pseudo-aléatoire reproductible (utile pour les tests). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Générateur par défaut, basé sur la source cryptographique de Node. */
export function secureRandom() {
  return randomInt(0, 2 ** 32) / 2 ** 32;
}

/** Mélange de Fisher-Yates, sur place. */
export function shuffle(items, random = secureRandom) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}
