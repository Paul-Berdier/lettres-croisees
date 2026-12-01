// L'ordinateur dans un salon : places ajoutées par l'hôte, tours joués après un court délai,
// comptes des joueurs connectés (humains seulement), nettoyage, sauvegarde et partie « solo ».
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import {
  RoomManager,
  Room,
  BOT_DELAY_MIN_MS,
  BOT_DELAY_SPREAD_MS,
  LOBBY_SEAT_MS,
  MAX_PLAYERS,
} from '../src/rooms.js';
import { validateRoomData } from '../src/store.js';
import { createGameServer, createBot } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { Game } from '../src/game/game.js';
import { createSolver } from '../src/game/solver.js';
import { seededRandom } from '../src/game/random.js';

const BOT_MAX_DELAY = BOT_DELAY_MIN_MS + BOT_DELAY_SPREAD_MS;

function fakeClock(start = 1_000_000, { leaky = false } = {}) {
  let now = start;
  const pending = new Map();
  let nextId = 1;
  return {
    now: () => now,
    timers: {
      set(fn, ms) {
        const id = nextId++;
        pending.set(id, { fn, at: now + ms });
        return id;
      },
      // « leaky » : un minuteur annulé se déclenche quand même (garde-fou des tours périmés).
      clear(id) {
        if (!leaky) pending.delete(id);
      },
    },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...pending].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = Math.max(now, due[1].at);
        due[1].fn();
      }
      now = target;
    },
    pendingCount: () => pending.size,
  };
}

/** Coup factice de l'ordinateur : deux lettres au centre sur un plateau vide, sinon il passe. */
function stubPlanner(calls = []) {
  return {
    planTurn(game, playerId, level) {
      calls.push({ playerId, level, turn: game.turn });
      if (game.board[7][7] === null) {
        const rack = game.player(playerId).rack;
        const placements = rack.slice(0, 2).map((t, i) => ({ tileId: t.id, row: 7, col: 7 + i, letter: t.letter === '?' ? 'E' : t.letter }));
        return { type: 'play', placements };
      }
      return { type: 'pass' };
    },
  };
}

function setup({ bot = stubPlanner(), clock = fakeClock(), logger = { warn() {} } } = {}) {
  const updates = [];
  const manager = new RoomManager({
    isWord: () => true,
    now: clock.now,
    timers: clock.timers,
    random: seededRandom(3),
    onUpdate: (room) => updates.push(room.code),
    bot,
    logger,
  });
  return { clock, manager, updates };
}

/** Lance la partie et avance jusqu'à ce que ce soit au tour d'un humain (l'ordinateur a joué). */
function untilHumanTurn(room, clock) {
  for (let i = 0; i < 4 && room.game.status === 'playing' && room.botLevelOf(room.game.currentPlayer.id); i++) {
    clock.advance(BOT_MAX_DELAY);
  }
}

test('ajouter et retirer l’ordinateur : hôte seulement, au salon d’attente, niveaux connus', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.connect(host.id);
  room.connect(guest.id);

  assert.throws(() => room.addBot(guest.id, 'facile'), /Seul l’hôte/);
  assert.throws(() => room.addBot(host.id, 'expert'), /niveau de l’ordinateur/);
  assert.throws(() => room.addBot(host.id, undefined), /niveau de l’ordinateur/);

  const bot = room.addBot(host.id, 'moyen');
  assert.equal(bot.name, 'Ordinateur (moyen)');
  assert.equal(bot.token, null);
  assert.equal(bot.bot, 'moyen');
  // Deux ordinateurs du même niveau : le second porte un numéro.
  const second = room.addBot(host.id, 'moyen');
  assert.equal(second.name, 'Ordinateur (moyen) 2');
  assert.equal(room.players.length, MAX_PLAYERS);
  assert.throws(() => room.addBot(host.id, 'fort'), /complet/);
  assert.throws(() => manager.join(room.code, 'Chloé'), /complet/);

  const view = room.viewFor(guest.id);
  const botView = view.players.find((p) => p.id === bot.id);
  assert.deepEqual(
    { bot: botView.bot, connected: botView.connected, offlineSince: botView.offlineSince },
    { bot: 'moyen', connected: true, offlineSince: null },
  );
  assert.equal(view.players.find((p) => p.id === guest.id).bot, null);

  assert.throws(() => room.removeBot(guest.id, bot.id), /Seul l’hôte/);
  assert.throws(() => room.removeBot(host.id, guest.id), /n’est plus dans le salon/);
  room.removeBot(host.id, second.id);
  assert.equal(room.players.length, 3);

  room.start(host.id);
  assert.throws(() => room.addBot(host.id, 'fort'), /salon d’attente/);
  assert.throws(() => room.removeBot(host.id, bot.id), /salon d’attente/);
});

