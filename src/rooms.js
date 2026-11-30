import { randomUUID, randomInt } from 'node:crypto';
import { Game, GameError } from './game/game.js';
import { shuffle } from './game/random.js';

export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 2;
export const TURN_DURATIONS = [0, 60, 120, 180, 300, 600];
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const CHAT_LIMIT = 100;
/** Délai avant de pouvoir passer le tour d'un joueur hors ligne. */
export const SKIP_GRACE_MS = 45_000;
/** Une place de salon d'attente est libérée après ce délai hors ligne. */
export const LOBBY_SEAT_MS = 3 * 60_000;
/** Salons créés au plus par client (adresse IP) et par fenêtre de temps. */
export const CREATE_LIMIT = 20;
const CREATE_WINDOW_MS = 10 * 60_000;
/** Salons d'attente ouverts en même temps au plus par client. */
export const OPEN_LOBBY_LIMIT = 8;

/** Retire les caractères de contrôle, de mise en forme (sans largeur, bidi) et non attribués. */
export function cleanName(raw) {
  const collapsed = String(raw ?? '')
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/gu, '')
    .replace(/[\s\p{Z}]+/gu, ' ')
    .trim();
  const name = Array.from(collapsed).slice(0, 20).join('').trim();
  if (!name) throw new GameError('Choisissez un pseudo.');
  if (!/[\p{L}\p{N}]/u.test(name)) {
    throw new GameError('Votre pseudo doit contenir au moins une lettre ou un chiffre.');
  }
  return name;
}

const sameName = (a, b) => a.toLocaleLowerCase('fr') === b.toLocaleLowerCase('fr');

