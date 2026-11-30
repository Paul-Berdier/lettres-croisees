import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  GRAMMALECTE_FILE,
  buildDictionary,
  loadDictionary,
  normalizeWord,
  readGzWordFile,
} from '../src/dictionary.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'data');
const HAS_GRAMMALECTE = existsSync(path.join(DATA_DIR, GRAMMALECTE_FILE));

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

test('sans le lexique Grammalecte : un seul avertissement et seules les abréviations en moins', (t) => {
  if (HAS_GRAMMALECTE) {
    t.skip(`${GRAMMALECTE_FILE} présent : le dictionnaire n'est pas réduit à la liste de base`);
    return;
  }
  assert.equal(warnings.length, 1, warnings.join(' / '));
  assert.match(warnings[0], /grammalecte-mots\.txt\.gz absent : dictionnaire de base seul/);

  // Taille attendue avant ce changement : liste de base + ajouts − anciennes exclusions − retraits.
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
  const newlyExcluded = ['DEP', 'DIV', 'EME', 'ETC', 'MIN', 'PH', 'VAR'].filter((w) => before.has(w));
  assert.equal(newlyExcluded.length, 7);
  assert.equal(dict.size, before.size - newlyExcluded.length);
});

test('readGzWordFile : fichier absent, commentaires et lignes vides', () => {
  const warned = [];
  const logger = { warn: (message) => warned.push(message) };
  assert.deepEqual(readGzWordFile(path.join(tmpdir(), 'nulle-part', GRAMMALECTE_FILE), logger), []);
  assert.equal(warned.length, 1);

  const dir = tempDataDir({
    [GRAMMALECTE_FILE]: gzipSync('# Licence : MPL-2.0\r\ncourriel\r\n\r\n  émoji  \n# fin\n'),
  });
  assert.deepEqual(readGzWordFile(path.join(dir, GRAMMALECTE_FILE), logger), ['courriel', 'émoji']);
  assert.equal(warned.length, 1);
});

test('le lexique Grammalecte, s’il est présent, est fusionné avant les retraits', () => {
  const warned = [];
  const dir = tempDataDir({
    [GRAMMALECTE_FILE]: gzipSync('# commentaire\ncourriel\nblog\némoji\netc\nmangeer\n'),
    'ajouts.txt': '# ajouts\nqi\n',
    'retraits.txt': 'mangeer\n',
  });
  const merged = loadDictionary({ dataDir: dir, logger: { warn: (m) => warned.push(m) } });
  assert.deepEqual(warned, []);
  for (const w of ['COURRIEL', 'BLOG', 'EMOJI', 'MAISON', 'CHEVAUX', 'QI']) assert.equal(merged.has(w), true, w);
  // Les exclusions par défaut et data/retraits.txt passent après la fusion.
  for (const w of ['ETC', 'MANGEER']) assert.equal(merged.has(w), false, w);
  assert.deepEqual(merged.lookup('emoji').forms, ['émoji']);
});
