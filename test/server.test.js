import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { seededRandom } from '../src/game/random.js';

let server;
let baseUrl;
const clients = [];

before(async () => {
  const dictionary = buildDictionary(['chat', 'chats', 'la']);
  server = createGameServer({ dictionary, random: seededRandom(7), logger: { error() {} } });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.httpServer.address().port}`;
});

after(async () => {
  for (const c of clients) c.disconnect();
  await server.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
});

function client() {
  const socket = connect(baseUrl, { transports: ['websocket'], forceNew: true });
  socket.states = [];
  socket.on('state', (s) => socket.states.push(s));
  clients.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) =>
  new Promise((resolve) => socket.emit(event, payload, resolve));

const nextState = (socket, predicate) =>
  new Promise((resolve) => {
    const found = socket.states.findLast?.(predicate);
    if (found) return resolve(found);
    const handler = (s) => {
      if (predicate(s)) {
        socket.off('state', handler);
        resolve(s);
      }
    };
    socket.on('state', handler);
  });

test('santé et configuration publiques', async () => {
  const health = await (await fetch(`${baseUrl}/health`)).json();
  assert.equal(health.status, 'ok');
  const config = await (await fetch(`${baseUrl}/api/config`)).json();
  assert.equal(config.boardSize, 15);
  const page = await fetch(`${baseUrl}/`);
  assert.equal(page.status, 200);
});

test('deux joueurs créent, rejoignent, lancent et jouent une partie', async () => {
  const alice = client();
  const bob = client();

  const created = await call(alice, 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true, created.error);
  assert.match(created.code, /^[A-Z0-9]{5}$/);

  const refused = await call(bob, 'room:join', { code: created.code, name: 'alice' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /pseudo/);

  const joined = await call(bob, 'room:join', { code: created.code.toLowerCase(), name: 'Bob' });
  assert.equal(joined.ok, true, joined.error);

  const notHost = await call(bob, 'room:start');
  assert.equal(notHost.ok, false);

  assert.equal((await call(alice, 'room:settings', { turnSeconds: 120 })).ok, true);
  assert.equal((await call(alice, 'room:start')).ok, true);

  const aliceState = await nextState(alice, (s) => s.status === 'playing');
  const bobState = await nextState(bob, (s) => s.status === 'playing');
  assert.equal(aliceState.game.rack.length, 7);
  assert.equal(aliceState.players.length, 2);
  assert.ok(aliceState.turnDeadline > aliceState.serverTime);
  assert.equal(bobState.game.players.find((p) => p.id === created.playerId).rack, undefined);

  const currentId = aliceState.game.currentPlayerId;
  const [current, other] = currentId === created.playerId ? [alice, bob] : [bob, alice];

  const outOfTurn = await call(other, 'game:pass');
  assert.equal(outOfTurn.ok, false);
  assert.match(outOfTurn.error, /pas votre tour/);

  // Remplace le chevalet du joueur courant pour jouer un mot connu.
  const room = server.rooms.get(created.code);
  const player = room.game.currentPlayer;
  player.rack = [...'CHATXYZ'].map((letter, i) => ({ id: `x${i}`, letter }));
  const placements = [0, 1, 2, 3].map((i) => ({ tileId: `x${i}`, row: 7, col: 6 + i }));

  const preview = await call(current, 'game:preview', { placements });
  assert.equal(preview.ok, true, preview.error);
  assert.equal(preview.preview.valid, true);
  assert.equal(preview.preview.score, 16);

  const played = await call(current, 'game:play', { placements });
  assert.equal(played.ok, true, played.error);
  assert.equal(played.score, 16);

  const after = await nextState(other, (s) => s.game?.history.length === 1);
  assert.equal(after.game.board[7][7].letter, 'H');
  assert.notEqual(after.game.currentPlayerId, currentId);

  const chat = await call(other, 'chat:send', { text: '  Bien joué !  ' });
  assert.equal(chat.ok, true);
  const withChat = await nextState(current, (s) => s.chat.length === 1);
  assert.equal(withChat.chat[0].text, 'Bien joué !');
});

test('un joueur reprend sa place avec son jeton après une coupure', async () => {
  const carla = client();
  const dan = client();
  const created = await call(carla, 'room:create', { name: 'Carla' });
  await call(dan, 'room:join', { code: created.code, name: 'Dan' });
  carla.disconnect();
  const seen = await nextState(dan, (s) => s.players.some((p) => p.name === 'Carla' && !p.connected));
  assert.ok(seen);

  const back = client();
  const bad = await call(back, 'room:resume', { code: created.code, token: 'faux' });
  assert.equal(bad.ok, false);
  const resumed = await call(back, 'room:resume', { code: created.code, token: created.token });
  assert.equal(resumed.ok, true, resumed.error);
  assert.equal(resumed.playerId, created.playerId);
  const state = await nextState(back, (s) => s.code === created.code);
  assert.equal(state.you, created.playerId);
  assert.equal(state.hostId, created.playerId);
});

test('le salon refuse un cinquième joueur', async () => {
  const host = client();
  const created = await call(host, 'room:create', { name: 'H' });
  for (const name of ['B', 'C', 'D']) {
    const r = await call(client(), 'room:join', { code: created.code, name });
    assert.equal(r.ok, true, r.error);
  }
  const fifth = await call(client(), 'room:join', { code: created.code, name: 'E' });
  assert.equal(fifth.ok, false);
  assert.match(fifth.error, /complet/);
});

test('recréer un salon ferme l’ancien salon d’attente resté vide', async () => {
  const solo = client();
  const first = await call(solo, 'room:create', { name: 'Solo' });
  assert.equal(first.ok, true, first.error);
  const second = await call(solo, 'room:create', { name: 'Solo' });
  assert.equal(second.ok, true, second.error);
  assert.notEqual(second.code, first.code);
  assert.throws(() => server.rooms.get(first.code), /introuvable/);
  assert.ok(server.rooms.get(second.code));
});

test('la configuration publique annonce le délai avant de passer un absent', async () => {
  const config = await (await fetch(`${baseUrl}/api/config`)).json();
  assert.equal(config.skipGraceSeconds, 45);
});
