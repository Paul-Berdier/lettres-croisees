import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { readGzWordFile } from '../src/dictionary.js';
import {
  DEFAULT_OUT,
  EXCLUDED_TAGS,
  LexiconHeaderError,
  PINNED,
  filterLexicon,
  main,
} from '../scripts/build-dictionary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'build-dictionary.mjs');

/** Lexique synthétique au format Grammalecte : BOM, fins de ligne CRLF, commentaires. */
const ROWS = [
  ['maison', 'nom fem sg'],
  ['maisons', 'nom fem pl'],
  ['France', 'npr fem sg'],
  ['paris', 'npr mas inv'],
  ['kWh', 'symb'],
  ['kg', 'unit'],
  ['SNCF', 'sig'],
  ['tgv', 'sig'],
  ['mhz', 'nom mas inv'],
  ['psst', 'interj'],
  ['brrr', 'interj'],
  ['pfft', 'interj'],
  ['pst', 'interj'],
  ['chef-lieu', 'nom mas sg'],
  ['aujourd’hui', 'adv'],
  ['etc.', 'adv'],
  ['oignon', 'nom mas sg'],
  ['ognon', 'nom mas sg'],
  ['courriel', 'nom mas sg'],
  ['émoji', 'nom mas sg'],
  ['émojis', 'nom mas pl'],
  ['ba', 'nom mas sg'],
  ['vé', 'nom mas sg'],
  ['blog', 'nom mas sg'],
  ['blog', 'nom mas sg'],
  ['œuf', 'nom mas sg'],
  ['zèbre', 'nom mas sg'],
  ['', 'nom'],
];
function lexiconText(rows = ROWS) {
  const lines = ['# Lexique synthétique pour les tests', 'id\tfid\tFlexion\tLemme\tÉtiquettes\tNotes'];
  rows.forEach(([form, tags], i) => {
    if (i === 10) lines.push('# commentaire au milieu', '');
    lines.push(`${i + 1}\t${i + 1}\t${form}\t${form}\t${tags}\t`);
  });
  return `﻿${lines.join('\r\n')}\r\n`;
}

const EXPECTED_FORMS = [
  'ba', 'blog', 'brrr', 'courriel', 'émoji', 'émojis', 'maison', 'maisons',
  'œuf', 'ognon', 'oignon', 'pfft', 'pst', 'vé', 'zèbre',
];
const BASE = new Set(['MAISON', 'MAISONS', 'OIGNON', 'BLOG']);

