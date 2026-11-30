/**
 * Outil de mainteneur : fabrique data/grammalecte-mots.txt.gz à partir du lexique
 * Grammalecte (MPL 2.0) téléchargé et décompressé à la main. Il ne tourne jamais sur
 * Railway et n'utilise que les modules intégrés de Node.
 *
 * Usage : node scripts/build-dictionary.mjs chemin/vers/lexique-grammalecte-fr-v7.7.txt
 *
 * Codes de sortie : 0 fichier écrit ; 1 fichier ou colonnes introuvables ;
 * 2 empreinte SHA-256 absente de PINNED ou différente. Voir data/SOURCES.md.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { GRAMMALECTE_FILE, normalizeWord } from '../src/dictionary.js';

/**
 * Source attendue. Au premier passage, le script affiche l'empreinte du fichier .txt
 * extrait du zip : vérifiez la source, puis collez-la dans sha256.
 */
export const PINNED = {
  version: '7.7',
  url: 'https://grammalecte.net/dic/lexique-grammalecte-fr-v7.7.zip',
  sha256: '',
};

/**
 * Étiquettes (colonne « Étiquettes », séparées par des espaces) qui écartent une forme :
 * noms propres, prénoms, patronymes, titres, abréviations, sigles, symboles et unités.
 * À vérifier avec le README du zip : le rapport donne le nombre de lignes pour chacune.
 */
export const EXCLUDED_TAGS = ['npr', 'prn', 'patr', 'titr', 'abr', 'sig', 'symb', 'unit'];

/** Seuls mots sans voyelle acceptés (interjections déjà présentes dans la liste de base). */
const VOWELLESS_ALLOWED = new Set(['BRRR', 'PFFT', 'PST']);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT = path.join(ROOT, 'data', GRAMMALECTE_FILE);

export class LexiconHeaderError extends Error {
  constructor(columns) {
    super(
      `Colonnes « Flexion » et « Étiquettes » introuvables dans l'en-tête. Colonnes trouvées : ${
        columns.length > 0 ? columns.join(', ') : '(aucune)'
      }`,
    );
    this.name = 'LexiconHeaderError';
    this.columns = columns;
  }
}

/**
 * Filtre le texte du lexique (colonnes séparées par des tabulations, lignes « # » ignorées,
 * la première ligne restante est l'en-tête).
 *
 * Une forme est gardée si : elle ne contient aucune majuscule (noms propres, sigles,
 * symboles comme « kWh ») ; aucune de ses étiquettes n'est dans `excludedTags` ;
 * normalizeWord l'accepte (ni tiret, ni apostrophe, ni chiffre, 2 à 15 lettres) ;
 * elle contient une voyelle A, E, I, O, U ou Y, sauf BRRR, PFFT et PST.
 *
 * @param {string} text
 * @param {{ excludedTags?: string[], baseWords?: Set<string>|null }} [options]
 *   baseWords : mots normalisés de la liste de base, pour repérer les nouveaux mots
 * @returns {{ forms: string[], report: object }} formes en minuscules accentuées,
 *   triées (ordre français) et sans doublon
 */
export function filterLexicon(text, { excludedTags = EXCLUDED_TAGS, baseWords = null } = {}) {
  const excluded = new Set(excludedTags);
  const tagCounts = new Map();
  const dropped = { majuscule: 0, etiquette: 0, injouable: 0, sansVoyelle: 0, incomplete: 0 };
  const forms = new Set();
  const normalized = new Set();
  let header = null;
  let formIndex = -1;
  let tagIndex = -1;
  let rows = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = header === null ? rawLine.replace(/^﻿/, '') : rawLine;
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (header === null) {
      header = line.split('\t').map((column) => column.trim().normalize('NFC'));
      formIndex = header.findIndex((column) => column.toLowerCase() === 'flexion');
      tagIndex = header.findIndex((column) => column.toLowerCase() === 'étiquettes');
      if (formIndex < 0 || tagIndex < 0) throw new LexiconHeaderError(header);
      continue;
    }
    rows++;
    const fields = line.split('\t');
    const form = (fields[formIndex] ?? '').trim().normalize('NFC');
    if (!form) {
      dropped.incomplete++;
      continue;
    }
    const tags = (fields[tagIndex] ?? '').trim().split(/\s+/).filter(Boolean);
    for (const tag of tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);

    if (/\p{Lu}/u.test(form)) {
      dropped.majuscule++;
      continue;
    }
    if (tags.some((tag) => excluded.has(tag))) {
      dropped.etiquette++;
      continue;
    }
    const word = normalizeWord(form);
    if (!word) {
      dropped.injouable++;
      continue;
    }
    if (!/[AEIOUY]/.test(word) && !VOWELLESS_ALLOWED.has(word)) {
      dropped.sansVoyelle++;
      continue;
    }
    forms.add(form.toLowerCase());
    normalized.add(word);
  }
  if (header === null) throw new LexiconHeaderError([]);

  const order = new Intl.Collator('fr');
  const newWords = baseWords ? [...normalized].filter((w) => !baseWords.has(w)).sort() : null;
  const report = {
    rows,
    forms: forms.size,
    words: normalized.size,
    dropped,
    excludedTagCounts: Object.fromEntries(excludedTags.map((tag) => [tag, tagCounts.get(tag) ?? 0])),
    tagCounts: [...tagCounts].sort((a, b) => b[1] - a[1] || order.compare(a[0], b[0])),
    newWords: newWords ? newWords.length : null,
    newShortWords: newWords ? newWords.filter((w) => w.length <= 3) : null,
  };
  return { forms: [...forms].sort(order.compare), report };
}

