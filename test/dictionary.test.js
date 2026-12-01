import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  GRAMMALECTE_FILE,
  LEXICONS,
  MORPHALOU_FILE,
  WIKTIONNAIRE_FILE,
  buildDictionary,
  loadDictionary,
  normalizeWord,
  readGzWordFile,
} from '../src/dictionary.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');

// Le dictionnaire complet n'est chargé qu'une fois pour tout le fichier.
const warnings = [];
const dict = loadDictionary({ logger: { warn: (message) => warnings.push(message) } });

const silent = { warn() {} };
const tempDirs = [];
function tempDataDir(files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lettres-dico-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) writeFileSync(path.join(dir, name), content);
  return dir;
}
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

test('normalisation : majuscules, sans accents ni ligatures', () => {
  assert.equal(normalizeWord('Été'), 'ETE');
  assert.equal(normalizeWord('cœur'), 'COEUR');
  assert.equal(normalizeWord('Œuf'), 'OEUF');
  assert.equal(normalizeWord('Æsir'), 'AESIR');
  assert.equal(normalizeWord('garçon'), 'GARCON');
  assert.equal(normalizeWord('chef-lieu'), null);
  assert.equal(normalizeWord("aujourd'hui"), null);
  assert.equal(normalizeWord('a'), null);
});

test('normalisation : les accents décomposés (NFD) sont aussi retirés', () => {
  assert.equal(normalizeWord('été'), 'ETE');
  assert.equal(normalizeWord('  naïve  '), 'NAIVE');
});

test('ajouts et retraits', () => {
  const small = buildDictionary(['chat', 'chien', 'km'], { additions: ['qi'], exclusions: ['chien'] });
  assert.equal(small.has('CHAT'), true);
  assert.equal(small.has('QI'), true);
  assert.equal(small.has('CHIEN'), false);
  assert.equal(small.has('KM'), false);
});

test('le dictionnaire français complet contient les formes conjuguées et les pluriels', () => {
  assert.ok(dict.size > 300000, `taille ${dict.size}`);
  for (const w of ['MAISON', 'CHEVAUX', 'MANGERONS', 'ETE', 'COEUR', 'QI', 'KA', 'ZYTHUM']) {
    assert.equal(dict.has(w), true, w);
  }
  for (const w of ['XQZT', 'KG', 'CM']) assert.equal(dict.has(w), false, w);
});

test('les abréviations restantes sont refusées, les vrais mots courts restent', () => {
  for (const w of ['ETC', 'PH', 'MIN', 'DEP', 'EME', 'DIV', 'VAR']) assert.equal(dict.has(w), false, w);
  for (const w of ['MAX', 'PST', 'SEC', 'TEK', 'RHE']) assert.equal(dict.has(w), true, w);
});

test('les seuls mots sans voyelle sont BRRR, PFFT et PST', () => {
  const withoutVowel = [...dict.words()].filter((w) => !/[AEIOUY]/.test(w)).sort();
  assert.deepEqual(withoutVowel, ['BRRR', 'PFFT', 'PST']);
});

test('words() et l’itération parcourent exactement les mots du dictionnaire', () => {
  let count = 0;
  for (const word of dict.words()) {
    assert.equal(typeof word, 'string');
    count++;
  }
  assert.equal(count, dict.size);
  assert.equal([...dict].length, dict.size);
  const small = buildDictionary(['chat', 'chats', 'km']);
  assert.deepEqual([...small.words()].sort(), ['CHAT', 'CHATS']);
});

