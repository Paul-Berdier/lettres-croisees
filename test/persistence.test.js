import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { io as connect } from 'socket.io-client';
import { RoomManager, SKIP_GRACE_MS, LOBBY_SEAT_MS } from '../src/rooms.js';
import { RoomStore, FORMAT, resolveStateDir, validateRoomData } from '../src/store.js';
import { createGameServer } from '../src/app.js';
import { seededRandom } from '../src/game/random.js';

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'salon-v1.json');
const fixture = () => JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
const FIXTURE_TOKENS = fixture().room.players.map((p) => p.token);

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
    pendingCount: () => pending.size,
  };
}

/** Journal qui garde chaque ligne, pour vérifier qu'aucun secret n'y apparaît. */
function captureLogger() {
  const lines = [];
  const push =
    (level) =>
    (...args) =>
      lines.push({ level, text: args.map((a) => (a instanceof Error ? `${a.message}\n${a.stack}` : String(a))).join(' ') });
  return { lines, info: push('info'), warn: push('warn'), error: push('error'), text: () => lines.map((l) => l.text).join('\n') };
}

function assertNoSecrets(logger, secrets) {
  for (const line of logger.lines) {
    for (const secret of secrets) assert.ok(!line.text.includes(secret), `secret dans le journal : ${line.text}`);
    assert.doesNotMatch(line.text, /\b127\.0\.0\.1\b/, `adresse complète dans le journal : ${line.text}`);
  }
}

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-salons-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const managerOn = (clock, extra = {}) =>
  new RoomManager({ isWord: () => true, now: clock.now, timers: clock.timers, random: seededRandom(11), ...extra });

/** Joue les premières lettres du chevalet sur la ligne centrale (tout mot est accepté). */
function playCenter(room, count = 2) {
  const player = room.game.currentPlayer;
  const placements = player.rack.slice(0, count).map((t, i) => ({
    tileId: t.id,
    row: 7,
    col: 7 + i,
    letter: t.letter === '?' ? 'E' : undefined,
  }));
  return room.play(player.id, placements);
}

/** Partie en cours entre deux joueurs, sauvegardée puis relue comme depuis le disque. */
function savedGame({ turnSeconds = 0, minutesBeforeSave = 10 } = {}) {
  const clock = fakeClock();
  const manager = managerOn(clock);
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.updateSettings(host.id, { turnSeconds });
  room.start(host.id, seededRandom(5));
  clock.advance(minutesBeforeSave * 60_000);
  return { data: JSON.parse(JSON.stringify(room.toJSON())), room, host, guest, clock };
}

const comparable = (view) => ({
  ...view,
  serverTime: undefined,
  turnDeadline: undefined,
  players: view.players.map(({ connected, offlineSince, ...rest }) => rest),
});

test('un salon sauvegardé puis restauré redonne la même vue à chaque joueur', () => {
  const clock = fakeClock();
  const a = managerOn(clock);
  const { room, player: host } = a.create('Hôte');
  const { player: guest } = a.join(room.code, 'Invité');
  room.updateSettings(host.id, { turnSeconds: 120 });
  room.start(host.id, seededRandom(5));
  playCenter(room, 3);
  const exchanger = room.game.currentPlayer;
  room.exchange(exchanger.id, exchanger.rack.slice(0, 2).map((t) => t.id));
  room.addChat(guest.id, 'Bien joué');
  clock.advance(1_000);

  const data = JSON.parse(JSON.stringify(room.toJSON()));
  assert.equal(data.turnRemainingMs, 119_000);
  assert.equal('creatorKey' in data, false);
  assert.equal('offlineSince' in data, false);
  assert.equal('connections' in data, false);

  const boot = fakeClock(clock.now() + 3_600_000);
  const b = managerOn(boot, { random: seededRandom(99) });
  assert.deepEqual(b.restore([data], boot.now()), { restored: 1, failed: [] });
  const copy = b.find(room.code);
  assert.ok(copy);
  for (const id of [host.id, guest.id]) assert.deepEqual(comparable(copy.viewFor(id)), comparable(room.viewFor(id)));
  assert.equal(copy.playerByToken(host.token)?.id, host.id, 'le jeton de reprise est conservé');

  // Le sac garde son ordre : le prochain échange tire les mêmes lettres.
  const current = room.game.currentPlayer;
  const ids = current.rack.slice(0, 3).map((t) => t.id);
  room.exchange(current.id, ids);
  copy.exchange(current.id, ids);
  assert.deepEqual(
    copy.game.player(current.id).rack.map((t) => t.id),
    room.game.player(current.id).rack.map((t) => t.id),
  );

  // Un code déjà ouvert n'est pas restauré une deuxième fois.
  assert.deepEqual(b.restore([data], boot.now()), { restored: 0, failed: [] });
});

