import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameError } from './game/game.js';
import { publicConfig } from './game/constants.js';
import { RoomManager, TURN_DURATIONS, SKIP_GRACE_MS } from './rooms.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

/**
 * Identifie le client, uniquement pour limiter les abus (création de salons).
 *
 * Les en-têtes de proxy sont fournis par le client et donc falsifiables, sauf si un proxy de
 * confiance les réécrit. Le proxy d'entrée de Railway remplace `X-Real-IP` par l'adresse réelle
 * du visiteur : on ne lit cet en-tête que si `trustProxy` est activé (exécution sur Railway ou
 * TRUST_PROXY=1). `X-Forwarded-For` n'est jamais utilisé, son contenu varie selon les proxys.
 * Sans proxy de confiance, on prend l'adresse de la connexion TCP.
 */
export function clientKeyOf(handshake, { trustProxy = false } = {}) {
  if (trustProxy) {
    const real = handshake.headers?.['x-real-ip'];
    if (typeof real === 'string' && real.trim()) return real.trim();
  }
  return handshake.address || null;
}

/** Adresse tronquée pour les journaux (pas d'adresse complète conservée). */
export function maskAddress(address) {
  if (!address) return 'inconnue';
  const v4 = address.replace(/^::ffff:/, '').match(/^(\d+\.\d+)\.\d+\.\d+$/);
  if (v4) return `${v4[1]}.x.x`;
  return `${address.split(':').slice(0, 2).join(':')}:…`;
}

/** Limite simple du nombre d'événements par connexion et par fenêtre de temps. */
function rateLimiter(limit, windowMs) {
  let windowStart = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart > windowMs) {
      windowStart = now;
      count = 0;
    }
    count += 1;
    return count <= limit;
  };
}

/**
 * @param {object} options
 * @param {import('./store.js').RoomStore|null} [options.store] sauvegarde des salons (null : désactivée)
 * @param {number} [options.shutdownNoticeMs] délai entre l'annonce d'arrêt aux clients et la fermeture
 */
