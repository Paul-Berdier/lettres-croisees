import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { clientKeyOf, createGameServer, maskAddress } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';

const handshake = (headers, address = '10.0.0.9') => ({ headers, address });

test('sans proxy de confiance, les en-têtes du client sont ignorés', () => {
  const spoofed = handshake({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1' });
  assert.equal(clientKeyOf(spoofed), '10.0.0.9');
  assert.equal(clientKeyOf(spoofed, { trustProxy: false }), '10.0.0.9');
});

test('derrière un proxy de confiance, seul X-Real-IP est utilisé', () => {
  assert.equal(clientKeyOf(handshake({ 'x-real-ip': ' 203.0.113.7 ' }), { trustProxy: true }), '203.0.113.7');
  // X-Forwarded-For n'est jamais pris en compte, même derrière un proxy.
  assert.equal(clientKeyOf(handshake({ 'x-forwarded-for': '198.51.100.1' }), { trustProxy: true }), '10.0.0.9');
  assert.equal(clientKeyOf(handshake({}), { trustProxy: true }), '10.0.0.9');
});

test('les adresses sont tronquées dans les journaux', () => {
  assert.equal(maskAddress('86.206.12.34'), '86.206.x.x');
  assert.equal(maskAddress('::ffff:127.0.0.1'), '127.0.x.x');
  assert.equal(maskAddress('2a01:cb00:1234::1'), '2a01:cb00:…');
  assert.equal(maskAddress(null), 'inconnue');
});

const servers = [];
after(async () => {
  for (const s of servers) {
    await s.close();
    await new Promise((resolve) => s.httpServer.close(resolve));
  }
});

async function startServer(options) {
  const server = createGameServer({
    dictionary: buildDictionary(['chat']),
    logger: { error() {}, info() {} },
    roomOptions: { createLimit: 3 },
    ...options,
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return `http://127.0.0.1:${server.httpServer.address().port}`;
}

async function createWithHeaders(url, headers) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true, extraHeaders: headers });
  const res = await new Promise((resolve) => socket.emit('room:create', { name: 'Essai' }, resolve));
  if (res.ok) await new Promise((resolve) => socket.emit('room:leave', {}, resolve));
  socket.disconnect();
  return res;
}

test('falsifier X-Real-IP ou X-Forwarded-For ne contourne pas la limite de création', async () => {
  const url = await startServer({ trustProxy: false });
  const results = [];
  for (let i = 1; i <= 4; i++) {
    const fake = `203.0.113.${i}`;
    results.push((await createWithHeaders(url, { 'X-Real-IP': fake, 'X-Forwarded-For': fake })).ok);
  }
  assert.deepEqual(results, [true, true, true, false]);
});

test('derrière un proxy de confiance, chaque visiteur a sa propre limite', async () => {
  const url = await startServer({ trustProxy: true });
  for (let i = 0; i < 3; i++) assert.equal((await createWithHeaders(url, { 'X-Real-IP': '198.51.100.1' })).ok, true);
  assert.equal((await createWithHeaders(url, { 'X-Real-IP': '198.51.100.1' })).ok, false);
  assert.equal((await createWithHeaders(url, { 'X-Real-IP': '198.51.100.2' })).ok, true);
});