test('la restauration refuse une partie dont les données sont incomplètes, sans tout arrêter', () => {
  const { data } = savedGame();
  const broken = { ...structuredClone(data), code: 'ZZZZZ', game: { ...data.game, players: data.game.players.slice(0, 1) } };
  const boot = fakeClock();
  const manager = managerOn(boot);
  const { restored, failed } = manager.restore([broken, data], boot.now());
  assert.equal(restored, 1);
  assert.deepEqual(failed.map((f) => f.code), ['ZZZZZ']);
  assert.equal(manager.find('ZZZZZ'), null);
});

test('après restauration, les délais de grâce repartent du démarrage', () => {
  // Les joueurs sont arrivés 10 minutes avant la sauvegarde : sans remise à zéro au démarrage,
  // le tour de l'absent pourrait être passé tout de suite.
  const { data } = savedGame({ minutesBeforeSave: 10 });
  const boot = fakeClock(5_000_000);
  const manager = managerOn(boot);
  manager.restore([data], boot.now());
  const room = manager.find(data.code);
  const current = room.game.currentPlayer.id;
  const other = room.players.find((p) => p.id !== current).id;
  assert.throws(() => room.skipAbsent(other), /patientez encore 45 s/);
  boot.advance(SKIP_GRACE_MS - 1_000);
  assert.throws(() => room.skipAbsent(other), /patientez encore 1 s/);
  boot.advance(1_000);
  room.skipAbsent(other);
  assert.equal(room.game.history.at(-1).type, 'skip');

  // Salon d'attente : les places ne sont pas libérées avant 3 minutes après le démarrage.
  const clock = fakeClock();
  const before = managerOn(clock);
  const { room: lobby, player: host } = before.create('Hôte');
  before.join(lobby.code, 'Invité');
  clock.advance(10 * 60_000);
  const lobbyData = JSON.parse(JSON.stringify(lobby.toJSON()));
  const boot2 = fakeClock(9_000_000);
  const after = managerOn(boot2);
  after.restore([lobbyData], boot2.now());
  const restored = after.find(lobby.code);
  restored.connect(host.id);
  assert.equal(restored.releaseStaleSeats(), false);
  boot2.advance(LOBBY_SEAT_MS);
  assert.equal(restored.releaseStaleSeats(), false);
  boot2.advance(1);
  assert.equal(restored.releaseStaleSeats(), true);
  assert.deepEqual(restored.players.map((p) => p.id), [host.id]);
});

test('le chronomètre reprend avec au moins 30 s et l’arrêt du serveur n’est pas décompté', () => {
  const { data } = savedGame({ turnSeconds: 60 });
  data.turnRemainingMs = 5_000;
  const savedTurn = data.game.turn;
  const savedCurrent = data.game.players[data.game.currentIndex].id;

  const boot = fakeClock(7_000_000);
  const updates = [];
  const manager = managerOn(boot, { onUpdate: (room) => updates.push(room.code) });
  manager.restore([data], boot.now());
  const room = manager.find(data.code);
  assert.equal(room.turnDeadline, boot.now() + 30_000);
  assert.equal(boot.pendingCount(), 1);

  boot.advance(29_999);
  assert.equal(room.game.turn, savedTurn);
  boot.advance(1);
  assert.deepEqual(
    { type: room.game.history.at(-1).type, turn: room.game.history.at(-1).turn, playerId: room.game.history.at(-1).playerId },
    { type: 'timeout', turn: savedTurn, playerId: savedCurrent },
  );
  assert.equal(room.game.turn, savedTurn + 1);
  assert.deepEqual(updates, [data.code]);
  assert.equal(room.turnDeadline, boot.now() + 60_000, 'le tour suivant a son temps complet');

  // Temps inconnu : tour complet. Temps supérieur à la durée du tour : ramené au tour complet.
  for (const [saved, expected] of [
    [null, 60_000],
    [90_000, 60_000],
    [45_000, 45_000],
  ]) {
    const clock = fakeClock();
    const m = managerOn(clock);
    m.restore([{ ...data, turnRemainingMs: saved }], clock.now());
    assert.equal(m.find(data.code).turnDeadline, clock.now() + expected);
  }
});