export function createGameServer({
  dictionary,
  random,
  logger = console,
  trustProxy = false,
  roomOptions = {},
  store = null,
  shutdownNoticeMs = 250,
} = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
        "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    next();
  });

  const httpServer = createServer(app);
  const io = new Server(httpServer, { maxHttpBufferSize: 64 * 1024, pingInterval: 20000 });

  const broadcast = (room) => {
    const socketIds = io.sockets.adapter.rooms.get(room.code);
    if (!socketIds) return;
    for (const id of socketIds) {
      const socket = io.sockets.sockets.get(id);
      if (socket?.data.playerId) socket.emit('state', room.viewFor(socket.data.playerId));
    }
  };

  const rooms = new RoomManager({ isWord: dictionary.has, random, onUpdate: broadcast, store, ...roomOptions });
  if (store) {
    const loaded = store.loadAll(store.now());
    const { restored, failed } = rooms.restore(loaded.rooms, rooms.now());
    for (const { code, error } of failed) store.quarantine(code, error);
    const setAside = loaded.quarantined + loaded.skipped + failed.length;
    logger.info?.(`${restored} salons restaurés, ${setAside} mis de côté`);
    if (loaded.expired > 0) logger.info?.(`${loaded.expired} sauvegardes trop anciennes supprimées`);
  }
  const sweeper = setInterval(() => {
    for (const room of rooms.sweep()) broadcast(room);
  }, 30_000);
  sweeper.unref();

  // Toujours 200, même si la sauvegarde est en panne : avec un volume, un contrôle de santé
  // en échec coupe le service. Pas de nombre de salons, qui aiderait à deviner des codes.
  app.get('/health', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      status: 'ok',
      version: process.env.RAILWAY_GIT_COMMIT_SHA?.slice(0, 7) || 'local',
      mots: dictionary.size,
      sauvegarde: store?.stats() ?? { active: false },
    });
  });
  app.get('/api/config', (req, res) => {
    res.json({ ...publicConfig(), turnDurations: TURN_DURATIONS, skipGraceSeconds: SKIP_GRACE_MS / 1000 });
  });
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

  io.on('connection', (socket) => {
    const allowEvent = rateLimiter(60, 10_000);
    const allowChat = rateLimiter(8, 10_000);

    const currentRoom = () => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode || !playerId) throw new GameError('Vous n’êtes dans aucun salon.');
      const room = rooms.get(roomCode);
      room.player(playerId);
      return { room, playerId };
    };

    const leaveCurrent = () => {
      const { roomCode, playerId } = socket.data;
      if (!roomCode) return;
      socket.leave(roomCode);
      socket.data.roomCode = null;
      socket.data.playerId = null;
      const room = rooms.find(roomCode);
      if (room) {
        room.disconnect(playerId);
        broadcast(room);
      }
      return room ? { room, playerId } : null;
    };

    const enter = (room, player) => {
      leaveCurrent();
      socket.data.roomCode = room.code;
      socket.data.playerId = player.id;
      socket.join(room.code);
      room.connect(player.id);
      broadcast(room);
      return { code: room.code, playerId: player.id, token: player.token, name: player.name };
    };

    /** Déclare un gestionnaire avec accusé de réception et gestion des erreurs. */
    const on = (event, handler, { chat = false } = {}) => {
      socket.on(event, (payload, ack) => {
        if (typeof payload === 'function') {
          ack = payload;
          payload = {};
        }
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allowEvent() || (chat && !allowChat())) {
          reply({ ok: false, error: 'Trop d’actions, patientez un instant.' });
          return;
        }
        try {
          reply({ ok: true, ...(handler(payload ?? {}) ?? {}) });
        } catch (error) {
          if (error instanceof GameError) {
            reply({ ok: false, error: error.message, ...error.details });
          } else {
            logger.error(`[${event}]`, error);
            reply({ ok: false, error: 'Erreur inattendue du serveur.' });
          }
        }
      });
    };

    on('room:create', ({ name }) => {
      const clientKey = clientKeyOf(socket.handshake, { trustProxy });
      const { room, player } = rooms.create(name, { clientKey });
      logger.info?.(`Salon ${room.code} créé (client ${maskAddress(clientKey)}, ${rooms.size} salons ouverts)`);
      const previous = leaveCurrent();
      if (previous) rooms.discardIfAbandoned(previous.room, previous.playerId);
      return enter(room, player);
    });

    on('room:join', ({ code, name }) => {
      const { room, player } = rooms.join(code, name);
      return enter(room, player);
    });

    on('room:resume', ({ code, token }) => {
      const { room, player } = rooms.resume(code, token);
      return enter(room, player);
    });

    on('room:peek', ({ code }) => {
      const room = rooms.get(code);
      return {
        code: room.code,
        status: room.status,
        players: room.players.map((p) => p.name),
      };
    });

    on('room:leave', () => {
      const { room, playerId } = currentRoom();
      room.removePlayer(playerId);
      socket.leave(room.code);
      socket.data.roomCode = null;
      socket.data.playerId = null;
      broadcast(room);
      if (room.players.length === 0) rooms.sweep();
    });

    const roomAction = (event, action) =>
      on(event, (payload) => {
        const { room, playerId } = currentRoom();
        const result = action(room, playerId, payload);
        broadcast(room);
        return result;
      });

    roomAction('room:settings', (room, playerId, { turnSeconds }) => {
      room.updateSettings(playerId, { turnSeconds });
    });
    roomAction('room:start', (room, playerId) => {
      room.start(playerId, random);
    });
    roomAction('room:lobby', (room, playerId) => {
      room.backToLobby(playerId);
    });
    roomAction('game:play', (room, playerId, { placements }) => {
      const { score, words, bingo } = room.play(playerId, placements);
      return { score, words: words.map(({ word, score: s }) => ({ word, score: s })), bingo };
    });
    roomAction('game:exchange', (room, playerId, { tileIds }) => {
      room.exchange(playerId, tileIds);
    });
    roomAction('game:pass', (room, playerId) => {
      room.pass(playerId);
    });
    roomAction('game:resign', (room, playerId) => {
      room.resign(playerId);
    });
    roomAction('game:skip-absent', (room, playerId) => {
      room.skipAbsent(playerId);
    });

    on('game:preview', ({ placements }) => {
      const { room, playerId } = currentRoom();
      const { ok, kind, error, words, score, bingo } = room.preview(playerId, placements);
      return {
        preview: { valid: ok, kind, error, score, bingo, words: words.map(({ word, score: s }) => ({ word, score: s })) },
      };
    });

    on(
      'chat:send',
      ({ text }) => {
        const { room, playerId } = currentRoom();
        room.addChat(playerId, text);
        broadcast(room);
      },
      { chat: true },
    );

    socket.on('disconnect', () => {
      leaveCurrent();
    });
  });

  /**
   * Arrêt : prévient les clients, sauvegarde chaque salon avant d'arrêter les minuteurs (qui
   * effacent le temps de tour restant), puis ferme les connexions et attend les écritures.
   */
  const shutdown = async () => {
    const started = Date.now();
    clearInterval(sweeper);
    io.emit('serveur:arret');
    // Sans ce délai, un client en long-polling perd l'annonce : la fermeture arrive avant.
    if (shutdownNoticeMs > 0) await delay(shutdownNoticeMs);
    const saved = store?.snapshotAll() ?? 0;
    // Les déconnexions déclenchées par io.close() ne doivent plus programmer d'écriture.
    if (store) store.closed = true;
    rooms.disposeAll();
    await new Promise((resolve) => io.close(() => resolve()));
    await store?.drain();
    if (store?.active) logger.info?.(`arrêt : ${saved} salons sauvegardés en ${Date.now() - started} ms`);
  };
  let closing = null;

  return {
    app,
    httpServer,
    io,
    rooms,
    store,
    close: () => (closing ??= shutdown()),
  };
}

