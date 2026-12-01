import { readFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

/** Lexiques facultatifs produits par scripts/build-lexiques.mjs, chacun sous sa licence. */
export const GRAMMALECTE_FILE = 'grammalecte-mots.txt.gz';
export const MORPHALOU_FILE = 'morphalou-mots.txt.gz';
export const WIKTIONNAIRE_FILE = 'wiktionnaire-mots.txt.gz';

/**
 * Lexiques chargés après la liste de base, dans cet ordre. `core` : leurs mots font partie
 * du vocabulaire courant (coreWords), celui que l'adversaire ordinateur peut jouer.
 */
export const LEXICONS = [
  { file: GRAMMALECTE_FILE, core: true },
  { file: MORPHALOU_FILE, core: false },
  { file: WIKTIONNAIRE_FILE, core: false },
];

/**
 * Abréviations et fragments présents dans la liste source (an-array-of-french-words) mais
 * refusés en jeu, quelle que soit la liste qui les donne.
 */
const DEFAULT_EXCLUSIONS = [
  // Unités et sigles
  'CC', 'CF', 'CG', 'CH', 'CL', 'CM', 'DG', 'DL', 'DM', 'KG', 'KM', 'MG', 'MS',
  // Abréviations typographiques
  'DEP', 'DIV', 'EME', 'ETC', 'MIN', 'PH', 'VAR',
  // Abréviations typographiques que la liste de base donne comme mots : « fig. » (figure),
  // « janv. », « juill. », « lat. » (latin), « réf. », « men. ». Grammalecte refuse fig, janv,
  // lat et réf comme abréviations (note abty). Le Wiktionnaire donne aussi « fig » et « réf »
  // comme apocopes familières (figurine, référence) : le refus de Grammalecte l'emporte, et
  // scripts/build-lexiques.mjs écarte aussi leurs pluriels FIGS et RÉFS.
  'FIG', 'JANV', 'JUILL', 'LAT', 'REF', 'MEN',
  // Fragments d'élision : « jusqu' » et « lorsqu' » ne s'écrivent jamais seuls
  'JUSQU', 'LORSQU',
];

const frenchOrder = new Intl.Collator('fr');
const PLAIN_ASCII = /^[A-Za-z]+$/;
const PLAIN_LOWER = /^[a-z]{2,15}$/;

/**
 * Lettres minuscules accentuées des lexiques, avec leur forme de jeu. Une graphie écrite
 * avec ces seules lettres et a–z (cas de presque toutes les lignes) est normalisée sans
 * passer par la décomposition Unicode, deux fois plus lente au chargement.
 */
const FOLDED = new Map(
  Object.entries({
    à: 'A', â: 'A', ä: 'A', á: 'A', ã: 'A', å: 'A', ç: 'C', é: 'E', è: 'E', ê: 'E', ë: 'E',
    î: 'I', ï: 'I', í: 'I', ì: 'I', ñ: 'N', ô: 'O', ö: 'O', ó: 'O', ò: 'O', õ: 'O',
    ù: 'U', û: 'U', ü: 'U', ú: 'U', ÿ: 'Y', œ: 'OE', æ: 'AE',
  }),
);
const CODE_A = 97;
const CODE_Z = 122;

/** Forme de jeu d'une graphie en minuscules (a–z et FOLDED), ou undefined pour une autre. */
function foldLowercase(raw) {
  let word = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code >= CODE_A && code <= CODE_Z) {
      word += String.fromCharCode(code - 32);
    } else {
      const folded = FOLDED.get(raw[i]);
      if (folded === undefined) return undefined;
      word += folded;
    }
  }
  return word;
}

/**
 * Met un mot au format du jeu : majuscules sans accents (É → E, Œ → OE).
 * Renvoie null si le mot n'est pas jouable (tiret, apostrophe, espace, longueur).
 */