test('une partie finie mais encore marquée en cours est restaurée comme terminée, sans chronomètre', () => {
  const { data } = savedGame({ turnSeconds: 60 });
  data.game.status = 'ended';
  data.game.end = { reason: 'resign', finisherId: null, winnerIds: [data.players[0].id] };
  const clock = fakeClock();
  const manager = managerOn(clock);
  manager.restore([data], clock.now());
  const room = manager.find(data.code);
  assert.equal(room.status, 'ended');
  assert.equal(room.turnDeadline, null);
  assert.equal(clock.pendingCount(), 0);
});

/** Fichier de salon valide, construit à partir de la fixture. */
function snapshotDoc(code, { savedAt = fixture().savedAt, status } = {}) {
  const doc = fixture();
  doc.room.code = code;
  doc.savedAt = savedAt;
  if (status === 'lobby') Object.assign(doc.room, { status, game: null, turnRemainingMs: null });
  if (status === 'ended') {
    doc.room.status = 'ended';
    doc.room.game.status = 'ended';
    doc.room.game.end = { reason: 'blocked', finisherId: null, winnerIds: [doc.room.players[0].id] };
  }
  return doc;
}

const writeDoc = (dir, name, doc) =>
  fs.writeFileSync(path.join(dir, name), typeof doc === 'string' ? doc : JSON.stringify(doc));

test('fichiers illisibles, incohérents ou d’un format futur : jamais de plantage', (t) => {
  const dir = tempDir(t);
  const bootNow = fixture().savedAt + 60_000;
  writeDoc(dir, 'AAAAA.json', 'pas du JSON du tout');
  writeDoc(dir, 'BBBBB.json', JSON.stringify(snapshotDoc('BBBBB')).slice(0, 600));
  const brokenTiles = snapshotDoc('CCCCC');
  brokenTiles.room.game.bag.pop();
  writeDoc(dir, 'CCCCC.json', brokenTiles);
  writeDoc(dir, 'DDDDD.json', { ...snapshotDoc('DDDDD'), format: 99 });
  writeDoc(dir, 'EEEEE.json', snapshotDoc('EEEEE'));
  writeDoc(dir, 'EEEEE.json.4242.7.tmp', '{"format":1,"room":');
  writeDoc(dir, 'FFFFF.json', snapshotDoc('GGGGG'));
  writeDoc(dir, 'notes.json', '{}');

  const logger = captureLogger();
  const store = new RoomStore({ dir, logger });
  const result = store.loadAll(bootNow);

  assert.deepEqual(result.rooms.map((r) => r.code), ['EEEEE']);
  assert.equal(result.quarantined, 4);
  assert.equal(result.skipped, 1);
  assert.equal(store.active, true);
  const quarantined = fs.readdirSync(path.join(dir, 'corrompus')).sort();
  assert.deepEqual(
    quarantined.map((name) => name.slice(-10)),
    ['AAAAA.json', 'BBBBB.json', 'CCCCC.json', 'FFFFF.json'],
  );
  assert.ok(fs.existsSync(path.join(dir, 'DDDDD.json')), 'le format futur reste en place');
  assert.ok(fs.existsSync(path.join(dir, 'EEEEE.json')));
  assert.ok(fs.existsSync(path.join(dir, 'notes.json')), 'les fichiers inconnus ne sont pas touchés');
  assert.equal(fs.readdirSync(dir).some((name) => name.endsWith('.tmp')), false, 'les restes .tmp sont supprimés');
  assert.match(logger.text(), /JSON illisible/);
  assert.match(logger.text(), /nombre de lettres/);
  assert.match(logger.text(), /format 99/);
  assertNoSecrets(logger, FIXTURE_TOKENS);
});