test('sans générateur de coups, l’ordinateur n’est pas disponible', () => {
  const { manager } = setup({ bot: null });
  const { room, player: host } = manager.create('Alice');
  assert.throws(() => room.addBot(host.id, 'facile'), /^GameError: L’ordinateur n’est pas disponible\.$/);
  assert.throws(() => manager.createSolo('Alice', 'facile'), /L’ordinateur n’est pas disponible/);
});

test('l’ordinateur n’a pas de jeton : aucune reprise ne mène à sa place', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Alice');
  room.addBot(host.id, 'fort');
  assert.equal(room.playerByToken(null), null);
  assert.equal(room.playerByToken(undefined), null);
  assert.throws(() => manager.resume(room.code, null), /n’existe plus/);
  assert.equal(room.playerByToken(host.token).id, host.id);
});

test('l’ordinateur joue entre 1,2 et 2,5 s après le début de son tour, puis rend la main', () => {
  const calls = [];
  const { manager, clock, updates } = setup({ bot: stubPlanner(calls) });
  const { room, player: host } = manager.create('Alice');
  room.connect(host.id);
  const bot = room.addBot(host.id, 'facile');
  room.start(host.id, seededRandom(1));
  untilHumanTurn(room, clock);
  assert.equal(room.game.currentPlayer.id, host.id);
  // Pas de chronomètre pour un tour sans limite, ni de minuteur pendant le tour de l'humain.
  assert.equal(room.turnDeadline, null);
  assert.equal(clock.pendingCount(), 0);

  updates.length = 0;
  const before = room.game.history.length;
  const rack = room.game.player(host.id).rack;
  const free = room.game.board[7][7] === null ? [7, 7] : [6, 7];
  const placements =
    free[0] === 7
      ? rack.slice(0, 2).map((t, i) => ({ tileId: t.id, row: 7, col: 7 + i, letter: t.letter === '?' ? 'E' : undefined }))
      : [{ tileId: rack[0].id, row: 6, col: 7, letter: rack[0].letter === '?' ? 'E' : undefined }];
  room.play(host.id, placements);
  assert.equal(room.game.currentPlayer.id, bot.id);
  assert.equal(room.turnDeadline, null, 'pas de chronomètre affiché pendant le tour de l’ordinateur');
  assert.equal(clock.pendingCount(), 1);

  clock.advance(BOT_DELAY_MIN_MS - 1);
  assert.equal(room.game.history.length, before + 1, 'l’ordinateur prend le temps de « réfléchir »');
  clock.advance(BOT_MAX_DELAY - BOT_DELAY_MIN_MS + 1);
  assert.equal(room.game.history.length, before + 2);
  assert.equal(room.game.history.at(-1).playerId, bot.id);
  assert.equal(calls.at(-1).level, 'facile');
  assert.equal(room.game.currentPlayer.id, host.id, 'la main revient à l’humain');
  assert.deepEqual(updates, [room.code], 'l’état est diffusé une fois');
});

