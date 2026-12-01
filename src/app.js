import { createServer } from 'node:http';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server } from 'socket.io';
import { GameError } from './game/game.js';
import { publicConfig } from './game/constants.js';
import { planBotTurn } from './game/bot.js';
import { secureRandom } from './game/random.js';
import { createSolver } from './game/solver.js';
import { RoomManager, TURN_DURATIONS, SKIP_GRACE_MS, HOST_GRACE_MS, BOT_LEVELS, MAX_TABS_PER_SEAT } from './rooms.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

/** Connexions ouvertes en même temps au plus par client (adresse IP), tous salons confondus. */
export const MAX_CONNECTIONS_PER_CLIENT = 30;
/** Vérifications de mots au plus par connexion et par fenêtre de 10 s. */
export const WORD_CHECK_LIMIT = 20;
const TOO_MANY_CONNECTIONS = 'Trop de connexions depuis votre réseau.';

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
 * L'ordinateur d'un serveur : prépare le coup de la place `playerId` avec le générateur de
 * coups (voir src/game/solver.js), au niveau demandé.
 * @param {{generate: Function}} solver résultat de createSolver
 */
export function botPlanner(solver, random = secureRandom) {
  return {
    planTurn: (game, playerId, level) =>
      planBotTurn({
        board: game.board,
        rack: game.player(playerId).rack,
        bagCount: game.bag.length,
        solver,
        level,
        random,
      }),
  };
}

/**
 * L'ordinateur d'un serveur, construit sur le vocabulaire courant du dictionnaire
 * (`dictionary.coreWords()` : liste de base, data/ajouts.txt et lexique Grammalecte). Il ne
 * joue donc jamais une forme rare que seuls Morphalou ou le Wiktionnaire donnent, alors que
 * l'arbitre (`dictionary.has`) l'accepte toujours quand un joueur la pose.
 *
 * @param {{ coreWords: () => Iterable<string> }} dictionary résultat de loadDictionary ou buildDictionary
 * @param {{ random?: () => number }} [options]
 * @returns {{ planTurn: Function, solver: { nodeCount:number, wordCount:number, generate:Function } }}
 *   `solver.wordCount` : nombre de mots que l'ordinateur connaît
 */
export function createBot(dictionary, { random = secureRandom } = {}) {
  const solver = createSolver(dictionary.coreWords());
  return { ...botPlanner(solver, random), solver };
}

/**
 * @param {object} options
 * @param {import('./store.js').RoomStore|null} [options.store] sauvegarde des salons (null : désactivée)
 * @param {number} [options.shutdownNoticeMs] délai entre l'annonce d'arrêt aux clients et la fermeture
 * @param {{planTurn: Function}|null} [options.bot] l'ordinateur (voir createBot) ; null : indisponible
 * @param {number} [options.maxConnectionsPerClient] connexions simultanées au plus par client
 */
