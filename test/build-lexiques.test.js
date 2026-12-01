import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { GRAMMALECTE_FILE, MORPHALOU_FILE, WIKTIONNAIRE_FILE, readGzWordFile } from '../src/dictionary.js';
import {
  HeaderError,
  PROPER_NOUN_HOMOGRAPH_ALLOWED,
  SOURCES,
  WIKTIONNAIRE_BRAND_LEMMAS,
  conjugatedForm,
  dropProperNounHomographs,
  fileHeader,
  filterGrammalecte,
  filterMorphalou,
  filterWiktionnaire,
  formProblem,
  frenchSort,
  gzipLexicon,
  isVariantSense,
  main,
  requireSecondSourceForShortWords,
} from '../scripts/build-lexiques.mjs';

/*
 * Tests de l'outil de mainteneur sur de petits extraits synthétiques des trois sources
 * (test/fixtures/lexiques/), qui reprennent leur format et un cas de chaque filtre.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(ROOT, 'scripts', 'build-lexiques.mjs');
const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'lexiques');
const GRAMMALECTE_TXT = path.join(FIXTURES, 'grammalecte-extrait.txt');
const MORPHALOU_TXT = path.join(FIXTURES, 'morphalou-extrait.txt');
const WIKTIONNAIRE_ENTRIES = JSON.parse(readFileSync(path.join(FIXTURES, 'wiktionnaire-extrait.json'), 'utf8'));
const WIKTIONNAIRE_LINES = [...WIKTIONNAIRE_ENTRIES.map((entry) => JSON.stringify(entry)), '{ illisible', ''];
const BASE = new Set(['MAISON', 'MAISONS', 'AIMER', 'PST', 'PIERRE']);

const lines = (file) => readFileSync(file, 'utf8').split('\n');
const sorted = (set) => [...set].sort();

const tempDirs = [];
function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'lettres-lexiques-'));
  tempDirs.push(dir);
  return dir;
}
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const sink = () => {
  const out = [];
  const push = (...args) => out.push(args.join(' '));
  push.lines = out;
  return push;
};

/** Les trois filtres enchaînés dans l'ordre de main(). */
async function filterAll() {
  const grammalecte = await filterGrammalecte(lines(GRAMMALECTE_TXT));
  const wiktionnaire = await filterWiktionnaire(WIKTIONNAIRE_LINES, { veto: grammalecte.veto });
  const morphalou = await filterMorphalou(lines(MORPHALOU_TXT), { grammalecte, wiktionnaire });
  return { grammalecte, morphalou, wiktionnaire };
}

test('formProblem : majuscule, longueur, lettres étrangères et mots sans voyelle', () => {
  assert.equal(formProblem('maison'), null);
  assert.equal(formProblem('œuf'), null);
  assert.equal(formProblem('señor'), null);
  assert.equal(formProblem('pst'), null);
  assert.equal(formProblem('Paris'), 'majuscule');
  assert.equal(formProblem('chef-lieu'), 'injouable');
  assert.equal(formProblem('aujourd’hui'), 'injouable');
  assert.equal(formProblem('a'), 'injouable');
  assert.equal(formProblem('anticonstitutionnellement'), 'injouable');
  assert.equal(formProblem('bō'), 'lettre étrangère');
  assert.equal(formProblem('psst'), 'sans voyelle');
  assert.equal(formProblem('kwh'), 'sans voyelle');
});

test('conjugatedForm : forme simple d’une case de tableau', () => {
  assert.equal(conjugatedForm('que je lise'), 'lise');
  assert.equal(conjugatedForm('qu’il/elle/on lise'), 'lise');
  assert.equal(conjugatedForm("j'aime"), 'aime');
  assert.equal(conjugatedForm('il/elle/on lit'), 'lit');
  assert.equal(conjugatedForm('nous traduisîmes'), 'traduisîmes');
  assert.equal(conjugatedForm('maisons'), 'maisons');
  assert.equal(conjugatedForm('en pleine forme'), null);
  assert.equal(conjugatedForm(''), null);
});

