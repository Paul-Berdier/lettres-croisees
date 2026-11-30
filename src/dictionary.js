import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

/** Abréviations (unités, sigles) présentes dans la liste source mais refusées en jeu. */
const DEFAULT_EXCLUSIONS = ['CC', 'CF', 'CG', 'CH', 'CL', 'CM', 'DG', 'DL', 'DM', 'KG', 'KM', 'MG', 'MS'];

/**
 * Met un mot au format du jeu : majuscules sans accents (É → E, Œ → OE).
 * Renvoie null si le mot n'est pas jouable (tiret, apostrophe, espace, longueur).
 */
export function normalizeWord(raw) {
  if (typeof raw !== 'string') return null;
  const word = raw
    .trim()
    .replace(/œ/gi, 'OE')
    .replace(/æ/gi, 'AE')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase();
  return /^[A-Z]{2,15}$/.test(word) ? word : null;
}

function readWordFile(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, '').trim())
    .filter(Boolean);
}

/**
 * Construit le dictionnaire à partir d'une liste de mots, d'ajouts et de retraits.
 * @returns {{ has:(word:string)=>boolean, size:number }}
 */
export function buildDictionary(sourceWords, { additions = [], exclusions = [] } = {}) {
  const words = new Set();
  for (const raw of sourceWords) {
    const word = normalizeWord(raw);
    if (word) words.add(word);
  }
  for (const raw of additions) {
    const word = normalizeWord(raw);
    if (word) words.add(word);
  }
  for (const raw of [...DEFAULT_EXCLUSIONS, ...exclusions]) {
    const word = normalizeWord(raw);
    if (word) words.delete(word);
  }
  return {
    has: (word) => typeof word === 'string' && words.has(word),
    get size() {
      return words.size;
    },
  };
}

/** Charge la liste libre « an-array-of-french-words » et les fichiers d'ajustement de data/. */
export function loadDictionary({ dataDir = DATA_DIR } = {}) {
  const sourceFile = require.resolve('an-array-of-french-words');
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
  return buildDictionary(source, {
    additions: readWordFile(path.join(dataDir, 'ajouts.txt')),
    exclusions: readWordFile(path.join(dataDir, 'retraits.txt')),
  });
}
