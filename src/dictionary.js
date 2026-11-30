import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

/** Fichier facultatif produit par scripts/build-dictionary.mjs (lexique Grammalecte, MPL 2.0). */
export const GRAMMALECTE_FILE = 'grammalecte-mots.txt.gz';

/** Abréviations (unités, sigles) présentes dans la liste source mais refusées en jeu. */
const DEFAULT_EXCLUSIONS = [
  'CC', 'CF', 'CG', 'CH', 'CL', 'CM', 'DG', 'DL', 'DM', 'KG', 'KM', 'MG', 'MS',
  'DEP', 'DIV', 'EME', 'ETC', 'MIN', 'PH', 'VAR',
];

const frenchOrder = new Intl.Collator('fr');
const PLAIN_ASCII = /^[A-Za-z]+$/;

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
    .replace(/\p{M}/gu, '')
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
 * Lit une liste de mots compressée (gzip), un mot par ligne, lignes « # » ignorées.
 * Renvoie [] et prévient une fois si le fichier est absent.
 */
export function readGzWordFile(file, logger = console) {
  if (!existsSync(file)) {
    logger?.warn?.(`${path.basename(file)} absent : dictionnaire de base seul`);
    return [];
  }
  return gunzipSync(readFileSync(file))
    .toString('utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

/**
 * Retient les graphies d'un mot qui en a au moins une accentuée (« pêche » et « péché »
 * pour PECHE). La graphie sans accent n'est gardée que si elle existe aussi dans la
 * source (MAIS : « mais » et « maïs »). Les mots sans accent ne coûtent rien en mémoire.
 * @param {boolean} seen le mot normalisé était déjà connu avant cette graphie
 */
function rememberForm(accentsOf, raw, word, seen) {
  const known = accentsOf.get(word);
  // Cas le plus fréquent, sans calcul : un mot sans accent qui n'a pas d'autre graphie.
  if (known === undefined && PLAIN_ASCII.test(raw)) return;
  const form = raw.trim().normalize('NFC').toLowerCase();
  const plain = word.toLowerCase();
  if (known === undefined) {
    // Sans entrée, les graphies déjà vues de ce mot étaient toutes sans accent.
    if (form !== plain) accentsOf.set(word, seen ? `${plain}|${form}` : form);
  } else if (!`|${known}|`.includes(`|${form}|`)) {
    accentsOf.set(word, `${known}|${form}`);
  }
}

/**
 * Construit le dictionnaire à partir d'une liste de mots, d'ajouts et de retraits.
 * @returns {{ has:(word:string)=>boolean, size:number, words:()=>Iterator<string>,
 *   lookup:(raw:string)=>{word:string|null, valid:boolean, forms:string[]} }}
 */
export function buildDictionary(sourceWords, { additions = [], exclusions = [] } = {}) {
  const words = new Set();
  const accentsOf = new Map();
  for (const list of [sourceWords, additions]) {
    for (const raw of list) {
      const word = normalizeWord(raw);
      if (!word) continue;
      const seen = words.has(word);
      words.add(word);
      rememberForm(accentsOf, raw, word, seen);
    }
  }
  for (const raw of [...DEFAULT_EXCLUSIONS, ...exclusions]) {
    const word = normalizeWord(raw);
    if (!word) continue;
    words.delete(word);
    accentsOf.delete(word);
  }
  const has = (word) => typeof word === 'string' && words.has(word);
  return {
    has,
    get size() {
      return words.size;
    },
    /** Parcourt les mots normalisés (sans ordre particulier). */
    words: () => words.values(),
    [Symbol.iterator]: () => words.values(),
    /**
     * Recherche un mot saisi librement (accents facultatifs).
     * `forms` donne les graphies accentuées connues, utiles pour chercher une définition.
     */
    lookup(raw) {
      const word = normalizeWord(raw);
      if (!word) return { word: null, valid: false, forms: [] };
      const known = accentsOf.get(word);
      const forms = known ? known.split('|').sort(frenchOrder.compare) : [word.toLowerCase()];
      return { word, valid: has(word), forms };
    },
  };
}

/**
 * Charge la liste libre « an-array-of-french-words », le lexique Grammalecte s'il a été
 * généré (data/grammalecte-mots.txt.gz, facultatif) et les fichiers d'ajustement de data/.
 */
export function loadDictionary({ dataDir = DATA_DIR, logger = console } = {}) {
  const sourceFile = require.resolve('an-array-of-french-words');
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
  const extra = readGzWordFile(path.join(dataDir, GRAMMALECTE_FILE), logger);
  return buildDictionary(extra.length > 0 ? [...source, ...extra] : source, {
    additions: readWordFile(path.join(dataDir, 'ajouts.txt')),
    exclusions: readWordFile(path.join(dataDir, 'retraits.txt')),
  });
}
