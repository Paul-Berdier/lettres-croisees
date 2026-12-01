/**
 * Outil de mainteneur : fabrique les trois lexiques libres du jeu, chacun dans son propre
 * fichier et sous la licence de sa source :
 *
 *   data/grammalecte-mots.txt.gz   Lexique Grammalecte 7.7         MPL-2.0
 *   data/morphalou-mots.txt.gz     Morphalou 3.1 (ATILF)           LGPL-LR
 *   data/wiktionnaire-mots.txt.gz  Wiktionnaire (kaikki.org)       CC BY-SA 4.0
 *
 * Il ne tourne jamais sur Railway, ne télécharge rien et n'utilise que les modules de Node.
 * Les fichiers bruts restent hors du dépôt : on passe leurs chemins en arguments.
 *
 * Usage :
 *   node scripts/build-lexiques.mjs --grammalecte lexique-grammalecte-fr-v7.7.txt \
 *     --morphalou Morphalou3.1_CSV.csv --wiktionnaire kaikki.org-dictionary-Francais.jsonl.gz \
 *     [--sortie data] [--date AAAA-MM-JJ]
 *
 * Codes de sortie : 0 fichiers écrits ; 1 usage, fichier ou colonnes introuvables ;
 * 2 empreinte SHA-256 d'une entrée différente de celle épinglée dans SOURCES.
 * Voir data/SOURCES.md.
 */
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createGunzip, gzipSync } from 'node:zlib';
import { GRAMMALECTE_FILE, MORPHALOU_FILE, WIKTIONNAIRE_FILE, normalizeWord } from '../src/dictionary.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_OUT_DIR = path.join(ROOT, 'data');

/**
 * Entrées attendues, épinglées par leur empreinte SHA-256 : une reconstruction avec les
 * mêmes fichiers (et la même --date) redonne des fichiers identiques octet pour octet.
 * Pour changer de version : lancer le script, vérifier la source, puis coller ici
 * l'empreinte qu'il affiche.
 */
export const SOURCES = {
  grammalecte: {
    file: GRAMMALECTE_FILE,
    title: 'Lexique Grammalecte',
    author: 'Olivier R. et les contributeurs de Dicollecte (grammalecte.net)',
    url: 'https://grammalecte.net/dic/lexique-grammalecte-fr-v7.7.zip',
    version: '7.7',
    input: 'lexique-grammalecte-fr-v7.7.txt',
    sha256: 'dc1fa3740e6353bccdcb435ea8f1c8a65287726026abd53dd232d5d494548eff',
    licence: 'MPL-2.0 (Mozilla Public License 2.0)',
    licenceFile: 'data/licences/MPL-2.0.txt',
    notice: [
      'This Source Code Form is subject to the terms of the Mozilla Public License, v. 2.0.',
      'If a copy of the MPL was not distributed with this file, You can obtain one at',
      'https://mozilla.org/MPL/2.0/.',
    ],
    filters:
      'noms propres, prénoms, patronymes, sigles, symboles, abréviations typographiques, ' +
      'préfixes, suffixes, chiffres romains, ponctuation, graphies erronées, fragments de ' +
      'locutions, formes suivies de « -je », sous-dictionnaire X (formes non validées), ' +
      'mots de 2 ou 3 lettres absents des autres sources',
  },
  morphalou: {
    file: MORPHALOU_FILE,
    title: 'Morphalou 3.1',
    author: 'ATILF (CNRS et Université de Lorraine)',
    url: 'https://www.cnrtl.fr/lexiques/morphalou/',
    version: '3.1 (juin 2016), fichier Morphalou3.1_formatCSV_toutEnUn',
    input: 'Morphalou3.1_CSV.csv',
    sha256: '448d61c5d4d07fcf88bec23e7234e5bf7924179533b912ff90f7b32a7815659b',
    licence: 'LGPL-LR (Lesser General Public License For Linguistic Resources)',
    licenceFile: 'data/licences/LGPL-LR.txt',
    notice: [
      'Ce fichier est une ressource linguistique dérivée de Morphalou 3.1, distribuée',
      'sous les termes de la LGPL-LR (copie jointe : data/licences/LGPL-LR.txt).',
      'Elle est fournie sans aucune garantie.',
    ],
    filters:
      'locutions, abréviations, gentilés, formes attestées par le seul Lefff, symboles ' +
      "d'unités, sigles connus seulement en capitales, flexions que Grammalecte ne donne pas " +
      'pour un lemme qu’il connaît, formes refusées par le filtre Grammalecte, mots de 2 ou 3 ' +
      'lettres absents des autres sources',
  },
  wiktionnaire: {
    file: WIKTIONNAIRE_FILE,
    title: 'Wiktionnaire, extraction kaikki.org (wiktextract)',
    author: 'les contributeurs du Wiktionnaire ; extraction : kaikki.org et wiktextract (Tatu Ylonen)',
    url: 'https://kaikki.org/frwiktionary/Français/',
    version: 'extraction du vidage frwiktionary du 2026-10-01',
    input: 'kaikki.org-dictionary-Francais.jsonl.gz',
    sha256: 'a7ad9e7e8d8104f20b47d34076953e5032932dd68e5fead00b118ffcb8b8f99a',
    licence: 'CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/legalcode.fr)',
    licenceFile: 'data/licences/CC-BY-SA-4.0.md',
    notice: [
      'Liste dérivée du Wiktionnaire (https://fr.wiktionary.org), œuvre de ses contributeurs,',
      'mise à disposition sous la licence Creative Commons Attribution - Partage dans les',
      'mêmes conditions 4.0 International (voir data/licences/CC-BY-SA-4.0.md).',
    ],
    filters:
      'noms propres, symboles, lettres, préfixes, suffixes, locutions, abréviations, sigles, ' +
      'langage SMS, argot Internet, fautes d’orthographe, termes non standards, formes du ' +
      'français inclusif, graphies anciennes, noms de lettres, gentilés de localités, variantes, ' +
      'vocabulaire nadsat de L’Orange mécanique, mots formés sur des noms de logiciels et de ' +
      'services en ligne (Google, Facebook, TikTok…), mots au préfixe re- répété trois fois, ' +
      'formes de lemmes écartés, formes refusées par le filtre Grammalecte et leurs flexions, ' +
      'homographes de noms propres absents des autres sources, mots de 2 ou 3 lettres absents ' +
      'des autres sources',
  },
};

/** Seuls mots sans voyelle acceptés (interjections déjà présentes dans la liste de base). */
export const VOWELLESS_ALLOWED = new Set(['BRRR', 'PFFT', 'PST']);