test('avec un temps par tour, le chronomètre ne vaut que pour les humains', () => {
  const { manager, clock } = setup();
  const { room, player: host } = manager.create('Alice');
  room.connect(host.id);
  room.addBot(host.id, 'moyen');
  room.updateSettings(host.id, { turnSeconds: 60 });
  room.start(host.id, seededRandom(2));
  untilHumanTurn(room, clock);
  assert.equal(room.turnDeadline, clock.now() + 60_000);
  // Le temps s'écoule : le tour de l'humain passe, l'ordinateur joue, et le chronomètre repart.
  clock.advance(60_000);
  assert.equal(room.game.history.at(-1).type, 'timeout');
  assert.equal(room.turnDeadline, null);
  clock.advance(BOT_MAX_DELAY);
  assert.equal(room.game.currentPlayer.id, host.id);
  // Le chronomètre repart au moment où l'ordinateur a joué (au plus 1,3 s avant la fin de l'attente).
  assert.ok(room.turnDeadline <= clock.now() + 60_000 && room.turnDeadline >= clock.now() + 60_000 - BOT_DELAY_SPREAD_MS);
});

test('un tour d’ordinateur périmé ne joue pas, et une panne du générateur passe le tour', () => {
  // Minuteurs « qui fuient » : le coup programmé se déclenche même après la fin de la partie.
  const clock = fakeClock(1_000_000, { leaky: true });
  const calls = [];
  const { manager, updates } = setup({ bot: stubPlanner(calls), clock });
  const { room, player: host } = manager.create('Alice');
  room.connect(host.id);
  room.addBot(host.id, 'fort');
  room.start(host.id, seededRandom(1));
  if (room.game.currentPlayer.id === host.id) room.pass(host.id);
  assert.equal(room.botLevelOf(room.game.currentPlayer.id), 'fort');
  room.resign(host.id);
  assert.equal(room.status, 'ended');
  const history = room.game.history.length;
  updates.length = 0;
  calls.length = 0;
  clock.advance(BOT_MAX_DELAY);
  assert.equal(calls.length, 0, 'le générateur n’est pas appelé');
  assert.equal(room.game.history.length, history);
  assert.deepEqual(updates, []);

  const warnings = [];
  const broken = setup({
    bot: {
      planTurn() {
        throw new Error('générateur en panne');
      },
    },
    logger: { warn: (line) => warnings.push(line) },
  });
  const { room: other, player: alice } = broken.manager.create('Alice');
  other.connect(alice.id);
  const bot = other.addBot(alice.id, 'facile');
  other.start(alice.id, seededRandom(1));
  if (other.game.currentPlayer.id === alice.id) other.pass(alice.id);
  broken.clock.advance(BOT_MAX_DELAY);
  assert.equal(other.game.history.at(-1).type, 'pass');
  assert.equal(other.game.history.at(-1).playerId, bot.id);
  assert.equal(other.game.currentPlayer.id, alice.id);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /coup de l’ordinateur impossible \(générateur en panne\), tour passé/);
});

test('le tour de l’ordinateur ne se passe pas comme celui d’un absent', () => {
  const { manager, clock } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.connect(host.id);
  room.connect(guest.id);
  room.addBot(host.id, 'moyen');
  room.start(host.id, seededRandom(4));
  for (let i = 0; i < 4 && !room.botLevelOf(room.game.currentPlayer.id); i++) room.pass(room.game.currentPlayer.id);
  const waiting = room.game.players.find((p) => p.id !== room.game.currentPlayer.id && !room.botLevelOf(p.id));
  // L'ordinateur n'est jamais « hors ligne » : son tour ne se saute pas, il le joue lui-même.
  assert.throws(() => room.skipAbsent(waiting.id), /connecté/);
  assert.equal(room.viewFor(waiting.id).players.find((p) => p.bot).offlineSince, null);
  clock.advance(BOT_MAX_DELAY);
  assert.notEqual(room.botLevelOf(room.game.currentPlayer.id), 'moyen');
});