export function createGameServer({
  dictionary,
  random,
  logger = console,
  trustProxy = false,
  roomOptions = {},
  store = null,
  shutdownNoticeMs = 250,
  bot = null,
  maxConnectionsPerClient = MAX_CONNECTIONS_PER_CLIENT,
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

  /**
   * Envoie à chaque connexion du salon la vue de son joueur. Une place ouverte dans plusieurs
   * onglets ne calcule sa vue qu'une fois.
   */
  const broadcast = (room) => {
    const socketIds = io.sockets.adapter.rooms.get(room.code);
    if (!socketIds) return;
    const views = new Map();
    for (const id of socketIds) {
      const socket = io.sockets.sockets.get(id);
      const playerId = socket?.data.playerId;
      if (!playerId) continue;
      if (!views.has(playerId)) views.set(playerId, room.viewFor(playerId));
      socket.emit('state', views.get(playerId));
    }
  };

  const rooms = new RoomManager({ isWord: dictionary.has, random, onUpdate: broadcast, store, bot, logger, ...roomOptions });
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
    res.json({
      ...publicConfig(),
      turnDurations: TURN_DURATIONS,
      skipGraceSeconds: SKIP_GRACE_MS / 1000,
      // Délai après lequel un absent n'est plus attendu (revanche) ni l'hôte (salon d'attente).
      hostGraceSeconds: HOST_GRACE_MS / 1000,
      botLevels: bot ? BOT_LEVELS : [],
    });
  });
  app.use(express.static(PUBLIC_DIR, { extensions: ['html'] }));

  // Connexions par client : au-delà de la limite, la connexion est refusée avant d'être ouverte
  // (le client reçoit connect_error avec ce message, et ne réessaie pas tout seul).
  const openByClient = new Map();
  let lastRefusalLog = -Infinity;
  io.use((socket, next) => {
    const key = clientKeyOf(socket.handshake, { trustProxy }) ?? 'inconnu';
    const open = openByClient.get(key) ?? 0;
    if (open >= maxConnectionsPerClient) {
      if (Date.now() - lastRefusalLog > 60_000) {
        lastRefusalLog = Date.now();
        logger.warn?.(`Connexion refusée : ${open} connexions déjà ouvertes (client ${maskAddress(key)})`);
      }
      const error = new Error(TOO_MANY_CONNECTIONS);
      error.data = { reason: 'trop-de-connexions' };
      next(error);
      return;
    }
    openByClient.set(key, open + 1);
    socket.data.clientKey = key;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const left = (openByClient.get(key) ?? 1) - 1;
      if (left > 0) openByClient.set(key, left);
      else openByClient.delete(key);
    };
    // La connexion peut se fermer avant d'être acceptée : « disconnect » n'arrive alors jamais.
    socket.once('disconnect', release);
    socket.conn.once('close', release);
    next();
  });

  /** Ordre d'arrivée des connexions sur une place (la plus ancienne part la première). */
  let enterSeq = 0;

  io.on('connection', (socket) => {
    const allowEvent = rateLimiter(60, 10_000);
    const allowChat = rateLimiter(8, 10_000);
    const allowWordCheck = rateLimiter(WORD_CHECK_LIMIT, 10_000);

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

    /**
     * Entre dans le salon à cette place. Une place tient au plus MAX_TABS_PER_SEAT onglets :
     * au-delà, le plus ancien est déconnecté (il affiche « ouverte dans un autre onglet »).
     */
    const enter = (room, player) => {
      leaveCurrent();
      const holders = [...(io.sockets.adapter.rooms.get(room.code) ?? [])]
        .map((id) => io.sockets.sockets.get(id))
        .filter((other) => other && other !== socket && other.data.playerId === player.id)
        .sort((a, b) => a.data.enteredAt - b.data.enteredAt);
      for (const old of holders.slice(0, Math.max(0, holders.length - MAX_TABS_PER_SEAT + 1))) old.disconnect(true);
      socket.data.roomCode = room.code;
      socket.data.playerId = player.id;
      socket.data.enteredAt = ++enterSeq;
      socket.join(room.code);
      room.connect(player.id);
      broadcast(room);
      return { code: room.code, playerId: player.id, token: player.token, name: player.name };
    };

    /** Déclare un gestionnaire avec accusé de réception et gestion des erreurs. */
    const on = (event, handler, { limit = null, limitError = 'Trop d’actions, patientez un instant.' } = {}) => {
      socket.on(event, (payload, ack) => {
        if (typeof payload === 'function') {
          ack = payload;
          payload = {};
        }
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allowEvent()) {
          reply({ ok: false, error: 'Trop d’actions, patientez un instant.' });
          return;
        }
        if (limit && !limit()) {
          reply({ ok: false, error: limitError });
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

    /** Quitte le salon précédent pour un nouveau ; un salon d'attente resté vide est fermé. */
    const switchTo = (room, player) => {
      const previous = leaveCurrent();
      if (previous) rooms.discardIfAbandoned(previous.room, previous.playerId);
      return enter(room, player);
    };

    on('room:create', ({ name }) => {
      const clientKey = clientKeyOf(socket.handshake, { trustProxy });
      const { room, player } = rooms.create(name, { clientKey });
      logger.info?.(`Salon ${room.code} créé (client ${maskAddress(clientKey)}, ${rooms.size} salons ouverts)`);
      return switchTo(room, player);
    });

    // Partie seul contre l'ordinateur : salon créé et lancé d'un coup.
    on('room:solo', ({ name, level }) => {
      const clientKey = clientKeyOf(socket.handshake, { trustProxy });
      const { room, player } = rooms.createSolo(name, level, { clientKey, random });
      logger.info?.(`Salon ${room.code} créé contre l’ordinateur (client ${maskAddress(clientKey)}, ${rooms.size} salons ouverts)`);
      return switchTo(room, player);
    });

    on('room:join', ({ code, name }) => {
      const { room, player } = rooms.join(code, name, { clientKey: socket.data.clientKey });
      return enter(room, player);
    });

    on('room:resume', ({ code, token }) => {
      const { room, player } = rooms.resume(code, token);
      return enter(room, player);
    });

    // Page d'invitation : qui est dans le salon. Compte dans les codes tentés par ce client.
    on('room:peek', ({ code }) => {
      const room = rooms.peek(code, { clientKey: socket.data.clientKey });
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
      // Plus aucun humain (l'ordinateur ne compte pas) : le salon est fermé tout de suite.
      if (room.humans.length === 0) rooms.sweep();
    });

    /** Action dans le salon : l'état n'est diffusé que si elle a changé quelque chose. */
    const roomAction = (event, action) =>
      on(event, (payload) => {
        const { room, playerId } = currentRoom();
        const before = room.version;
        try {
          return action(room, playerId, payload);
        } finally {
          // Même en cas de refus : la demande a pu changer l'hôte (hôte absent).
          if (room.version !== before) broadcast(room);
        }
      });

    roomAction('room:settings', (room, playerId, payload) => {
      const settings = {};
      for (const key of ['turnSeconds', 'wordCheck']) {
        if (Object.hasOwn(Object(payload), key)) settings[key] = payload[key];
      }
      room.updateSettings(playerId, settings);
    });
    roomAction('room:start', (room, playerId) => {
      room.start(playerId, random);
    });
    roomAction('room:lobby', (room, playerId) => {
      room.backToLobby(playerId);
    });
    roomAction('room:rematch', (room, playerId) => room.rematch(playerId, random));
    roomAction('room:add-bot', (room, playerId, { level }) => {
      room.addBot(playerId, level);
    });
    roomAction('room:remove-bot', (room, playerId, { botId }) => {
      room.removeBot(playerId, botId);
    });
    roomAction('game:play', (room, playerId, { placements }) => {
      try {
        const { score, words, bingo } = room.play(playerId, placements);
        return { score, words: words.map(({ word, score: s }) => ({ word, score: s })), bingo };
      } catch (error) {
        // Mots que des joueurs croyaient valables : de quoi compléter data/ajouts.txt. Les mots
        // seulement (déjà en majuscules A–Z), sans pseudo, code de salon ni adresse.
        const invalid = error instanceof GameError ? error.details?.invalidWords : null;
        if (Array.isArray(invalid) && invalid.length > 0) logger.info?.(`Mot refusé : ${invalid.join(', ')}`);
        throw error;
      }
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

    // « Ce mot existe ? » : le dictionnaire du jeu et les graphies accentuées (pour le lien
    // vers le Wiktionnaire, construit par le client). L'hôte peut l'interdire pendant la partie.
    on(
      'word:check',
      ({ word }) => {
        const { room } = currentRoom();
        if (room.status === 'playing' && room.settings.wordCheck === false) {
          throw new GameError('La vérification des mots est désactivée pour cette partie.');
        }
        if (typeof dictionary.lookup !== 'function') throw new GameError('La vérification des mots n’est pas disponible.');
        return { result: dictionary.lookup(word) };
      },
      { limit: allowWordCheck, limitError: 'Trop de vérifications d’affilée. Patientez quelques secondes.' },
    );

    on(
      'chat:send',
      ({ text }) => {
        const { room, playerId } = currentRoom();
        room.addChat(playerId, text);
        broadcast(room);
      },
      { limit: allowChat },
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