test('lookup : graphies accentuées et validité', () => {
  assert.deepEqual(dict.lookup('épée'), { word: 'EPEE', valid: true, forms: ['épée'] });
  assert.deepEqual(dict.lookup('EPEE').forms, ['épée']);
  const peche = dict.lookup('peche');
  assert.equal(peche.valid, true);
  for (const form of ['pêche', 'péché']) assert.ok(peche.forms.includes(form), peche.forms.join(', '));
  // Graphie sans accent gardée quand elle existe aussi dans la source.
  assert.deepEqual(dict.lookup('mais').forms, ['mais', 'maïs']);
  assert.deepEqual(dict.lookup('maison'), { word: 'MAISON', valid: true, forms: ['maison'] });
  assert.deepEqual(dict.lookup('zzzz'), { word: 'ZZZZ', valid: false, forms: ['zzzz'] });
  assert.deepEqual(dict.lookup('chef-lieu'), { word: null, valid: false, forms: [] });
  assert.deepEqual(dict.lookup(42), { word: null, valid: false, forms: [] });
  // Une abréviation retirée n'a plus de graphie connue.
  assert.equal(dict.lookup('dép').valid, false);
  assert.deepEqual(dict.lookup('dép').forms, ['dep']);
});

test('lookup : graphies sans doublon, retraits compris', () => {
  const small = buildDictionary(['pêche', 'péché', 'pêche', 'mais', 'maïs', 'été'], {
    additions: ['Été', 'ÉTÉ'],
    exclusions: ['maïs'],
  });
  assert.deepEqual(small.lookup('peche').forms, ['péché', 'pêche']);
  assert.deepEqual(small.lookup('ete').forms, ['été']);
  assert.deepEqual(small.lookup('mais'), { word: 'MAIS', valid: false, forms: ['mais'] });
});

/** Copie de data/ajouts.txt et data/retraits.txt, plus les fichiers donnés. */
function dataDirWith(files = {}) {
  const dir = tempDataDir(files);
  for (const name of ['ajouts.txt', 'retraits.txt']) {
    if (!(name in files)) copyFileSync(path.join(DATA_DIR, name), path.join(dir, name));
  }
  return dir;
}

const absent = (file) => `${file} absent : ce lexique est ignoré (voir data/SOURCES.md)`;