export function normalizeWord(raw) {
  if (typeof raw !== 'string') return null;
  // Cas le plus fréquent des lexiques, sans normalisation Unicode.
  if (PLAIN_LOWER.test(raw)) return raw.toUpperCase();
  const folded = foldLowercase(raw);
  if (folded !== undefined) return folded.length >= 2 && folded.length <= 15 ? folded : null;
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

/** Message d'avertissement d'un lexique facultatif absent (un seul par fichier). */
function warnAbsent(file, logger) {
  logger?.warn?.(`${path.basename(file)} absent : ce lexique est ignoré (voir data/SOURCES.md)`);
}

const NEWLINE = 0x0a;
const HASH = 0x23;

/**
 * Parcourt une liste de mots compressée (gzip), un mot par ligne, sans « # » ni lignes
 * vides. Seul le fichier décompressé est gardé le temps du parcours : ni tableau des
 * lignes, ni tableau des mots (le lexique du Wiktionnaire dépasse le million de lignes).
 * Chaque ligne est décodée à part : une graphie gardée (accents de lookup) ne retient
 * pas en mémoire tout le texte dont elle serait une sous-chaîne.
 * Un fichier présent mais illisible (tronqué, corrompu) arrête le chargement avec une
 * erreur qui le nomme : mieux vaut un serveur qui ne démarre pas qu'un dictionnaire amputé.
 */
function* gzWords(file) {
  let bytes;
  try {
    bytes = gunzipSync(readFileSync(file));
  } catch (error) {
    throw new Error(`${path.basename(file)} illisible (fichier .gz corrompu ? voir data/SOURCES.md) : ${error.message}`, {
      cause: error,
    });
  }
  let start = 0;
  while (start < bytes.length) {
    let end = bytes.indexOf(NEWLINE, start);
    if (end < 0) end = bytes.length;
    if (end > start && bytes[start] !== HASH) {
      const word = bytes.toString('utf8', start, end).trim();
      if (word && !word.startsWith('#')) yield word;
    }
    start = end + 1;
  }
}

/**
 * Lit une liste de mots compressée (gzip), un mot par ligne, lignes « # » ignorées.
 * Renvoie [] et prévient une fois si le fichier est absent.
 */
export function readGzWordFile(file, logger = console) {
  if (!existsSync(file)) {
    warnAbsent(file, logger);
    return [];
  }
  return [...gzWords(file)];
}

/**
 * Lexique facultatif lu au moment où buildDictionary le parcourt, pour n'avoir qu'un
 * fichier décompressé en mémoire à la fois. Prévient une fois, tout de suite, s'il manque.
 */
function lazyGzWordFile(file, logger) {
  if (!existsSync(file)) {
    warnAbsent(file, logger);
    return [];
  }
  return { [Symbol.iterator]: () => gzWords(file) };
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
  // Les lexiques sont déjà en minuscules NFC : la graphie est gardée telle quelle.
  const form = foldLowercase(raw) === undefined ? raw.trim().normalize('NFC').toLowerCase() : raw;
  const plain = word.toLowerCase();
  if (known === undefined) {
    // Sans entrée, les graphies déjà vues de ce mot étaient toutes sans accent.
    if (form !== plain) accentsOf.set(word, seen ? `${plain}|${form}` : form);
  } else if (!`|${known}|`.includes(`|${form}|`)) {
    accentsOf.set(word, `${known}|${form}`);
  }
}

/**
 * Construit le dictionnaire à partir d'une liste de mots, d'ajouts, de retraits et de
 * lexiques supplémentaires. Les retraits (DEFAULT_EXCLUSIONS puis `exclusions`) l'emportent
 * sur toutes les listes, quel que soit leur ordre.
 *
 * Le vocabulaire courant (coreWords) réunit la liste de base, les ajouts et les lexiques
 * marqués `core` : sans autre lexique, il est égal au dictionnaire entier. Ces listes sont
 * lues en premier : leurs mots occupent le début du Set (ordre d'insertion), ce qui évite
 * d'en tenir une copie.
 *
 * @param {Iterable<string>} sourceWords liste de base
 * @param {{ additions?: Iterable<string>, exclusions?: Iterable<string>,
 *   lexicons?: { words: Iterable<string>, core?: boolean }[] }} [options]
 * @returns {{ has:(word:string)=>boolean, size:number, coreSize:number,
 *   words:()=>Iterator<string>, coreWords:()=>Iterator<string>,
 *   lookup:(raw:string)=>{word:string|null, valid:boolean, forms:string[]} }}
 */
export function buildDictionary(sourceWords, { additions = [], exclusions = [], lexicons = [] } = {}) {
  const removed = new Set();
  for (const raw of [...DEFAULT_EXCLUSIONS, ...exclusions]) {
    const word = normalizeWord(raw);
    if (word) removed.add(word);
  }
  const words = new Set();
  const accentsOf = new Map();
  const lists = [{ words: sourceWords, core: true }, { words: additions, core: true }, ...lexicons];
  const ordered = [...lists.filter((list) => list.core === true), ...lists.filter((list) => list.core !== true)];
  let coreSize = null;
  for (const list of ordered) {
    if (coreSize === null && list.core !== true) coreSize = words.size;
    for (const raw of list.words) {
      const word = normalizeWord(raw);
      if (!word) continue;
      // Une seule recherche dans le Set pour les mots déjà vus, les plus nombreux.
      const before = words.size;
      words.add(word);
      const seen = words.size === before;
      if (!seen && removed.has(word)) {
        words.delete(word);
        continue;
      }
      rememberForm(accentsOf, raw, word, seen);
    }
  }
  coreSize ??= words.size;
  const has = (word) => typeof word === 'string' && words.has(word);
  function* coreWords() {
    if (coreSize === 0) return;
    let count = 0;
    for (const word of words) {
      yield word;
      if (++count === coreSize) return;
    }
  }
  return {
    has,
    get size() {
      return words.size;
    },
    /** Nombre de mots du vocabulaire courant. */
    get coreSize() {
      return coreSize;
    },
    /** Parcourt les mots normalisés (sans ordre particulier). */
    words: () => words.values(),
    /**
     * Parcourt le vocabulaire courant : liste de base, ajouts et lexique Grammalecte, sans
     * les formes rares propres à Morphalou ou au Wiktionnaire. Pour l'adversaire ordinateur.
     */
    coreWords,
    [Symbol.iterator]: () => words.values(),
    /**
     * Recherche un mot saisi librement (accents facultatifs).
     * `forms` donne les graphies accentuées connues, toutes sources confondues, utiles pour
     * chercher une définition.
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
 * Charge la liste libre « an-array-of-french-words », puis chaque lexique de LEXICONS
 * présent dans data/ (Grammalecte, Morphalou, Wiktionnaire ; un avertissement par fichier
 * absent) et enfin les fichiers d'ajustement data/ajouts.txt et data/retraits.txt. Les
 * lexiques sont décompressés l'un après l'autre, pendant la construction.
 *
 * @param {{ dataDir?: string, logger?: { warn?: Function },
 *   lexicons?: { file: string, core: boolean }[] }} [options] `lexicons: []` charge la
 *   liste de base seule (tests du générateur de coups, dont les scores attendus ne doivent
 *   pas bouger quand les lexiques sont reconstruits).
 */
export function loadDictionary({ dataDir = DATA_DIR, logger = console, lexicons: lexiconFiles = LEXICONS } = {}) {
  const sourceFile = require.resolve('an-array-of-french-words');
  const source = JSON.parse(readFileSync(sourceFile, 'utf8'));
  const lexicons = lexiconFiles.map(({ file, core }) => ({
    words: lazyGzWordFile(path.join(dataDir, file), logger),
    core,
  }));
  return buildDictionary(source, {
    additions: readWordFile(path.join(dataDir, 'ajouts.txt')),
    exclusions: readWordFile(path.join(dataDir, 'retraits.txt')),
    lexicons,
  });
}
