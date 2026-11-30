import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Game, GameError, createBag } from '../src/game/game.js';
import { seededRandom } from '../src/game/random.js';

const isWord = (w) => ['CHAT', 'CHATS', 'LA', 'AS', 'ET', 'TE'].includes(w);

function newGame(count = 2) {
  const players = Array.from({ length: count }, (_, i) => ({ id: `p${i + 1}`, name: `Joueur ${i + 1}` }));
  return new Game({ players, isWord, random: seededRandom(42) });
}

const rack = (letters) => [...letters].map((letter, i) => ({ id: `r${i}`, letter }));

test('le sac contient 102 jetons dont 2 jokers', () => {
  const bag = createBag(seededRandom(1));
  assert.equal(bag.length, 102);
  assert.equal(bag.filter((t) => t.letter === '?').length, 2);
  assert.equal(new Set(bag.map((t) => t.id)).size, 102);
});

test('chaque joueur reçoit sept lettres', () => {
  const game = newGame(4);
  for (const p of game.players) assert.equal(p.rack.length, 7);
  assert.equal(game.bag.length, 102 - 28);
});

test('il faut être 2 à 4 joueurs', () => {
  assert.throws(() => new Game({ players: [{ id: 'a', name: 'A' }], isWord }), GameError);
});

test('on ne peut pas jouer hors de son tour', () => {
  const game = newGame();
  assert.throws(() => game.pass('p2'), /pas votre tour/);
});

test('un coup valide rapporte des points, complète le chevalet et passe la main', () => {
  const game = newGame();
  const p1 = game.players[0];
  p1.rack = rack('CHATXYZ');
  const placements = ['r0', 'r1', 'r2', 'r3'].map((tileId, i) => ({ tileId, row: 7, col: 6 + i }));
  const result = game.play('p1', placements);
  assert.equal(result.score, 16);
  assert.equal(p1.score, 16);
  assert.equal(p1.rack.length, 7);
  assert.equal(game.currentPlayer.id, 'p2');
  assert.equal(game.board[7][7].letter, 'H');
  assert.equal(game.history.at(-1).type, 'play');
});

test('un mot absent du dictionnaire est refusé sans rien changer', () => {
  const game = newGame();
  game.players[0].rack = rack('XQZTABC');
  const placements = ['r0', 'r1', 'r2', 'r3'].map((tileId, i) => ({ tileId, row: 7, col: 6 + i }));
  assert.throws(() => game.play('p1', placements), /dictionnaire/);
  assert.equal(game.players[0].rack.length, 7);
  assert.equal(game.board[7][7], null);
  assert.equal(game.currentPlayer.id, 'p1');
});

test('une lettre qui n’est pas sur le chevalet est refusée', () => {
  const game = newGame();
  game.players[0].rack = rack('CHATXYZ');
  assert.throws(() => game.play('p1', [{ tileId: 'inconnu', row: 7, col: 7 }]), /chevalet/);
  assert.throws(
    () => game.play('p1', [{ tileId: 'r0', row: 7, col: 7 }, { tileId: 'r0', row: 7, col: 8 }]),
    /deux fois/,
  );
});

test('le joker doit recevoir une lettre et vaut zéro', () => {
  const game = newGame();
  game.players[0].rack = rack('?HATXYZ');
  const placements = ['r0', 'r1', 'r2', 'r3'].map((tileId, i) => ({ tileId, row: 7, col: 6 + i }));
  assert.throws(() => game.play('p1', placements), /joker/);
  placements[0].letter = 'c';
  const result = game.play('p1', placements);
  assert.equal(result.words[0].word, 'CHAT');
  assert.equal(result.score, 12); // (0 + 4 + 1 + 1) × 2
  assert.deepEqual(game.board[7][6], { letter: 'C', blank: true, playerId: 'p1', turn: 1 });
});

test('l’échange remplace les lettres et passe la main', () => {
  const game = newGame();
  const before = game.players[0].rack.map((t) => t.id);
  const bagBefore = game.bag.length;
  game.exchange('p1', before.slice(0, 3));
  const after = game.players[0].rack.map((t) => t.id);
  assert.equal(after.length, 7);
  assert.equal(game.bag.length, bagBefore);
  assert.ok(before.slice(0, 3).every((id) => !after.includes(id)));
  assert.equal(game.currentPlayer.id, 'p2');
});

test('échange impossible s’il reste moins de sept lettres', () => {
  const game = newGame();
  game.bag = game.bag.slice(0, 6);
  assert.throws(() => game.exchange('p1', [game.players[0].rack[0].id]), /moins de 7/);
});

test('la partie s’arrête après deux tours blancs par joueur', () => {
  const game = newGame();
  game.players[0].rack = rack('KA');
  game.players[1].rack = rack('E');
  game.pass('p1');
  game.pass('p2');
  game.pass('p1');
  assert.equal(game.status, 'playing');
  game.pass('p2');
  assert.equal(game.status, 'ended');
  assert.equal(game.end.reason, 'blocked');
  assert.equal(game.players[0].score, -11);
  assert.equal(game.players[1].score, -1);
  assert.deepEqual(game.end.winnerIds, ['p2']);
});

test('le joueur qui finit gagne la valeur des lettres des autres', () => {
  const game = newGame();
  game.bag = [];
  game.players[0].rack = rack('LA');
  game.players[1].rack = rack('KZ');
  game.play('p1', [
    { tileId: 'r0', row: 7, col: 7 },
    { tileId: 'r1', row: 7, col: 8 },
  ]);
  assert.equal(game.status, 'ended');
  assert.equal(game.end.reason, 'out');
  assert.equal(game.players[0].score, 4 + 20);
  assert.equal(game.players[1].score, -20);
  assert.deepEqual(game.end.winnerIds, ['p1']);
});

test('abandon à deux : l’autre joueur gagne', () => {
  const game = newGame();
  game.resign('p1');
  assert.equal(game.status, 'ended');
  assert.deepEqual(game.end.winnerIds, ['p2']);
});

test('abandon à trois : la partie continue sans le joueur', () => {
  const game = newGame(3);
  game.resign('p1');
  assert.equal(game.status, 'playing');
  assert.equal(game.currentPlayer.id, 'p2');
  game.pass('p2');
  game.pass('p3');
  assert.equal(game.currentPlayer.id, 'p2');
  assert.equal(game.players[0].rack.length, 0);
});

test('la vue d’un joueur cache le chevalet des autres', () => {
  const game = newGame();
  const view = game.viewFor('p1');
  assert.equal(view.rack.length, 7);
  assert.equal(view.players[1].rack, undefined);
  assert.equal(view.players[1].rackCount, 7);
  assert.equal(view.currentPlayerId, 'p1');
  assert.equal(view.bagCount, 88);
});