test('sans aucun lexique : un avertissement par fichier et la liste de base seule', () => {
  const warned = [];
  const base = loadDictionary({ dataDir: dataDirWith(), logger: { warn: (message) => warned.push(message) } });
  assert.deepEqual(warned, [absent(GRAMMALECTE_FILE), absent(MORPHALOU_FILE), absent(WIKTIONNAIRE_FILE)]);

  // Taille attendue : liste de base + ajouts − exclusions par défaut − retraits.
  const require = createRequire(import.meta.url);
  const source = JSON.parse(readFileSync(require.resolve('an-array-of-french-words'), 'utf8'));
  const readList = (name) =>
    readFileSync(path.join(DATA_DIR, name), 'utf8')
      .split(/\r?\n/)
      .map((line) => line.replace(/#.*/, '').trim())
      .filter(Boolean);
  const before = new Set();
  for (const raw of [...source, ...readList('ajouts.txt')]) {
    const word = normalizeWord(raw);
    if (word) before.add(word);
  }
  const oldExclusions = ['CC', 'CF', 'CG', 'CH', 'CL', 'CM', 'DG', 'DL', 'DM', 'KG', 'KM', 'MG', 'MS'];
  for (const raw of [...oldExclusions, ...readList('retraits.txt')]) before.delete(normalizeWord(raw));
  // Abréviations typographiques, puis fragments d'élision (JUSQU, LORSQU) de la liste de base.
  const newlyExcluded = [
    'DEP', 'DIV', 'EME', 'ETC', 'MIN', 'PH', 'VAR', 'FIG', 'JANV', 'JUILL', 'LAT', 'REF', 'MEN', 'JUSQU', 'LORSQU',
  ].filter((w) => before.has(w));
  assert.equal(newlyExcluded.length, 15);
  assert.equal(base.size, before.size - newlyExcluded.length);
  // Sans lexique hors vocabulaire courant, coreWords() parcourt tout le dictionnaire.
  assert.equal(base.coreSize, base.size);
  // Même résultat en demandant la liste de base seule, cette fois sans avertissement.
  const explicit = loadDictionary({ dataDir: dataDirWith(), lexicons: [], logger: { warn: () => assert.fail() } });
  assert.equal(explicit.size, base.size);
});

test('readGzWordFile : fichier absent, commentaires et lignes vides', () => {
  const warned = [];
  const logger = { warn: (message) => warned.push(message) };
  assert.deepEqual(readGzWordFile(path.join(tmpdir(), 'nulle-part', GRAMMALECTE_FILE), logger), []);
  assert.equal(warned.length, 1);

  const dir = tempDataDir({
    [GRAMMALECTE_FILE]: gzipSync('# Licence : MPL-2.0\r\ncourriel\r\n\r\n  émoji  \n# fin\nœuvre'),
  });
  assert.deepEqual(readGzWordFile(path.join(dir, GRAMMALECTE_FILE), logger), ['courriel', 'émoji', 'œuvre']);
  assert.equal(warned.length, 1);
});

test('un lexique tronqué arrête le chargement avec une erreur en français qui le nomme', () => {
  const whole = gzipSync('# Licence : LGPL-LR\n' + 'désâmer\n'.repeat(2000));
  const dir = tempDataDir({ [MORPHALOU_FILE]: whole.subarray(0, Math.floor(whole.length / 2)) });
  const truncated = (error) => {
    assert.match(error.message, /^morphalou-mots\.txt\.gz illisible \(fichier \.gz corrompu \? voir data\/SOURCES\.md\) : /);
    assert.equal(error.cause?.code, 'Z_BUF_ERROR');
    return true;
  };
  assert.throws(() => readGzWordFile(path.join(dir, MORPHALOU_FILE), silent), truncated);
  // Au démarrage du serveur : pas de dictionnaire amputé, le chargement échoue.
  assert.throws(() => loadDictionary({ dataDir: dir, logger: silent }), truncated);
  // Un fichier qui n'est pas du gzip est nommé de la même façon.
  writeFileSync(path.join(dir, MORPHALOU_FILE), 'pas du gzip');
  assert.throws(() => loadDictionary({ dataDir: dir, logger: silent }), /^Error: morphalou-mots\.txt\.gz illisible/);
});

test('LEXICONS : Grammalecte, Morphalou puis Wiktionnaire ; seul Grammalecte est courant', () => {
  assert.deepEqual(LEXICONS, [
    { file: GRAMMALECTE_FILE, core: true },
    { file: MORPHALOU_FILE, core: false },
    { file: WIKTIONNAIRE_FILE, core: false },
  ]);
});

test('le lexique Grammalecte seul est fusionné avant les retraits, un avertissement par fichier absent', () => {
  const warned = [];
  const dir = dataDirWith({
    [GRAMMALECTE_FILE]: gzipSync('# commentaire\ncourriel\nblog\némoji\netc\nmangeer\n'),
    'ajouts.txt': '# ajouts\nqi\n',
    'retraits.txt': 'mangeer\n',
  });
  const merged = loadDictionary({ dataDir: dir, logger: { warn: (m) => warned.push(m) } });
  assert.deepEqual(warned, [absent(MORPHALOU_FILE), absent(WIKTIONNAIRE_FILE)]);
  for (const w of ['COURRIEL', 'BLOG', 'EMOJI', 'MAISON', 'CHEVAUX', 'QI']) assert.equal(merged.has(w), true, w);
  // Les exclusions par défaut et data/retraits.txt passent après la fusion.
  for (const w of ['ETC', 'MANGEER']) assert.equal(merged.has(w), false, w);
  assert.deepEqual(merged.lookup('emoji').forms, ['émoji']);
});

test('les trois lexiques : fusion, retraits, graphies de toutes les sources et vocabulaire courant', () => {
  const warned = [];
  const dir = dataDirWith({
    [GRAMMALECTE_FILE]: gzipSync('# Grammalecte\ncourriel\nwu\n'),
    [MORPHALOU_FILE]: gzipSync('# Morphalou\nwu\ndésâmer\npéché\n'),
    [WIKTIONNAIRE_FILE]: gzipSync('# Wiktionnaire\nredémascler\nwu\nmaïs\nzoiseau\n'),
    'retraits.txt': 'zoiseau\n',
  });
  const merged = loadDictionary({ dataDir: dir, logger: { warn: (m) => warned.push(m) } });
  assert.deepEqual(warned, []);
  for (const w of ['COURRIEL', 'WU', 'DESAMER', 'REDEMASCLER', 'MAISON']) assert.equal(merged.has(w), true, w);
  assert.equal(merged.has('ZOISEAU'), false);
  // Les graphies accentuées viennent de toutes les sources (« péché » de Morphalou).
  for (const form of ['pêche', 'péché']) assert.ok(merged.lookup('peche').forms.includes(form), form);
  assert.deepEqual(merged.lookup('mais').forms, ['mais', 'maïs']);
  assert.deepEqual(merged.lookup('desamer').forms, ['désâmer']);
  // Vocabulaire courant : base, ajouts et Grammalecte, sans les mots propres à Morphalou
  // ou au Wiktionnaire.
  const core = new Set(merged.coreWords());
  assert.equal(core.size, merged.coreSize);
  for (const w of ['COURRIEL', 'WU', 'MAISON']) assert.ok(core.has(w), w);
  for (const w of ['DESAMER', 'REDEMASCLER']) assert.equal(core.has(w), false, w);
  assert.equal(merged.size, merged.coreSize + 2);
});

test('coreWords : vocabulaire courant quel que soit l’ordre des lexiques, retraits compris', () => {
  const small = buildDictionary(['chat', 'chien', 'km'], {
    additions: ['qi'],
    exclusions: ['chien', 'rare'],
    lexicons: [
      { words: ['rare', 'rarissime', 'chat'] },
      { words: ['courriel', 'chien', 'wu'], core: true },
      { words: ['wu', 'désâmer'], core: false },
    ],
  });
  assert.deepEqual([...small.words()].sort(), ['CHAT', 'COURRIEL', 'DESAMER', 'QI', 'RARISSIME', 'WU']);
  assert.deepEqual([...small.coreWords()].sort(), ['CHAT', 'COURRIEL', 'QI', 'WU']);
  assert.equal(small.coreSize, 4);
  assert.equal(small.size, 6);
  // Un dictionnaire sans mot courant n'a pas de vocabulaire courant.
  const empty = buildDictionary([], { lexicons: [{ words: ['chat'] }] });
  assert.deepEqual([...empty.coreWords()], []);
  assert.equal(empty.coreSize, 0);
  assert.equal(empty.has('CHAT'), true);
});

test('normalisation rapide des graphies en minuscules, identique à la décomposition Unicode', () => {
  const slow = (raw) => {
    const word = raw.replace(/œ/g, 'OE').replace(/æ/g, 'AE').normalize('NFD').replace(/\p{M}/gu, '').toUpperCase();
    return /^[A-Z]{2,15}$/.test(word) ? word : null;
  };
  const samples = ['àâäáãå', 'çéèêëí', 'ìîïñôö', 'óòõùûü', 'úÿœæ', 'cœur', 'señor', 'ægagropile', 'é', 'ééééééééééééééé', 'éééééééééééééééé'];
  for (const raw of samples) assert.equal(normalizeWord(raw), slow(raw), raw);
  assert.equal(normalizeWord('été'), 'ETE');
  assert.equal(normalizeWord('ÉTÉ'), 'ETE');
  assert.equal(normalizeWord('e\u0301te\u0301'), 'ETE');
  assert.equal(normalizeWord('bō'), 'BO');
});

test('le dictionnaire complet : vocabulaire courant inclus, mots rares à part', () => {
  assert.deepEqual(warnings, []);
  assert.ok(dict.size > 1_200_000, `${dict.size} mots`);
  assert.ok(dict.coreSize > 350_000 && dict.coreSize < 500_000, `${dict.coreSize} mots courants`);
  const core = new Set(dict.coreWords());
  assert.equal(core.size, dict.coreSize);
  for (const w of ['MAISON', 'COURRIEL', 'WU', 'QI', 'EMOJI']) assert.ok(core.has(w), w);
  // Formes rares du seul Wiktionnaire : acceptées, mais pas jouées par l'ordinateur.
  for (const w of ['DESEBOURIFFERAI', 'REDEMASCLAMES']) {
    assert.equal(dict.has(w), true, w);
    assert.equal(core.has(w), false, w);
  }
});