const collator = new Intl.Collator('fr');
/** Ordre français, puis ordre des points de code pour départager deux graphies égales. */
export function frenchSort(words) {
  return [...words].sort((a, b) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Lettres admises dans une graphie : l'alphabet français et ses diacritiques, plus le ñ
 * des emprunts (señor, cañon). Les translittérations (bō, phở, nās) sont écartées.
 */
const FRENCH_LETTERS = /^[a-zàâäçéèêëîïôöùûüÿæœñ]+$/;

/**
 * Vérifie qu'une graphie peut entrer dans un lexique : aucune majuscule, jouable une fois
 * normalisée (2 à 15 lettres, ni tiret, ni apostrophe, ni espace, ni chiffre), écrite en
 * lettres françaises, d'au moins deux caractères (« æ » et « œ » seuls sont des lettres),
 * avec une voyelle (A, E, I, O, U ou Y) sauf BRRR, PFFT et PST.
 * @returns {string|null} le motif du refus, ou null si la graphie est acceptable
 */
export function formProblem(form) {
  if (/\p{Lu}/u.test(form)) return 'majuscule';
  const word = normalizeWord(form);
  if (!word) return 'injouable';
  if (!FRENCH_LETTERS.test(form)) return 'lettre étrangère';
  if (form.length < 2) return 'lettre seule';
  if (!/[AEIOUY]/.test(word) && !VOWELLESS_ALLOWED.has(word)) return 'sans voyelle';
  return null;
}

export class HeaderError extends Error {
  constructor(source, expected, columns) {
    super(
      `${source} : colonnes ${expected.map((c) => `« ${c} »`).join(', ')} introuvables dans l'en-tête. ` +
        `Colonnes trouvées : ${columns.length > 0 ? columns.join(', ') : '(aucune)'}`,
    );
    this.name = 'HeaderError';
    this.columns = columns;
  }
}

function createReport() {
  return { rows: 0, dropped: new Map() };
}
function drop(report, reason, count = 1) {
  report.dropped.set(reason, (report.dropped.get(reason) ?? 0) + count);
}

/** Lit un fichier texte (ou .gz) ligne par ligne, sans le charger en mémoire. */
export async function* readLines(file) {
  let input = createReadStream(file);
  if (file.endsWith('.gz')) input = input.pipe(createGunzip());
  const lines = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) yield line;
}

/* ------------------------------------------------------------------------------------ */
/* Grammalecte                                                                          */
/* ------------------------------------------------------------------------------------ */

/**
 * Étiquettes (colonne « Étiquettes ») qui écartent une ligne : noms propres (npr), prénoms
 * (prn), patronymes (patr, nompr), chiffres romains (nbro), préfixes et suffixes (pfx, sfx),
 * ponctuation et signes (ponc, sign), graphies erronées (err : « jusqu », « qu »), divers
 * (div : « cf », « conf »). Toute étiquette loc.* (fragment de locution latine ou italienne
 * comme « hoc », « fortiori », « vitro ») écarte aussi la ligne.
 * « titr » n'en fait pas partie : ses formes en minuscules sont des noms communs
 * (maître, docteur, madame) ; « M », « Mme » et « Dr » tombent déjà pour leur majuscule.
 */
export const GRAMMALECTE_EXCLUDED_TAGS = ['npr', 'prn', 'patr', 'nompr', 'nbro', 'pfx', 'sfx', 'ponc', 'sign', 'err', 'div'];
/**
 * Notes (colonne « Notes ») qui écartent une ligne : abréviation typographique (abty :
 * etc, fig, cf, nov), sigle (sig), symbole (symb : km, kg, cm, h) et formule chimique (cc).
 * « abr » (radio, auto, pro, vélo), « unit » (kilomètre, volt) et « dép » (nylon, klaxon)
 * marquent de vrais mots et ne sont pas filtrées.
 */
export const GRAMMALECTE_EXCLUDED_NOTES = ['abty', 'sig', 'symb', 'cc'];
/**
 * Étiquette des formes qui n'existent que suivies de « -je » (« aimè-je », « dussé-je »,
 * « puissé-je ») : 7 401 lignes, toujours seules sur leur ligne (« ipre 1isg »). Écrites
 * seules, ces graphies (« cafetè », « bitonnè ») ne sont pas des mots. Elles ne valent pas
 * veto : « aimé » reste gardé par sa ligne de participe passé.
 */
export const GRAMMALECTE_INTERROGATIVE_TAG = '1isg';
/**
 * Étiquettes et notes d'une graphie à majuscule qui en font un nom propre au sens du jeu
 * (nom de lieu ou de personne, prénom, patronyme, sigle, marque ou société), pour
 * dropProperNounHomographs. Les gentilés à majuscule (« Bahaméen », étiquette « nom »)
 * n'en sont pas : l'adjectif « bahaméen » reste un mot.
 */
export const GRAMMALECTE_PROPER_NOUN_TAGS = ['npr', 'prn', 'patr', 'nompr', 'loc.patr'];
export const GRAMMALECTE_PROPER_NOUN_NOTES = ['sig', 'TM', 'dép'];
/**
 * Seuls noms propres qui écartent un verbe homographe : lieux, marques et œuvres (npr :
 * Google, Twitter, Wikipédia) et noms de personnes (prn : Paul, Platon, Staline). Un
 * patronyme (patr : Necker, Popper) n'écarte pas les verbes « necker » ni « popper ».
 */
export const GRAMMALECTE_VERB_VETO_TAGS = ['npr', 'prn'];

/**
 * Filtre le lexique Grammalecte (colonnes séparées par des tabulations). Le texte qui
 * précède la ligne d'en-tête (licence, statistiques du corpus) est ignoré.
 *
 * Une graphie est gardée si au moins une de ses lignes passe tous les filtres. Une graphie
 * dont aucune ligne ne passe, et qu'une étiquette ou une note écarte, est « refusée par
 * Grammalecte » : ce refus vaut aussi pour Morphalou et le Wiktionnaire.
 *
 * @param {AsyncIterable<string>|Iterable<string>} lines
 */
export async function filterGrammalecte(lines) {
  const excludedTags = new Set(GRAMMALECTE_EXCLUDED_TAGS);
  const excludedNotes = new Set(GRAMMALECTE_EXCLUDED_NOTES);
  const report = createReport();
  const forms = new Set();
  const vetoCandidates = new Set();
  const lowercase = new Set();
  const capitalised = new Set();
  /** graphies à majuscule (mises en minuscules) des noms propres, sigles et marques */
  const properNouns = new Set();
  /** sous-ensemble de properNouns qui écarte aussi les verbes (GRAMMALECTE_VERB_VETO_TAGS) */
  const verbVetoNouns = new Set();
  const properTags = new Set(GRAMMALECTE_PROPER_NOUN_TAGS);
  const properNotes = new Set(GRAMMALECTE_PROPER_NOUN_NOTES);
  const verbVetoTags = new Set(GRAMMALECTE_VERB_VETO_TAGS);
  /** lemme → natures ('v', 'n', 'a') des lignes gardées, pour contrôler Morphalou */
  const lemmaPos = new Map();
  let col = null;
  let firstColumns = null;

  for await (const raw of lines) {
    if (col === null) {
      const line = raw.replace(/^﻿/, '');
      if (!line.trim() || line.startsWith('#')) continue;
      const cells = line.split('\t').map((cell) => cell.trim().normalize('NFC'));
      firstColumns ??= cells;
      const find = (name) => cells.findIndex((cell) => cell.toLowerCase() === name);
      if (find('flexion') < 0 || find('étiquettes') < 0) continue;
      col = {
        form: find('flexion'),
        lemma: find('lemme'),
        tags: find('étiquettes'),
        notes: find('notes'),
        sub: find('sous-dictionnaire'),
      };
      continue;
    }
    if (!raw.trim()) continue;
    report.rows++;
    const fields = raw.split('\t');
    const form = (fields[col.form] ?? '').trim().normalize('NFC');
    if (!form) {
      drop(report, 'incomplète');
      continue;
    }
    const tags = (fields[col.tags] ?? '').trim().split(/\s+/).filter(Boolean);
    const notes = col.notes < 0 ? [] : (fields[col.notes] ?? '').trim().split(/\s+/).filter(Boolean);
    if (/\p{Lu}/u.test(form)) {
      if (!/\s/.test(form)) {
        capitalised.add(form.toLowerCase());
        if (tags.some((tag) => properTags.has(tag)) || notes.some((note) => properNotes.has(note))) {
          properNouns.add(form.toLowerCase());
        }
        if (tags.some((tag) => verbVetoTags.has(tag))) verbVetoNouns.add(form.toLowerCase());
      }
      drop(report, 'majuscule');
      continue;
    }
    lowercase.add(form);
    const sub = col.sub < 0 ? '' : (fields[col.sub] ?? '').trim();
    const badTag = tags.find((tag) => excludedTags.has(tag)) ?? tags.find((tag) => tag.startsWith('loc.'));
    const badNote = notes.find((note) => excludedNotes.has(note));
    let reason = null;
    if (badTag) reason = `étiquette ${badTag.startsWith('loc.') ? 'loc.*' : badTag}`;
    else if (badNote) reason = `note ${badNote}`;
    else if (tags.includes(GRAMMALECTE_INTERROGATIVE_TAG)) reason = 'forme suivie de « -je » (1isg)';
    else if (sub.split('/')[0] === 'X') reason = 'sous-dictionnaire X';
    else reason = formProblem(form);
    if (reason) {
      if ((badTag && !badTag.startsWith('loc.')) || badNote) vetoCandidates.add(form);
      drop(report, reason);
      continue;
    }
    forms.add(form);
    const lemma = col.lemma < 0 ? '' : (fields[col.lemma] ?? '').trim().normalize('NFC');
    if (lemma) {
      const pos = lemmaPos.get(lemma) ?? new Set();
      if (tags.some((tag) => /^v[0-3]/.test(tag))) pos.add('v');
      if (tags.includes('nom')) pos.add('n');
      if (tags.includes('adj')) pos.add('a');
      lemmaPos.set(lemma, pos);
    }
  }
  if (col === null) {
    throw new HeaderError('Grammalecte', ['Flexion', 'Étiquettes'], firstColumns ?? []);
  }
  const veto = new Set([...vetoCandidates].filter((form) => !forms.has(form)));
  return { forms, veto, lowercase, capitalised, properNouns, verbVetoNouns, lemmaPos, report };
}

/* ------------------------------------------------------------------------------------ */
/* Morphalou                                                                            */
/* ------------------------------------------------------------------------------------ */

/**
 * Sources de Morphalou 3.1 dont une forme doit venir pour être gardée. Le Lefff (lefff,
 * lglexlefff) est acquis automatiquement : seul, il apporte des abréviations de SMS
 * (kdo, pb, rdv, tjs), des fautes (exarcerber, osculter, conjuger) et des formes
 * fabriquées. Les formes sans origine sont des entrées de Morphalou 2 sans flexion
 * vérifiée, parmi lesquelles des débris comme « éée », « uê » ou « cte ».
 */
export const MORPHALOU_TRUSTED_ORIGINS = ['morphalou2', 'dela', 'dicollecte', 'lglex'];
export const MORPHALOU_EXCLUDED_SUBCATEGORIES = ['abréviation', 'gentilé'];
const MORPHALOU_POS = { Verbe: 'v', 'Nom commun': 'n', 'Adjectif qualificatif': 'a' };

/**
 * Filtre Morphalou 3.1 (CSV séparé par des « ; »). Le bloc lemme d'une ligne est vide
 * quand la ligne est une autre flexion du lemme précédent : il est reporté.
 *
 * @param {AsyncIterable<string>|Iterable<string>} lines
 * @param {{ grammalecte: object, wiktionnaire: object }} context
 *   résultats de filterGrammalecte et filterWiktionnaire
 */
export async function filterMorphalou(lines, { grammalecte, wiktionnaire }) {
  const trusted = new Set(MORPHALOU_TRUSTED_ORIGINS);
  const excludedSub = new Set(MORPHALOU_EXCLUDED_SUBCATEGORIES);
  const report = createReport();
  const forms = new Set();
  let col = null;
  let firstColumns = null;
  let lemma = null;

  const onlyCapitalised = (form) =>
    (grammalecte.capitalised.has(form) || wiktionnaire.capitalised.has(form)) &&
    !grammalecte.lowercase.has(form) &&
    !wiktionnaire.lowercase.has(form);

  for await (const raw of lines) {
    if (col === null) {
      // Les lignes de présentation qui précèdent l'en-tête sont ignorées.
      const cells = raw.replace(/^﻿/, '').split(';').map((cell) => cell.trim());
      if (raw.includes(';')) firstColumns ??= cells;
      if (cells[0] !== 'GRAPHIE') continue;
      const formStart = cells.indexOf('GRAPHIE', 1);
      col = {
        lemma: 0,
        category: cells.indexOf('CATÉGORIE'),
        sub: cells.indexOf('SOUS CATÉGORIE'),
        form: formStart,
        origins: cells.lastIndexOf('ORIGINES'),
      };
      if (col.category < 0 || col.sub < 0 || formStart < 0 || col.origins <= formStart) {
        throw new HeaderError('Morphalou', ['GRAPHIE', 'CATÉGORIE', 'SOUS CATÉGORIE', 'ORIGINES'], cells);
      }
      continue;
    }
    if (!raw.trim()) continue;
    report.rows++;
    const fields = raw.split(';');
    if (fields[col.lemma]) {
      const graphie = fields[col.lemma].trim().normalize('NFC');
      lemma = {
        bare: graphie.replace(/^(s'|s’|se )/, ''),
        category: (fields[col.category] ?? '').trim(),
        sub: (fields[col.sub] ?? '').trim(),
      };
    }
    const form = (fields[col.form] ?? '').trim().normalize('NFC');
    if (!form || lemma === null) {
      drop(report, 'incomplète');
      continue;
    }
    const origins = (fields[col.origins] ?? '').trim().split(/\s+/).filter(Boolean);
    const pos = MORPHALOU_POS[lemma.category];
    let reason = formProblem(form);
    if (reason) {
      // déjà nommé (majuscule, injouable, sans voyelle)
    } else if (lemma.category === '') reason = 'locution (catégorie vide)';
    else if (excludedSub.has(lemma.sub)) reason = `sous-catégorie ${lemma.sub}`;
    else if (!origins.some((origin) => trusted.has(origin))) reason = 'origine Lefff seule ou absente';
    else if (lemma.bare.length < 2 || grammalecte.veto.has(lemma.bare)) reason = 'lemme symbole ou sigle';
    else if (grammalecte.veto.has(form)) reason = 'refusé par Grammalecte';
    else if (onlyCapitalised(form)) reason = 'connu seulement en capitales';
    else if (pos && grammalecte.lemmaPos.get(lemma.bare)?.has(pos) && !grammalecte.forms.has(form)) {
      reason = 'flexion absente de Grammalecte';
    }
    if (reason) {
      drop(report, reason);
      continue;
    }
    forms.add(form);
  }
  if (col === null) {
    throw new HeaderError('Morphalou', ['GRAPHIE', 'CATÉGORIE', 'SOUS CATÉGORIE', 'ORIGINES'], firstColumns ?? []);
  }
  return { forms, report };
}

/* ------------------------------------------------------------------------------------ */
/* Wiktionnaire (kaikki.org)                                                            */
/* ------------------------------------------------------------------------------------ */

/**
 * Natures (champ « pos ») écartées : noms propres (prénoms et noms de famille compris),
 * symboles, lettres, affixes, variantes par contrainte typographique (« oeuf » pour
 * « œuf »), locutions-phrases et proverbes, nombres écrits en chiffres.
 */
export const WIKTIONNAIRE_EXCLUDED_POS = [
  'name', 'symbol', 'character', 'prefix', 'suffix', 'interfix', 'infix',
  'typographic variant', 'phrase', 'proverb', 'num',
];
/**
 * Catégories d'entrée qui écartent toute l'entrée (ses sens propres ; ses formes restent
 * possibles par le tableau d'un autre lemme) :
 * - abréviations (« ve » pour veuve, « pê » pour peut-être, « rdv »), lettres supérieures
 *   (« fo », « ro », « vo » : folio, recto, verso), sigles et acronymes (« osef », « pex »),
 *   langage SMS. Les vrais mots de ces catégories (« bon », « son », « laser », « sida »)
 *   viennent déjà des autres sources ;
 * - fautes d'orthographe (« connection », « guetto », « succint ») et fautes volontaires
 *   (« viendez », « mourirai », « zoiseau ») ;
 * - termes non standards : formes fautives (« disgression », « parmis », « croivent »,
 *   « infractus ») et dérivés de circonstance (« sifflotable ») ;
 * - formes du français inclusif : néo-pronoms et déterminants (« al », « ul », « lae »),
 *   doubles flexions figées (« lecteurice », « toustes ») et formes neutres (« tiræ »).
 */
export const WIKTIONNAIRE_EXCLUDED_ENTRY_CATEGORIES = [
  'Abréviations en français',
  'Lettres supérieures en français',
  'Sigles en français',
  'Acronymes en français',
  'Langage SMS en français',
  'Fautes d’orthographe en français',
  'Fautes volontaires en français',
  'Termes non standards en français',
  'Genre neutre en français inclusif',
  'Double-flexion figée en français inclusif',
];
/**
 * Exception : une entrée classée à la fois « Abréviations » et « Apocopes » est un mot
 * abrégé qui se prononce (« coloc », « palu », « hélico », « échap »), pas un sigle ni une
 * abréviation typographique. Elle reste soumise aux autres filtres.
 */
export const WIKTIONNAIRE_APOCOPE_CATEGORY = 'Apocopes en français';
/**
 * Catégories de sens qui écartent un sens : langage SMS et argot Internet (koi, foto,
 * mdr), abréviations, symboles d'unités, termes que le Wiktionnaire marque lui-même comme
 * hapax, extrêmement rares ou non standards (« carapaçon », « discution »), graphies
 * d'avant 1835 (« giraffe », « cliens »), contractions de l'oral (« chépa », « jsépa »)
 * et formes du « genre neutre » (al, ul, ol, um).
 */
export const WIKTIONNAIRE_EXCLUDED_SENSE_CATEGORIES = [
  'Langage SMS en français',
  'Argot Internet en français',
  'Abréviations en français',
  'Contractions en français',
  'Symboles d’unités de mesure en français',
  'Termes extrêmement rares en français',
  'Hapax en français',
  'Termes non standards en français',
  'Français moderne d’avant 1835',
  'Genre neutre en français inclusif',
];
/**
 * Vocabulaire nadsat, l'argot anglo-russe inventé par Anthony Burgess pour L'Orange mécanique
 * et repris par sa traduction française (dévotchka, moloko, droogies, bratchni, bézoumni,
 * tolchoquer…) : des créations d'un seul livre, pas des mots du français. Un sens est écarté
 * si sa glose commence par « (nadsat) », ou s'il est marqué néologisme dans une entrée dont
 * l'étymologie cite L'Orange mécanique ; leurs formes partent avec eux. Les autres sens de ces
 * entrées restent : « charlot » garde son sens courant (individu qui manque de sérieux), et
 * « dacodac », popularisé par le doublage du film mais familier et non marqué néologisme,
 * reste aussi. « britva », que le Wiktionnaire ne rattache qu'au russe, est dans
 * data/retraits.txt.
 */
const NADSAT_GLOSS = /^\(nadsat\)/i;
const NADSAT_ETYMOLOGY = /orange mécanique|\bnadsat\b/i;
/**
 * Formes du français inclusif que le Wiktionnaire ne range dans aucune catégorie « inclusif »,
 * reconnues à leur glose :
 * - néopronoms (entrées « pronom ») : « elleux » et « ellui » (« … faisant référence à des
 *   personnes non-binaires »), « ilelle » (« … sans distinction de genre ») ;
 * - doubles flexions et formes neutres de noms : « éditeurice » (« Personne qui imprime…,
 *   sans préjuger de son genre », « Personne non-binaire qui imprime… »), « chanteureuse »
 *   (« Personne de genre indéterminé — homme, femme ou non-binaire — qui chante »).
 * Un seul sens ainsi défini écarte toute l'entrée, et ses formes avec elle : les autres sens
 * d'« éditeurice » ne répètent pas la mention. Les mots qui parlent de ces personnes ne sont
 * pas visés : « enby » (« Personne non-binaire. »), « néopronom » (un nom, pas un pronom).
 * « iel » reste accepté, parce que Grammalecte le donne ; seule source de ce mot de 3 lettres,
 * il serait écarté par requireSecondSourceForShortWords et figure donc dans data/ajouts.txt.
 * Les formes neutres des tableaux
 * (« éditeurice » dans celui d'« éditeur », étiquette « neuter ») sont déjà ignorées :
 * « neuter » n'est pas dans FORM_TAGS.
 */
const INCLUSIVE_PRONOUN_GLOSS = /^pronom\b[^.;]*?(?:non[- ]binaires?|sans distinction de genre|genres?(?:\(s\))? inconnus?)/iu;
const INCLUSIVE_NOUN_GLOSS = /sans préjuger de (?:son|leur) genre|^personne (?:de genre indéterminé|non[- ]binaires? qui)/iu;
const isInclusiveEntry = (entry) =>
  (entry.senses ?? []).some((sense) => {
    const gloss = sense.glosses?.[0] ?? '';
    return INCLUSIVE_NOUN_GLOSS.test(gloss) || (entry.pos === 'pron' && INCLUSIVE_PRONOUN_GLOSS.test(gloss));
  });
/**
 * Mots au préfixe re- répété trois fois ou plus, que le Wiktionnaire donne par plaisanterie :
 * « rererecommencer » (« commencer quatre fois »), « rerereregarder », « rerererefaire ».
 * Ils partent avec leurs formes. Les mots à double préfixe restent (« rerégler », « rerefaire »).
 */
export const REPEATED_RE_PREFIX = /^(?:r[eé]){3}/;
/**
 * Mots formés sur des noms de logiciels et de services en ligne, que le jeu refuse comme noms
 * propres (GOOGLE, FACEBOOK, NETFLIX), et que seul le Wiktionnaire donne : googler, qwanter,
 * picaser, facebooker, tiktoker, whatsapper, photoshoper, skyper… Comme pour tout lemme écarté,
 * leurs formes (conjugaisons, pluriels, féminins) partent avec eux. La liste nomme des lemmes,
 * pas des débuts de mots : « picasser » (cri du pivert) et ses dérivés restent.
 * Restent aussi :
 * - les familles dont Grammalecte donne déjà un mot, entrées dans l'usage : Instagram
 *   (instagrameur), YouTube (youtubeur), Twitter (tweet, tweeter), Uber (ubérisation) ;
 * - les mots tirés d'une marque devenue nom commun (scotcher, klaxonner, karchériser,
 *   sopaliner, kleenexiser) ;
 * - les mots tirés d'autres marques (tipiaker, fluncher) et les verbes formés sur un nom de
 *   lieu ou de personne (irlandiser, hollywoodiser, sarkozyser), dérivation courante du
 *   français qu'aucune règle sûre ne sépare des mots établis (pasteuriser, haussmannien).
 */
export const WIKTIONNAIRE_BRAND_LEMMAS = [
  // Google
  'googler', 'googliser', 'googleliser', 'googeliser', 'googoliser', 'googlesier', 'googlifier',
  'googloter', 'googletraduire', 'gougueler', 'gougueuler', 'googueuliser', 'dégoogler',
  'dégoogliser', 'dégooglifier', 'dégoogleliser', 'dégoogoliser', 'dégoogueuliser', 'googleur',
  'googlage', 'googlable', 'googleable', 'googlisation', 'dégooglisation', 'googlisme',
  'googlewhack', 'gougueule', 'gougueulage', 'autogoogliser', 'ingooglable', 'regoogler',
  'regoogliser', 'regoogleliser',
  // Qwant
  'qwanter', 'qwantiser',
  // Picasa
  'picaser',
  // Facebook
  'facebooker', 'défacebooker', 'refacebooker', 'facebookeur', 'facebookien', 'facebookienne',
  'facebookiser', 'facebookisation', 'facebookiste',
  // TikTok
  'tiktoker', 'tiktokeur', 'tiktokeuse', 'tiktokiser', 'tiktokocène',
  // WhatsApp
  'whatsapper', 'whatsappéro',
  // Snapchat
  'snapchat', 'snapchater', 'snapchatter', 'snapchateur', 'snapchateuse', 'resnapchater',
  'resnapchatter',
  // Skype
  'skyper', 'reskyper', 'skypero', 'skypéro',
  // Netflix, Airbnb, AirDrop, BlaBlaCar, Twitch
  'netflixiser', 'airbnbiser', 'airdroper', 'blablacariste', 'blablacareur', 'blablacareuse',
  'twitchosphère',
  // Photoshop
  'photoshoper', 'photoshopper', 'rephotoshoper', 'rephotoshopper',
];
/** Étiquettes libres (raw_tags) de sens qui écartent le sens. */
const EXCLUDED_RAW_TAGS = new Set([
  'orthographe d’avant 1835',
  'Archaïque, orthographe d’avant 1835',
  'Extrêmement rare',
  'Il s’agit d’un terme utilisé qui n’est pas d’un usage standard.',
]);
/** Gloses de graphies anciennes : « Ancienne orthographe de temps » (tems), « Ancien pluriel de client » (cliens). */
const ARCHAIC_GLOSS =
  /^(anciennes? (orthographe|graphie|forme|variante)|ancien (pluriel|masculin|féminin)|orthographe (ancienne|archaïque|désuète|vieillie)|graphie (ancienne|archaïque|désuète|vieillie)|variante (orthographique )?(ancienne|archaïque|désuète)|forme (ancienne|archaïque) de)/i;
/**
 * Gloses de fautes : « Orthographe erronée de erroné » (éroné), « Variante orthographique
 * considérée fautive de merci » (merçi), « Conjugaison fautive de … mourir » (mourirai),
 * « Pluriel fautif de journal » (journals), « Forme non standard de ratisser » (râtisser),
 * « (Non standard) Qui produit des pulsations » (pulsant), « Déformation du mot intestin »,
 * « Orthographe non conventionnelle de rattraper » (rattrapper), « Graphie alternative à
 * dimension, non-approuvée… » (dimention), « Autre orthographe (de nos jours considérée
 * comme anormale) de accastiller » (acastiller), « Variante enfantine de aéroport, jugée
 * comme une faute… » (aréoport), « Faute de prononciation et d’orthographe de spectacle »
 * (pestacle), « Orthographe parfois rencontrée pour relégable » (reléguable, kirielle).
 * Le mot qui annonce la faute doit ouvrir la glose : « Mot ou forme incorrecte » (la
 * définition de barbarisme) ne compte pas.
 */
const MISSPELLING_GLOSS =
  /^(?:ou\s+)?(?:\(non[- ]standard\)|(?:autres?\s+)?(?:orthographe|graphie|variante|forme|conjugaison|pluriel|écriture|prononciation)s?\b[^.;:]{0,40}?\b(?:fauti(?:f|fs|ve|ves)|erroné(?:e|s|es)?|incorrecte?s?|non[- ]standard(?:e|s|es)?|fantaisistes?|non[- ]conventionnel(?:le)?s?|non[- ]approuvé(?:e|s|es)?|anormale?s?|(?:jugée?s?|considérée?s?) comme (?:une )?faute)(?!\p{L})|(?:faute|erreur)s? (?:courante |fréquente )?d(?:e prononciation et d)?[’']orthographe|faute (?:courante|de frappe|d[’']imprimerie)\b|mauvaise (?:orthographe|graphie)\b|barbarisme\b|déformation (?:du mot|de)\b|orthographe (?:[^.;:]{0,25}? )?rencontrée(?!\p{L}))/iu;
/**
 * Formes du Wiktionnaire qui n'existent que suivies de « -je », comme « dussè » ou
 * « pensé » : « … lors de la postposition du sujet ». Voir GRAMMALECTE_INTERROGATIVE_TAG.
 */
const INTERROGATIVE_GLOSS = /lors de la postposition du sujet/i;
/**
 * Gloses de noms de lettres : « Lettre latine B, b. », « Nom de la lettre additionnelle … »,
 * « Douzième lettre de l’alphabet cyrillique », « Treizième de l’alphabet cyrillique ».
 */
const LETTER_GLOSS =
  /^(lettre\b|nom de la (lettre|rune|\S+ lettre)|autre (nom|orthographe) de la lettre|\S+ième (lettre )?de l[’']alphabet)|^[^.;:]*\blettres? [^.;:]*\b(de l[’']|des )alphabets?\b/i;
/**
 * Gloses de gentilés de localités : « Relatif à Breuillet, commune française située dans
 * l’Essonne », « Relatif aux Crozets, commune française… », « Relatif à Ethe en Belgique ».
 * Ces adjectifs dérivent d'un nom de lieu ; ceux des pays et des régions (« Relatif à la
 * Suisse », « Relatif aux Ukrainiens ») ne sont pas visés.
 */
const LOCALITY_GLOSS =
  /^(propre ou )?(relatif|relative|qui se rapporte|qui concerne|originaire) (à |au |aux |de |du |des |d[’'])(l[’']|la |le |les )?\p{Lu}[^,.;]*(, (une? |l[’'])?(ancienne |petite )?(commune|ville|village|localité|hameau|lieu-dit|quartier|bourg|municipalité|paroisse|section)(?!\p{L})| (en|au|aux) \p{Lu})/iu;
/**
 * Gloses de variantes (« Variante de agio », « Variante orthographique de dessiccation »,
 * « Autre orthographe de … ») et sens étiquetés alt-of : parmi eux, beaucoup de fautes
 * (aggrandir, attérir, horisontal) et de graphies anciennes (estendre, connoître).
 */
const VARIANT_GLOSS =
  /^(variantes? (orthographiques? |typographiques? |par contrainte |rare |régionale )?(de |d[’'])(?!(la|le|les|l[’']|une?|des) )|autre (orthographe|graphie|forme) d|orthographe (alternative|par contrainte|variante))/i;
/**
 * Autres tournures de variantes : un mot d'annonce (« Variante », « Autre orthographe »,
 * « Graphie », « Orthographe »), quelques mots sans préposition, puis la PREMIÈRE
 * préposition de la glose suivie d'UN seul mot, qui est la graphie de référence :
 * « Variante du verbe assujettir » (assujétir), « Variante orthographique du nom
 * autochtone » (autocthone), « Autre orthographe moins fréquente de pathogénicité »,
 * « Orthographe autrefois utilisée de redéclencher » (redéclancher), « Graphie alternative
 * de trois, parfois rencontrée jadis » (troix), « Autre orthographe parfois utilisée
 * autrefois pour camembert » (camenbert), « Orthographe rencontrée assez fréquemment pour
 * allable » (alable). Une variante d'un plat, d'un jeu ou d'un sport n'est pas une graphie
 * et ne correspond pas : « Variante de la tartiflette », « Variante du basket-ball »
 * (« du » n'est admis que devant « verbe », « nom », « mot »…), « Variante des croquettes »,
 * « Variante du jeu de dames jouée sur 64 cases », « Variante plaisante de corps d’homme ».
 */
const VARIANT_HEAD =
  String.raw`^(?:variantes?|autres? (?:orthographes?|graphies?|formes?|écritures?)|(?:ancienne |nouvelle )?(?:orthographes?|graphies?))(?!\p{L})`;
const VARIANT_GAP = String.raw`(?:(?!(?<!\p{L})(?:(?:de|du|des|pour|à|au|aux)(?!\p{L})|d[’']))[^.;:]){0,60}?(?<!\p{L})`;
const VARIANT_TARGET =
  String.raw`(?:(?:de|pour|à)\s+(?:(?:verbe|nom|mot|adjectif|terme|substantif|l[’']adjectif|le verbe|le nom|le mot)\s+)?|d[’']\s*(?:adjectif\s+)?|du\s+(?:verbe|nom|mot|terme|substantif)\s+)(?!l[’'])[\p{L}’'-]+(?=\s*(?:[.,;:()«»]|$))`;
const VARIANT_OF_GLOSS = new RegExp(VARIANT_HEAD + VARIANT_GAP + VARIANT_TARGET, 'iu');
/**
 * Variantes de registre, qui sont des mots à part et pas des graphies : « Variante
 * expressive du verbe piquer » (piquailler), « Variante familière de scooter » (scoot),
 * « Variante courante de quésaco » (késako), « Variante moderne de fainéasse » (faignasse).
 */
const REGISTER_VARIANT_GLOSS =
  /^variantes?,? (?:très )?(?:expressive|diminutive|péjorative|populaire|argotique|familière|plaisante|vulgaire|ironique|humoristique|affective|courante|moderne)s?(?!\p{L})/iu;
/**
 * Graphies des rectifications orthographiques de 1990, et graphies traditionnelles qui leur
 * répondent : les deux sont correctes. Étiquettes libres : « orthographe rectifiée de 1990 »
 * (2 790 formes de tableaux), « orthographe traditionnelle antérieure à 1990 », « Avant les
 * reformes de 1990 »… mais pas « Années 1990 ». Gloses : « Orthographe rectifiée de… »,
 * « Variante, selon les règles orthographiques de 1990, de info-ballon », « Orthographe
 * moderne de entre-tisser », « Nouvelle orthographe de pique-fleurs ».
 */
const REFORM_GLOSS =
  /rectifications? orthographiques?|orthographe rectifiée|(?:règles|réforme|rectifications?)[^.;]{0,40}\b1990\b|^(?:nouvelle orthographe|orthographe moderne)\b/i;
const REFORM_RAW_TAG = /^(?=.*\b1990\b)(?=.*(?:orthograph|rectifi|reftifi|r[ée]forme)).*/i;
/** Étiquettes grammaticales des formes fléchies données dans les tableaux. */
const FORM_TAGS = new Set([
  'plural', 'singular', 'masculine', 'feminine', 'indicative', 'subjunctive', 'conditional',
  'imperative', 'present', 'past', 'imperfect', 'future', 'participle', 'infinitive',
]);
/**
 * Étiquettes libres admises sur une forme de tableau. « Indicatif passé simple » et
 * « Subjonctif imparfait » n'en font pas partie : elles marquent, pour les verbes en
 * -uire, une conjugaison non standard (« nous traduîmes », « qu'ils reconduissent »).
 */
const FORM_RAW_TAGS = new Set([
  'orthographe rectifiée de 1990', 'orthographe traditionnelle', 'une femelle', 'un mâle',
  '1ʳᵉ personne du pluriel', '2ᵉ personne du pluriel', '2ᵉ personne du singulier',
]);
/** Mots qui précèdent la forme dans un tableau de conjugaison (« que je lise », « il/elle/on lit »). */
const CONJUGATION_WORDS = new Set([
  'je', 'j’', 'tu', 'il', 'elle', 'on', 'il/elle/on', 'nous', 'vous', 'ils', 'elles', 'ils/elles',
  'que', 'qu’il', 'qu’elle', 'qu’on', 'qu’il/elle/on', 'qu’ils', 'qu’elles', 'qu’ils/elles',
  'me', 'te', 'se', 'm’', 't’', 's’',
]);

/** Forme simple d'une case de tableau (« que je lise » → « lise »), ou null. */
export function conjugatedForm(text) {
  const tokens = text.replace(/'/g, '’').trim().split(/\s+/);
  const last = tokens.pop();
  if (!last || !tokens.every((token) => CONJUGATION_WORDS.has(token))) return null;
  return last.replace(/^(j|m|t|s|qu)’(?=\p{L})/u, '').normalize('NFC');
}

const CLASS = { excluded: 0, variant: 1, lemma: 2 };

const categoryNames = (item) => item.categories?.map((category) => category.name ?? category) ?? [];

/**
 * Motif du rejet d'un sens, ou null s'il est retenu.
 * @param {object} sense sens kaikki.org
 * @param {boolean} [nadsatEntry] l'étymologie de l'entrée cite L'Orange mécanique (NADSAT_ETYMOLOGY)
 */
function senseRejection(sense, nadsatEntry = false) {
  const gloss = sense.glosses?.[0] ?? '';
  if (sense.tags?.includes('abbreviation')) return 'sens abréviation';
  if (NADSAT_GLOSS.test(gloss) || (nadsatEntry && sense.tags?.includes('neologism'))) {
    return 'sens nadsat (L’Orange mécanique)';
  }
  const category = categoryNames(sense).find((name) => WIKTIONNAIRE_EXCLUDED_SENSE_CATEGORIES.includes(name));
  if (category) return `sens « ${category} »`;
  const rawTag = sense.raw_tags?.find((tag) => EXCLUDED_RAW_TAGS.has(tag));
  if (rawTag) return `sens « ${rawTag} »`;
  if (ARCHAIC_GLOSS.test(gloss)) return 'sens graphie ancienne';
  if (MISSPELLING_GLOSS.test(gloss)) return 'sens faute d’orthographe';
  if (INTERROGATIVE_GLOSS.test(gloss)) return 'sens forme suivie de « -je »';
  if (LETTER_GLOSS.test(gloss)) return 'sens nom de lettre';
  if (LOCALITY_GLOSS.test(gloss)) return 'sens gentilé de localité';
  return null;
}

/**
 * Gentilé à majuscule que le Wiktionnaire range parfois parmi les noms propres
 * (« Bahaméen : Habitant ou originaire des Bahamas ») : ce n'est pas un nom propre au
 * sens de dropProperNounHomographs, et l'adjectif « bahaméen » reste un mot.
 */
const DEMONYM_GLOSS = /^(habitante?s?|personnes? (née|originaire)s?|originaires?|nati(f|ve)s?)\b/i;
const isDemonymEntry = (entry) =>
  categoryNames(entry).includes('Gentilés en français') ||
  ((entry.senses ?? []).length > 0 && entry.senses.every((sense) => DEMONYM_GLOSS.test(sense.glosses?.[0] ?? '')));

/**
 * Un sens est-il une simple variante d'une autre graphie : étiquette alt-of, ou glose
 * VARIANT_GLOSS ou VARIANT_OF_GLOSS ? Deux exceptions en font un sens propre : une
 * variante de registre (REGISTER_VARIANT_GLOSS) et une graphie des rectifications de 1990
 * (glose, ou étiquette « orthographe rectifiée de 1990 » sur le sens). Les variantes que
 * le tableau de leur graphie de référence marque « orthographe rectifiée de 1990 » sont
 * reclassées plus loin, dans filterWiktionnaire.
 * @param {object} sense sens kaikki.org
 */
export function isVariantSense(sense) {
  const gloss = sense.glosses?.[0] ?? '';
  const tagged = Boolean(sense.alt_of?.length) || Boolean(sense.tags?.includes('alt-of'));
  if (!tagged && !VARIANT_GLOSS.test(gloss) && !VARIANT_OF_GLOSS.test(gloss)) return false;
  if (REGISTER_VARIANT_GLOSS.test(gloss)) return false;
  return !(REFORM_GLOSS.test(gloss) || sense.raw_tags?.some((tag) => REFORM_RAW_TAG.test(tag)));
}

/**
 * Filtre l'extraction kaikki.org du Wiktionnaire (un objet JSON par ligne).
 *
 * Une graphie est gardée si l'une de ses entrées françaises, d'une nature admise, a un sens
 * retenu : soit un sens propre (« lemme »), soit un sens « forme de » dont le lemme a
 * lui-même un sens propre retenu. Les formes des tableaux (pluriels, féminins,
 * conjugaisons) d'un lemme retenu sont gardées aussi. Une graphie qui n'est qu'une
 * variante (« Variante orthographique de … ») n'est gardée que si `keepVariants` est vrai.
 *
 * @param {AsyncIterable<string>|Iterable<string>} lines
 * @param {{ veto?: Set<string>, keepVariants?: boolean }} [options]
 */
export async function filterWiktionnaire(lines, { veto = new Set(), keepVariants = false } = {}) {
  const excludedPos = new Set(WIKTIONNAIRE_EXCLUDED_POS);
  const brandLemmas = new Set(WIKTIONNAIRE_BRAND_LEMMAS);
  const report = createReport();
  const lowercase = new Set();
  const capitalised = new Set();
  /** graphies (mises en minuscules) des entrées « nom propre », « prénom », « nom de famille » */
  const properNouns = new Set();
  /** graphie → meilleure classe de ses entrées (CLASS) */
  const lemmaClass = new Map();
  /** graphie → lemmes dont elle est une forme (sens « forme de »), avec la nature de l'entrée */
  const formOf = new Map();
  /** graphie → classe du lemme qui la donne dans un tableau */
  const tableForms = new Map();
  /** graphie → lemmes retenus, autres que des verbes, qui la donnent (tableau ou « forme de ») */
  const lemmasOf = new Map();
  /** graphies données par un verbe retenu (conjugaisons, participes) */
  const verbForms = new Set();
  /** graphies qui ont leur propre entrée retenue : verbe, ou autre nature */
  const ownVerbs = new Set();
  const ownOthers = new Set();
  /** graphies qu'un tableau marque « orthographe rectifiée de 1990 » (« interpeler ») */
  const reformSpellings = new Set();
  /** variante → formes de son tableau, pour la reclasser si c'est une graphie de 1990 */
  const variantTables = new Map();
  const raise = (map, word, value) => {
    if (!(map.get(word) >= value)) map.set(word, value);
  };
  const addLemma = (form, lemma) => {
    const known = lemmasOf.get(form);
    if (known === undefined) lemmasOf.set(form, lemma);
    else if (typeof known === 'string') {
      if (known !== lemma) lemmasOf.set(form, [known, lemma]);
    } else if (!known.includes(lemma)) known.push(lemma);
  };

  for await (const line of lines) {
    if (!line.trim()) continue;
    report.rows++;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      drop(report, 'JSON illisible');
      continue;
    }
    if (entry.lang_code !== 'fr' || typeof entry.word !== 'string') {
      drop(report, 'autre langue');
      continue;
    }
    const word = entry.word.trim().normalize('NFC');
    if (/\p{Lu}/u.test(word)) {
      if (!/\s/.test(word)) {
        capitalised.add(word.toLowerCase());
        if (entry.pos === 'name' && !isDemonymEntry(entry)) properNouns.add(word.toLowerCase());
      }
      drop(report, 'majuscule');
      continue;
    }
    lowercase.add(word);
    if (excludedPos.has(entry.pos)) {
      drop(report, `nature ${entry.pos}`);
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    const problem = formProblem(word);
    if (problem) {
      drop(report, problem);
      continue;
    }
    if (brandLemmas.has(word)) {
      drop(report, 'entrée formée sur une marque');
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    if (REPEATED_RE_PREFIX.test(word)) {
      drop(report, 'entrée au préfixe re- répété');
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    const categories = categoryNames(entry);
    const apocope = categories.includes(WIKTIONNAIRE_APOCOPE_CATEGORY);
    const entryCategory = entry.tags?.includes('abbreviation')
      ? 'abréviation'
      : categories.find(
          (name) =>
            WIKTIONNAIRE_EXCLUDED_ENTRY_CATEGORIES.includes(name) && !(apocope && name === 'Abréviations en français'),
        );
    if (entryCategory) {
      drop(report, `entrée « ${entryCategory} »`);
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    if (isInclusiveEntry(entry)) {
      drop(report, 'entrée forme du français inclusif');
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    let best = -1;
    let rejection = null;
    const nadsatEntry = NADSAT_ETYMOLOGY.test((entry.etymology_texts ?? []).join(' '));
    for (const sense of entry.senses ?? []) {
      const rejected = senseRejection(sense, nadsatEntry);
      if (rejected) {
        rejection ??= rejected;
        continue;
      }
      const lemmas = (sense.form_of ?? []).map((item) => item.word).filter(Boolean);
      if (lemmas.length > 0) {
        const links = lemmas.map((lemma) => ({ lemma: lemma.normalize('NFC'), verb: entry.pos === 'verb' }));
        const known = formOf.get(word);
        if (known) known.push(...links);
        else formOf.set(word, links);
        best = Math.max(best, CLASS.excluded);
        continue;
      }
      best = Math.max(best, isVariantSense(sense) ? CLASS.variant : CLASS.lemma);
    }
    if (best < 0) {
      drop(report, rejection ?? 'aucun sens');
      raise(lemmaClass, word, CLASS.excluded);
      continue;
    }
    raise(lemmaClass, word, best);
    if (best < CLASS.variant) continue;
    const verb = entry.pos === 'verb';
    (verb ? ownVerbs : ownOthers).add(word);
    const table = best === CLASS.variant ? [] : null;
    for (const item of entry.forms ?? []) {
      if (typeof item.form !== 'string') continue;
      if (item.raw_tags?.some((tag) => REFORM_RAW_TAG.test(tag))) {
        const spelling = conjugatedForm(item.form);
        if (spelling) reformSpellings.add(spelling);
      }
      // Une forme sans étiquette grammaticale est une autre graphie (« hu » pour « hue »).
      if (!item.tags?.length || !item.tags.every((tag) => FORM_TAGS.has(tag))) continue;
      if (!(item.raw_tags ?? []).every((tag) => FORM_RAW_TAGS.has(tag))) continue;
      const form = conjugatedForm(item.form);
      if (form && form !== word && !formProblem(form)) {
        raise(tableForms, form, best);
        if (verb) verbForms.add(form);
        else addLemma(form, word);
        table?.push(form);
      }
    }
    if (table) variantTables.set(word, [...(variantTables.get(word) ?? []), ...table]);
  }

  // Une variante que le tableau de sa graphie de référence donne comme « orthographe
  // rectifiée de 1990 » (« interpeler », variante d'« interpeller ») est une graphie
  // correcte : elle et ses formes (« interpèlent ») sont reclassées comme lemmes.
  report.reformVariants = 0;
  for (const word of reformSpellings) {
    if (lemmaClass.get(word) !== CLASS.variant) continue;
    lemmaClass.set(word, CLASS.lemma);
    for (const form of variantTables.get(word) ?? []) raise(tableForms, form, CLASS.lemma);
    report.reformVariants++;
  }

  // Classe finale de chaque graphie : sa propre entrée, un tableau, ou le lemme dont elle
  // est une forme. Une forme dont aucun lemme n'est retenu (lemme écarté, ou sans entrée
  // française en minuscules) est écartée. Ces motifs comptent des graphies, pas des entrées.
  const finalClass = new Map(lemmaClass);
  for (const [word, value] of tableForms) raise(finalClass, word, value);
  for (const [word, links] of formOf) {
    let value = -1;
    for (const { lemma, verb } of links) {
      const lemmaValue = lemmaClass.get(lemma) ?? -1;
      if (lemmaValue > CLASS.excluded) {
        if (verb) verbForms.add(word);
        else addLemma(word, lemma);
      }
      value = Math.max(value, lemmaValue);
    }
    if (value < 0 && !(finalClass.get(word) > CLASS.excluded)) drop(report, 'graphies : forme d’un lemme sans entrée retenue');
    raise(finalClass, word, value);
  }
  // Une graphie que Grammalecte refuse (abréviation, sigle…) est écartée, et ses flexions
  // avec elle : « figs » et « réfs » partent avec « fig » et « réf » (abréviations
  // typographiques pour Grammalecte, apocopes familières pour le Wiktionnaire). Une flexion
  // qui a sa propre entrée, un autre lemme ou un verbe reste.
  const vetoedLemmasOnly = (word) => {
    if (ownOthers.has(word) || ownVerbs.has(word) || verbForms.has(word)) return false;
    const lemmas = [lemmasOf.get(word) ?? []].flat();
    return lemmas.length > 0 && lemmas.every((lemma) => veto.has(lemma));
  };
  const forms = new Set();
  const variants = new Set();
  for (const [word, value] of finalClass) {
    if (value <= CLASS.excluded) continue;
    if (veto.has(word)) {
      drop(report, 'graphies : refusées par Grammalecte');
      continue;
    }
    if (vetoedLemmasOnly(word)) {
      drop(report, 'graphies : flexions d’un mot refusé par Grammalecte');
      continue;
    }
    if (value === CLASS.variant) {
      variants.add(word);
      if (!keepVariants) {
        drop(report, 'graphies : variantes seulement');
        continue;
      }
    }
    forms.add(word);
  }
  report.tableForms = tableForms.size;
  return { forms, variants, lowercase, capitalised, properNouns, ownVerbs, ownOthers, verbForms, lemmasOf, report };
}

/* ------------------------------------------------------------------------------------ */
/* Homographes de noms propres                                                          */
/* ------------------------------------------------------------------------------------ */

/**
 * Noms communs du seul Wiktionnaire gardés bien qu'un nom propre du Wiktionnaire (ville
 * étrangère, prénom, nom de famille, divinité, titre d'œuvre) s'écrive pareil : maison
 * marocaine (riad ; prénom Riad), vin (claret ; communes de Claret), langues (sango, dieu
 * Sango ; chamorro, nom de famille Chamorro), fête juive (purim), « une trâlée de gens »
 * (Tralee, en Irlande), paradis d'Odin (walhalla), essart (sart), soldat moscovite
 * (strélitz), guide de voyage antique (périégèse), ouvrier des salines (fèvre), employé de
 * service au Maroc (chaouche), salut familier (kikou ; prénom Kikou). Deux noms communs
 * aussi, que Grammalecte n'écrit qu'en capitales comme sigles (note « sig ») : la maladie
 * (covid, apocope de Covid-19) et la zone à défendre (zad), dont les dérivés covidé,
 * covidien et zadiste sont acceptés.
 */
export const PROPER_NOUN_HOMOGRAPH_ALLOWED = [
  'chamorro', 'chaouche', 'claret', 'covid', 'fèvre', 'kikou', 'périégèse', 'purim', 'riad', 'sango',
  'sart', 'strélitz', 'trâlée', 'walhalla', 'zad',
];

/**
 * Le Wiktionnaire donne en minuscules des noms communs rares qui s'écrivent comme un nom
 * propre : « paul » (monnaie), « tokyo » (chrysanthème), « staline » (verre de vin),
 * « platon », « hong », « linux », et des formes comme « wikipédia » (de wikipédier) ou
 * « bouteflika » (de boutefliker). En jeu, ils passeraient pour des noms propres. Une graphie du
 * seul Wiktionnaire (absente de la liste de base, de Grammalecte et de Morphalou) dont la
 * forme de jeu (sans accents) est celle d'un nom propre de Grammalecte ou du Wiktionnaire
 * (lieu, personne, prénom, patronyme, sigle, marque ; voir GRAMMALECTE_PROPER_NOUN_TAGS)
 * est donc écartée, avec trois règles :
 * - un infinitif (entrée « verbe » du Wiktionnaire) n'est écarté que par un lieu, une
 *   marque ou un nom de personne de Grammalecte (GRAMMALECTE_VERB_VETO_TAGS) : « twitter »
 *   part ; « farmer », « moller », « kieffer » (noms de famille), « maxer », « anger »
 *   (lieux du seul Wiktionnaire), « necker », « popper » (patronymes) restent ;
 * - une conjugaison ou un participe n'est écarté que si sa propre forme de jeu est un nom
 *   propre (« wikipédia », WIKIPEDIA ; « bouteflika », de boutefliker) : les conjugaisons d'un
 *   infinitif écarté restent (« twittait », « twittons ») ;
 * - les flexions d'un nom ou d'un adjectif écarté (« pauls », « tokyos ») partent avec
 *   lui, sauf si elles ont leur propre entrée ou un autre lemme.
 * Une graphie de PROPER_NOUN_HOMOGRAPH_ALLOWED reste toujours. Modifie `wiktionnaire.forms`.
 *
 * @param {{ grammalecte: object, morphalou: object, wiktionnaire: object }} results
 * @param {Set<string>} baseWords mots normalisés de la liste de base
 * @returns {string[]} graphies écartées
 */
export function dropProperNounHomographs({ grammalecte, morphalou, wiktionnaire }, baseWords) {
  const elsewhere = new Set(baseWords);
  for (const form of grammalecte.forms) elsewhere.add(normalizeWord(form));
  for (const form of morphalou.forms) elsewhere.add(normalizeWord(form));
  // Comparaison sur la forme de jeu, sans accents : « wikipédia » (de wikipédier) est WIKIPEDIA.
  const gameWords = (...sets) => {
    const words = new Set();
    for (const set of sets) {
      for (const form of set) {
        const word = normalizeWord(form);
        if (word) words.add(word);
      }
    }
    return words;
  };
  const properNames = gameWords(grammalecte.properNouns, wiktionnaire.properNouns);
  const verbNames = gameWords(grammalecte.verbVetoNouns ?? []);
  const allowed = new Set(PROPER_NOUN_HOMOGRAPH_ALLOWED);
  const suspect = (form) => {
    const word = normalizeWord(form);
    return properNames.has(word) && !elsewhere.has(word) && !allowed.has(form);
  };
  const dropped = [];
  let inherited = 0;
  for (const form of [...wiktionnaire.forms]) {
    const word = normalizeWord(form);
    if (elsewhere.has(word) || allowed.has(form)) continue;
    if (wiktionnaire.ownVerbs.has(form) && !verbNames.has(word)) continue;
    if (!properNames.has(word)) {
      if (wiktionnaire.ownOthers.has(form) || wiktionnaire.verbForms.has(form)) continue;
      const lemmas = [wiktionnaire.lemmasOf.get(form) ?? []].flat();
      if (lemmas.length === 0 || !lemmas.every(suspect)) continue;
      inherited++;
    }
    wiktionnaire.forms.delete(form);
    dropped.push(form);
    drop(wiktionnaire.report, 'homographe d’un nom propre, Wiktionnaire seul');
  }
  wiktionnaire.report.properNounHomographs = dropped;
  wiktionnaire.report.properNounInflections = inherited;
  return dropped;
}

/* ------------------------------------------------------------------------------------ */
/* Mots courts                                                                          */
/* ------------------------------------------------------------------------------------ */

/**
 * Un mot de 2 ou 3 lettres absent de la liste de base n'est gardé que si deux sources au
 * moins le donnent. Les mots courts propres à une seule source sont surtout des noms de
 * lettres, des langues rares, des abréviations ou des syllabes (« ej », « ik », « adj »,
 * « faq », « id » pour idem, « vo » pour verso), et ce sont eux qui décident le plus de
 * parties. Modifie les ensembles `forms` en place.
 *
 * @param {Record<string, { forms: Set<string>, report: object }>} results
 * @param {Set<string>} baseWords mots normalisés de la liste de base
 */
export function requireSecondSourceForShortWords(results, baseWords, maxLength = 3) {
  const support = new Map();
  for (const result of Object.values(results)) {
    const seen = new Set();
    for (const form of result.forms) {
      if (form.length > maxLength) continue;
      const word = normalizeWord(form);
      if (word.length > maxLength || baseWords.has(word) || seen.has(word)) continue;
      seen.add(word);
      support.set(word, (support.get(word) ?? 0) + 1);
    }
  }
  for (const result of Object.values(results)) {
    for (const form of [...result.forms]) {
      if (form.length > maxLength) continue;
      if ((support.get(normalizeWord(form)) ?? 2) >= 2) continue;
      result.forms.delete(form);
      drop(result.report, 'mot de 2 ou 3 lettres d’une seule source');
      (result.report.shortDropped ??= []).push(form);
    }
  }
}

/* ------------------------------------------------------------------------------------ */
/* Écriture et rapport                                                                  */
/* ------------------------------------------------------------------------------------ */

/** Lignes d'en-tête « # » d'un lexique généré. */
export function fileHeader(source, sha256, date) {
  return [
    `# ${source.title} : formes jouables pour Lettres croisées.`,
    `# Source : ${source.title}, ${source.author}`,
    `# URL : ${source.url}`,
    `# Version : ${source.version}`,
    `# SHA-256 de l'entrée (${source.input}) : ${sha256}`,
    `# Licence : ${source.licence} ; texte : ${source.licenceFile}`,
    ...source.notice.map((line) => `# ${line}`),
    `# Modifications : extraction des formes simples, filtrage (${source.filters}), ${date}`,
    '# Fichier produit par scripts/build-lexiques.mjs : ne pas le modifier à la main.',
  ];
}

/** Compresse un lexique de façon reproductible (en-tête gzip sans date, système « Unix »). */
export function gzipLexicon(header, forms) {
  const gz = gzipSync(Buffer.from(`${[...header, ...forms].join('\n')}\n`, 'utf8'), { level: 9 });
  gz[9] = 3;
  return gz;
}

export async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

/** Mots normalisés de la liste de base « an-array-of-french-words ». */
export function loadBaseWords() {
  const require = createRequire(import.meta.url);
  const source = JSON.parse(readFileSync(require.resolve('an-array-of-french-words'), 'utf8'));
  const words = new Set();
  for (const raw of source) {
    const word = normalizeWord(raw);
    if (word) words.add(word);
  }
  return words;
}

function formatReport(name, result, sorted, baseWords, log) {
  const normalized = new Set(sorted.map(normalizeWord));
  const fresh = [...normalized].filter((word) => !baseWords.has(word)).sort();
  log(`\n== ${name}`);
  log(
    `Lignes lues : ${result.report.rows}. Formes gardées : ${sorted.length} ` +
      `(${normalized.size} mots normalisés, dont ${fresh.length} absents de la liste de base).`,
  );
  log('Écartées, par motif :');
  for (const [reason, count] of [...result.report.dropped].sort((a, b) => b[1] - a[1])) {
    log(`  ${reason} : ${count}`);
  }
  if (result.report.tableForms !== undefined) {
    log(`Formes tirées des tableaux de flexion : ${result.report.tableForms}.`);
    log(`Variantes gardées comme graphies rectifiées de 1990 : ${result.report.reformVariants}.`);
  }
  for (const length of [2, 3]) {
    const list = fresh.filter((word) => word.length === length);
    log(`Nouveaux mots de ${length} lettres (${list.length}) : ${list.join(' ') || '(aucun)'}`);
  }
  if (result.report.properNounHomographs) {
    const homographs = frenchSort(result.report.properNounHomographs);
    log(`Homographes de noms propres écartés (${homographs.length}), par exemple : ${homographs.filter((_, i) => i % Math.ceil(homographs.length / 60) === 0).join(' ')}`);
    log(`Dont flexions d'un nom ou d'un adjectif écarté : ${result.report.properNounInflections ?? 0}.`);
  }
  const short = frenchSort(result.report.shortDropped ?? []);
  log(`Mots courts écartés faute d'une deuxième source (${short.length}) : ${short.join(' ') || '(aucun)'}`);
  return fresh.length;
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const match = /^--(grammalecte|morphalou|wiktionnaire|sortie|date)$/.exec(argv[i]);
    if (!match || argv[i + 1] === undefined) return null;
    args[match[1]] = argv[++i];
  }
  return args;
}

const USAGE =
  'Usage : node scripts/build-lexiques.mjs --grammalecte lexique-grammalecte-fr-v7.7.txt ' +
  '--morphalou Morphalou3.1_CSV.csv --wiktionnaire kaikki.org-dictionary-Francais.jsonl.gz ' +
  '[--sortie data] [--date AAAA-MM-JJ]';

/**
 * @param {string[]} argv arguments de la ligne de commande (sans « node » ni le script)
 * @returns {Promise<number>} code de sortie
 */
export async function main(
  argv,
  { sources = SOURCES, baseWords, now = new Date(), log = console.log, warn = console.error } = {},
) {
  const args = parseArgs(argv);
  const names = ['grammalecte', 'morphalou', 'wiktionnaire'];
  if (!args || names.some((name) => !args[name]) || (args.date && !/^\d{4}-\d{2}-\d{2}$/.test(args.date))) {
    warn(USAGE);
    return 1;
  }
  for (const name of names) {
    if (!existsSync(args[name])) {
      warn(`Fichier introuvable (${name}) : ${args[name]}`);
      return 1;
    }
  }
  const hashes = {};
  let mismatch = false;
  for (const name of names) {
    hashes[name] = await sha256File(args[name]);
    if (hashes[name] !== sources[name].sha256) {
      mismatch = true;
      warn(`Empreinte SHA-256 de ${args[name]} : ${hashes[name]}`);
      warn(`Empreinte attendue (SOURCES.${name}.sha256) : ${sources[name].sha256 || '(vide)'}`);
    }
  }
  if (mismatch) {
    warn('Vérifiez la source puis collez la nouvelle empreinte dans SOURCES (scripts/build-lexiques.mjs).');
    return 2;
  }

  const started = Date.now();
  let grammalecte;
  let wiktionnaire;
  let morphalou;
  try {
    grammalecte = await filterGrammalecte(readLines(args.grammalecte));
    log(`Grammalecte lu (${Math.round((Date.now() - started) / 1000)} s).`);
    wiktionnaire = await filterWiktionnaire(readLines(args.wiktionnaire), { veto: grammalecte.veto });
    log(`Wiktionnaire lu (${Math.round((Date.now() - started) / 1000)} s).`);
    morphalou = await filterMorphalou(readLines(args.morphalou), { grammalecte, wiktionnaire });
    log(`Morphalou lu (${Math.round((Date.now() - started) / 1000)} s).`);
  } catch (error) {
    if (error instanceof HeaderError) {
      warn(error.message);
      return 1;
    }
    throw error;
  }

  const outDir = args.sortie ?? DEFAULT_OUT_DIR;
  mkdirSync(outDir, { recursive: true });
  const date = args.date ?? now.toISOString().slice(0, 10);
  const base = baseWords ?? loadBaseWords();
  const known = new Set(base);
  const results = { grammalecte, morphalou, wiktionnaire };
  dropProperNounHomographs(results, base);
  requireSecondSourceForShortWords(results, base);
  // Même ordre que le chargement du serveur (src/dictionary.js) : base, Grammalecte,
  // Morphalou, Wiktionnaire.
  for (const name of names) {
    const sorted = frenchSort(results[name].forms);
    const gz = gzipLexicon(fileHeader(sources[name], hashes[name], date), sorted);
    const outFile = path.join(outDir, sources[name].file);
    writeFileSync(outFile, gz);
    formatReport(sources[name].title, results[name], sorted, base, log);
    let added = 0;
    for (const form of sorted) {
      const word = normalizeWord(form);
      if (!known.has(word)) {
        known.add(word);
        added++;
      }
    }
    log(`Mots ajoutés au dictionnaire par ce lexique (après les précédents) : ${added} ; total : ${known.size}.`);
    log(`Fichier écrit : ${path.relative(ROOT, outFile) || outFile} (${(gz.length / 1048576).toFixed(1)} Mo).`);
  }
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

if (invokedDirectly()) process.exitCode = await main(process.argv.slice(2));
