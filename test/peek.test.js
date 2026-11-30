// room:peek : ce que voit la page d'invitation avant d'entrer dans un salon.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

async function startServer() {
  const server = createGameServer({ dictionary: buildDictionary(['chat']), logger: { error() {}, info() {} } });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.httpServer.address().port}`;
}

function client(url) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test('room:peek décrit un salon d’attente, puis une partie en cours, sans y faire entrer', async () => {
  const url = await startServer();
  const host = client(url);
  const created = await call(host, 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true, created.error);

  const visitor = client(url);
  assert.deepEqual(await call(visitor, 'room:peek', { code: created.code }), {
    ok: true,
    code: created.code,
    status: 'lobby',
    players: ['Alice'],
  });
  // Le code s'écrit comme on veut : minuscules et espaces sont tolérés.
  const loose = await call(visitor, 'room:peek', { code: ` ${created.code.toLowerCase()} ` });
  assert.equal(loose.ok, true, loose.error);
  assert.equal(loose.code, created.code);

  const guest = client(url);
  assert.equal((await call(guest, 'room:join', { code: created.code, name: 'Bruno' })).ok, true);
  assert.equal((await call(host, 'room:start')).ok, true);

  const playing = await call(visitor, 'room:peek', { code: created.code });
  assert.deepEqual(playing, { ok: true, code: created.code, status: 'playing', players: ['Alice', 'Bruno'] });
  // Regarder n'est pas entrer : le visiteur n'est dans aucun salon.
  const notInRoom = await call(visitor, 'chat:send', { text: 'Bonjour' });
  assert.equal(notInRoom.ok, false);
});

test('room:peek d’un code inconnu renvoie la raison « salon-introuvable »', async () => {
  const url = await startServer();
  const visitor = client(url);
  assert.deepEqual(await call(visitor, 'room:peek', { code: 'ZZZZZ' }), {
    ok: false,
    error: 'Salon introuvable. Vérifiez le code.',
    reason: 'salon-introuvable',
  });
  const empty = await call(visitor, 'room:peek', {});
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'salon-introuvable');
});
