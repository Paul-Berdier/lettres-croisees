import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAMMALECTE_FILE, loadDictionary, normalizeWord } from '../src/dictionary.js';

/*
 * Corpus de non-régression : une modification du dictionnaire (nouvelle source, retraits)
 * ne doit ni faire disparaître un mot courant, ni laisser entrer un nom propre, un sigle
 * ou une unité. Les mots fautifs sont nommés dans le message d'échec.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'test', 'fixtures');
const DATA_DIR = path.join(ROOT, 'data');
const HAS_GRAMMALECTE = existsSync(path.join(DATA_DIR, GRAMMALECTE_FILE));

/** Un mot par ligne (accents facultatifs), « # » commence un commentaire. */
function readFixture(name) {
  return readFileSync(path.join(FIXTURES, name), 'utf8')
    .split(/\r?\n/)
    .flatMap((line) => line.replace(/#.*/, '').trim().split(/\s+/))
    .filter(Boolean);
}

function assertAccepted(dictionary, words) {
  const missing = words.filter((w) => !dictionary.has(normalizeWord(w)));
  assert.equal(missing.length, 0, `absents : ${missing.map(normalizeWord).join(', ')}`);
}

function assertRefused(dictionary, words) {
  const accepted = words.filter((w) => dictionary.has(normalizeWord(w)));
  assert.equal(accepted.length, 0, `acceptés à tort : ${accepted.map(normalizeWord).join(', ')}`);
}

const accepted = readFixture('mots-acceptes.txt');
const refused = readFixture('mots-refuses.txt');
const modern = readFixture('mots-modernes.txt');
const dictionary = loadDictionary({ logger: { warn() {} } });

test('les listes du corpus sont bien formées', () => {
  assert.ok(accepted.length >= 500, `${accepted.length} mots acceptés seulement`);
  assert.ok(refused.length >= 80, `${refused.length} mots refusés seulement`);
  for (const [name, list] of [['acceptés', accepted], ['refusés', refused], ['modernes', modern]]) {
    const unplayable = list.filter((w) => normalizeWord(w) === null);
    assert.deepEqual(unplayable, [], `mots ${name} impossibles à poser : ${unplayable.join(', ')}`);
    const normalized = list.map(normalizeWord);
    const twice = normalized.filter((w, i) => normalized.indexOf(w) !== i);
    assert.deepEqual(twice, [], `mots ${name} en double : ${twice.join(', ')}`);
  }
  const both = accepted.map(normalizeWord).filter((w) => refused.map(normalizeWord).includes(w));
  assert.deepEqual(both, [], `mots à la fois acceptés et refusés : ${both.join(', ')}`);
});

test('les formes traditionnelles du corpus sont toutes acceptées', () => {
  assertAccepted(dictionary, accepted);
});

test('les mots anglais, formes fautives, sigles, unités et noms propres sont refusés', () => {
  assertRefused(dictionary, refused);
});

test('les mots récents sont acceptés une fois le lexique Grammalecte fusionné', (t) => {
  if (!HAS_GRAMMALECTE) {
    t.skip(`${GRAMMALECTE_FILE} absent : voir data/SOURCES.md`);
    return;
  }
  assertAccepted(dictionary, modern);
});

test('le lexique Grammalecte est accompagné du texte de sa licence', (t) => {
  if (!HAS_GRAMMALECTE) {
    t.skip(`${GRAMMALECTE_FILE} absent`);
    return;
  }
  assert.ok(existsSync(path.join(DATA_DIR, 'LICENCE-MPL-2.0.txt')), 'data/LICENCE-MPL-2.0.txt manquant');
});

test('un mot courant retiré par erreur fait échouer le corpus et y est nommé', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'lettres-corpus-'));
  try {
    copyFileSync(path.join(DATA_DIR, 'ajouts.txt'), path.join(dir, 'ajouts.txt'));
    const retraits = readFileSync(path.join(DATA_DIR, 'retraits.txt'), 'utf8');
    writeFileSync(path.join(dir, 'retraits.txt'), `${retraits}\nCHEVAUX\n`);
    const reduced = loadDictionary({ dataDir: dir, logger: { warn() {} } });
    assert.equal(reduced.has('CHEVAUX'), false);
    assert.throws(() => assertAccepted(reduced, accepted), (error) => {
      assert.match(error.message, /^absents : CHEVAUX$/m);
      return true;
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
