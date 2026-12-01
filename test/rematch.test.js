// Revanche en un clic pour tous, passage de l'hôte quand il est absent, et décompte des
// victoires dans le salon.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { RoomManager, HOST_GRACE_MS, SERIES_LIMIT } from '../src/rooms.js';
import { validateRoomData } from '../src/store.js';
import { createGameServer } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { seededRandom } from '../src/game/random.js';

function fakeClock(start = 1_000_000) {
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
      clear(id) {
        pending.delete(id);
      },
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...pending]) {
        if (t.at <= now) {
          pending.delete(id);
          t.fn();
        }
      }
    },
  };
}

const passingBot = { planTurn: () => ({ type: 'pass' }) };

function setup() {
  const clock = fakeClock();
  const manager = new RoomManager({
    isWord: () => true,
    now: clock.now,
    timers: clock.timers,
    random: seededRandom(3),
    bot: passingBot,
  });
  return { clock, manager };
}

/** Salon de deux joueurs connectés dont la partie vient de finir (l'invité abandonne). */
function endedRoom() {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.connect(host.id);
  room.connect(guest.id);
  room.start(host.id);
  room.resign(guest.id);
  assert.equal(room.status, 'ended');
  return { clock, manager, room, host, guest };
}

test('hôte absent depuis 30 s après une partie : un invité peut agir et devient l’hôte', () => {
  const { clock, room, host, guest } = endedRoom();
  room.disconnect(host.id);
  clock.advance(HOST_GRACE_MS - 1000);
  assert.throws(() => room.backToLobby(guest.id), /Seul l’hôte/);
  assert.equal(room.hostId, host.id);
  clock.advance(2000);
  room.backToLobby(guest.id);
  assert.equal(room.status, 'lobby');
  assert.equal(room.hostId, guest.id, 'l’invité est maintenant l’hôte');
  // L'ancien hôte revient : il n'est plus l'hôte, et ne peut plus lancer la partie.
  room.connect(host.id);
  assert.throws(() => room.start(host.id), /Seul l’hôte/);
});

test('le nettoyage passe l’hôte d’une partie finie à un joueur présent, sans clic', () => {
  const { clock, manager, room, host, guest } = endedRoom();
  room.disconnect(host.id);
  clock.advance(HOST_GRACE_MS - 1000);
  assert.deepEqual(manager.sweep(), []);
  assert.equal(room.hostId, host.id);
  clock.advance(2000);
  assert.deepEqual(manager.sweep(), [room], 'le salon est à diffuser');
  assert.equal(room.hostId, guest.id);
  assert.deepEqual(manager.sweep(), [], 'une seule fois');
});

test('pendant une partie, l’hôte reste l’hôte même hors ligne', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  room.connect(host.id);
  room.connect(guest.id);
  room.start(host.id);
  room.disconnect(host.id);
  clock.advance(5 * 60_000);
  assert.deepEqual(manager.sweep(), []);
  assert.equal(room.hostId, host.id);
  assert.throws(() => room.updateSettings(guest.id, { turnSeconds: 60 }), /Seul l’hôte/);
  // L'ordinateur ne devient jamais l'hôte.
  const solo = manager.createSolo('Chloé', 'facile');
  solo.room.resign(solo.player.id);
  solo.room.disconnect(solo.player.id);
  clock.advance(HOST_GRACE_MS * 2);
  manager.sweep();
  assert.notEqual(manager.find(solo.room.code)?.hostId, solo.room.players.find((p) => p.bot).id);
});

test('revanche : elle commence quand tous les humains connectés sont prêts, sans l’hôte', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  const { player: away } = manager.join(room.code, 'Chloé');
  room.connect(host.id);
  room.connect(guest.id);
  room.addBot(host.id, 'moyen');
  room.start(host.id);
  assert.throws(() => room.rematch(guest.id), /pas terminée/);
  room.resign(guest.id);
  room.resign(away.id);
  room.resign(host.id);
  assert.equal(room.status, 'ended');
  const round = room.round;

  // L'invité dit oui puis se ravise, puis redit oui.
  assert.deepEqual(room.rematch(guest.id), { started: false });
  assert.deepEqual(room.viewFor(host.id).rematchVotes, [guest.id]);
  room.rematch(guest.id);
  assert.deepEqual(room.viewFor(host.id).rematchVotes, []);
  room.rematch(guest.id);
  // Chloé (hors ligne) et l'ordinateur ne sont pas attendus : il suffit de l'hôte.
  assert.deepEqual(room.rematch(host.id), { started: true });
  assert.equal(room.status, 'playing');
  assert.equal(room.round, round + 1);
  assert.equal(room.game.players.length, 4, 'tout le salon joue, absents et ordinateur compris');
  assert.deepEqual(room.viewFor(host.id).rematchVotes, [], 'les votes repartent de zéro');
  assert.equal(room.game.players.every((p) => p.score === 0), true);
  assert.equal(room.settings.turnSeconds, 0, 'mêmes réglages');
});

