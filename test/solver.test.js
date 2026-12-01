import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD_SIZE, CENTER, RACK_SIZE } from '../src/game/constants.js';
import { loadDictionary } from '../src/dictionary.js';
import { Game } from '../src/game/game.js';
import { analyzeMove, createBoard, isBoardEmpty } from '../src/game/move.js';
import { seededRandom } from '../src/game/random.js';
import { createSolver } from '../src/game/solver.js';
import { chooseMove } from '../src/game/bot.js';
import { createBot } from '../src/app.js';

// Liste de base seule : les scores attendus ci-dessous ne doivent pas bouger quand les
// lexiques de data/ sont reconstruits (le vocabulaire de l'ordinateur est testé dans bot.test.js ;
// la vitesse de son arbre, à la fin de ce fichier).
const dictionary = loadDictionary({ lexicons: [], logger: { warn() {} } });
const solver = createSolver(dictionary.words());

const keyOf = (placements) =>
  placements
    .map((p) => `${p.row},${p.col},${p.letter},${p.blank ? 1 : 0}`)
    .sort()
    .join(' ');

/** Rejoue un coup du générateur avec les jetons du chevalet, comme le fera l'ordinateur. */
function toTiles(rack, placements) {
  const used = new Set();
  return placements.map((p) => {
    const tile = rack.find((t) => !used.has(t.id) && (p.blank ? t.letter === '?' : t.letter === p.letter));
    used.add(tile.id);
    return { tileId: tile.id, row: p.row, col: p.col, letter: p.letter };
  });
}

const best = (moves) => moves.reduce((a, b) => (b.score > a.score ? b : a));

/** Vérifie chaque coup proposé avec le moteur officiel ; renvoie le nombre de coups vérifiés. */
function assertAllLegal(board, moves, isWord) {
  const seen = new Set();
  for (const move of moves) {
    const key = keyOf(move.placements);
    assert.ok(!seen.has(key), `coup en double : ${key}`);
    seen.add(key);
    const result = analyzeMove(board, move.placements, { isWord });
    assert.equal(result.ok, true, `${key} : ${result.error}`);
    assert.equal(move.score, result.score, key);
    assert.equal(move.bingo, result.bingo, key);
    assert.deepEqual(
      move.words,
      result.words.map(({ word, score }) => ({ word, score })),
      key,
    );
  }
  return moves.length;
}

/** Partie de l'ordinateur contre lui-même avec le vrai moteur, toujours le meilleur coup. */
function selfPlay(seed, onPosition) {
  const game = new Game({
    players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    isWord: dictionary.has,
    random: seededRandom(seed),
  });
  for (let turn = 0; game.status === 'playing' && turn < 200; turn++) {
    const player = game.currentPlayer;
    const moves = solver.generate(game.board, player.rack.map((t) => t.letter));
    onPosition?.(game, player, moves);
    if (moves.length === 0) game.pass(player.id);
    else game.play(player.id, toTiles(player.rack, best(moves).placements));
  }
  return game;
}

test('le dictionnaire tient dans un arbre compact', () => {
  assert.ok(solver.nodeCount > 100000, `${solver.nodeCount} nœuds`);
  // 14 octets par nœud (deux Int32Array, deux Uint8Array et un masque des enfants).
  assert.ok(solver.nodeCount * 14 < 10e6, `${((solver.nodeCount * 14) / 1e6).toFixed(1)} Mo`);
  const tiny = createSolver(['CHAT', 'CHATS', 'chat', 'É', 'A', 'CHAT-HUANT', 42]);
  assert.equal(tiny.nodeCount, 1 + 5);
  // wordCount : mots distincts rangés dans l'arbre, sans les doublons ni les mots injouables.
  assert.equal(tiny.wordCount, 2);
  assert.equal(createSolver(['CHAT', 'CHAT', 'CHATS', 'CHAT']).wordCount, 2);
  assert.equal(solver.wordCount, dictionary.size);
});

test('auto-parties : chaque coup proposé est légal et compté comme par analyzeMove', () => {
  let checked = 0;
  let firstMoves = 0;
  let blankRacks = 0;
  let blankMoves = 0;
  let bingos = 0;
  for (const seed of [1, 2, 3]) {
    const game = selfPlay(seed, (g, player, moves) => {
      const letters = player.rack.map((t) => t.letter);
      if (letters.includes('?')) {
        blankRacks++;
        assert.ok(moves.length > 0, `aucun coup avec ${letters.join('')}`);
      }
      if (isBoardEmpty(g.board)) {
        firstMoves++;
        assert.ok(moves.length > 0);
        for (const move of moves) {
          assert.ok(move.placements.some((p) => p.row === CENTER && p.col === CENTER), keyOf(move.placements));
          assert.ok(move.placements.length >= 2);
        }
      }
      blankMoves += moves.filter((m) => m.placements.some((p) => p.blank)).length;
      bingos += moves.filter((m) => m.bingo).length;
      checked += assertAllLegal(g.board, moves, dictionary.has);
    });
    assert.equal(game.status, 'ended', `partie ${seed}`);
  }
  assert.equal(firstMoves, 3);
  assert.ok(blankRacks >= 2, `${blankRacks} chevalets avec joker`);
  assert.ok(blankMoves > 100, `${blankMoves} coups avec joker`);
  assert.ok(bingos > 0, 'aucun coup de 7 lettres');
  assert.ok(checked > 10000, `${checked} coups vérifiés`);
});