test('validation : conservation des lettres, joueurs et réglages', () => {
  const base = fixture().room;
  assert.doesNotThrow(() => validateRoomData(base, 'JEU42'));
  const cases = [
    [/ne correspond pas au nom du fichier/, (r) => (r.code = 'ABCDE')],
    // Une case jouée avec un joker compte comme « ? », pas comme sa lettre.
    [/nombre de lettres . incorrect/, (r) => (r.game.board.flat().find((c) => c && !c.blank).blank = true)],
    [/lettre en double/, (r) => (r.game.bag[0] = { ...r.game.bag[1] })],
    [/nombre de joueurs invalide/, (r) => r.players.push(...r.players.slice(0, 2).map((p, i) => ({ ...p, id: `x${i}`, token: `y${i}` })))],
    [/joueur invalide/, (r) => delete r.players[0].token],
    [/durée de tour invalide/, (r) => (r.settings.turnSeconds = 42)],
    [/inactivité invalide/, (r) => (r.idleMs = -1)],
    [/inactivité invalide/, (r) => (r.idleMs = 'longtemps')],
    [/état du salon invalide/, (r) => (r.status = 'pause')],
    [/plateau invalide/, (r) => r.game.board.pop()],
    [/joueur courant invalide/, (r) => (r.game.currentIndex = 7)],
    [/partie absente/, (r) => (r.game = null)],
    [/salon terminé avec une partie en cours/, (r) => (r.status = 'ended')],
  ];
  for (const [expected, mutate] of cases) {
    const room = structuredClone(base);
    mutate(room);
    assert.throws(() => validateRoomData(room, 'JEU42'), expected);
  }
});

test('les sauvegardes trop anciennes sont supprimées au démarrage', (t) => {
  const dir = tempDir(t);
  const bootNow = 50_000_000_000;
  writeDoc(dir, 'HHHHH.json', snapshotDoc('HHHHH', { savedAt: bootNow - 5 * 3600_000 }));
  writeDoc(dir, 'JJJJJ.json', snapshotDoc('JJJJJ', { savedAt: bootNow - 7 * 3600_000 }));
  writeDoc(dir, 'KKKKK.json', snapshotDoc('KKKKK', { savedAt: bootNow - 31 * 60_000, status: 'lobby' }));
  writeDoc(dir, 'LLLLL.json', snapshotDoc('LLLLL', { savedAt: bootNow - 20 * 60_000, status: 'lobby' }));
  writeDoc(dir, 'MMMMM.json', snapshotDoc('MMMMM', { savedAt: bootNow - 31 * 60_000, status: 'ended' }));
  // L'âge compte l'inactivité déjà écoulée à la sauvegarde, pas seulement la date du fichier :
  // chaque arrêt réécrit tous les salons, même ceux que personne n'utilise plus.
  const idleBefore = (doc, ms) => {
    doc.room.idleMs = ms;
    return doc;
  };
  writeDoc(dir, 'NNNNN.json', idleBefore(snapshotDoc('NNNNN', { savedAt: bootNow - 2 * 3600_000 }), 4.5 * 3600_000));
  writeDoc(dir, 'RRRRR.json', idleBefore(snapshotDoc('RRRRR', { savedAt: bootNow - 3600_000 }), 4 * 3600_000));
  writeDoc(dir, 'SSSSS.json', idleBefore(snapshotDoc('SSSSS', { savedAt: bootNow - 5 * 60_000, status: 'lobby' }), 26 * 60_000));
  // Un fichier sans ce champ compte zéro.
  const noIdle = snapshotDoc('TTTTT', { savedAt: bootNow - 5 * 3600_000 });
  delete noIdle.room.idleMs;
  writeDoc(dir, 'TTTTT.json', noIdle);
  const result = new RoomStore({ dir, logger: captureLogger() }).loadAll(bootNow);
  assert.deepEqual(result.rooms.map((r) => r.code).sort(), ['HHHHH', 'LLLLL', 'RRRRR', 'TTTTT']);
  assert.equal(result.expired, 5);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['HHHHH.json', 'LLLLL.json', 'RRRRR.json', 'TTTTT.json']);
});