test('isVariantSense : tournures de variantes, plats et sports, registres et graphies de 1990', () => {
  const variant = (gloss, extra = {}) => isVariantSense({ glosses: [gloss], ...extra });
  // Graphies : la première préposition de la glose introduit un seul mot.
  for (const gloss of [
    'Variante de grizzly.',
    'Variante orthographique de dessiccation.',
    'Variante du verbe assujettir.',
    'Variante orthographique du nom autochtone.',
    'Variante orthographique de l’adjectif autochtone.',
    'Variante orthographique, moins courante, de reformater.',
    'Autre orthographe moins fréquente de pathogénicité.',
    'Autre forme peu usitée d’espadon.',
    'Orthographe autrefois utilisée de redéclencher.',
    'Orthographe rencontrée assez fréquemment pour allable.',
    'Graphie alternative de trois, parfois rencontrée jadis.',
    'Autre orthographe parfois utilisée autrefois pour camembert (mais toujours restée minoritaire).',
  ]) {
    assert.equal(variant(gloss), true, gloss);
  }
  assert.equal(variant('Grand ours d’Amérique.', { tags: ['alt-of'] }), true, 'étiquette alt-of');
  // Pas des graphies : plats, jeux, sports, définitions, registres, rectifications de 1990.
  for (const gloss of [
    'Variante de la tartiflette, avec des crozets.',
    'Variante du basket-ball.',
    'Variante des croquettes.',
    'Variante du jeu de dames jouée sur 64 cases.',
    'Variante plaisante de corps d’homme, utilisée dans l’expression jus de cordum.',
    'Variante rwandaise de l’awalé.',
    'Écriture arabe la plus facile à lire.',
    'Variante d’un gène.',
    'Variante expressive du verbe piquer.',
    'Variante familière de scooter (motocycle).',
    'Variante courante de quésaco.',
    'Orthographe recommandée, d’après les rectifications orthographiques de 1990, pour reballotter.',
    'Variante, selon les règles orthographiques de 1990, de info-ballon.',
    'Orthographe moderne de entre-tisser.',
  ]) {
    assert.equal(variant(gloss), false, gloss);
  }
  assert.equal(variant('Variante orthographique de gitologie.', { raw_tags: ['orthographe rectifiée de 1990'] }), false);
});

test('frenchSort : ordre alphabétique français, graphies égales départagées', () => {
  assert.deepEqual(frenchSort(['zèbre', 'été', 'ete', 'abc', 'côte', 'cote', 'coté', 'côté']), [
    'abc', 'cote', 'coté', 'côte', 'côté', 'ete', 'été', 'zèbre',
  ]);
});

test('Grammalecte : étiquettes, notes, formes en « -je » et sous-dictionnaire X', async () => {
  const { forms, veto, capitalised, properNouns, verbVetoNouns, lemmaPos, report } = await filterGrammalecte(
    lines(GRAMMALECTE_TXT),
  );
  assert.deepEqual(sorted(forms), [
    'aimer', 'aimé', 'big', 'courriel', 'maison', 'maisons', 'pst', 'radio', 'sept', 'ud', 'wu', 'œuf',
  ]);
  // Veto : refusé par une étiquette ou une note et gardé par aucune autre ligne.
  assert.deepEqual(sorted(veto), ['anti', 'etc', 'fig', 'km', 'qu']);
  // « Covid » (note sig) est un nom propre au sens de la règle des homographes.
  assert.deepEqual(sorted(properNouns), ['covid', 'google', 'paris', 'paul', 'twitter']);
  // Lieux, marques (npr) et personnes (prn) : les seuls qui écartent aussi un infinitif.
  assert.deepEqual(sorted(verbVetoNouns), ['google', 'paris', 'paul', 'twitter']);
  assert.ok(capitalised.has('bahaméen') && capitalised.has('kwh'));
  assert.ok(lemmaPos.get('aimer').has('v'));
  assert.equal(report.rows, 31);
  assert.deepEqual(Object.fromEntries(report.dropped), {
    majuscule: 7,
    'note symb': 1,
    'note abty': 3,
    'étiquette err': 1,
    'étiquette pfx': 1,
    'forme suivie de « -je » (1isg)': 1,
    'sous-dictionnaire X': 1,
    'étiquette loc.*': 1,
    injouable: 1,
    'sans voyelle': 1,
    'lettre étrangère': 1,
  });
});