export function cleanCode(raw) {
  return String(raw ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

export class Room {
  constructor({ code, isWord, now, onUpdate, timers }) {
    this.code = code;
    this.isWord = isWord;
    this.now = now;
    this.onUpdate = onUpdate;
    this.timers = timers;
    this.players = [];
    this.hostId = null;
    this.status = 'lobby';
    this.settings = { turnSeconds: 0 };
    this.game = null;
    this.chat = [];
    this.turnDeadline = null;
    this.timer = null;
    this.connections = new Map();
    this.offlineSince = new Map();
    this.updatedAt = now();
  }

  touch() {
    this.updatedAt = this.now();
  }

  player(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) throw new GameError('Vous ne faites pas partie de ce salon.');
    return player;
  }

  isConnected(playerId) {
    return (this.connections.get(playerId) ?? 0) > 0;
  }

  get connectedCount() {
    return this.players.filter((p) => this.isConnected(p.id)).length;
  }

  connect(playerId) {
    this.connections.set(playerId, (this.connections.get(playerId) ?? 0) + 1);
    this.offlineSince.delete(playerId);
    this.touch();
  }

  disconnect(playerId) {
    const count = (this.connections.get(playerId) ?? 0) - 1;
    if (count > 0) {
      this.connections.set(playerId, count);
    } else {
      this.connections.delete(playerId);
      if (this.players.some((p) => p.id === playerId)) this.offlineSince.set(playerId, this.now());
    }
    this.touch();
  }

  /** Depuis quand un joueur est hors ligne (null s'il est connecté). */
  offlineSinceOf(playerId) {
    if (this.isConnected(playerId)) return null;
    return this.offlineSince.get(playerId) ?? this.players.find((p) => p.id === playerId)?.joinedAt ?? this.now();
  }

  addPlayer(rawName) {
    const name = cleanName(rawName);
    if (this.status === 'playing') throw new GameError('La partie a déjà commencé dans ce salon.');
    if (this.players.length >= MAX_PLAYERS) throw new GameError('Ce salon est complet (4 joueurs maximum).');
    if (this.players.some((p) => sameName(p.name, name))) {
      throw new GameError('Ce pseudo est déjà pris dans ce salon.');
    }
    const player = { id: randomUUID(), token: randomUUID(), name, joinedAt: this.now() };
    this.players.push(player);
    if (!this.hostId) this.hostId = player.id;
    this.touch();
    return player;
  }

  playerByToken(token) {
    return this.players.find((p) => p.token === token) ?? null;
  }

  /** Quitter le salon hors partie. Pendant une partie, il faut abandonner. */
  removePlayer(playerId) {
    this.player(playerId);
    if (this.status === 'playing' && this.game.players.some((p) => p.id === playerId && !p.resigned)) {
      throw new GameError('Abandonnez la partie avant de quitter le salon.');
    }
    this.players = this.players.filter((p) => p.id !== playerId);
    this.connections.delete(playerId);
    this.offlineSince.delete(playerId);
    if (this.hostId === playerId) {
      this.hostId = (this.players.find((p) => this.isConnected(p.id)) ?? this.players[0])?.id ?? null;
    }
    this.touch();
  }

  /** Libère les places du salon d'attente tenues par des joueurs partis depuis longtemps. */
  releaseStaleSeats() {
    if (this.status !== 'lobby' || this.connectedCount === 0) return false;
    const now = this.now();
    const stale = this.players.filter((p) => {
      const since = this.offlineSinceOf(p.id);
      return since !== null && now - since > LOBBY_SEAT_MS;
    });
    for (const p of stale) this.removePlayer(p.id);
    return stale.length > 0;
  }

  #assertHost(playerId) {
    this.player(playerId);
    if (this.hostId !== playerId) throw new GameError('Seul l’hôte du salon peut faire cela.');
  }

  updateSettings(playerId, settings) {
    this.#assertHost(playerId);
    if (this.status === 'playing') throw new GameError('Les réglages ne changent pas en cours de partie.');
    const turnSeconds = Number(settings?.turnSeconds);
    if (!TURN_DURATIONS.includes(turnSeconds)) throw new GameError('Durée de tour invalide.');
    this.settings = { ...this.settings, turnSeconds };
    this.touch();
  }

  start(playerId, random) {
    this.#assertHost(playerId);
    if (this.status === 'playing') throw new GameError('La partie est déjà lancée.');
    if (this.players.length < MIN_PLAYERS) throw new GameError('Il faut au moins deux joueurs.');
    const order = shuffle(this.players.map(({ id, name }) => ({ id, name })), random);
    this.game = new Game({ players: order, isWord: this.isWord, random });
    this.status = 'playing';
    this.touch();
    this.#afterGameChange();
  }

  /** Retour au salon après une partie, avec les mêmes joueurs. */
  backToLobby(playerId) {
    this.#assertHost(playerId);
    if (this.status !== 'ended') throw new GameError('La partie n’est pas terminée.');
    this.status = 'lobby';
    this.game = null;
    this.touch();
  }

  #requireGame() {
    if (!this.game || this.status === 'lobby') throw new GameError('Aucune partie en cours.');
    return this.game;
  }

  preview(playerId, placements) {
    return this.#requireGame().preview(playerId, placements);
  }

  play(playerId, placements) {
    const result = this.#requireGame().play(playerId, placements);
    this.#afterGameChange();
    return result;
  }

  exchange(playerId, tileIds) {
    this.#requireGame().exchange(playerId, tileIds);
    this.#afterGameChange();
  }

  pass(playerId) {
    this.#requireGame().pass(playerId);
    this.#afterGameChange();
  }

  resign(playerId) {
    this.#requireGame().resign(playerId);
    this.#afterGameChange();
  }

  /** Passe le tour d'un joueur déconnecté, à la demande d'un autre joueur. */
  skipAbsent(playerId) {
    const game = this.#requireGame();
    if (game.status !== 'playing') throw new GameError('La partie est terminée.');
    const requester = game.player(playerId);
    if (requester.resigned) throw new GameError('Vous avez abandonné cette partie.');
    const current = game.currentPlayer;
    if (current.id === playerId) throw new GameError('C’est votre tour.');
    const since = this.offlineSinceOf(current.id);
    if (since === null) throw new GameError(`${current.name} est connecté·e.`);
    const wait = Math.ceil((SKIP_GRACE_MS - (this.now() - since)) / 1000);
    if (wait > 0) {
      throw new GameError(`${current.name} vient de se déconnecter : patientez encore ${wait} s.`);
    }
    game.pass(current.id, 'skip');
    this.#afterGameChange();
  }

  addChat(playerId, rawText) {
    const player = this.player(playerId);
    const text = String(rawText ?? '')
      .replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, ' ')
      .trim()
      .slice(0, 300);
    if (!text) throw new GameError('Message vide.');
    this.chat.push({ id: randomUUID(), playerId, name: player.name, text, at: this.now() });
    if (this.chat.length > CHAT_LIMIT) this.chat.splice(0, this.chat.length - CHAT_LIMIT);
    this.touch();
  }

  #afterGameChange() {
    this.touch();
    this.#clearTimer();
    if (!this.game) return;
    if (this.game.status === 'ended') {
      this.status = 'ended';
      return;
    }
    const seconds = this.settings.turnSeconds;
    if (seconds > 0) {
      const turn = this.game.turn;
      this.turnDeadline = this.now() + seconds * 1000;
      this.timer = this.timers.set(() => this.#onTimeout(turn), seconds * 1000);
    }
  }

  #onTimeout(turn) {
    this.timer = null;
    const game = this.game;
    if (!game || game.status !== 'playing' || game.turn !== turn) return;
    game.pass(game.currentPlayer.id, 'timeout');
    this.#afterGameChange();
    this.onUpdate?.(this);
  }

  #clearTimer() {
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
    this.turnDeadline = null;
  }

  dispose() {
    this.#clearTimer();
  }

  viewFor(playerId) {
    return {
      code: this.code,
      you: playerId,
      hostId: this.hostId,
      status: this.status,
      settings: this.settings,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        connected: this.isConnected(p.id),
        offlineSince: this.offlineSinceOf(p.id),
      })),
      chat: this.chat.slice(-50),
      turnDeadline: this.turnDeadline,
      serverTime: this.now(),
      game: this.game ? this.game.viewFor(playerId) : null,
    };
  }
}