test('seuls les humains comptent : joueurs connectés, choix de l’hôte, places libérées', () => {
  const { manager, clock } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.addBot(host.id, 'facile');
  assert.equal(room.connectedCount, 0, 'l’ordinateur ne compte pas parmi les joueurs connectés');
  room.connect(host.id);
  assert.equal(room.connectedCount, 1);

  // L'hôte part alors que l'invité est hors ligne : l'hôte passe à l'invité, jamais à l'ordinateur.
  room.removePlayer(host.id);
  assert.equal(room.hostId, guest.id);
  room.removePlayer(guest.id);
  assert.equal(room.hostId, null, 'personne n’est hôte d’un salon où ne reste que l’ordinateur');

  // Places d'attente : celle de l'ordinateur n'est jamais libérée.
  const other = manager.create('Chloé').room;
  const chloe = other.players[0];
  other.connect(chloe.id);
  const otherBot = other.addBot(chloe.id, 'fort');
  clock.advance(LOBBY_SEAT_MS * 2);
  other.releaseStaleSeats();
  assert.ok(other.players.some((p) => p.id === otherBot.id));
});

test('un salon où seul l’ordinateur reste en ligne est nettoyé comme un salon vide', () => {
  const { manager, clock } = setup();
  // En partie : l'humain est parti depuis plus de 6 h.
  const solo = manager.createSolo('Alice', 'moyen');
  solo.room.connect(solo.player.id);
  untilHumanTurn(solo.room, clock);
  solo.room.disconnect(solo.player.id);
  clock.advance(6 * 3600_000 - 1000);
  manager.sweep();
  assert.ok(manager.find(solo.room.code), 'avant 6 h, la partie est gardée');
  clock.advance(2000);
  manager.sweep();
  assert.equal(manager.find(solo.room.code), null);

  // Au salon d'attente : 10 minutes sans personne.
  const { room, player } = manager.create('Bruno');
  room.connect(player.id);
  room.addBot(player.id, 'facile');
  room.disconnect(player.id);
  clock.advance(10 * 60_000 + 1000);
  manager.sweep();
  assert.equal(manager.find(room.code), null);

  // L'humain quitte le salon : il ne reste que l'ordinateur, le salon est fermé tout de suite.
  const left = manager.create('Chloé');
  left.room.addBot(left.player.id, 'fort');
  left.room.removePlayer(left.player.id);
  manager.sweep();
  assert.equal(manager.find(left.room.code), null);

  // Seul avec l'ordinateur au salon d'attente, on en crée un autre : l'ancien est fermé.
  const abandoned = manager.create('Dora');
  abandoned.room.connect(abandoned.player.id);
  abandoned.room.addBot(abandoned.player.id, 'facile');
  abandoned.room.disconnect(abandoned.player.id);
  manager.discardIfAbandoned(abandoned.room, abandoned.player.id);
  assert.equal(manager.find(abandoned.room.code), null);
});

test('partie seul : salon créé, ordinateur ajouté et partie lancée, mêmes limites qu’un salon', () => {
  const { manager } = setup();
  assert.throws(() => manager.createSolo('Alice', 'expert'), /niveau/);
  assert.throws(() => manager.createSolo([['Alice']], 'facile'), /pseudo/);
  assert.equal(manager.size, 0, 'aucun salon créé pour rien');
  const { room, player } = manager.createSolo('Alice', 'fort', { clientKey: '1.2.3.4' });
  assert.equal(room.status, 'playing');
  assert.equal(room.hostId, player.id);
  assert.deepEqual(
    room.players.map((p) => p.bot ?? 'humain'),
    ['humain', 'fort'],
  );
  assert.equal(room.game.players.length, 2);
  // La limite de création s'applique aussi aux parties seul.
  const limited = new RoomManager({ isWord: () => true, bot: stubPlanner(), createLimit: 1, timers: fakeClock().timers });
  limited.createSolo('Alice', 'facile', { clientKey: '9.9.9.9' });
  assert.throws(() => limited.createSolo('Alice', 'facile', { clientKey: '9.9.9.9' }), /Réessayez/);
});