test('Grammalecte : un en-tête sans Flexion ni Étiquettes arrête le script', async () => {
  await assert.rejects(filterGrammalecte(['# rien', 'id\tforme\tétiquette', '1\tchat\tnom']), (error) => {
    assert.ok(error instanceof HeaderError);
    assert.deepEqual(error.columns, ['id', 'forme', 'étiquette']);
    assert.match(error.message, /Colonnes trouvées : id, forme, étiquette/);
    return true;
  });
  await assert.rejects(filterGrammalecte(['# que des commentaires', '']), /\(aucune\)/);
});

test('Wiktionnaire : natures, catégories, gloses, variantes et formes des tableaux', async () => {
  const { veto } = await filterGrammalecte(lines(GRAMMALECTE_TXT));
  const result = await filterWiktionnaire(WIKTIONNAIRE_LINES, { veto });
  assert.deepEqual(sorted(result.forms), [
    'bahaméen', 'bahaméenne', 'binge', 'binger', 'bingions', 'bingé', 'charlot', 'coloc', 'covid', 'covids',
    'crick', 'cricks', 'croziflette', 'dacodac', 'désébouriffer', 'désébourifferai', 'ej', 'enby',
    'interpeler', 'interpellent', 'interpeller', 'interpèlent', 'maison', 'maisons', 'mollait', 'moller',
    'néopronom', 'paul', 'pauls', 'picasser', 'redémascler', 'redémasclâmes', 'rerégler', 'riad', 'riads',
    'scoot', 'streetball', 'traduire', 'traduisîmes', 'twittait', 'twitter', 'wikipédia', 'wikipédiait',
    'wikipédier', 'wu', 'yo', 'éditeur', 'éditeurs',
  ]);
  // Logiciels et services en ligne (WIKTIONNAIRE_BRAND_LEMMAS) : googler, picaser et facebooker
  // partent avec leurs formes ; « picasser » (cri du pivert) n'est pas visé.
  for (const lemma of ['googler', 'picaser', 'facebooker']) assert.ok(WIKTIONNAIRE_BRAND_LEMMAS.includes(lemma), lemma);
  for (const form of ['googler', 'googlerai', 'googlé', 'picaser', 'picasait', 'facebooker', 'facebookait']) {
    assert.ok(!result.forms.has(form), form);
  }
  // Préfixe re- répété trois fois : « rererecommencer » part avec ses formes, « rerégler » reste.
  for (const form of ['rererecommencer', 'rererecommençait']) assert.ok(!result.forms.has(form), form);
  // Français inclusif reconnu à la glose : toute l'entrée « éditeurice » (un sens « sans
  // préjuger de son genre » suffit) et le néopronom « elleux », avec les formes de leurs
  // tableaux (« ellui ») ; la forme neutre du tableau d'« éditeur » est ignorée. « enby » et
  // « néopronom » (des noms) restent.
  for (const form of ['éditeurice', 'éditeurices', 'elleux', 'ellui']) assert.ok(!result.forms.has(form), form);
  // Refus de Grammalecte : « fig » (abréviation typographique) part, et son pluriel avec lui.
  for (const form of ['fig', 'figs']) assert.ok(!result.forms.has(form), form);
  // Nadsat : glose « (nadsat) » (moloko), ou néologisme d'une entrée dont l'étymologie cite
  // L'Orange mécanique (bratchni), avec leurs formes. « charlot » garde son sens courant ;
  // « dacodac », familier et non marqué néologisme, reste.
  for (const form of ['moloko', 'molokos', 'bratchni', 'bratchnis']) assert.ok(!result.forms.has(form), form);
  // Variantes : « Variante de grizzly » (alt-of), « Variante orthographique du nom autochtone »,
  // « Variante du verbe assujettir », avec leurs formes. Restent : une variante de plat ou de
  // sport (croziflette, streetball), de registre (scoot) et la graphie de 1990 « interpeler »,
  // que le tableau d'« interpeller » marque « orthographe rectifiée de 1990 ».
  assert.deepEqual(sorted(result.variants), ['assujétir', 'assujétit', 'autocthone', 'autocthones', 'grizzli']);
  assert.equal(result.report.reformVariants, 1);
  // Fautes : rattrapper, dimention, pestacle, kirielle (et leurs formes), merçi, mourirai.
  for (const form of ['rattrapper', 'rattrappait', 'dimention', 'pestacle', 'pestacles', 'kirielle']) {
    assert.ok(!result.forms.has(form), form);
  }
  // Les gentilés à majuscule ne sont pas des noms propres au sens de la règle des homographes.
  assert.deepEqual(sorted(result.properNouns), ['crick', 'möller', 'paris', 'paul', 'riad', 'wikipédia']);
  // Natures des lectures, pour la règle des homographes.
  assert.ok(result.ownVerbs.has('moller') && result.verbForms.has('mollait') && !result.lemmasOf.has('mollait'));
  assert.ok(result.ownOthers.has('paul') && result.lemmasOf.get('pauls') === 'paul');
  assert.ok(result.capitalised.has('bahaméen'));
  const dropped = Object.fromEntries(result.report.dropped);
  assert.equal(result.report.rows, WIKTIONNAIRE_ENTRIES.length + 1);
  for (const [reason, count] of Object.entries({
    'JSON illisible': 1,
    'autre langue': 1,
    majuscule: 7,
    'nature prefix': 1,
    'entrée formée sur une marque': 3,
    'entrée au préfixe re- répété': 1,
    'entrée forme du français inclusif': 2,
    'sens nadsat (L’Orange mécanique)': 2,
    injouable: 1,
    'lettre étrangère': 1,
    'entrée « Fautes volontaires en français »': 1,
    'entrée « Double-flexion figée en français inclusif »': 1,
    'entrée « Abréviations en français »': 1,
    'sens « Langage SMS en français »': 1,
    'sens faute d’orthographe': 6,
    'sens forme suivie de « -je »': 1,
    'sens « Français moderne d’avant 1835 »': 1,
    'sens nom de lettre': 1,
    'sens gentilé de localité': 2,
    'graphies : refusées par Grammalecte': 2,
    'graphies : flexions d’un mot refusé par Grammalecte': 1,
    'graphies : variantes seulement': 5,
  })) {
    assert.equal(dropped[reason], count, reason);
  }
  // Avec keepVariants, les variantes sont gardées.
  const withVariants = await filterWiktionnaire(WIKTIONNAIRE_LINES, { veto, keepVariants: true });
  assert.ok(withVariants.forms.has('grizzli'));
});

