// Garde-fous contre un seul client qui charge le serveur : connexions par adresse, onglets par
// place, actions sans effet non diffusées, données qui ne sont pas du texte, et codes de salon
// devinés au hasard.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { io as connect } from 'socket.io-client';
import { createGameServer, MAX_CONNECTIONS_PER_CLIENT } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { RoomManager, MISS_LIMIT, MISS_WINDOW_MS, MAX_TABS_PER_SEAT } from '../src/rooms.js';

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

async function startServer(options = {}) {
  const errors = [];
  const server = createGameServer({
    dictionary: buildDictionary(['chat']),
    logger: { info() {}, warn() {}, error: (...args) => errors.push(args) },
    ...options,
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, errors, url: `http://127.0.0.1:${server.httpServer.address().port}` };
}

function client(url, { autoConnect = true } = {}) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true, reconnection: false, autoConnect });
  socket.states = [];
  socket.on('state', (s) => socket.states.push(s));
  sockets.push(socket);
  return socket;
}

const connected = (socket) =>
  new Promise((resolve, reject) => {
    if (socket.connected) return resolve();
    socket.once('connect', resolve);
    socket.once('connect_error', reject);
  });

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test(`au-delà de ${MAX_CONNECTIONS_PER_CLIENT} connexions par défaut (ici 3), une adresse est refusée poliment`, async () => {
  const { url } = await startServer({ maxConnectionsPerClient: 3 });
  const first = [client(url), client(url), client(url)];
  await Promise.all(first.map(connected));

  const fourth = client(url);
  const error = await new Promise((resolve) => fourth.once('connect_error', resolve));
  assert.equal(error.message, 'Trop de connexions depuis votre réseau.');
  assert.deepEqual(error.data, { reason: 'trop-de-connexions' });
  assert.equal(fourth.connected, false);

  // Une connexion se ferme : une place se libère.
  first[0].disconnect();
  await delay(100);
  const again = client(url);
  await connected(again);
  assert.equal(again.connected, true);
});

test(`une place tient au plus ${MAX_TABS_PER_SEAT} onglets : le plus ancien laisse la place`, async () => {
  const { server, url } = await startServer();
  const tabs = [client(url)];
  const created = await call(tabs[0], 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true, created.error);
  const reasons = new Map();
  tabs[0].on('disconnect', (reason) => reasons.set(0, reason));
  for (let i = 1; i < 5; i++) {
    const tab = client(url);
    tab.on('disconnect', (reason) => reasons.set(i, reason));
    const resumed = await call(tab, 'room:resume', { code: created.code, token: created.token });
    assert.equal(resumed.ok, true, resumed.error);
    tabs.push(tab);
  }
  await delay(100);
  assert.deepEqual([...reasons], [[0, 'io server disconnect']], 'seul le premier onglet est fermé');
  const room = server.rooms.get(created.code);
  assert.equal(room.connections.get(created.playerId), MAX_TABS_PER_SEAT);
  assert.equal(room.isConnected(created.playerId), true);
  // Le premier onglet n'est plus là ; les quatre autres jouent toujours.
  assert.equal((await call(tabs[4], 'chat:send', { text: 'Toujours là' })).ok, true);
});

test('une action sans effet ne diffuse rien ; un état est calculé une fois par joueur', async () => {
  const { server, url } = await startServer();
  const alice = client(url);
  const bruno = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  assert.equal((await call(bruno, 'room:join', { code: created.code, name: 'Bruno' })).ok, true);
  await delay(50);

  const before = bruno.states.length;
  const same = await call(alice, 'room:settings', { turnSeconds: 0 });
  assert.equal(same.ok, true, same.error);
  await delay(300);
  assert.equal(bruno.states.length, before, 'réglage inchangé : aucun état envoyé');

  assert.equal((await call(alice, 'room:settings', { turnSeconds: 60 })).ok, true);
  await delay(100);
  assert.equal(bruno.states.length, before + 1);
  assert.equal(bruno.states.at(-1).settings.turnSeconds, 60);

  // Deux onglets sur la place d'Alice, un sur celle de Bruno : deux vues calculées, pas trois.
  const second = client(url);
  assert.equal((await call(second, 'room:resume', { code: created.code, token: created.token })).ok, true);
  await delay(50);
  const room = server.rooms.get(created.code);
  const original = room.viewFor.bind(room);
  const asked = [];
  room.viewFor = (id) => {
    asked.push(id);
    return original(id);
  };
  const marks = [alice.states.length, second.states.length];
  assert.equal((await call(bruno, 'chat:send', { text: 'Salut' })).ok, true);
  await delay(100);
  assert.deepEqual(asked.sort(), [created.playerId, bruno.states.at(-1).you].sort());
  assert.equal(alice.states.length, marks[0] + 1);
  assert.equal(second.states.length, marks[1] + 1);
});