const tempDirs = [];
function tempFile(name, content) {
  const dir = mkdtempSync(path.join(tmpdir(), 'lettres-lexique-'));
  tempDirs.push(dir);
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const sink = () => {
  const lines = [];
  const push = (...args) => lines.push(args.join(' '));
  push.lines = lines;
  return push;
};

test('filterLexicon garde les formes jouables, en minuscules accentuées et triées', () => {
  const { forms } = filterLexicon(lexiconText(), { baseWords: BASE });
  assert.deepEqual(forms, EXPECTED_FORMS);
  // Orthographes traditionnelle et rectifiée gardées toutes les deux.
  assert.ok(forms.includes('oignon') && forms.includes('ognon'));
});

test('filterLexicon écarte noms propres, symboles, sigles, composés et mots sans voyelle', () => {
  const { forms, report } = filterLexicon(lexiconText(), { baseWords: BASE });
  for (const dropped of ['France', 'france', 'paris', 'kWh', 'kwh', 'kg', 'SNCF', 'tgv', 'mhz', 'psst', 'chef-lieu', 'etc.']) {
    assert.equal(forms.includes(dropped), false, dropped);
  }
  assert.deepEqual(report.dropped, { majuscule: 3, etiquette: 3, injouable: 3, sansVoyelle: 2, incomplete: 1 });
  assert.equal(report.rows, ROWS.length);
  assert.equal(report.forms, EXPECTED_FORMS.length);
  assert.equal(report.words, EXPECTED_FORMS.length);
});

test('filterLexicon : rapport par étiquette écartée et nouveaux mots courts', () => {
  const { report } = filterLexicon(lexiconText(), { baseWords: BASE });
  assert.deepEqual(Object.keys(report.excludedTagCounts), EXCLUDED_TAGS);
  assert.equal(report.excludedTagCounts.npr, 2);
  assert.equal(report.excludedTagCounts.sig, 2);
  assert.equal(report.excludedTagCounts.symb, 1);
  assert.equal(report.excludedTagCounts.unit, 1);
  assert.equal(report.excludedTagCounts.prn, 0);
  assert.deepEqual(report.tagCounts[0], ['nom', 15]);
  assert.equal(report.newWords, 11);
  assert.deepEqual(report.newShortWords, ['BA', 'PST', 'VE']);
  // Sans liste de base, pas de comparaison.
  assert.equal(filterLexicon(lexiconText()).report.newWords, null);
});

test('filterLexicon : la liste des étiquettes écartées est réglable', () => {
  const { forms } = filterLexicon(lexiconText(), { excludedTags: ['interj'] });
  assert.ok(forms.includes('paris'));
  assert.ok(!forms.includes('brrr') && !forms.includes('pst'));
});

test('filterLexicon refuse un en-tête sans colonnes Flexion et Étiquettes', () => {
  assert.throws(() => filterLexicon('# rien\nid\tforme\tétiquette\n1\tchat\tnom\n'), (error) => {
    assert.ok(error instanceof LexiconHeaderError);
    assert.deepEqual(error.columns, ['id', 'forme', 'étiquette']);
    assert.match(error.message, /Colonnes trouvées : id, forme, étiquette/);
    return true;
  });
  assert.throws(() => filterLexicon('# que des commentaires\n\n'), /\(aucune\)/);
});

test('main : sort avec le code 1 si le fichier ou les colonnes manquent', () => {
  const warn = sink();
  assert.equal(main(undefined, { warn }), 1);
  assert.equal(main(path.join(tmpdir(), 'absent', 'lexique.txt'), { warn }), 1);
  assert.match(warn.lines.join('\n'), /Usage/);
  assert.match(warn.lines.join('\n'), /Fichier introuvable/);

  const broken = tempFile('casse.txt', 'id\tforme\ttags\n1\tchat\tnom\n');
  const outFile = path.join(path.dirname(broken), 'sortie.txt.gz');
  const code = main(broken, { pinned: { ...PINNED, sha256: sha256(broken) }, outFile, baseWords: BASE, warn, log: sink() });
  assert.equal(code, 1);
  assert.match(warn.lines.at(-1), /Colonnes trouvées : id, forme, tags/);
  assert.equal(existsSync(outFile), false);
});

test('main : refuse un lexique dont l’empreinte n’est pas épinglée (code 2)', () => {
  const file = tempFile('lexique.txt', lexiconText());
  const hash = sha256(file);
  const outFile = path.join(path.dirname(file), 'sortie.txt.gz');
  for (const pin of ['', 'f'.repeat(64)]) {
    const warn = sink();
    assert.equal(main(file, { pinned: { ...PINNED, sha256: pin }, outFile, baseWords: BASE, warn, log: sink() }), 2);
    const text = warn.lines.join('\n');
    assert.ok(text.includes(hash), text);
    assert.match(text, /Vérifiez la source puis collez cette empreinte dans PINNED\.sha256/);
  }
  assert.equal(existsSync(outFile), false);
});

test('main : écrit le fichier gzip avec son en-tête de licence, lisible par le serveur', () => {
  const file = tempFile('lexique.txt', lexiconText());
  const hash = sha256(file);
  const outFile = path.join(path.dirname(file), 'grammalecte-mots.txt.gz');
  const log = sink();
  const code = main(file, {
    pinned: { ...PINNED, sha256: hash },
    outFile,
    baseWords: BASE,
    now: new Date('2026-11-30T12:00:00Z'),
    log,
    warn: sink(),
  });
  assert.equal(code, 0);
  const lines = gunzipSync(readFileSync(outFile)).toString('utf8').split('\n');
  const header = lines.filter((line) => line.startsWith('#'));
  for (const expected of [
    `# Source : ${PINNED.url}`,
    `# Version : ${PINNED.version}`,
    '# Licence : MPL-2.0 (Olivier R., Grammalecte)',
    `# SHA-256 du lexique : ${hash}`,
    '# Date : 2026-11-30',
  ]) {
    assert.ok(header.includes(expected), expected);
  }
  assert.ok(lines.indexOf(header.at(-1)) < lines.indexOf('ba'), 'l’en-tête vient en premier');
  assert.deepEqual(readGzWordFile(outFile, { warn() {} }), EXPECTED_FORMS);
  const report = log.lines.join('\n');
  assert.match(report, /Nouveaux mots de 2 lettres à relire \(2\) : BA VE/);
  assert.match(report, /Nouveaux mots de 3 lettres à relire \(1\) : PST/);
  assert.match(report, /npr : 2/);
});

test('le script lancé en ligne de commande refuse un lexique non épinglé', () => {
  const existedBefore = existsSync(DEFAULT_OUT);
  const file = tempFile('lexique.txt', lexiconText());
  const result = spawnSync(process.execPath, [SCRIPT, file], { encoding: 'utf8' });
  assert.equal(result.status, 2, result.stderr);
  assert.ok(result.stderr.includes(sha256(file)), result.stderr);
  assert.match(result.stderr, /Vérifiez la source puis collez cette empreinte dans PINNED\.sha256/);
  assert.equal(existsSync(DEFAULT_OUT), existedBefore);

  const usage = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(usage.status, 1);
  assert.match(usage.stderr, /Usage/);
});
