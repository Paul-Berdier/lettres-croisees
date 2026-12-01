// Mots refusés : quand un joueur appuie sur « Jouer » avec un mot absent du dictionnaire, le
// mot est noté dans le journal (pour compléter data/ajouts.txt), sans rien d'autre.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { io as connect } from 'socket.io-client';
import { createGameServer } from '../src/app.js';
import { buildDictionary } from '../src/dictionary.js';
import { seededRandom } from '../src/game/random.js';

const servers = [];
const sockets = [];
after(async () => {
  for (const s of sockets) s.disconnect();
  for (const s of servers) await s.close();
});

function client(url) {
  const socket = connect(url, { transports: ['websocket'], forceNew: true });
  sockets.push(socket);
  return socket;
}

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test('un mot refusé au moment de jouer est noté une fois ; l’aperçu ne note rien', async () => {
  const lines = [];
  const server = createGameServer({
    dictionary: buildDictionary(['chat', 'la']),
    random: seededRandom(7),
    logger: { info: (line) => lines.push(['info', line]), warn: (line) => lines.push(['warn', line]), error: (...args) => lines.push(['error', args]) },
  });
  await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const url = `http://127.0.0.1:${server.httpServer.address().port}`;

  const alice = client(url);
  const bruno = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  await call(bruno, 'room:join', { code: created.code, name: 'Bruno' });
  assert.equal((await call(alice, 'room:start')).ok, true);

  const room = server.rooms.get(created.code);
  const player = room.game.currentPlayer;
  const socket = player.id === created.playerId ? alice : bruno;
  const other = socket === alice ? bruno : alice;
  player.rack = [...'ZORGLUB'].map((letter, i) => ({ id: `z${i}`, letter }));
  const placements = [0, 1, 2, 3, 4, 5, 6].map((i) => ({ tileId: `z${i}`, row: 7, col: 4 + i }));
  const before = () => lines.filter(([, line]) => typeof line === 'string' && line.startsWith('Mot refusé')).length;
  const logged = before();

  // L'aperçu (envoyé à chaque lettre posée) ne note rien.
  const preview = await call(socket, 'game:preview', { placements });
  assert.equal(preview.ok, true);
  assert.equal(preview.preview.valid, false);
  assert.equal(before(), logged);

  // « Jouer » : la réponse est la même qu'avant, et une seule ligne est notée.
  const played = await call(socket, 'game:play', { placements });
  assert.deepEqual(played, { ok: false, error: 'Mot absent du dictionnaire : ZORGLUB', invalidWords: ['ZORGLUB'] });
  const refused = lines.filter(([, line]) => typeof line === 'string' && line.startsWith('Mot refusé'));
  assert.deepEqual(refused, [['info', 'Mot refusé : ZORGLUB']]);
  // Pas de pseudo, de code de salon ni d'adresse dans cette ligne.
  for (const secret of ['Alice', 'Bruno', created.code, '127.0.0.1']) assert.ok(!refused[0][1].includes(secret));

  // Les autres refus (pas son tour, lettres mal placées) ne sont pas des mots refusés.
  await call(other, 'game:play', { placements });
  await call(socket, 'game:play', { placements: [{ tileId: 'z0', row: 0, col: 0 }, { tileId: 'z1', row: 5, col: 5 }] });
  assert.equal(lines.filter(([, line]) => typeof line === 'string' && line.startsWith('Mot refusé')).length, 1);
  assert.equal(lines.filter(([level]) => level === 'error').length, 0);
});