test('Morphalou : bloc lemme reporté, origines, sous-catégories et contrôle par Grammalecte', async () => {
  const { morphalou } = await filterAll();
  assert.deepEqual(sorted(morphalou.forms), [
    'aca', 'aimer', 'aimé', 'désâmer', 'désâmez', 'maison', 'maisons', 'ud', 'wu', 'yo',
  ]);
  assert.equal(morphalou.report.rows, 18);
  assert.deepEqual(Object.fromEntries(morphalou.report.dropped), {
    'flexion absente de Grammalecte': 1,
    'origine Lefff seule ou absente': 1,
    'sous-catégorie abréviation': 1,
    'locution (catégorie vide)': 1,
    'connu seulement en capitales': 1,
    'lemme symbole ou sigle': 1,
    majuscule: 1,
    incomplète: 1,
  });
  await assert.rejects(filterMorphalou(['texte', 'GRAPHIE;ID'], { grammalecte: {}, wiktionnaire: {} }), HeaderError);
  await assert.rejects(filterMorphalou(['sans en-tête;du tout'], { grammalecte: {}, wiktionnaire: {} }), /sans en-tête/);
});

test('règles entre sources : homographes de noms propres, puis mots courts', async () => {
  const results = await filterAll();
  const homographs = dropProperNounHomographs(results, BASE);
  // « paul » (monnaie, prénom Paul) et son pluriel, « crick » (village de Crick) et son pluriel,
  // la conjugaison « wikipédia » (WIKIPEDIA, nom propre du Wiktionnaire) et l'infinitif
  // « twitter » (Twitter, npr de Grammalecte).
  assert.deepEqual(sorted(homographs), ['crick', 'cricks', 'paul', 'pauls', 'twitter', 'wikipédia']);
  assert.equal(results.wiktionnaire.report.properNounInflections, 2);
  // Restent : l'infinitif « wikipédier », ses autres conjugaisons et « bahaméen » ; les
  // conjugaisons d'un infinitif écarté (« twittait ») ; un infinitif homographe d'un simple nom
  // de famille du Wiktionnaire (« moller », Möller) et ses conjugaisons ; un mot de
  // PROPER_NOUN_HOMOGRAPH_ALLOWED (« riad », prénom Riad) et son pluriel.
  // « covid » (Covid, sigle de Grammalecte) et son pluriel restent aussi.
  for (const form of [
    'wikipédier', 'wikipédiait', 'bahaméen', 'twittait', 'moller', 'mollait', 'riad', 'riads', 'covid', 'covids',
  ]) {
    assert.ok(results.wiktionnaire.forms.has(form), form);
  }
  for (const word of ['riad', 'covid', 'zad']) assert.ok(PROPER_NOUN_HOMOGRAPH_ALLOWED.includes(word), word);

  requireSecondSourceForShortWords(results, BASE);
  assert.deepEqual(results.grammalecte.report.shortDropped, ['big']);
  assert.deepEqual(results.morphalou.report.shortDropped, ['aca']);
  assert.deepEqual(results.wiktionnaire.report.shortDropped, ['ej']);
  // Deux sources au moins, ou la liste de base : gardés.
  for (const name of ['grammalecte', 'morphalou', 'wiktionnaire']) assert.ok(results[name].forms.has('wu'), name);
  assert.ok(results.morphalou.forms.has('yo') && results.wiktionnaire.forms.has('yo'));
  assert.ok(results.grammalecte.forms.has('ud') && results.grammalecte.forms.has('pst'));
});