test('sauvegarde : l’ordinateur garde sa place, et rejoue après une restauration', () => {
  const { manager, clock } = setup();
  const { room, player } = manager.createSolo('Alice', 'moyen');
  room.connect(player.id);
  untilHumanTurn(room, clock);
  const rack = room.game.player(player.id).rack;
  const anchor = room.game.board[7][7] === null;
  room.play(
    player.id,
    anchor
      ? rack.slice(0, 2).map((t, i) => ({ tileId: t.id, row: 7, col: 7 + i, letter: t.letter === '?' ? 'E' : undefined }))
      : [{ tileId: rack[0].id, row: 6, col: 7, letter: rack[0].letter === '?' ? 'E' : undefined }],
  );
  const bot = room.players.find((p) => p.bot);
  assert.equal(room.game.currentPlayer.id, bot.id);

  const data = JSON.parse(JSON.stringify(room.toJSON()));
  assert.deepEqual(data.players.find((p) => p.id === bot.id), { id: bot.id, token: null, name: 'Ordinateur (moyen)', joinedAt: bot.joinedAt, bot: 'moyen' });
  assert.doesNotThrow(() => validateRoomData(data, room.code));

  // Redémarrage : le tour de l'ordinateur reprend tout seul.
  const boot = fakeClock(clock.now() + 60_000);
  const calls = [];
  const restoredManager = setup({ bot: stubPlanner(calls), clock: boot }).manager;
  assert.deepEqual(restoredManager.restore([data], boot.now()), { restored: 1, failed: [] });
  const copy = restoredManager.find(room.code);
  assert.equal(copy.botLevelOf(bot.id), 'moyen');
  assert.equal(copy.playerByToken(player.token).id, player.id);
  assert.equal(boot.pendingCount(), 1, 'le coup de l’ordinateur est reprogrammé');
  const turns = copy.game.history.length;
  boot.advance(BOT_MAX_DELAY);
  assert.equal(calls.length, 1);
  assert.equal(copy.game.history.length, turns + 1);
  assert.equal(copy.game.currentPlayer.id, player.id);
});

test('validation des sauvegardes : un ordinateur sans jeton est accepté, rien d’autre', () => {
  const { manager } = setup();
  const { room, player } = manager.create('Alice');
  room.addBot(player.id, 'facile');
  room.addBot(player.id, 'facile');
  const base = JSON.parse(JSON.stringify(room.toJSON()));
  assert.doesNotThrow(() => validateRoomData(base, room.code), 'deux ordinateurs sans jeton ne sont pas des jetons en double');
  const cases = [
    (r) => (r.players[1].bot = 'expert'),
    (r) => (r.players[1].token = 'jeton'),
    (r) => (r.players[0].token = null),
    (r) => (r.players[1].bot = null),
  ];
  for (const mutate of cases) {
    const copy = structuredClone(base);
    mutate(copy);
    assert.throws(() => validateRoomData(copy, room.code), /joueur invalide/);
  }
  // Restauré, chaque ordinateur garde son niveau (et reste sans jeton).
  const restored = Room.fromJSON({ ...base, players: base.players.map((p) => ({ ...p })) }, { isWord: () => true, now: () => 0, timers: fakeClock().timers });
  assert.deepEqual(
    restored.players.map((p) => p.bot ?? null),
    [null, 'facile', 'facile'],
  );
});

// ---------- Par les sockets ----------

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

async function startServer(options = {}) {
  const server = createGameServer({
    dictionary: buildDictionary(['chat', 'chats', 'la']),
    logger: { info() {}, warn() {}, error() {} },
    random: seededRandom(5),
    ...options,
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, url: `http://127.0.0.1:${server.httpServer.address().port}` };
}

function client(url) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true });
  socket.states = [];
  socket.on('state', (s) => socket.states.push(s));
  sockets.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

const nextState = (socket, predicate, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const found = socket.states.findLast(predicate);
    if (found) return resolve(found);
    const timer = setTimeout(() => {
      socket.off('state', handler);
      reject(new Error(`Aucun état attendu reçu en ${timeoutMs} ms.`));
    }, timeoutMs);
    const handler = (s) => {
      if (!predicate(s)) return;
      clearTimeout(timer);
      socket.off('state', handler);
      resolve(s);
    };
    socket.on('state', handler);
  });