test('premier coup : uniquement des mots d’au moins deux lettres sur la case centrale', () => {
  const moves = solver.generate(createBoard(), [...'ESRATIN']);
  assert.ok(moves.length > 100);
  const horizontal = moves.filter((m) => m.placements.every((p) => p.row === CENTER));
  const vertical = moves.filter((m) => m.placements.every((p) => p.col === CENTER));
  assert.ok(horizontal.length > 0 && vertical.length > 0);
  // Un mot de deux lettres ou plus est horizontal ou vertical, jamais les deux.
  assert.equal(horizontal.length + vertical.length, moves.length);
  assert.ok(moves.some((m) => m.bingo && m.score >= 50));
  assertAllLegal(createBoard(), moves, dictionary.has);
});

test('jokers : la lettre choisie est posée et ne rapporte rien', () => {
  const moves = solver.generate(createBoard(), ['?', '?']);
  assert.ok(moves.length > 50);
  for (const move of moves) {
    assert.equal(move.placements.length, 2);
    assert.ok(move.placements.every((p) => p.blank && /^[A-Z]$/.test(p.letter)));
    assert.equal(move.score, 0);
  }
  assertAllLegal(createBoard(), moves, dictionary.has);
  assert.deepEqual(solver.generate(createBoard(), []), []);
  assert.deepEqual(solver.generate(createBoard(), ['E']), []);
});

test('un coup d’une lettre trouvé dans les deux sens n’est proposé qu’une fois', () => {
  const words = ['LA', 'LAS', 'SA'];
  const small = createSolver(words);
  const board = createBoard();
  board[7][7] = { letter: 'L', blank: false };
  board[7][8] = { letter: 'A', blank: false };
  board[8][9] = { letter: 'A', blank: false };
  const moves = small.generate(board, ['S']);
  const isWord = (w) => words.includes(w);
  assertAllLegal(board, moves, isWord);
  const single = moves.filter((m) => keyOf(m.placements) === '7,9,S,0');
  assert.equal(single.length, 1);
  assert.deepEqual(single[0].words.map((w) => w.word), ['LAS', 'SA']);
});

/** Énumère tous les coups possibles en essayant chaque segment de ligne et de colonne. */
function bruteForce(board, rack, words) {
  const isWord = (w) => words.has(w);
  const alphabet = [...new Set([...words].join(''))];
  const found = new Map();
  const tryCells = (cells, used, placements) => {
    if (placements.length === cells.length) {
      const result = analyzeMove(board, placements, { isWord });
      if (result.ok) found.set(keyOf(placements), result.score);
      return;
    }
    const { row, col } = cells[placements.length];
    const tried = new Set();
    rack.forEach((letter, i) => {
      if (used.has(i) || tried.has(letter)) return;
      tried.add(letter);
      used.add(i);
      for (const l of letter === '?' ? alphabet : [letter]) {
        placements.push({ row, col, letter: l, blank: letter === '?' });
        tryCells(cells, used, placements);
        placements.pop();
      }
      used.delete(i);
    });
  };
  for (const horizontal of [true, false]) {
    for (let line = 0; line < BOARD_SIZE; line++) {
      for (let start = 0; start < BOARD_SIZE; start++) {
        for (let end = start; end < BOARD_SIZE; end++) {
          const cells = [];
          for (let k = start; k <= end; k++) {
            const [row, col] = horizontal ? [line, k] : [k, line];
            if (!board[row][col]) cells.push({ row, col });
          }
          if (cells.length > rack.length) break;
          const [r0, c0] = horizontal ? [line, start] : [start, line];
          const [r1, c1] = horizontal ? [line, end] : [end, line];
          // Les extrémités du segment sont les premières et dernières lettres posées.
          if (cells.length === 0 || board[r0][c0] || board[r1][c1]) continue;
          tryCells(cells, new Set(), []);
        }
      }
    }
  }
  return found;
}