test('l’inactivité sauvegardée ne compte que le temps sans joueur connecté, et elle est reprise', () => {
  const clock = fakeClock();
  const manager = managerOn(clock);
  const { room, player: host } = manager.create('Hôte');
  clock.advance(25 * 60_000);
  assert.equal(room.toJSON().idleMs, 25 * 60_000);
  room.connect(host.id);
  clock.advance(25 * 60_000);
  assert.equal(room.toJSON().idleMs, 0, 'un joueur connecté : le salon est en activité');
  room.disconnect(host.id);
  clock.advance(60_000);
  assert.equal(room.toJSON().idleMs, 60_000);

  const data = JSON.parse(JSON.stringify(room.toJSON()));
  const boot = fakeClock(clock.now() + 3_600_000);
  const after = managerOn(boot);
  after.restore([data, { ...data, code: 'ZZZZZ', idleMs: undefined }], boot.now());
  assert.equal(after.find(data.code).updatedAt, boot.now() - 60_000, 'l’arrêt du serveur n’est pas décompté');
  assert.equal(after.find('ZZZZZ').updatedAt, boot.now(), 'sans ce champ, l’inactivité repart de zéro');
});

test('un salon abandonné disparaît après 6 h sans activité, même si le serveur redémarre entre-temps', async (t) => {
  const dir = tempDir(t);
  const clock = fakeClock(1_000_000_000);
  const logger = captureLogger();
  // Démarrage sur le dossier, comme createGameServer : lecture des fichiers puis restauration.
  const boot = () => {
    const store = new RoomStore({ dir, logger, now: clock.now, debounceMs: 5 });
    const loaded = store.loadAll(clock.now());
    const manager = managerOn(clock, { store });
    manager.restore(loaded.rooms, clock.now());
    return { store, manager };
  };
  // Arrêt propre, comme server.close() : chaque salon ouvert est réécrit.
  const stop = async ({ store, manager }) => {
    store.snapshotAll();
    store.closed = true;
    manager.disposeAll();
    await store.drain();
  };

  let server = boot();
  const { room, player: host } = server.manager.create('Hôte');
  server.manager.join(room.code, 'Invité');
  room.start(host.id, seededRandom(5)); // partie sans chronomètre, où personne ne revient
  await server.store.flush();
  const file = path.join(dir, `${room.code}.json`);

  // Un redémarrage toutes les 2 h, avec 1 min d'arrêt : l'inactivité s'additionne.
  for (let restart = 1; restart <= 2; restart++) {
    clock.advance(2 * 3600_000);
    server.manager.sweep();
    assert.ok(server.manager.find(room.code));
    await stop(server);
    clock.advance(60_000);
    server = boot();
    assert.ok(server.manager.find(room.code), `salon restauré au redémarrage ${restart}`);
  }

  clock.advance(2 * 3600_000 - 60_000);
  server.manager.sweep();
  assert.ok(server.manager.find(room.code), '5 h 59 sans activité, arrêts non comptés : le salon reste');
  clock.advance(2 * 60_000);
  server.manager.sweep();
  assert.equal(server.manager.find(room.code), null, 'plus de 6 h sans activité : le salon est supprimé');
  await server.store.drain();
  assert.equal(fs.existsSync(file), false, 'son fichier est effacé');
  await stop(server);
  assertNoSecrets(logger, room.players.map((p) => p.token));
});

test('corrompus/ ne garde que les 20 fichiers les plus récents', (t) => {
  const dir = tempDir(t);
  const quarantine = path.join(dir, 'corrompus');
  fs.mkdirSync(quarantine);
  for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(quarantine, `2000-01-01T00-00-${String(i).padStart(2, '0')}-000Z-NNNNN.json`), '');
  writeDoc(dir, 'PPPPP.json', '{');
  new RoomStore({ dir, logger: captureLogger() }).loadAll(Date.now());
  const kept = fs.readdirSync(quarantine).sort();
  assert.equal(kept.length, 20);
  assert.ok(kept.at(-1).endsWith('PPPPP.json'));
  assert.ok(!kept.includes('2000-01-01T00-00-00-000Z-NNNNN.json'));
});

test('migrations : un ancien format est converti, une migration manquante met le fichier de côté', (t) => {
  const dir = tempDir(t);
  writeDoc(dir, 'QQQQQ.json', snapshotDoc('QQQQQ'));
  const migrated = new RoomStore({
    dir,
    logger: captureLogger(),
    format: 2,
    migrations: { 1: (room) => ({ ...room, settings: { ...room.settings, turnSeconds: 60 } }) },
  }).loadAll(fixture().savedAt);
  assert.equal(migrated.rooms[0].settings.turnSeconds, 60);

  const missing = new RoomStore({ dir, logger: captureLogger(), format: 2, migrations: {} }).loadAll(fixture().savedAt);
  assert.deepEqual(missing.rooms, []);
  assert.equal(missing.quarantined, 1);
});

