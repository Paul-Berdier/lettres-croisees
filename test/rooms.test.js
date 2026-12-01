import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager, cleanName, SKIP_GRACE_MS, LOBBY_SEAT_MS, OPEN_LOBBY_LIMIT, CREATE_LIMIT } from '../src/rooms.js';
import { seededRandom } from '../src/game/random.js';

function fakeClock() {
  let now = 1_000_000;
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

const setup = () => {
  const clock = fakeClock();
  const updates = [];
  const manager = new RoomManager({
    isWord: () => true,
    now: clock.now,
    timers: clock.timers,
    random: seededRandom(3),
    onUpdate: (room) => updates.push(room.code),
  });
  return { clock, manager, updates };
};

test('les pseudos sont nettoyés', () => {
  assert.equal(cleanName('  Jean   Paul  '), 'Jean Paul');
  assert.equal(cleanName('x'.repeat(40)).length, 20);
  assert.throws(() => cleanName('   '), /pseudo/);
});

test('le chronomètre passe le tour quand le temps est écoulé', () => {
  const { clock, manager, updates } = setup();
  const { room, player: host } = manager.create('Hôte');
  manager.join(room.code, 'Invité');
  room.updateSettings(host.id, { turnSeconds: 60 });
  room.start(host.id);
  const first = room.game.currentPlayer.id;
  assert.equal(room.turnDeadline, clock.now() + 60_000);

  clock.advance(59_000);
  assert.equal(room.game.currentPlayer.id, first);
  clock.advance(1_000);
  assert.notEqual(room.game.currentPlayer.id, first);
  assert.equal(room.game.history.at(-1).type, 'timeout');
  assert.deepEqual(updates, [room.code]);
  assert.equal(clock.pendingCount(), 1, 'un nouveau chronomètre démarre');
});

test('sans chronomètre, aucun minuteur n’est programmé', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  manager.join(room.code, 'Invité');
  room.start(host.id);
  assert.equal(room.turnDeadline, null);
  assert.equal(clock.pendingCount(), 0);
});

test('on peut passer le tour d’un joueur hors ligne après un délai de grâce', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.connect(host.id);
  room.connect(guest.id);
  room.start(host.id);
  const current = room.game.currentPlayer.id;
  const other = current === host.id ? guest.id : host.id;
  assert.throws(() => room.skipAbsent(other), /connecté/);

  room.disconnect(current);
  assert.equal(room.viewFor(other).players.find((p) => p.id === current).offlineSince, clock.now());
  assert.throws(() => room.skipAbsent(other), /patientez encore 45 s/);
  clock.advance(SKIP_GRACE_MS - 1000);
  assert.throws(() => room.skipAbsent(other), /patientez encore 1 s/);
  clock.advance(1000);
  room.skipAbsent(other);
  assert.equal(room.game.currentPlayer.id, other);
  assert.equal(room.game.history.at(-1).type, 'skip');
});

test('un joueur qui revient avant la fin du délai ne peut pas être sauté', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.connect(host.id);
  room.connect(guest.id);
  room.start(host.id);
  const current = room.game.currentPlayer.id;
  const other = current === host.id ? guest.id : host.id;
  room.disconnect(current);
  clock.advance(10_000);
  room.connect(current);
  clock.advance(SKIP_GRACE_MS);
  assert.throws(() => room.skipAbsent(other), /connecté/);
});

test('les places du salon d’attente tenues par des absents sont libérées', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.connect(host.id);
  room.connect(guest.id);
  room.disconnect(host.id);
  clock.advance(LOBBY_SEAT_MS - 1000);
  assert.deepEqual(manager.sweep(), []);
  assert.equal(room.players.length, 2);
  clock.advance(2000);
  assert.deepEqual(manager.sweep(), [room]);
  assert.deepEqual(room.players.map((p) => p.id), [guest.id]);
  assert.equal(room.hostId, guest.id, 'l’hôte passe au joueur encore présent');
});

test('pas de libération de place pendant une partie', () => {
  const { clock, manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.connect(host.id);
  room.connect(guest.id);
  room.start(host.id);
  room.disconnect(guest.id);
  clock.advance(LOBBY_SEAT_MS * 2);
  manager.sweep();
  assert.equal(room.players.length, 2);
});

test('la création de salons est limitée par client', () => {
  const { manager } = setup();
  // Chaque salon est quitté aussitôt : seule la limite de fréquence s'applique.
  for (let i = 0; i < CREATE_LIMIT; i++) {
    const { room, player } = manager.create('Hôte', { clientKey: '1.2.3.4' });
    room.removePlayer(player.id);
    manager.sweep();
  }
  assert.throws(() => manager.create('Hôte', { clientKey: '1.2.3.4' }), /Réessayez/);
  assert.doesNotThrow(() => manager.create('Hôte', { clientKey: '5.6.7.8' }));
});

test('un pseudo invisible ou trompeur est refusé ou nettoyé', () => {
  assert.throws(() => cleanName('​​'), /pseudo/);
  assert.throws(() => cleanName('\u202E'), /pseudo/);
  assert.throws(() => cleanName('!!!'), /lettre ou un chiffre/);
  assert.equal(cleanName('Bo​b\u202E'), 'Bob');
  assert.equal(cleanName('Ｂｏｂ'), 'Bob');
});

test('l’hôte est transmis quand il quitte le salon', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.removePlayer(host.id);
  assert.equal(room.hostId, guest.id);
});

test('impossible de rejoindre une partie en cours', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  manager.join(room.code, 'Invité');
  room.start(host.id);
  assert.throws(() => manager.join(room.code, 'Retard'), /déjà commencé/);
});

test('revanche : retour au salon après la fin puis nouvelle partie', () => {
  const { manager } = setup();
  const { room, player: host } = manager.create('Hôte');
  const { player: guest } = manager.join(room.code, 'Invité');
  room.start(host.id);
  room.resign(guest.id);
  assert.equal(room.status, 'ended');
  room.backToLobby(host.id);
  assert.equal(room.status, 'lobby');
  room.start(host.id);
  assert.equal(room.status, 'playing');
  assert.equal(room.game.players.every((p) => p.score === 0), true);
});

test('les salons inactifs sans joueur connecté sont supprimés', () => {
  const { clock, manager } = setup();
  const { room } = manager.create('Hôte');
  manager.sweep();
  assert.equal(manager.size, 1);
  clock.advance(31 * 60_000);
  manager.sweep();
  assert.equal(manager.size, 0);
  assert.throws(() => manager.get(room.code), /introuvable/);
});

test('un client ne peut pas garder trop de salons d’attente ouverts', () => {
  const { manager } = setup();
  for (let i = 0; i < OPEN_LOBBY_LIMIT; i++) manager.create('Hôte', { clientKey: '9.9.9.9' });
  assert.throws(() => manager.create('Hôte', { clientKey: '9.9.9.9' }), /salons d’attente ouverts/);
  assert.doesNotThrow(() => manager.create('Hôte', { clientKey: '8.8.8.8' }));
});

test('un salon lancé ne compte plus parmi les salons d’attente du client', () => {
  const { manager } = setup();
  const created = [];
  for (let i = 0; i < OPEN_LOBBY_LIMIT; i++) created.push(manager.create('Hôte', { clientKey: '9.9.9.9' }));
  const { room, player } = created[0];
  manager.join(room.code, 'Invité');
  room.start(player.id);
  assert.doesNotThrow(() => manager.create('Hôte', { clientKey: '9.9.9.9' }));
});