test('revanche : un joueur qui quitte le salon n’est plus attendu ; seul, il en faut un autre', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Alice');
  const { player: guest } = manager.join(room.code, 'Bruno');
  const { player: third } = manager.join(room.code, 'Chloé');
  for (const p of [host, guest, third]) room.connect(p.id);
  room.start(host.id);
  room.resign(guest.id);
  room.resign(third.id);
  room.rematch(host.id);
  room.rematch(guest.id);
  assert.equal(room.status, 'ended', 'Chloé, présente, n’a pas répondu');
  room.removePlayer(third.id);
  assert.equal(room.status, 'playing', 'il ne restait que des joueurs prêts : la revanche commence');
  assert.deepEqual(room.game.players.map((p) => p.id).sort(), [host.id, guest.id].sort());

  const second = endedRoom();
  second.room.removePlayer(second.guest.id);
  assert.throws(() => second.room.rematch(second.host.id), /au moins deux joueurs/);
  // Contre l'ordinateur, la revanche part tout de suite.
  const solo = manager.createSolo('Dora', 'fort');
  solo.room.connect(solo.player.id);
  solo.room.resign(solo.player.id);
  assert.deepEqual(solo.room.rematch(solo.player.id), { started: true });
  assert.equal(solo.room.status, 'playing');
});

test('revanche : retour au salon et nouveau lancement remettent les votes à zéro', () => {
  const { room, host, guest } = endedRoom();
  room.rematch(guest.id);
  room.backToLobby(host.id);
  assert.deepEqual(room.viewFor(host.id).rematchVotes, []);
  room.start(host.id);
  room.resign(host.id);
  assert.deepEqual(room.viewFor(host.id).rematchVotes, []);
});

test('les victoires de chaque partie sont notées une fois, et sauvegardées', () => {
  const { room, host, guest, manager, clock } = endedRoom();
  assert.equal(room.series.length, 1);
  assert.deepEqual(room.series[0].winnerIds, [host.id]);
  assert.equal(room.series[0].round, 1);
  assert.deepEqual(Object.keys(room.series[0].scores).sort(), [host.id, guest.id].sort());
  // Rien ne le note une seconde fois.
  manager.sweep();
  room.addChat(host.id, 'Bien joué');
  assert.equal(room.series.length, 1);

  room.rematch(host.id);
  room.rematch(guest.id);
  assert.equal(room.status, 'playing');
  room.resign(host.id);
  assert.equal(room.series.length, 2);
  assert.deepEqual(
    room.series.map((r) => [r.round, r.winnerIds]),
    [
      [1, [host.id]],
      [2, [guest.id]],
    ],
  );
  assert.deepEqual(room.viewFor(guest.id).series, room.series);

  // Sauvegarde et restauration : la série et le numéro de partie reviennent.
  const data = JSON.parse(JSON.stringify(room.toJSON()));
  assert.doesNotThrow(() => validateRoomData(data, room.code));
  const restored = new RoomManager({ isWord: () => true, now: clock.now, timers: clock.timers });
  restored.restore([data], clock.now());
  const copy = restored.find(room.code);
  assert.deepEqual(copy.series, room.series);
  assert.equal(copy.round, 2);
  // Une sauvegarde plus ancienne, sans ces champs : une série vide.
  delete data.series;
  delete data.round;
  const older = new RoomManager({ isWord: () => true, now: clock.now, timers: clock.timers });
  older.restore([data], clock.now());
  assert.deepEqual(older.find(room.code).series, []);
  assert.equal(older.find(room.code).round, 1);
  assert.throws(() => validateRoomData({ ...data, series: 'beaucoup' }, room.code), /résultats des parties/);
  assert.throws(() => validateRoomData({ ...data, round: -1 }, room.code), /numéro de partie/);
});

test('la série ne garde que les 20 dernières parties', () => {
  const { room, host, guest } = endedRoom();
  for (let i = 0; i < SERIES_LIMIT + 3; i++) {
    room.rematch(host.id);
    room.rematch(guest.id);
    room.resign(i % 2 ? host.id : guest.id);
  }
  assert.equal(room.series.length, SERIES_LIMIT);
  assert.equal(room.series.at(-1).round, room.round);
  assert.equal(room.series[0].round, room.round - SERIES_LIMIT + 1);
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
    dictionary: buildDictionary(['chat']),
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

const nextState = (socket, predicate, { since = 0, timeoutMs = 4000 } = {}) =>
  new Promise((resolve, reject) => {
    const found = socket.states.slice(since).findLast(predicate);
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

test('revanche par les sockets : chacun vote, tout le monde voit les votes et repart en partie', async () => {
  const { url } = await startServer();
  const alice = client(url);
  const bruno = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  const joined = await call(bruno, 'room:join', { code: created.code, name: 'Bruno' });
  assert.equal(joined.ok, true, joined.error);
  assert.equal((await call(alice, 'room:start')).ok, true);
  await nextState(bruno, (s) => s.status === 'playing');
  assert.equal((await call(bruno, 'game:resign')).ok, true);
  const ended = await nextState(alice, (s) => s.status === 'ended');
  assert.equal(ended.series.length, 1);
  assert.deepEqual(ended.series[0].winnerIds, [created.playerId]);

  // L'invité ne peut pas ramener au salon tant que l'hôte est là.
  const refused = await call(bruno, 'room:lobby');
  assert.match(refused.error, /hôte/);

  const mark = alice.states.length;
  const first = await call(bruno, 'room:rematch');
  assert.deepEqual(first, { ok: true, started: false });
  const voted = await nextState(alice, (s) => s.rematchVotes.length === 1, { since: mark });
  assert.deepEqual(voted.rematchVotes, [joined.playerId]);
  assert.equal(voted.status, 'ended');

  const second = await call(alice, 'room:rematch');
  assert.deepEqual(second, { ok: true, started: true });
  for (const socket of [alice, bruno]) {
    const view = await nextState(socket, (s) => s.status === 'playing' && s.round === 2);
    assert.deepEqual(view.rematchVotes, []);
    assert.equal(view.game.history.length, 0);
    assert.equal(view.series.length, 1);
  }
});
