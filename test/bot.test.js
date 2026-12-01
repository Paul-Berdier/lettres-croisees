import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDictionary } from '../src/dictionary.js';
import { BOT_LEVELS, assignTiles, chooseMove, planBotTurn } from '../src/game/bot.js';
import { RACK_SIZE } from '../src/game/constants.js';
import { Game } from '../src/game/game.js';
import { createBoard } from '../src/game/move.js';
import { seededRandom } from '../src/game/random.js';
import { createBot } from '../src/app.js';

/** Coup factice : un mot principal de `length` lettres, avec ou sans joker. */
let nextCol = 0;
function move(score, { blank = false, length = 3 } = {}) {
  const col = nextCol++ % 15;
  return {
    placements: [{ row: 7, col, letter: 'A', blank }],
    score,
    words: [{ word: 'A'.repeat(length), score }],
    bingo: false,
  };
}
const fixed = (values) => () => values;
const scores = (moves) => moves.map((m) => m.score);

test('les trois niveaux existent et un niveau inconnu est refusé', () => {
  assert.deepEqual(BOT_LEVELS, ['facile', 'moyen', 'fort']);
  assert.throws(() => chooseMove([move(1)], 'expert'), /Niveau inconnu/);
  assert.equal(chooseMove([], 'fort'), null);
});

test('fort : le meilleur score', () => {
  const moves = [move(12), move(40), move(33), move(40)];
  assert.equal(chooseMove(moves, 'fort'), moves[1]);
});

test('fort : un joker n’est dépensé que pour au moins 15 points de plus', () => {
  const plain = move(30);
  const blank14 = move(44, { blank: true });
  assert.equal(chooseMove([blank14, plain, move(10)], 'fort'), plain);
  const blank15 = move(45, { blank: true });
  assert.equal(chooseMove([plain, blank15], 'fort'), blank15);
  // À score égal, le coup sans joker l'emporte.
  const sameScore = move(30, { blank: true });
  assert.equal(chooseMove([sameScore, plain], 'fort'), plain);
  // Sans coup sans joker, le joker est joué.
  const only = move(8, { blank: true });
  assert.equal(chooseMove([only, move(3, { blank: true })], 'fort'), only);
});

test('moyen : au hasard entre 55 % et 85 % du meilleur score', () => {
  const moves = [move(100), move(85), move(70), move(55), move(54), move(86), move(20)];
  const picked = new Set();
  const random = seededRandom(1);
  for (let i = 0; i < 200; i++) picked.add(chooseMove(moves, 'moyen', random).score);
  assert.deepEqual([...picked].sort((a, b) => a - b), [55, 70, 85]);
  assert.equal(chooseMove(moves, 'moyen', () => 0).score, 85);
  assert.equal(chooseMove(moves, 'moyen', () => 0.9999).score, 55);
});

test('moyen : sans coup dans la fourchette, le plus proche de 70 % du meilleur', () => {
  assert.equal(chooseMove([move(100), move(50)], 'moyen').score, 50);
  assert.equal(chooseMove([move(100), move(90), move(10)], 'moyen').score, 90);
  assert.equal(chooseMove([move(12)], 'moyen').score, 12);
});

test('facile : mots courts, entre le 25e et le 60e percentile des scores', () => {
  const short = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((s) => move(s, { length: 5 }));
  const long = [move(45, { length: 6 }), move(200, { length: 8 })];
  const moves = [...long, ...short];
  // Percentiles sur les seuls mots courts : 32,5 et 64.
  const picked = new Set();
  const random = seededRandom(2);
  for (let i = 0; i < 300; i++) picked.add(chooseMove(moves, 'facile', random).score);
  assert.deepEqual([...picked].sort((a, b) => a - b), [40, 50, 60]);
});

test('facile : tous les coups si aucun mot court, et repli au milieu de la fourchette', () => {
  const longOnly = [8, 16, 24, 32, 40].map((s) => move(s, { length: 7 }));
  const picked = new Set();
  const random = seededRandom(3);
  for (let i = 0; i < 100; i++) picked.add(chooseMove(longOnly, 'facile', random).score);
  // Percentiles 16 et 27,2.
  assert.deepEqual([...picked].sort((a, b) => a - b), [16, 24]);
  // Deux coups : fourchette 32,5–64 vide, milieu 48,25 plus proche de 10 que de 100.
  assert.equal(chooseMove([move(100), move(10)], 'facile').score, 10);
});

test('les lettres sont associées aux jetons du chevalet, jokers compris', () => {
  const rack = [
    { id: 't1', letter: 'E' },
    { id: 't2', letter: '?' },
    { id: 't3', letter: 'E' },
    { id: 't4', letter: 'S' },
    { id: 't5', letter: '?' },
  ];
  const chosen = {
    placements: [
      { row: 7, col: 6, letter: 'E', blank: false },
      { row: 7, col: 7, letter: 'S', blank: true },
      { row: 7, col: 8, letter: 'E', blank: false },
      { row: 7, col: 9, letter: 'E', blank: true },
      { row: 7, col: 10, letter: 'S', blank: false },
    ],
    score: 0,
    words: [{ word: 'ESEES', score: 0 }],
    bingo: false,
  };
  assert.deepEqual(assignTiles(chosen, rack), [
    { tileId: 't1', row: 7, col: 6, letter: 'E' },
    { tileId: 't2', row: 7, col: 7, letter: 'S' },
    { tileId: 't3', row: 7, col: 8, letter: 'E' },
    { tileId: 't5', row: 7, col: 9, letter: 'E' },
    { tileId: 't4', row: 7, col: 10, letter: 'S' },
  ]);
  const plan = planBotTurn({
    board: createBoard(),
    rack,
    bagCount: 50,
    solver: { generate: fixed([chosen]) },
    level: 'fort',
  });
  assert.equal(plan.type, 'play');
  assert.equal(new Set(plan.placements.map((p) => p.tileId)).size, 5);
  assert.throws(() => assignTiles(chosen, rack.slice(0, 3)), /Aucun jeton/);
});