test('room:solo : la partie démarre contre l’ordinateur, qui répond au coup du joueur', async () => {
  const clock = fakeClock(1_700_000_000_000);
  const calls = [];
  // Tout mot est accepté : le coup du joueur ne dépend pas de ses lettres.
  const { server, url } = await startServer({
    bot: stubPlanner(calls),
    dictionary: { has: () => true, size: 1 },
    roomOptions: { now: clock.now, timers: clock.timers },
  });
  const alice = client(url);
  const created = await call(alice, 'room:solo', { name: 'Alice', level: 'fort' });
  assert.equal(created.ok, true, created.error);
  assert.match(created.code, /^[A-Z0-9]{5}$/);
  let state = await nextState(alice, (s) => s.status === 'playing');
  const bot = state.players.find((p) => p.bot);
  assert.deepEqual({ name: bot.name, bot: bot.bot, connected: bot.connected }, { name: 'Ordinateur (fort)', bot: 'fort', connected: true });

  const room = server.rooms.get(created.code);
  if (room.game.currentPlayer.id === bot.id) {
    clock.advance(BOT_MAX_DELAY);
    state = await nextState(alice, (s) => s.game.currentPlayerId === created.playerId);
  }
  // Le joueur pose deux lettres au centre, ou une au-dessus du mot de l'ordinateur.
  const rack = state.game.rack;
  const letter = (tile) => (tile.letter === '?' ? 'E' : undefined);
  const placements =
    room.game.board[7][7] === null
      ? rack.slice(0, 2).map((t, i) => ({ tileId: t.id, row: 7, col: 7 + i, letter: letter(t) }))
      : [{ tileId: rack[0].id, row: 6, col: 7, letter: letter(rack[0]) }];
  const played = await call(alice, 'game:play', { placements });
  assert.equal(played.ok, true, played.error);
  const mark = room.game.history.length;
  await nextState(alice, (s) => s.game.history.length === mark && s.game.currentPlayerId === bot.id);
  clock.advance(BOT_DELAY_MIN_MS - 1);
  assert.equal(room.game.history.length, mark, 'pas avant 1,2 s');
  clock.advance(BOT_MAX_DELAY - BOT_DELAY_MIN_MS + 1);
  const answered = await nextState(alice, (s) => s.game.history.length === mark + 1);
  assert.equal(answered.game.history.at(-1).playerId, bot.id);
  assert.equal(answered.game.currentPlayerId, created.playerId, 'la main revient au joueur');
  assert.equal(calls.at(-1).level, 'fort');
});

test('room:solo et room:add-bot : erreurs lisibles, aucun salon créé pour rien', async () => {
  const { server, url } = await startServer({ bot: stubPlanner() });
  const alice = client(url);
  const badLevel = await call(alice, 'room:solo', { name: 'Alice', level: 'expert' });
  assert.equal(badLevel.ok, false);
  assert.match(badLevel.error, /niveau de l’ordinateur/);
  const badName = await call(alice, 'room:solo', { name: '', level: 'facile' });
  assert.equal(badName.ok, false);
  assert.equal(server.rooms.size, 0);

  const created = await call(alice, 'room:create', { name: 'Alice' });
  const added = await call(alice, 'room:add-bot', { level: 'facile' });
  assert.equal(added.ok, true, added.error);
  const withBot = await nextState(alice, (s) => s.players.some((p) => p.bot === 'facile'));
  const bot = withBot.players.find((p) => p.bot);
  const guest = client(url);
  assert.equal((await call(guest, 'room:join', { code: created.code, name: 'Bruno' })).ok, true);
  const refused = await call(guest, 'room:add-bot', { level: 'fort' });
  assert.match(refused.error, /hôte/);
  const removed = await call(alice, 'room:remove-bot', { botId: bot.id });
  assert.equal(removed.ok, true, removed.error);
  await nextState(guest, (s) => s.players.length === 2 && !s.players.some((p) => p.bot));

  const { url: plain } = await startServer();
  const lonely = client(plain);
  const unavailable = await call(lonely, 'room:solo', { name: 'Alice', level: 'facile' });
  assert.deepEqual(unavailable, { ok: false, error: 'L’ordinateur n’est pas disponible.' });
  const config = await (await fetch(`${plain}/api/config`)).json();
  assert.deepEqual(config.botLevels, [], 'sans ordinateur, le client ne le propose pas');
  const withConfig = await (await fetch(`${url}/api/config`)).json();
  assert.deepEqual(withConfig.botLevels, ['facile', 'moyen', 'fort']);
});

