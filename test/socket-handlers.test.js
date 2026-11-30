// Gestionnaires Socket.IO peu couverts : limites de débit, erreur inattendue, et actions de
// partie (échange, abandon, tour d'un absent, retour au salon) diffusées à tous les joueurs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { seededRandom } from '../src/game/random.js';
import { SKIP_GRACE_MS } from '../src/rooms.js';

const servers = [];
const clients = [];
const quiet = { info() {}, error() {} };
const roomOptions = { createLimit: 1000, openLobbyLimit: 1000 };

async function startServer(options) {
  const server = createGameServer({ random: seededRandom(11), logger: quiet, ...options });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  server.url = `http://127.0.0.1:${server.httpServer.address().port}`;
  servers.push(server);
  return server;
}

let server;
let clock = 1_700_000_000_000;

before(async () => {
  server = await startServer({
    dictionary: buildDictionary(['chat', 'la']),
    roomOptions: { ...roomOptions, now: () => clock },
  });
});

after(async () => {
  for (const c of clients) c.disconnect();
  for (const s of servers) {
    await s.close();
    await new Promise((resolve) => s.httpServer.close(resolve));
  }
});

function client(target = server) {
  const socket = connect(target.url, { transports: ['websocket'], forceNew: true });
  socket.states = [];
  socket.on('state', (s) => socket.states.push(s));
  clients.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

/**
 * Dernier état reçu par cette connexion qui vérifie `predicate`, ou le prochain à arriver.
 * `since` ignore les états reçus avant cet indice de `socket.states` (par exemple ceux d'avant
 * une action). Échoue au bout de `timeoutMs` au lieu de bloquer la suite de tests.
 */
const nextState = (socket, predicate, { since = 0, timeoutMs = 5000 } = {}) =>
  new Promise((resolve, reject) => {
    const found = socket.states.slice(since).findLast(predicate);
    if (found) return resolve(found);
    let timer;
    const handler = (s) => {
      if (predicate(s)) {
        clearTimeout(timer);
        socket.off('state', handler);
        resolve(s);
      }
    };
    timer = setTimeout(() => {
      socket.off('state', handler);
      reject(new Error(`Aucun état attendu reçu en ${timeoutMs} ms.`));
    }, timeoutMs);
    socket.on('state', handler);
  });

const RATE_LIMITED = /Trop d’actions/;

/** Salon lancé avec ces joueurs ; renvoie les sockets et l'état de départ de chacun. */
async function startedRoom(names, target = server) {
  const sockets = names.map(() => client(target));
  const created = await call(sockets[0], 'room:create', { name: names[0] });
  assert.equal(created.ok, true, created.error);
  const ids = [created.playerId];
  const tokens = new Map([[created.playerId, created.token]]);
  for (let i = 1; i < names.length; i++) {
    const joined = await call(sockets[i], 'room:join', { code: created.code, name: names[i] });
    assert.equal(joined.ok, true, joined.error);
    ids.push(joined.playerId);
    tokens.set(joined.playerId, joined.token);
  }
  const started = await call(sockets[0], 'room:start');
  assert.equal(started.ok, true, started.error);
  const states = await Promise.all(sockets.map((s) => nextState(s, (v) => v.status === 'playing')));
  const byId = new Map(ids.map((id, i) => [id, sockets[i]]));
  return { code: created.code, sockets, ids, states, byId, tokens };
}

/** Lettre jouable pour un jeton du chevalet (un joker reçoit un A). */
const placed = (tile, row, col) => ({ tileId: tile.id, row, col, letter: tile.letter === '?' ? 'A' : tile.letter });

test('au-delà de 60 actions en 10 s, le serveur refuse poliment', async () => {
  const { sockets, states } = await startedRoom(['Rapide', 'Lent']);
  const guest = sockets[1];
  const placements = [placed(states[1].game.rack[0], 7, 7)];

  // L'invité a déjà envoyé room:join : 59 aperçus atteignent la limite de 60.
  const replies = await Promise.all(Array.from({ length: 61 }, () => call(guest, 'game:preview', { placements })));
  assert.equal(replies.at(-1).ok, false);
  assert.match(replies.at(-1).error, RATE_LIMITED);
  assert.equal(replies.filter((r) => RATE_LIMITED.test(r.error ?? '')).length, 2);
  assert.equal(replies[0].ok, true, replies[0].error);
  assert.equal(replies[0].preview.valid, false);

  // Les autres connexions ne sont pas touchées.
  const other = await call(sockets[0], 'game:preview', { placements: [] });
  assert.doesNotMatch(other.error ?? '', RATE_LIMITED);
});

test('la discussion est limitée à 8 messages en 10 s', async () => {
  const chatty = client();
  const created = await call(chatty, 'room:create', { name: 'Bavard' });
  assert.equal(created.ok, true, created.error);
  const replies = [];
  for (let i = 1; i <= 9; i++) replies.push(await call(chatty, 'chat:send', { text: `message ${i}` }));
  assert.deepEqual(
    replies.slice(0, 8).map((r) => r.ok),
    Array(8).fill(true),
  );
  assert.equal(replies[8].ok, false);
  assert.match(replies[8].error, RATE_LIMITED);
  const state = await nextState(chatty, (s) => s.chat.length === 8);
  assert.equal(state.chat.at(-1).text, 'message 8');
});

test('une erreur imprévue renvoie un message générique et est journalisée une fois', async () => {
  const errors = [];
  const broken = await startServer({
    dictionary: {
      has() {
        throw new Error('dictionnaire en panne');
      },
      size: 0,
    },
    logger: { info() {}, error: (...args) => errors.push(args) },
    roomOptions,
  });
  const { sockets, states } = await startedRoom(['Une', 'Deux'], broken);
  const [first, second] = states[0].game.rack;
  const reply = await call(sockets[0], 'game:preview', { placements: [placed(first, 7, 7), placed(second, 7, 8)] });
  assert.deepEqual(reply, { ok: false, error: 'Erreur inattendue du serveur.' });
  assert.equal(errors.length, 1);
  assert.equal(errors[0][0], '[game:preview]');
  assert.match(errors[0][1].message, /dictionnaire en panne/);
});

test('échange, tour d’un absent, abandon et retour au salon sont diffusés à tous', async () => {
  const { code, sockets, ids, states, byId, tokens } = await startedRoom(['Ana', 'Bea', 'Cid']);
  const others = (id) => sockets.filter((s) => s !== byId.get(id));
  const lastEntry = (s) => s.game?.history.at(-1);

  // Échange de deux lettres par le joueur qui a la main.
  const firstId = states[0].game.currentPlayerId;
  const firstState = states[ids.indexOf(firstId)];
  const tileIds = firstState.game.rack.slice(0, 2).map((t) => t.id);
  const exchanged = await call(byId.get(firstId), 'game:exchange', { tileIds });
  assert.equal(exchanged.ok, true, exchanged.error);
  for (const s of sockets) {
    const view = await nextState(s, (v) => lastEntry(v)?.type === 'exchange');
    assert.equal(lastEntry(view).count, 2);
    assert.notEqual(view.game.currentPlayerId, firstId);
  }
  const mine = await nextState(byId.get(firstId), (v) => lastEntry(v)?.type === 'exchange');
  assert.equal(mine.game.rack.length, 7);
  assert.equal(mine.game.rack.filter((t) => tileIds.includes(t.id)).length, 0);

  // Le joueur suivant se déconnecte : après le délai de grâce, un autre passe son tour.
  const absentId = mine.game.currentPlayerId;
  const [helper, witness] = others(absentId);
  byId.get(absentId).disconnect();
  await nextState(helper, (v) => v.players.some((p) => p.id === absentId && !p.connected));
  const tooSoon = await call(helper, 'game:skip-absent');
  assert.equal(tooSoon.ok, false);
  assert.match(tooSoon.error, /patientez/);
  clock += SKIP_GRACE_MS + 1000;
  const skipped = await call(helper, 'game:skip-absent');
  assert.equal(skipped.ok, true, skipped.error);
  for (const s of [helper, witness]) {
    const view = await nextState(s, (v) => lastEntry(v)?.type === 'skip');
    assert.equal(lastEntry(view).playerId, absentId);
    assert.notEqual(view.game.currentPlayerId, absentId);
  }

  // Un abandon laisse deux joueurs en lice : la partie continue.
  const witnessId = ids[sockets.indexOf(witness)];
  const resigned = await call(witness, 'game:resign');
  assert.equal(resigned.ok, true, resigned.error);
  const afterResign = await nextState(helper, (v) => lastEntry(v)?.type === 'resign');
  assert.equal(afterResign.status, 'playing');
  assert.equal(afterResign.game.players.find((p) => p.id === witnessId).resigned, true);

  // Un second abandon termine la partie : l'absent, seul en lice, l'emporte.
  const last = await call(helper, 'game:resign');
  assert.equal(last.ok, true, last.error);
  const ended = await nextState(witness, (v) => v.status === 'ended');
  assert.equal(ended.game.end.reason, 'resign');
  assert.deepEqual(ended.game.end.winnerIds, [absentId]);

  // L'absent revient avec son jeton, puis l'hôte ramène tout le monde au salon.
  const back = client();
  const resumed = await call(back, 'room:resume', { code, token: tokens.get(absentId) });
  assert.equal(resumed.ok, true, resumed.error);
  byId.set(absentId, back);
  const hostId = ids[0];
  const notHost = byId.get(ids.find((id) => id !== hostId));
  const refused = await call(notHost, 'room:lobby');
  assert.equal(refused.ok, false);
  assert.match(refused.error, /hôte/);
  // Seuls comptent les états reçus après la demande : ceux d'avant le lancement avaient déjà
  // le statut « lobby », sans partie et avec les trois joueurs.
  const marks = new Map(ids.map((id) => [id, byId.get(id).states.length]));
  const lobbyReply = await call(byId.get(hostId), 'room:lobby');
  assert.equal(lobbyReply.ok, true, lobbyReply.error);
  for (const id of ids) {
    const socket = byId.get(id);
    const view = await nextState(socket, (v) => v.status === 'lobby', { since: marks.get(id) });
    assert.equal(view.game, null);
    assert.equal(view.players.length, 3);
    // Garde-fou : cet état arrive bien après la fin de partie reçue par la même connexion.
    const endedAt = socket.states.findLastIndex((v) => v.status === 'ended');
    assert.ok(endedAt >= 0, 'la fin de partie aurait dû être reçue');
    assert.ok(socket.states.indexOf(view) > endedAt, 'le retour au salon doit suivre la fin de partie');
  }
});
