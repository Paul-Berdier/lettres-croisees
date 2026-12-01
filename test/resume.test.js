import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../src/app.js';
import { RoomManager } from '../src/rooms.js';
import { buildDictionary } from '../src/dictionary.js';

const PLACE_LOST = 'Votre place dans ce salon n’existe plus.';
const NOT_FOUND = 'Salon introuvable. Vérifiez le code.';

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

async function startServer(options = {}) {
  const server = createGameServer({
    dictionary: buildDictionary(['chat']),
    logger: { error() {}, info() {} },
    ...options,
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, url: `http://127.0.0.1:${server.httpServer.address().port}` };
}

function client(url, options = {}) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true, ...options });
  sockets.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test('salon inconnu et jeton faux donnent la même erreur de reprise', () => {
  const manager = new RoomManager({ isWord: () => true });
  const { room, player } = manager.create('Hôte');
  const errorOf = (fn) => {
    try {
      fn();
    } catch (error) {
      return { message: error.message, details: error.details };
    }
    return null;
  };
  const unknown = errorOf(() => manager.resume('ZZZZZ', player.token));
  const wrongToken = errorOf(() => manager.resume(room.code, 'faux'));
  const noToken = errorOf(() => manager.resume(room.code, undefined));
  assert.deepEqual(unknown, { message: PLACE_LOST, details: { reason: 'place-perdue' } });
  assert.deepEqual(wrongToken, unknown);
  assert.deepEqual(noToken, unknown);
  assert.equal(manager.resume(room.code.toLowerCase(), player.token).player.id, player.id);
  assert.deepEqual(errorOf(() => manager.get('ZZZZZ')), { message: NOT_FOUND, details: { reason: 'salon-introuvable' } });
});

test('les erreurs de reprise et d’entrée dans un salon portent une raison lisible par le client', async () => {
  const { url } = await startServer();
  const host = client(url);
  const created = await call(host, 'room:create', { name: 'Hôte' });
  assert.equal(created.ok, true, created.error);

  const visitor = client(url);
  assert.deepEqual(await call(visitor, 'room:join', { code: 'ZZZZZ', name: 'Visiteur' }), {
    ok: false,
    error: NOT_FOUND,
    reason: 'salon-introuvable',
  });
  const expected = { ok: false, error: PLACE_LOST, reason: 'place-perdue' };
  assert.deepEqual(await call(visitor, 'room:resume', { code: 'ZZZZZ', token: created.token }), expected);
  assert.deepEqual(await call(visitor, 'room:resume', { code: created.code, token: 'faux' }), expected);
  assert.deepEqual(await call(visitor, 'room:resume', { code: created.code }), expected);

  const back = await call(visitor, 'room:resume', { code: created.code, token: created.token });
  assert.equal(back.ok, true, back.error);
  assert.equal(back.playerId, created.playerId);
});

for (const transport of ['websocket', 'polling']) {
  test(`un client en ${transport} reçoit « serveur:arret » avant la déconnexion`, async () => {
    const { server, url } = await startServer();
    const socket = client(url, { transports: [transport], reconnection: false });
    await new Promise((resolve) => socket.once('connect', resolve));
    const events = [];
    socket.on('serveur:arret', () => events.push('serveur:arret'));
    const down = new Promise((resolve) =>
      socket.once('disconnect', (reason) => {
        events.push('disconnect');
        resolve(reason);
      }),
    );
    await server.close();
    await down;
    assert.deepEqual(events, ['serveur:arret', 'disconnect']);
  });
}