/** Mots normalisés de la liste de base « an-array-of-french-words ». */
function loadBaseWords() {
  const require = createRequire(import.meta.url);
  const source = JSON.parse(readFileSync(require.resolve('an-array-of-french-words'), 'utf8'));
  const words = new Set();
  for (const raw of source) {
    const word = normalizeWord(raw);
    if (word) words.add(word);
  }
  return words;
}

function fileHeader(pinned, sha256, now) {
  return [
    '# Lexique Grammalecte : formes jouables pour Lettres croisées.',
    `# Source : ${pinned.url}`,
    `# Version : ${pinned.version}`,
    '# Licence : MPL-2.0 (Olivier R., Grammalecte)',
    '# This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.',
    '# If a copy of the MPL was not distributed with this file, You can obtain one at',
    '# https://mozilla.org/MPL/2.0/ (copie jointe : data/LICENCE-MPL-2.0.txt).',
    `# SHA-256 du lexique : ${sha256}`,
    `# Date : ${now.toISOString().slice(0, 10)}`,
    '# Fichier produit par scripts/build-dictionary.mjs : ne pas le modifier à la main.',
  ];
}

function printReport(report, log) {
  const d = report.dropped;
  log(`Lignes lues : ${report.rows}. Formes gardées : ${report.forms} (${report.words} mots normalisés).`);
  log(
    `Écartées : ${d.majuscule} avec majuscule, ${d.etiquette} par étiquette, ${d.injouable} injouables ` +
      `(tiret, apostrophe, chiffre, longueur), ${d.sansVoyelle} sans voyelle, ${d.incomplete} incomplètes.`,
  );
  log('Lignes portant une étiquette écartée (0 : nom d’étiquette à vérifier dans le README du zip) :');
  for (const [tag, count] of Object.entries(report.excludedTagCounts)) log(`  ${tag} : ${count}`);
  log(`Étiquettes les plus fréquentes : ${report.tagCounts.slice(0, 60).map(([t, n]) => `${t} ${n}`).join(', ')}`);
  if (report.newWords !== null) {
    log(`Mots nouveaux par rapport à an-array-of-french-words : ${report.newWords}`);
    for (const length of [2, 3]) {
      const list = report.newShortWords.filter((w) => w.length === length);
      log(`Nouveaux mots de ${length} lettres à relire (${list.length}) : ${list.join(' ') || '(aucun)'}`);
    }
  }
}

/**
 * @param {string} file chemin du lexique .txt extrait du zip
 * @returns {number} code de sortie
 */
export function main(
  file,
  {
    pinned = PINNED,
    outFile = DEFAULT_OUT,
    excludedTags = EXCLUDED_TAGS,
    baseWords,
    now = new Date(),
    log = console.log,
    warn = console.error,
  } = {},
) {
  if (!file) {
    warn('Usage : node scripts/build-dictionary.mjs chemin/vers/lexique-grammalecte-fr-v7.7.txt');
    return 1;
  }
  if (!existsSync(file)) {
    warn(`Fichier introuvable : ${file}`);
    return 1;
  }
  const buffer = readFileSync(file);
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  if (!pinned.sha256 || pinned.sha256 !== sha256) {
    warn(`Empreinte SHA-256 du fichier : ${sha256}`);
    if (pinned.sha256) warn(`Empreinte attendue (PINNED.sha256) : ${pinned.sha256}`);
    warn('Vérifiez la source puis collez cette empreinte dans PINNED.sha256');
    return 2;
  }

  let result;
  try {
    result = filterLexicon(buffer.toString('utf8'), { excludedTags, baseWords: baseWords ?? loadBaseWords() });
  } catch (error) {
    if (error instanceof LexiconHeaderError) {
      warn(error.message);
      return 1;
    }
    throw error;
  }

  const content = `${[...fileHeader(pinned, sha256, now), ...result.forms].join('\n')}\n`;
  const gz = gzipSync(Buffer.from(content, 'utf8'), { level: 9 });
  writeFileSync(outFile, gz);
  printReport(result.report, log);
  log(`Fichier écrit : ${path.relative(ROOT, outFile) || outFile} (${Math.round(gz.length / 1024)} Ko).`);
  return 0;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) process.exitCode = main(process.argv[2]);