/** Salon d'un humain et de deux ordinateurs, où l'un d'eux a déjà marqué des points. */
function humanAndTwoBots() {
  const { manager, clock } = setup();
  const { room, player } = manager.create('Alice');
  room.connect(player.id);
  room.addBot(player.id, 'facile');
  room.addBot(player.id, 'fort');
  room.start(player.id, seededRandom(2));
  for (let i = 0; i < 6 && room.game.board[7][7] === null; i++) {
    if (room.game.currentPlayer.id === player.id) room.pass(player.id);
    else clock.advance(BOT_MAX_DELAY);
  }
  const scorer = room.game.players.find((p) => p.score > 0);
  assert.ok(scorer && room.botLevelOf(scorer.id), 'un ordinateur a posé le premier mot');
  return { manager, clock, room, player, scorer };
}

test('tous les humains ont abandonné : l’ordinateur ne joue pas seul, la partie s’arrête', () => {
  const { clock, room, player, scorer } = humanAndTwoBots();
  const other = room.players.find((p) => p.bot && p.id !== scorer.id);
  room.resign(player.id);
  assert.equal(room.status, 'ended', 'pas de partie entre ordinateurs');
  assert.equal(room.game.end.reason, 'resign');
  assert.deepEqual(room.game.end.winnerIds, [scorer.id], 'le mieux placé l’emporte');
  assert.deepEqual(
    room.game.history.slice(-2).map((e) => [e.type, e.playerId]),
    [
      ['resign', player.id],
      ['resign', other.id],
    ],
    'le moins bien placé abandonne d’abord',
  );
  assert.equal(clock.pendingCount(), 0, 'plus aucun coup de l’ordinateur n’est programmé');
  assert.equal(room.series.length, 1, 'le résultat est noté');
  assert.deepEqual(room.series[0].winnerIds, [scorer.id]);
  const moves = room.game.history.length;
  clock.advance(BOT_MAX_DELAY * 3);
  assert.equal(room.game.history.length, moves);
  // La revanche est possible tout de suite.
  assert.deepEqual(room.rematch(player.id), { started: true });
});

test('avec deux humains, la partie continue tant que l’un d’eux est en lice', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.connect(host.id);
  room.connect(guest.id);
  room.addBot(host.id, 'facile');
  room.addBot(host.id, 'moyen');
  room.start(host.id, seededRandom(5));
  room.resign(host.id);
  assert.equal(room.status, 'playing', 'Bruno joue encore');
  assert.equal(room.game.activePlayers.length, 3);
  room.resign(guest.id);
  assert.equal(room.status, 'ended');
  assert.equal(room.game.activePlayers.length, 1);
  assert.equal(room.series.length, 1);
});

test('restauration d’une partie où seul l’ordinateur restait en lice : elle s’arrête', () => {
  const { room, player, scorer } = humanAndTwoBots();
  // État écrit avant cette règle : l'humain a abandonné, la partie continuait sans lui.
  room.game.resign(player.id);
  assert.equal(room.game.status, 'playing');
  const data = JSON.parse(JSON.stringify(room.toJSON()));
  const boot = fakeClock(2_000_000);
  const restoredManager = setup({ clock: boot }).manager;
  assert.deepEqual(restoredManager.restore([data], boot.now()), { restored: 1, failed: [] });
  const copy = restoredManager.find(room.code);
  assert.equal(copy.status, 'ended');
  assert.deepEqual(copy.game.end.winnerIds, [scorer.id]);
  assert.equal(copy.series.length, 1);
  assert.equal(boot.pendingCount(), 0, 'aucun coup de l’ordinateur reprogrammé');
});