test('fileHeader et gzipLexicon : en-tête complet, fichier reproductible', () => {
  const header = fileHeader(SOURCES.wiktionnaire, 'abc123', '2026-12-01');
  assert.ok(header.every((line) => line.startsWith('# ')));
  const text = header.join('\n');
  for (const expected of [
    'Wiktionnaire',
    'URL : https://kaikki.org/frwiktionary/',
    "SHA-256 de l'entrée (kaikki.org-dictionary-Francais.jsonl.gz) : abc123",
    'Licence : CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/legalcode.fr)',
    'data/licences/CC-BY-SA-4.0.md',
    'Modifications : extraction des formes simples, filtrage (',
    '), 2026-12-01',
  ]) {
    assert.ok(text.includes(expected), expected);
  }
  const gz = gzipLexicon(['# en-tête'], ['abc', 'été']);
  assert.deepEqual(gz, gzipLexicon(['# en-tête'], ['abc', 'été']));
  assert.equal(gz.readUInt32LE(4), 0, 'date gzip nulle');
  assert.equal(gz[9], 3, 'système « Unix »');
  assert.equal(gunzipSync(gz).toString('utf8'), '# en-tête\nabc\nété\n');
});

test('main : usage, fichier introuvable, date invalide (code 1)', async () => {
  const warn = sink();
  assert.equal(await main([], { warn }), 1);
  assert.equal(await main(['--grammalecte', GRAMMALECTE_TXT], { warn }), 1);
  assert.equal(await main(['--inconnu', 'x'], { warn }), 1);
  assert.match(warn.lines.join('\n'), /Usage/);
  const args = ['--grammalecte', GRAMMALECTE_TXT, '--morphalou', MORPHALOU_TXT, '--wiktionnaire'];
  assert.equal(await main([...args, path.join(tmpdir(), 'absent', 'kaikki.jsonl.gz')], { warn }), 1);
  assert.match(warn.lines.at(-1), /Fichier introuvable \(wiktionnaire\)/);
  assert.equal(await main([...args, MORPHALOU_TXT, '--date', '1er décembre'], { warn }), 1);
});