test('la sauvegarde de référence salon-v1.json se charge toujours', (t) => {
  const doc = fixture();
  assert.equal(doc.format, FORMAT);
  const dir = tempDir(t);
  fs.copyFileSync(FIXTURE, path.join(dir, 'JEU42.json'));
  const store = new RoomStore({ dir, logger: captureLogger() });
  const loaded = store.loadAll(doc.savedAt + 60_000);
  assert.equal(loaded.rooms.length, 1);
  assert.equal(loaded.quarantined, 0);

  const clock = fakeClock(doc.savedAt + 60_000);
  const manager = managerOn(clock);
  assert.equal(manager.restore(loaded.rooms, clock.now()).restored, 1);
  const room = manager.find('JEU42');
  const saved = room.toJSON(clock.now());
  for (const key of Object.keys(doc.room).filter((k) => k !== 'turnRemainingMs')) {
    assert.deepEqual(saved[key], doc.room[key], `champ ${key}`);
  }
  assert.equal(room.turnDeadline, clock.now() + doc.room.turnRemainingMs);
  const view = room.viewFor('joueur-alice');
  assert.equal(view.game.rack.length, 7);
  assert.equal(view.game.bagCount, doc.room.game.bag.length);
  // La partie continue normalement.
  room.pass(room.game.currentPlayer.id);
  assert.equal(room.game.history.at(-1).type, 'pass');
});

test('un salon supprimé par le nettoyage efface son fichier', async (t) => {
  const dir = tempDir(t);
  const store = new RoomStore({ dir, logger: captureLogger(), debounceMs: 5 });
  store.loadAll();
  const clock = fakeClock();
  const manager = managerOn(clock, { store });
  const { room } = manager.create('Hôte');
  await store.flush();
  const file = path.join(dir, `${room.code}.json`);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.format, FORMAT);
  assert.equal(saved.final, false);
  assert.equal(saved.room.players[0].name, 'Hôte');

  clock.advance(31 * 60_000);
  manager.sweep();
  await store.drain();
  assert.equal(fs.existsSync(file), false);

  const { room: solo, player } = manager.create('Solo');
  await store.flush();
  const soloFile = path.join(dir, `${solo.code}.json`);
  assert.ok(fs.existsSync(soloFile));
  manager.discardIfAbandoned(solo, player.id);
  await store.drain();
  assert.equal(fs.existsSync(soloFile), false);
});

test('écritures regroupées, dans l’ordre, et ignorées après l’arrêt', async (t) => {
  const dir = tempDir(t);
  const store = new RoomStore({ dir, logger: captureLogger(), debounceMs: 10 });
  store.loadAll();
  let value = 0;
  let calls = 0;
  store.attach(
    (code) => {
      calls += 1;
      return { code, value };
    },
    () => ['RSTUV'],
  );
  const read = () => JSON.parse(fs.readFileSync(path.join(dir, 'RSTUV.json'), 'utf8'));

  for (let i = 0; i < 5; i++) store.markDirty('RSTUV');
  await new Promise((resolve) => setTimeout(resolve, 60));
  await store.drain();
  assert.equal(calls, 1, 'cinq modifications, une seule écriture');

  // Plusieurs écritures en vol : la plus récente gagne toujours.
  for (value = 1; value <= 4; value++) {
    store.markDirty('RSTUV');
    store.flush();
  }
  await store.drain();
  assert.equal(read().room.value, 4);
  assert.ok(store.stats().derniere);

  assert.equal(store.snapshotAll(), 1);
  await store.drain();
  assert.equal(read().final, true);

  store.closed = true;
  store.markDirty('RSTUV');
  assert.equal(store.dirty.size, 0);
  assert.equal(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')).length, 0);
});

test('sauvegarde d’urgence synchrone des salons modifiés', (t) => {
  const dir = tempDir(t);
  const store = new RoomStore({ dir, logger: captureLogger(), debounceMs: 60_000 });
  store.loadAll();
  const clock = fakeClock();
  const manager = managerOn(clock, { store });
  const { room } = manager.create('Hôte');
  assert.equal(store.flushSync(), 1);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, `${room.code}.json`), 'utf8'));
  assert.equal(saved.room.code, room.code);
  assert.equal(store.timer, null);
});