export class RoomManager {
  constructor({
    isWord,
    now = Date.now,
    random,
    onUpdate,
    maxRooms = 1000,
    createLimit = CREATE_LIMIT,
    openLobbyLimit = OPEN_LOBBY_LIMIT,
    timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) },
  }) {
    this.isWord = isWord;
    this.now = now;
    this.random = random;
    this.onUpdate = onUpdate;
    this.maxRooms = maxRooms;
    this.createLimit = createLimit;
    this.openLobbyLimit = openLobbyLimit;
    this.timers = timers;
    this.rooms = new Map();
    this.creations = new Map();
  }

  #openLobbiesOf(clientKey) {
    let count = 0;
    for (const room of this.rooms.values()) {
      if (room.creatorKey === clientKey && room.status === 'lobby') count += 1;
    }
    return count;
  }

  #allowCreation(clientKey) {
    if (!clientKey) return true;
    const now = this.now();
    const recent = (this.creations.get(clientKey) ?? []).filter((t) => now - t < CREATE_WINDOW_MS);
    if (recent.length >= this.createLimit) {
      this.creations.set(clientKey, recent);
      return false;
    }
    recent.push(now);
    this.creations.set(clientKey, recent);
    return true;
  }

  #newCode() {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = '';
      for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(code)) return code;
    }
    throw new GameError('Impossible de créer un salon pour le moment.');
  }

  /**
   * @param {string} name pseudo de l'hôte
   * @param {{clientKey?: string}} [options] identifiant du client (adresse IP fiable), pour les limites
   */
  create(name, { clientKey } = {}) {
    cleanName(name);
    if (clientKey && this.#openLobbiesOf(clientKey) >= this.openLobbyLimit) {
      throw new GameError('Vous avez déjà plusieurs salons d’attente ouverts. Lancez ou quittez-en un d’abord.');
    }
    if (!this.#allowCreation(clientKey)) {
      throw new GameError('Vous avez créé beaucoup de salons d’affilée. Réessayez dans quelques minutes.');
    }
    if (this.rooms.size >= this.maxRooms) {
      this.sweep();
      if (this.rooms.size >= this.maxRooms) throw new GameError('Trop de salons ouverts, réessayez plus tard.');
    }
    const room = new Room({
      code: this.#newCode(),
      isWord: this.isWord,
      now: this.now,
      onUpdate: this.onUpdate,
      timers: this.timers,
    });
    room.creatorKey = clientKey ?? null;
    const player = room.addPlayer(name);
    this.rooms.set(room.code, room);
    return { room, player };
  }

  get(rawCode) {
    const room = this.rooms.get(cleanCode(rawCode));
    if (!room) throw new GameError('Salon introuvable. Vérifiez le code.');
    return room;
  }

  join(code, name) {
    const room = this.get(code);
    const player = room.addPlayer(name);
    return { room, player };
  }

  resume(code, token) {
    const room = this.get(code);
    const player = typeof token === 'string' ? room.playerByToken(token) : null;
    if (!player) throw new GameError('Votre place dans ce salon n’existe plus.');
    return { room, player };
  }

  /**
   * Supprime les salons vides ou abandonnés et libère les places d'attente fantômes.
   * @returns {Room[]} salons modifiés, encore ouverts, dont il faut diffuser l'état.
   */
  sweep() {
    const now = this.now();
    const changed = [];
    for (const [code, room] of this.rooms) {
      if (room.releaseStaleSeats()) changed.push(room);
      const idle = now - room.updatedAt;
      const empty = room.players.length === 0;
      const nobodyHere = room.connectedCount === 0;
      const limit = room.status === 'playing' ? 6 * 3600_000 : 10 * 60_000;
      if (empty || (nobodyHere && idle > limit)) {
        room.dispose();
        this.rooms.delete(code);
      }
    }
    for (const [key, times] of this.creations) {
      const recent = times.filter((t) => now - t < CREATE_WINDOW_MS);
      if (recent.length) this.creations.set(key, recent);
      else this.creations.delete(key);
    }
    return changed.filter((room) => this.rooms.has(room.code));
  }

  /** Ferme tout de suite un salon d'attente où ce joueur était seul, sans autre onglet ouvert. */
  discardIfAbandoned(room, playerId) {
    const alone = room.players.length === 1 && room.players[0].id === playerId;
    if (room.status === 'lobby' && alone && room.connectedCount === 0) {
      room.dispose();
      this.rooms.delete(room.code);
    }
  }

  get size() {
    return this.rooms.size;
  }
}