/** Entrées de test sur disque et SOURCES épinglées sur leurs empreintes. */
function fixtureInputs() {
  const dir = tempDir();
  const wiktionnaire = path.join(dir, 'kaikki.jsonl.gz');
  writeFileSync(wiktionnaire, gzipSync(WIKTIONNAIRE_LINES.join('\n')));
  const inputs = { grammalecte: GRAMMALECTE_TXT, morphalou: MORPHALOU_TXT, wiktionnaire };
  const sources = Object.fromEntries(
    Object.entries(SOURCES).map(([name, source]) => [name, { ...source, sha256: sha256(inputs[name]) }]),
  );
  const argv = (out) => [
    '--grammalecte', inputs.grammalecte,
    '--morphalou', inputs.morphalou,
    '--wiktionnaire', inputs.wiktionnaire,
    '--sortie', out,
    '--date', '2026-12-01',
  ];
  return { inputs, sources, argv };
}

test('main : une empreinte SHA-256 différente arrête tout avant d’écrire (code 2)', async () => {
  const { sources, argv } = fixtureInputs();
  const out = tempDir();
  const warn = sink();
  const pinned = { ...sources, morphalou: { ...sources.morphalou, sha256: '0'.repeat(64) } };
  assert.equal(await main(argv(out), { sources: pinned, baseWords: BASE, warn, log: sink() }), 2);
  assert.deepEqual(readdirSync(out), []);
  assert.match(warn.lines.join('\n'), new RegExp(sources.morphalou.sha256));
  assert.match(warn.lines.join('\n'), /Empreinte attendue \(SOURCES\.morphalou\.sha256\) : 0{64}/);
});

test('main : un en-tête Grammalecte illisible donne le code 1 et nomme les colonnes', async () => {
  const { sources, argv } = fixtureInputs();
  const broken = path.join(tempDir(), 'casse.txt');
  writeFileSync(broken, 'id\tforme\ttags\n1\tchat\tnom\n');
  const args = argv(tempDir());
  args[1] = broken;
  const warn = sink();
  const pinned = { ...sources, grammalecte: { ...sources.grammalecte, sha256: sha256(broken) } };
  assert.equal(await main(args, { sources: pinned, baseWords: BASE, warn, log: sink() }), 1);
  assert.match(warn.lines.at(-1), /Colonnes trouvées : id, forme, tags/);
});