test('sur un petit lexique, le générateur trouve exactement tous les coups légaux', () => {
  const words = new Set([
    'LA', 'LAS', 'AS', 'SA', 'SAL', 'ALE', 'ALES', 'LE', 'LES', 'ES', 'SEL', 'TES', 'TE', 'ET',
    'ETE', 'ETES', 'TA', 'TAS', 'AT', 'SET', 'SETS', 'TALE', 'TALES', 'SALE', 'SALES', 'LATTE',
    'TESTA', 'STELE', 'ETAL', 'ETALE', 'TEL', 'TELS', 'ELLE', 'ELLES',
  ]);
  const small = createSolver(words);
  const board = createBoard();
  for (const [i, letter] of [...'TALE'].entries()) board[7][5 + i] = { letter, blank: false };
  board[8][8] = { letter: 'S', blank: true };
  board[6][6] = { letter: 'E', blank: false };
  for (const rack of [['S', 'A', 'E', 'T'], ['E', '?', 'L'], ['T', 'E', 'E', 'S']]) {
    const moves = small.generate(board, rack);
    assertAllLegal(board, moves, (w) => words.has(w));
    const expected = bruteForce(board, rack, words);
    const generated = new Map(moves.map((m) => [keyOf(m.placements), m.score]));
    const missing = [...expected.keys()].filter((k) => !generated.has(k));
    assert.deepEqual(missing, [], `coups manquants avec ${rack.join('')}`);
    assert.equal(generated.size, expected.size, rack.join(''));
  }
  // Plateau vide : même vérification, avec le centre obligatoire.
  const rack = ['S', 'E', 'L', '?'];
  const moves = small.generate(createBoard(), rack);
  const expected = bruteForce(createBoard(), rack, words);
  assert.equal(moves.length, expected.size);
  assert.ok(moves.every((m) => expected.get(keyOf(m.placements)) === m.score));
});

const usesBlank = (move) => move.placements.some((p) => p.blank);

/**
 * Ce que doit renvoyer generate() avec un plafond de k coups, d'après la liste complète :
 * les k meilleurs scores (à score égal, les premiers trouvés), le meilleur coup sans joker
 * à la place du dernier s'il n'y figure pas, le tout dans l'ordre de découverte.
 */
function expectedCap(all, k) {
  const kept = all.map((_, i) => i).sort((a, b) => all[b].score - all[a].score || a - b).slice(0, k);
  let plain = -1;
  all.forEach((move, i) => {
    if (!usesBlank(move) && (plain < 0 || move.score > all[plain].score)) plain = i;
  });
  if (k > 1 && plain >= 0 && !kept.includes(plain)) kept[kept.length - 1] = plain;
  return kept.sort((a, b) => a - b).map((i) => all[i]);
}

/** Mêmes coups dans le même ordre ; en cas d'écart, signale le premier (lisible même sur 20 000 coups). */
function assertSameMoves(actual, expected, label) {
  assert.equal(actual.length, expected.length, label);
  const index = actual.findIndex((move, i) => keyOf(move.placements) !== keyOf(expected[i].placements));
  if (index >= 0) {
    assert.fail(
      `${label} : coup n° ${index} ${keyOf(actual[index].placements)} (${actual[index].score} points), ` +
        `attendu ${keyOf(expected[index].placements)} (${expected[index].score} points)`,
    );
  }
}

test('le nombre de coups proposés est plafonné aux meilleurs scores', () => {
  const capped = createSolver(dictionary.words(), { maxCandidates: 25 });
  const all = solver.generate(createBoard(), [...'ESRATIN']);
  assert.ok(all.length > 25);
  const some = capped.generate(createBoard(), [...'ESRATIN']);
  assert.equal(some.length, 25);
  assertAllLegal(createBoard(), some, dictionary.has);
  assertSameMoves(some, expectedCap(all, 25), 'ESRATIN');
  assert.equal(best(some).score, best(all).score);
  // Avec un seul coup permis, c'est le meilleur.
  const one = createSolver(dictionary.words(), { maxCandidates: 1 }).generate(createBoard(), [...'ESRATIN']);
  assert.deepEqual(one, [best(all)]);
  // Valeur par défaut : 20 000 coups au plus, même avec deux jokers.
  const board = midGameBoard();
  assert.ok(solver.generate(board, [...'??EAIRN']).length <= 20000);
});