test('sans coup possible : échange en gardant les jokers et un seul E ou S', () => {
  const rack = [
    { id: 'a', letter: 'E' },
    { id: 'b', letter: '?' },
    { id: 'c', letter: 'S' },
    { id: 'd', letter: 'E' },
    { id: 'e', letter: 'W' },
    { id: 'f', letter: 'S' },
    { id: 'g', letter: 'K' },
  ];
  const noMove = { generate: fixed([]) };
  const plan = planBotTurn({ board: createBoard(), rack, bagCount: RACK_SIZE, solver: noMove, level: 'moyen' });
  assert.equal(plan.type, 'exchange');
  const kept = rack.filter((t) => !plan.tileIds.includes(t.id));
  assert.deepEqual(kept.map((t) => t.letter).sort(), ['?', 'S']);
  assert.equal(new Set(plan.tileIds).size, plan.tileIds.length);

  const withoutS = [{ id: 'a', letter: 'E' }, { id: 'b', letter: 'E' }, { id: 'c', letter: 'X' }];
  const plan2 = planBotTurn({ board: createBoard(), rack: withoutS, bagCount: 20, solver: noMove, level: 'facile' });
  assert.deepEqual(plan2, { type: 'exchange', tileIds: ['b', 'c'] });
});

test('sans coup possible et moins de sept lettres dans le sac : l’ordinateur passe', () => {
  const rack = [{ id: 'a', letter: 'W' }, { id: 'b', letter: 'K' }];
  const noMove = { generate: fixed([]) };
  assert.deepEqual(planBotTurn({ board: createBoard(), rack, bagCount: 6, solver: noMove, level: 'fort' }), {
    type: 'pass',
  });
  // Rien à échanger (jokers et un E) : il passe aussi.
  const keepAll = [{ id: 'a', letter: '?' }, { id: 'b', letter: 'E' }];
  assert.deepEqual(planBotTurn({ board: createBoard(), rack: keepAll, bagCount: 40, solver: noMove, level: 'fort' }), {
    type: 'pass',
  });
  assert.deepEqual(planBotTurn({ board: createBoard(), rack: [], bagCount: 0, solver: noMove, level: 'fort' }), {
    type: 'pass',
  });
});

test('parties complètes de l’ordinateur du serveur : vocabulaire courant seulement', () => {
  // Dictionnaire complet pour l'arbitre, vocabulaire courant pour l'ordinateur : l'ordinateur
  // est construit comme sur le serveur (createBot de src/app.js, appelé par src/server.js).
  const dictionary = loadDictionary({ logger: { warn() {} } });
  const core = new Set(dictionary.coreWords());
  assert.equal(core.size, dictionary.coreSize);
  assert.ok(core.size < dictionary.size / 2, `${core.size} mots courants sur ${dictionary.size}`);
  const bot = createBot(dictionary, { random: seededRandom(10) });
  assert.equal(bot.solver.wordCount, core.size);
  // Le vocabulaire courant tient dans l'arbre compact du générateur (14 octets par nœud).
  assert.ok(bot.solver.nodeCount * 14 < 20e6, `${((bot.solver.nodeCount * 14) / 1e6).toFixed(1)} Mo`);
  const played = new Set();
  for (const [seed, levels] of [[11, ['fort', 'facile']], [12, ['moyen', 'fort']], [13, ['facile', 'moyen']]]) {
    const random = seededRandom(seed);
    const players = levels.map((level, i) => ({ id: `bot${i}`, name: `Ordinateur (${level})`, level }));
    const game = new Game({ players, isWord: dictionary.has, random });
    const counts = { play: 0, exchange: 0, pass: 0 };
    for (let turn = 0; game.status === 'playing' && turn < 300; turn++) {
      const player = game.currentPlayer;
      const { level } = players.find((p) => p.id === player.id);
      const plan = bot.planTurn(game, player.id, level);
      counts[plan.type]++;
      if (plan.type === 'play') {
        game.play(player.id, plan.placements);
        for (const { word } of game.history.at(-1).words) played.add(word);
      } else if (plan.type === 'exchange') game.exchange(player.id, plan.tileIds);
      else game.pass(player.id);
    }
    assert.equal(game.status, 'ended', `partie ${levels.join(' contre ')}`);
    assert.ok(counts.play > 10, JSON.stringify(counts));
    const [first, second] = game.players.map((p) => p.score - p.endAdjustment);
    assert.ok(first > 0 && second > 0);
  }
  // Aucun mot posé (mot principal ou mot croisé) hors du vocabulaire courant.
  const outside = [...played].filter((word) => !core.has(word));
  assert.deepEqual(outside, [], `mots rares joués par l’ordinateur : ${outside.join(', ')}`);
  assert.ok(played.size > 40, `${played.size} mots joués`);
});