test('des données qui ne sont pas du texte sont refusées sans erreur du serveur', async () => {
  const { url, errors } = await startServer();
  const alice = client(url);
  const nested = await call(alice, 'room:create', { name: [[['x']]] });
  assert.equal(nested.ok, false);
  assert.match(nested.error, /pseudo/);
  const objectName = await call(alice, 'room:solo', { name: { toString: 'x' }, level: 'facile' });
  assert.equal(objectName.ok, false);

  const created = await call(alice, 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true);
  const bruno = client(url);
  const badJoin = await call(bruno, 'room:join', { code: [[created.code]], name: 'Bruno' });
  assert.equal(badJoin.reason, 'salon-introuvable');
  const badName = await call(bruno, 'room:join', { code: created.code, name: ['Bruno'] });
  assert.match(badName.error, /pseudo/);
  const badText = await call(alice, 'chat:send', { text: [['bonjour']] });
  assert.deepEqual(badText, { ok: false, error: 'Message vide.' });
  const badSettings = await call(alice, 'room:settings', 'n’importe quoi');
  assert.equal(badSettings.ok, false);
  const badBot = await call(alice, 'room:remove-bot', { botId: { $ne: null } });
  assert.equal(badBot.ok, false);
  assert.deepEqual(errors, [], 'aucune erreur inattendue journalisée');
});

test(`codes devinés : après ${MISS_LIMIT} codes inconnus en 10 minutes, même un bon code est refusé`, () => {
  let now = 1_000_000;
  const manager = new RoomManager({ isWord: () => true, now: () => now });
  const { room } = manager.create('Alice');
  const key = { clientKey: '203.0.113.7' };
  for (let i = 0; i < MISS_LIMIT; i++) {
    assert.throws(() => manager.join(`ZZZ${String(i).padStart(2, '0')}`, `Joueur ${i}`, key), /introuvable/);
  }
  // La limite est vérifiée avant de chercher le salon : elle ne dit pas si le code existe.
  assert.throws(() => manager.join(room.code, 'Bruno', key), /Trop de codes de salon erronés/);
  assert.throws(() => manager.peek(room.code, key), /Trop de codes de salon erronés/);
  assert.throws(() => manager.peek('ZZZZZ', key), /Trop de codes de salon erronés/);
  // Les autres clients ne sont pas touchés, ni la reprise d'une place.
  assert.doesNotThrow(() => manager.join(room.code, 'Chloé', { clientKey: '198.51.100.1' }));
  for (let i = 0; i < 40; i++) assert.throws(() => manager.resume('ZZZZZ', 'jeton'), /n’existe plus/);

  // Dix minutes plus tard, et après le nettoyage, le client peut de nouveau entrer.
  now += MISS_WINDOW_MS;
  manager.sweep();
  assert.equal(manager.misses.size, 0, 'les essais anciens sont oubliés');
  assert.equal(manager.join(room.code, 'Bruno', key).room, room);
  assert.equal(manager.peek(room.code, key), room);
});

test('codes devinés par les sockets : room:peek et room:join partagent le même compte', async () => {
  const { url } = await startServer({ roomOptions: { missLimit: 3 } });
  const alice = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  const guesser = client(url);
  assert.equal((await call(guesser, 'room:peek', { code: 'ZZZZZ' })).reason, 'salon-introuvable');
  assert.equal((await call(guesser, 'room:join', { code: 'YYYYY', name: 'Bob' })).reason, 'salon-introuvable');
  // Un bon code ne compte pas comme une erreur.
  assert.equal((await call(guesser, 'room:peek', { code: created.code })).ok, true);
  assert.equal((await call(guesser, 'room:peek', { code: 'XXXXX' })).reason, 'salon-introuvable');
  const blocked = await call(guesser, 'room:peek', { code: created.code });
  assert.deepEqual(blocked, {
    ok: false,
    error: 'Trop de codes de salon erronés. Réessayez dans quelques minutes.',
    reason: 'trop-de-codes',
  });
  const joinBlocked = await call(guesser, 'room:join', { code: created.code, name: 'Bob' });
  assert.equal(joinBlocked.reason, 'trop-de-codes');
});