test('avec deux jokers, le plafond garde les meilleurs coups de tout le plateau', () => {
  const uncapped = createSolver(dictionary.words(), { maxCandidates: Infinity });
  // Position où l'ancien plafond s'arrêtait en cours de route : plus aucun coup vertical,
  // ni rien après la ligne 13, et le niveau « fort » jouait 73 points au lieu de 92.
  const board = midGameBoard(11);
  for (const rack of ['??EAIRN', '??ESRTA']) {
    const all = uncapped.generate(board, [...rack]);
    assert.ok(all.length > 20000, `${all.length} coups avec ${rack}`);
    const some = solver.generate(board, [...rack]);
    assert.equal(best(some).score, best(all).score, rack);
    assertSameMoves(some, expectedCap(all, 20000), rack);
    assert.deepEqual(chooseMove(some, 'fort'), chooseMove(all, 'fort'), rack);
    const vertical = (m) => m.placements.length > 1 && m.placements.every((p) => p.col === m.placements[0].col);
    assert.ok(some.some(vertical), `aucun coup vertical gardé avec ${rack}`);
    assert.ok(some.some((m) => m.placements.some((p) => p.row === BOARD_SIZE - 1)), rack);
  }
  assert.equal(best(solver.generate(board, [...'??EAIRN'])).score, 92);
  assert.equal(best(solver.generate(board, [...'??ESRTA'])).score, 95);
});

test('le plafond garde le meilleur coup sans joker dont le niveau fort a besoin', () => {
  // AB vaut 8 points sans joker ; les mots de quatre lettres posés avec les deux jokers
  // en valent 20 (B sur la lettre compte triple), soit moins de 15 points d'écart.
  const words = ['AB', 'CDAB', 'EFAB', 'GHAB'];
  const rack = ['A', 'B', '?', '?'];
  const all = createSolver(words, { maxCandidates: Infinity }).generate(createBoard(), rack);
  const plainBest = best(all.filter((m) => !usesBlank(m)));
  assert.equal(plainBest.score, 8);
  assert.ok(all.filter((m) => m.score > plainBest.score).length > 2);
  const some = createSolver(words, { maxCandidates: 2 }).generate(createBoard(), rack);
  assertAllLegal(createBoard(), some, (w) => words.includes(w));
  assertSameMoves(some, expectedCap(all, 2), 'AB??');
  assert.equal(best(some).score, 20);
  const choice = chooseMove(some, 'fort');
  assert.deepEqual(choice, chooseMove(all, 'fort'));
  assert.equal(usesBlank(choice), false);
  assert.equal(choice.words[0].word, 'AB');
});

/** Plateau de milieu de partie : dix coups joués par le meilleur choix. */
function midGameBoard(seed = 5) {
  let board = null;
  let turns = 0;
  selfPlay(seed, (game) => {
    turns++;
    if (turns === 11) board = game.board.map((row) => row.map((cell) => (cell ? { ...cell } : null)));
  });
  assert.ok(board, 'la partie a duré moins de dix coups');
  return board;
}

// Sous `npm run coverage`, l'instrumentation de V8 ralentit le générateur de 3 à 4 fois :
// le seuil mesure alors l'instrumentation, pas le solveur. On garde un filet large.
const BUDGET_MS = process.env.NODE_V8_COVERAGE ? 1000 : 250;

/** Médiane de cinq générations avec deux jokers sur le plateau de milieu de partie. */
function assertFastWithTwoBlanks(t, generator) {
  const board = midGameBoard();
  assert.ok(board.flat().filter(Boolean).length >= 25);
  const rack = [...'??EAIRN'];
  generator.generate(board, rack); // échauffement du compilateur
  const timings = [];
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    const moves = generator.generate(board, rack);
    timings.push(performance.now() - started);
    assert.ok(moves.length > 1000);
  }
  timings.sort((a, b) => a - b);
  const median = timings[2];
  const summary = `médiane ${median.toFixed(0)} ms (${timings.map((ms) => ms.toFixed(0)).join(', ')})`;
  t.diagnostic(summary);
  assert.ok(median < BUDGET_MS, summary);
}

test(`générer les coups avec deux jokers en milieu de partie prend moins de ${BUDGET_MS} ms`, (t) => {
  assertFastWithTwoBlanks(t, solver);
});

test(`avec l’arbre du serveur (vocabulaire courant), deux jokers prennent aussi moins de ${BUDGET_MS} ms`, (t) => {
  // Même plateau et même chevalet, avec le générateur que le serveur construit (createBot de
  // src/app.js) : son arbre, plus grand que celui de la liste de base, est un peu plus lent.
  const bot = createBot(loadDictionary({ logger: { warn() {} } }));
  assert.ok(bot.solver.nodeCount > solver.nodeCount, `${bot.solver.nodeCount} nœuds`);
  assertFastWithTwoBlanks(t, bot.solver);
});

test('le chevalet ne pose jamais plus de sept lettres', () => {
  const moves = solver.generate(createBoard(), [...'EEEEEEEEE']);
  assert.ok(moves.every((m) => m.placements.length <= RACK_SIZE));
});
