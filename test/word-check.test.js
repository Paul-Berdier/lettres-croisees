// « Ce mot existe ? » : réponse du dictionnaire, réglage de l'hôte appliqué pendant la partie,
// limite par connexion, et réglages du salon changés un par un.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer, WORD_CHECK_LIMIT } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { RoomManager, Room, DEFAULT_SETTINGS } from '../src/rooms.js';
import { validateRoomData } from '../src/store.js';

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

const WORDS = ['pêche', 'péché', 'pèche', 'pêché', 'maison', 'chat'];

async function startServer(options = {}) {
  const server = createGameServer({
    dictionary: buildDictionary(WORDS),
    logger: { info() {}, warn() {}, error() {} },
    ...options,
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { server, url: `http://127.0.0.1:${server.httpServer.address().port}` };
}

function client(url) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test('word:check donne la réponse du dictionnaire et les graphies accentuées', async () => {
  const { url } = await startServer();
  const alice = client(url);
  const outside = await call(alice, 'word:check', { word: 'maison' });
  assert.deepEqual(outside, { ok: false, error: 'Vous n’êtes dans aucun salon.' });

  assert.equal((await call(alice, 'room:create', { name: 'Alice' })).ok, true);
  assert.deepEqual(await call(alice, 'word:check', { word: 'peche' }), {
    ok: true,
    result: { word: 'PECHE', valid: true, forms: ['péché', 'pèche', 'pêche', 'pêché'] },
  });
  assert.deepEqual(await call(alice, 'word:check', { word: ' Maison ' }), {
    ok: true,
    result: { word: 'MAISON', valid: true, forms: ['maison'] },
  });
  assert.deepEqual((await call(alice, 'word:check', { word: 'zorglub' })).result, { word: 'ZORGLUB', valid: false, forms: ['zorglub'] });
  // Pas un mot jouable : la réponse le dit, sans erreur du serveur.
  assert.deepEqual((await call(alice, 'word:check', { word: 'pomme de terre' })).result, { word: null, valid: false, forms: [] });
  assert.deepEqual((await call(alice, 'word:check', { word: [['chat']] })).result, { word: null, valid: false, forms: [] });
});

test('l’hôte peut interdire la vérification pendant la partie ; elle revient à la fin', async () => {
  const { url } = await startServer();
  const alice = client(url);
  const bruno = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  await call(bruno, 'room:join', { code: created.code, name: 'Bruno' });
  const notHost = await call(bruno, 'room:settings', { wordCheck: false });
  assert.match(notHost.error, /hôte/);
  assert.equal((await call(alice, 'room:settings', { wordCheck: false })).ok, true);
  // Au salon d'attente, on peut encore vérifier un mot.
  assert.equal((await call(bruno, 'word:check', { word: 'chat' })).ok, true);

  assert.equal((await call(alice, 'room:start')).ok, true);
  for (const socket of [alice, bruno]) {
    assert.deepEqual(await call(socket, 'word:check', { word: 'chat' }), {
      ok: false,
      error: 'La vérification des mots est désactivée pour cette partie.',
    });
  }
  assert.equal((await call(bruno, 'game:resign')).ok, true);
  const after = await call(bruno, 'word:check', { word: 'chat' });
  assert.equal(after.ok, true, 'partie finie : on peut vérifier les mots joués');
});

test(`au-delà de ${WORD_CHECK_LIMIT} vérifications en 10 s, la connexion doit patienter`, async () => {
  const { url } = await startServer();
  const alice = client(url);
  await call(alice, 'room:create', { name: 'Alice' });
  const replies = await Promise.all(Array.from({ length: WORD_CHECK_LIMIT + 1 }, () => call(alice, 'word:check', { word: 'chat' })));
  assert.equal(replies.filter((r) => r.ok).length, WORD_CHECK_LIMIT);
  assert.deepEqual(replies.at(-1), { ok: false, error: 'Trop de vérifications d’affilée. Patientez quelques secondes.' });
  // Les autres actions ne sont pas touchées.
  assert.equal((await call(alice, 'chat:send', { text: 'Bonjour' })).ok, true);
});

test('sans recherche dans le dictionnaire, la vérification est indisponible', async () => {
  const { url } = await startServer({ dictionary: { has: () => true, size: 1 } });
  const alice = client(url);
  await call(alice, 'room:create', { name: 'Alice' });
  assert.deepEqual(await call(alice, 'word:check', { word: 'chat' }), { ok: false, error: 'La vérification des mots n’est pas disponible.' });
});

test('réglages : chaque réglage fourni est vérifié, les autres restent, un réglage inchangé ne modifie rien', () => {
  const manager = new RoomManager({ isWord: () => true });
  const { room, player } = manager.create('Alice');
  assert.deepEqual(room.settings, { turnSeconds: 0, wordCheck: true });
  assert.deepEqual(DEFAULT_SETTINGS, { turnSeconds: 0, wordCheck: true });

  assert.equal(room.updateSettings(player.id, { turnSeconds: 60 }), true);
  assert.deepEqual(room.settings, { turnSeconds: 60, wordCheck: true });
  assert.equal(room.updateSettings(player.id, { wordCheck: false }), true);
  assert.deepEqual(room.settings, { turnSeconds: 60, wordCheck: false });
  assert.equal(room.updateSettings(player.id, { turnSeconds: '120', wordCheck: true }), true);
  assert.deepEqual(room.settings, { turnSeconds: 120, wordCheck: true });

  assert.throws(() => room.updateSettings(player.id, { turnSeconds: 42 }), /Durée de tour invalide/);
  assert.throws(() => room.updateSettings(player.id, { wordCheck: 'non' }), /autorisée ou interdite/);
  assert.throws(() => room.updateSettings(player.id, { turnSeconds: 60, wordCheck: 1 }), /autorisée ou interdite/);
  assert.deepEqual(room.settings, { turnSeconds: 120, wordCheck: true }, 'un réglage refusé ne change rien');
  assert.throws(() => room.updateSettings(player.id, {}), /Aucun réglage/);
  assert.throws(() => room.updateSettings(player.id, { couleur: 'bleu' }), /Aucun réglage/);

  const version = room.version;
  assert.equal(room.updateSettings(player.id, { turnSeconds: 120 }), false);
  assert.equal(room.updateSettings(player.id, { turnSeconds: 120, wordCheck: true }), false);
  assert.equal(room.version, version, 'rien n’a changé : le salon n’est pas modifié');
});

test('sauvegarde : wordCheck n’est écrit que s’il est interdit, et vaut « autorisé » par défaut', () => {
  const manager = new RoomManager({ isWord: () => true });
  const { room, player } = manager.create('Alice');
  const deps = { isWord: () => true, now: () => 0, timers: { set() {}, clear() {} } };
  assert.deepEqual(room.toJSON().settings, { turnSeconds: 0 });
  assert.equal(Room.fromJSON(room.toJSON(), deps).settings.wordCheck, true);

  room.updateSettings(player.id, { wordCheck: false });
  const data = room.toJSON();
  assert.deepEqual(data.settings, { turnSeconds: 0, wordCheck: false });
  assert.doesNotThrow(() => validateRoomData(data, room.code));
  assert.deepEqual(Room.fromJSON(data, deps).settings, { turnSeconds: 0, wordCheck: false });
  assert.throws(() => validateRoomData({ ...data, settings: { turnSeconds: 0, wordCheck: 'oui' } }, room.code), /vérification des mots/);
});