test('une erreur d’écriture est comptée, journalisée une fois, et la partie continue', async (t) => {
  const dir = tempDir(t);
  const logger = captureLogger();
  const store = new RoomStore({ dir, logger });
  store.loadAll();
  const clock = fakeClock();
  const manager = managerOn(clock, { store });
  fs.rmSync(dir, { recursive: true, force: true });
  const { room, player } = manager.create('Hôte');
  await store.flush();
  room.addChat(player.id, 'Toujours là');
  await store.flush();
  assert.equal(store.stats().erreurs, 2);
  assert.equal(store.stats().active, true);
  assert.equal(logger.lines.filter((l) => l.level === 'error').length, 1);
  assert.match(logger.lines[0].text, /La partie continue en mémoire/);
  assert.equal(room.chat.length, 1);
  assertNoSecrets(logger, [player.token]);
});

test('dossier inaccessible : la sauvegarde se désactive avec un seul message', (t) => {
  const dir = tempDir(t);
  const notADir = path.join(dir, 'fichier');
  fs.writeFileSync(notADir, '');
  const logger = captureLogger();
  const store = new RoomStore({ dir: path.join(notADir, 'salons'), logger });
  assert.deepEqual(store.loadAll(), { rooms: [], quarantined: 0, skipped: 0, expired: 0 });
  assert.equal(store.active, false);
  assert.equal(logger.lines.length, 1);
  assert.match(logger.lines[0].text, /Sauvegarde désactivée/);
  store.markDirty('ABCDE');
  assert.equal(store.dirty.size, 0);
  assert.equal(store.snapshotAll(), 0);
  assert.deepEqual(store.stats(), { active: false, derniere: null, erreurs: 0 });
});

test('dossier de sauvegarde : STATE_DIR, sinon le volume Railway, sinon rien', () => {
  assert.equal(resolveStateDir({}), null);
  assert.equal(resolveStateDir({ STATE_DIR: '  ' }), null);
  assert.equal(resolveStateDir({ RAILWAY_VOLUME_MOUNT_PATH: '/data' }), path.join('/data', 'salons'));
  assert.equal(resolveStateDir({ STATE_DIR: 'etat', RAILWAY_VOLUME_MOUNT_PATH: '/data' }), path.resolve('etat'));
});