test('main : trois fichiers triés, dédoublonnés, avec en-tête, identiques d’une fois sur l’autre', async () => {
  const { sources, argv } = fixtureInputs();
  const out = tempDir();
  const log = sink();
  assert.equal(await main(argv(out), { sources, baseWords: BASE, log, warn: sink() }), 0);
  assert.deepEqual(readdirSync(out).sort(), [GRAMMALECTE_FILE, MORPHALOU_FILE, WIKTIONNAIRE_FILE].sort());

  const expected = {
    [GRAMMALECTE_FILE]: ['aimé', 'aimer', 'courriel', 'maison', 'maisons', 'œuf', 'pst', 'radio', 'sept', 'ud', 'wu'],
    [MORPHALOU_FILE]: ['aimé', 'aimer', 'désâmer', 'désâmez', 'maison', 'maisons', 'ud', 'wu', 'yo'],
    [WIKTIONNAIRE_FILE]: [
      'bahaméen', 'bahaméenne', 'binge', 'bingé', 'binger', 'bingions', 'charlot', 'coloc', 'covid', 'covids',
      'croziflette', 'dacodac', 'désébouriffer', 'désébourifferai', 'éditeur', 'éditeurs', 'enby',
      'interpèlent', 'interpeler', 'interpellent', 'interpeller', 'maison', 'maisons', 'mollait', 'moller',
      'néopronom', 'picasser', 'redémasclâmes', 'redémascler', 'rerégler', 'riad', 'riads', 'scoot',
      'streetball', 'traduire', 'traduisîmes', 'twittait', 'wikipédiait', 'wikipédier', 'wu', 'yo',
    ],
  };
  for (const [file, words] of Object.entries(expected)) {
    assert.deepEqual(readGzWordFile(path.join(out, file)), words, file);
    const header = gunzipSync(readFileSync(path.join(out, file)))
      .toString('utf8')
      .split('\n')
      .filter((line) => line.startsWith('#'))
      .join('\n');
    const name = Object.keys(SOURCES).find((key) => SOURCES[key].file === file);
    assert.ok(header.includes(sources[name].sha256), `${file} : empreinte`);
    assert.ok(header.includes(`Licence : ${SOURCES[name].licence}`), `${file} : licence`);
    assert.match(header, /# Modifications : extraction des formes simples, filtrage \(.+\), 2026-12-01/);
  }

  const report = log.lines.join('\n');
  assert.match(report, /Lignes lues : 31\. Formes gardées : 11/);
  assert.match(report, /forme suivie de « -je » \(1isg\) : 1/);
  assert.match(report, /Homographes de noms propres écartés \(6\), par exemple : crick cricks paul pauls twitter wikipédia/);
  assert.match(report, /entrée formée sur une marque : 3/);
  assert.match(report, /entrée au préfixe re- répété : 1/);
  assert.match(report, /entrée forme du français inclusif : 2/);
  assert.match(report, /graphies : flexions d’un mot refusé par Grammalecte : 1/);
  assert.match(report, /sens nadsat \(L’Orange mécanique\) : 2/);
  assert.match(report, /Dont flexions d'un nom ou d'un adjectif écarté : 2\./);
  assert.match(report, /Variantes gardées comme graphies rectifiées de 1990 : 1\./);
  assert.match(report, /Mots courts écartés faute d'une deuxième source \(1\) : big/);
  assert.match(report, /Nouveaux mots de 2 lettres \(3\) : UD WU YO/);
  assert.match(report, /Mots ajoutés au dictionnaire par ce lexique \(après les précédents\) : 7 ; total : 12\./);
  // Morphalou ajoute DESAMER, DESAMEZ et YO ; le Wiktionnaire 36 mots (BINGE pour binge et bingé).
  assert.match(report, /: 3 ; total : 15\./);
  assert.match(report, /: 36 ; total : 51\./);

  // Mêmes entrées, même date : mêmes octets.
  const again = tempDir();
  assert.equal(await main(argv(again), { sources, baseWords: BASE, log: sink(), warn: sink() }), 0);
  for (const file of Object.keys(expected)) {
    assert.deepEqual(readFileSync(path.join(again, file)), readFileSync(path.join(out, file)), file);
  }
});

test('le script lancé sans argument affiche l’usage et sort avec le code 1', () => {
  const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Usage : node scripts\/build-lexiques\.mjs/);
});