test('le vrai générateur de coups joue une partie entière contre lui-même dans un salon', () => {
  const words = ['CHAT', 'CHATS', 'LA', 'LAS', 'AS', 'TA', 'TAS', 'SA', 'ET', 'TE', 'ES', 'SE', 'LE', 'LES', 'EN', 'NE', 'AN'];
  const dictionary = buildDictionary(words);
  const clock = fakeClock();
  const manager = new RoomManager({
    isWord: dictionary.has,
    now: clock.now,
    timers: clock.timers,
    random: seededRandom(8),
    bot: createBot(dictionary, { random: seededRandom(9) }),
  });
  const { room, player } = manager.create('Alice');
  room.connect(player.id);
  room.addBot(player.id, 'fort');
  room.start(player.id, seededRandom(6));
  // L'humain passe toujours : l'ordinateur joue de vrais coups, acceptés par la partie.
  for (let i = 0; i < 400 && room.status === 'playing'; i++) {
    if (room.game.currentPlayer.id === player.id) room.pass(player.id);
    else clock.advance(BOT_MAX_DELAY);
  }
  assert.equal(room.status, 'ended');
  const botMoves = room.game.history.filter((e) => e.type === 'play');
  assert.ok(botMoves.length > 0, 'l’ordinateur a posé des mots');
  for (const move of botMoves) for (const { word } of move.words) assert.ok(dictionary.has(word), word);
  assert.equal(room.series.length, 1, 'le résultat est noté');
});

test('createBot : l’ordinateur ne joue que le vocabulaire courant, l’arbitre accepte tout le dictionnaire', () => {
  // ZYTHUM et ZYTHUMS viennent d'un lexique hors du vocabulaire courant (comme Morphalou ou
  // le Wiktionnaire) : un joueur peut les poser, l'ordinateur du serveur ne les connaît pas.
  const dictionary = buildDictionary(['CHAT', 'CHATS'], { lexicons: [{ words: ['zythum', 'zythums'], core: false }] });
  assert.equal(dictionary.size, 4);
  assert.equal(dictionary.coreSize, 2);
  const bot = createBot(dictionary, { random: seededRandom(3) });
  assert.equal(bot.solver.wordCount, dictionary.coreSize, 'l’ordinateur connaît exactement le vocabulaire courant');

  const game = new Game({
    players: [{ id: 'alice', name: 'Alice' }, { id: 'bot', name: 'Ordinateur' }],
    isWord: dictionary.has,
    random: seededRandom(4),
  });
  const first = game.currentPlayer;
  first.rack = [...'ZYTHUMS'].map((letter, i) => ({ id: `z${i}`, letter }));
  // Avec tout le dictionnaire, ZYTHUMS serait le coup ; avec le vocabulaire courant, aucun mot :
  // l'ordinateur échange ses lettres.
  const everything = createSolver(dictionary.words()).generate(game.board, [...'ZYTHUMS']);
  assert.ok(everything.some((move) => move.words[0].word === 'ZYTHUMS'));
  assert.equal(bot.planTurn(game, first.id, 'fort').type, 'exchange');
  for (const level of ['facile', 'moyen']) assert.equal(bot.planTurn(game, first.id, level).type, 'exchange', level);

  // Le même mot, posé par un joueur, est accepté par l'arbitre.
  game.play(first.id, [...'ZYTHUMS'].map((letter, i) => ({ tileId: `z${i}`, row: 7, col: 4 + i })));
  assert.equal(game.history.at(-1).words[0].word, 'ZYTHUMS');

  // Un mot du vocabulaire courant reste jouable par l'ordinateur, en croisant ZYTHUMS.
  const second = game.currentPlayer;
  second.rack = [...'CHATSQW'].map((letter, i) => ({ id: `c${i}`, letter }));
  const plan = bot.planTurn(game, second.id, 'fort');
  assert.equal(plan.type, 'play');
  game.play(second.id, plan.placements);
  const played = game.history.at(-1).words.map(({ word }) => word);
  assert.ok(played.includes('CHATS') || played.includes('CHAT'), played.join(', '));
  for (const word of played) assert.ok(['CHAT', 'CHATS'].includes(word), word);
});
