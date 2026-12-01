import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { LEXICONS, normalizeWord } from '../src/dictionary.js';
import { SOURCES, VOWELLESS_ALLOWED } from '../scripts/build-lexiques.mjs';

/*
 * Contrôle des trois lexiques versionnés dans data/ : chacun garde l'en-tête de sa source
 * et de sa licence, et ne contient que des graphies jouables, triées et sans doublon.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const collator = new Intl.Collator('fr');
const order = (a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);

for (const [name, source] of Object.entries(SOURCES)) {
  test(`data/${source.file} : en-tête, licence et graphies jouables triées (${name})`, () => {
    assert.ok(LEXICONS.some((lexicon) => lexicon.file === source.file), `${source.file} absent de LEXICONS`);
    const file = path.join(ROOT, 'data', source.file);
    // Chaque fichier doit rester loin de la limite de 50 Mo de GitHub.
    assert.ok(statSync(file).size < 10 * 1024 * 1024, `${source.file} : ${statSync(file).size} octets`);
    const lines = gunzipSync(readFileSync(file)).toString('utf8').split('\n');
    assert.equal(lines.pop(), '', 'dernière ligne terminée par un saut de ligne');
    const header = lines.filter((line) => line.startsWith('#'));
    const words = lines.slice(header.length);
    assert.ok(words.every((line) => !line.startsWith('#')), 'en-tête en début de fichier seulement');

    const text = header.join('\n');
    for (const expected of [
      `# Source : ${source.title}`,
      `# URL : ${source.url}`,
      `# Version : ${source.version}`,
      `# SHA-256 de l'entrée (${source.input}) : ${source.sha256}`,
      `# Licence : ${source.licence} ; texte : ${source.licenceFile}`,
      '# Modifications : extraction des formes simples, filtrage (',
    ]) {
      assert.ok(text.includes(expected), `${source.file} : « ${expected} » manque dans l'en-tête`);
    }
    assert.match(source.sha256, /^[0-9a-f]{64}$/, 'empreinte épinglée');
    assert.ok(existsSync(path.join(ROOT, source.licenceFile)), `${source.licenceFile} manquant`);

    assert.ok(words.length > 400_000, `${words.length} graphies`);
    let previous = null;
    for (const word of words) {
      assert.equal(word, word.normalize('NFC').toLowerCase().trim(), `graphie non normalisée : ${word}`);
      const normalized = normalizeWord(word);
      assert.ok(normalized, `graphie injouable : ${word}`);
      assert.ok(/[AEIOUY]/.test(normalized) || VOWELLESS_ALLOWED.has(normalized), `sans voyelle : ${word}`);
      if (previous !== null) assert.ok(order(previous, word) < 0, `ordre ou doublon : ${previous} puis ${word}`);
      previous = word;
    }
  });
}

test('les textes des licences sont fournis avec les listes de mots', () => {
  const mpl = readFileSync(path.join(ROOT, 'data', 'licences', 'MPL-2.0.txt'), 'utf8');
  assert.match(mpl, /^Mozilla Public License Version 2\.0/);
  const lgpllr = readFileSync(path.join(ROOT, 'data', 'licences', 'LGPL-LR.txt'), 'utf8');
  assert.match(lgpllr, /Lesser General Public License For Linguistic Resources/);
  const ccbysa = readFileSync(path.join(ROOT, 'data', 'licences', 'CC-BY-SA-4.0.md'), 'utf8');
  for (const expected of [
    'https://creativecommons.org/licenses/by-sa/4.0/legalcode.fr',
    'contributeurs',
    'kaikki.org',
    'wiktextract',
    '## Modifications',
    SOURCES.wiktionnaire.sha256,
  ]) {
    assert.ok(ccbysa.includes(expected), expected);
  }
});