test('/health annonce la version et l’état de la sauvegarde, sans nombre de salons ni cache', async (t) => {
  const previous = process.env.RAILWAY_GIT_COMMIT_SHA;
  t.after(() => {
    if (previous === undefined) delete process.env.RAILWAY_GIT_COMMIT_SHA;
    else process.env.RAILWAY_GIT_COMMIT_SHA = previous;
  });
  const dictionary = { has: () => true, size: 3 };
  const dir = tempDir(t);
  for (const store of [null, new RoomStore({ dir, logger: captureLogger() })]) {
    const server = createGameServer({ dictionary, logger: captureLogger(), store, shutdownNoticeMs: 0 });
    await new Promise((resolve) => server.httpServer.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.httpServer.address().port}/health`;
    delete process.env.RAILWAY_GIT_COMMIT_SHA;
    const local = await fetch(url);
    assert.equal(local.status, 200);
    assert.equal(local.headers.get('cache-control'), 'no-store');
    const body = await local.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.version, 'local');
    assert.equal(body.mots, 3);
    assert.equal('salons' in body, false);
    if (store) assert.deepEqual(body.sauvegarde, { active: true, derniere: null, erreurs: 0 });
    else assert.deepEqual(body.sauvegarde, { active: false });
    process.env.RAILWAY_GIT_COMMIT_SHA = '0123456789abcdef';
    assert.equal((await (await fetch(url)).json()).version, '0123456');
    await server.close();
  }
});

const call = (socket, event, payload = {}) => new Promise((resolve) => socket.emit(event, payload, resolve));

test('les parties reprennent après un redémarrage du serveur sur le même dossier', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-salons-'));
  const logger = captureLogger();
  const dictionary = { has: () => true, size: 1 };
  const servers = [];
  const sockets = [];
  t.after(async () => {
    for (const s of sockets) s.disconnect();
    for (const s of servers) await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const startServer = async (port) => {
    const store = new RoomStore({ dir, logger, debounceMs: 20 });
    const server = createGameServer({ dictionary, random: seededRandom(7), logger, store, shutdownNoticeMs: 50 });
    servers.push(server);
    await new Promise((resolve) => server.httpServer.listen(port, '127.0.0.1', resolve));
    return server;
  };
  const client = (url) => {
    const socket = connect(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnectionDelay: 100,
      reconnectionDelayMax: 200,
    });
    socket.states = [];
    socket.events = [];
    socket.on('state', (s) => socket.states.push(s));
    socket.on('serveur:arret', () => socket.events.push('arret'));
    socket.on('disconnect', () => socket.events.push('disconnect'));
    sockets.push(socket);
    return socket;
  };
  const nextState = (socket, predicate) =>
    new Promise((resolve) => {
      const found = socket.states.findLast(predicate);
      if (found) return resolve(found);
      const handler = (s) => {
        if (predicate(s)) {
          socket.off('state', handler);
          resolve(s);
        }
      };
      socket.on('state', handler);
    });

  const a = await startServer(0);
  const port = a.httpServer.address().port;
  const url = `http://127.0.0.1:${port}`;
  const alice = client(url);
  const bob = client(url);
  const created = await call(alice, 'room:create', { name: 'Alice' });
  assert.equal(created.ok, true, created.error);
  const joined = await call(bob, 'room:join', { code: created.code, name: 'Bob' });
  assert.equal(joined.ok, true, joined.error);
  assert.equal((await call(alice, 'room:settings', { turnSeconds: 120 })).ok, true);
  assert.equal((await call(alice, 'room:start')).ok, true);

  const started = await nextState(alice, (s) => s.status === 'playing');
  const [current] = started.game.currentPlayerId === created.playerId ? [alice] : [bob];
  const currentState = await nextState(current, (s) => s.status === 'playing');
  const placements = currentState.game.rack.slice(0, 2).map((tile, i) => ({
    tileId: tile.id,
    row: 7,
    col: 7 + i,
    letter: tile.letter === '?' ? 'E' : undefined,
  }));
  const played = await call(current, 'game:play', { placements });
  assert.equal(played.ok, true, played.error);
  const before = {
    alice: await nextState(alice, (s) => s.game?.history.length === 1),
    bob: await nextState(bob, (s) => s.game?.history.length === 1),
  };

  // Le vrai client renvoie room:resume à chaque reconnexion.
  const resumeOnReconnect = (socket, session) =>
    new Promise((resolve) => {
      socket.once('connect', () => socket.emit('room:resume', { code: session.code, token: session.token }, resolve));
    });
  const resumed = [resumeOnReconnect(alice, created), resumeOnReconnect(bob, joined)];
  const aliceDown = new Promise((resolve) => alice.once('disconnect', resolve));

  await a.close();
  await aliceDown;
  assert.deepEqual(alice.events, ['arret', 'disconnect']);
  const file = JSON.parse(fs.readFileSync(path.join(dir, `${created.code}.json`), 'utf8'));
  assert.equal(file.final, true);
  alice.states = [];
  bob.states = [];

  const b = await startServer(port);
  assert.ok(b.rooms.find(created.code), 'le salon est restauré au démarrage');
  for (const result of await Promise.all(resumed)) assert.equal(result.ok, true, result.error);

  for (const [socket, previous] of [
    [alice, before.alice],
    [bob, before.bob],
  ]) {
    const state = await nextState(socket, (s) => s.code === created.code && s.game);
    assert.equal(state.status, 'playing');
    assert.deepEqual(state.game.board, previous.game.board);
    assert.deepEqual(state.game.rack.map((t) => t.id), previous.game.rack.map((t) => t.id));
    assert.equal(state.game.bagCount, previous.game.bagCount);
    assert.deepEqual(state.game.players.map((p) => p.score), previous.game.players.map((p) => p.score));
    assert.equal(state.game.currentPlayerId, previous.game.currentPlayerId);
    assert.ok(state.turnDeadline - state.serverTime >= 29_000, 'le tour en cours garde au moins 30 s');
  }

  const text = logger.text();
  assert.match(text, /1 salons restaurés, 0 mis de côté/);
  assert.match(text, /arrêt : 1 salons sauvegardés en \d+ ms/);
  assertNoSecrets(logger, [created.token, joined.token]);
});
