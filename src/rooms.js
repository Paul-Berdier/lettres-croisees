import { randomUUID, randomInt } from 'node:crypto';
import { Game, GameError } from './game/game.js';
import { secureRandom, shuffle } from './game/random.js';
import { BOT_LEVELS } from './game/bot.js';

export { BOT_LEVELS };
export const MAX_PLAYERS = 4;
export const MIN_PLAYERS = 2;
export const TURN_DURATIONS = [0, 60, 120, 180, 300, 600];
/** Réglages d'un nouveau salon (et valeurs par défaut des salons sauvegardés plus anciens). */
export const DEFAULT_SETTINGS = Object.freeze({ turnSeconds: 0, wordCheck: true });
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const CHAT_LIMIT = 100;
/** Délai avant de pouvoir passer le tour d'un joueur hors ligne. */
export const SKIP_GRACE_MS = 45_000;
/** Une place de salon d'attente est libérée après ce délai hors ligne. */
export const LOBBY_SEAT_MS = 3 * 60_000;
/** Hors partie, un hôte hors ligne depuis ce délai laisse son rôle à un joueur présent. */
export const HOST_GRACE_MS = 30_000;
/** Salons créés au plus par client (adresse IP) et par fenêtre de temps. */
export const CREATE_LIMIT = 20;
const CREATE_WINDOW_MS = 10 * 60_000;
/** Salons d'attente ouverts en même temps au plus par client. */
export const OPEN_LOBBY_LIMIT = 8;
/** Codes de salon inconnus tentés au plus par client et par fenêtre de temps. */
export const MISS_LIMIT = 30;
export const MISS_WINDOW_MS = 10 * 60_000;
/** Onglets (connexions) ouverts au plus sur une même place. */
export const MAX_TABS_PER_SEAT = 4;
/** Temps de tour minimal laissé au joueur dont le tour reprend après un redémarrage. */
export const RESUME_MIN_TURN_MS = 30_000;
/** L'ordinateur joue entre 1,2 et 2,5 s après le début de son tour. */
export const BOT_DELAY_MIN_MS = 1200;
export const BOT_DELAY_SPREAD_MS = 1300;
/** Au-delà, la préparation d'un coup de l'ordinateur est signalée dans le journal. */
const BOT_SLOW_MS = 150;
/** Résultats des parties gardés par salon. */
export const SERIES_LIMIT = 20;

const BOT_NAMES = { facile: 'Ordinateur (facile)', moyen: 'Ordinateur (moyen)', fort: 'Ordinateur (fort)' };
const LEVEL_ERROR = 'Choisissez le niveau de l’ordinateur : facile, moyen ou fort.';
const MISS_ERROR = 'Trop de codes de salon erronés. Réessayez dans quelques minutes.';

/** Retire les caractères de contrôle, de mise en forme (sans largeur, bidi) et non attribués. */
export function cleanName(raw) {
  // Un tableau ou un objet passerait par String() : refusé d'emblée, sans calcul.
  if (typeof raw !== 'string') throw new GameError('Choisissez un pseudo.');
  const collapsed = raw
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
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

/** Réglages lus d'une sauvegarde : seuls les champs connus et valides sont gardés. */
function restoredSettings(saved) {
  const settings = { ...DEFAULT_SETTINGS };
  if (TURN_DURATIONS.includes(saved?.turnSeconds)) settings.turnSeconds = saved.turnSeconds;
  if (typeof saved?.wordCheck === 'boolean') settings.wordCheck = saved.wordCheck;
  return settings;
}

/** Résultats sauvegardés : les entrées mal formées sont ignorées. */
function restoredSeries(saved) {
  if (!Array.isArray(saved)) return [];
  return saved
    .filter((entry) => entry && Array.isArray(entry.winnerIds) && entry.scores && typeof entry.scores === 'object')
    .slice(-SERIES_LIMIT)
    .map((entry) => ({
      round: Number.isInteger(entry.round) ? entry.round : 0,
      winnerIds: entry.winnerIds.filter((id) => typeof id === 'string'),
      scores: Object.fromEntries(Object.entries(entry.scores).filter(([, score]) => Number.isFinite(score))),
    }));
}

export class Room {
  /**
   * @param {object} options
   * @param {(room: Room) => void} [options.onUpdate] état modifié hors action d'un joueur (chronomètre, ordinateur)
   * @param {(room: Room) => void} [options.onChange] appelé à chaque modification (sauvegarde)
   * @param {string|null} [options.creatorKey] client qui a créé le salon (jamais sauvegardé)
   * @param {((game: Game, playerId: string, level: string) => object)|null} [options.planBot]
   *   prépare le coup de l'ordinateur (voir planBotTurn) ; null : ordinateur indisponible
   * @param {() => number} [options.random] délai de réflexion de l'ordinateur
   * @param {{warn?: Function}|null} [options.logger]
   */
  constructor({
    code,
    isWord,
    now,
    onUpdate,
    onChange,
    timers,
    creatorKey = null,
    planBot = null,
    random = secureRandom,
    logger = null,
  }) {
    this.code = code;
    this.isWord = isWord;
    this.now = now;
    this.onUpdate = onUpdate;
    this.onChange = onChange;
    this.timers = timers;
    this.creatorKey = creatorKey;
    this.planBot = planBot;
    this.random = random;
    this.logger = logger;
    this.players = [];
    this.hostId = null;
    this.status = 'lobby';
    this.settings = { ...DEFAULT_SETTINGS };
    this.game = null;
    this.chat = [];
    this.turnDeadline = null;
    this.timer = null;
    this.connections = new Map();
    this.offlineSince = new Map();
    /** Joueurs prêts pour une revanche (partie terminée). */
    this.rematchVotes = new Set();
    /** Lance la revanche quand un absent qui n'a pas répondu cesse d'être attendu. */
    this.rematchTimer = null;
    /** Numéro de la dernière partie lancée dans ce salon. */
    this.round = 0;
    /** Résultats des dernières parties : { round, winnerIds, scores: { id: points } }. */
    this.series = [];
    /** Augmente à chaque modification : une action sans effet ne diffuse rien. */
    this.version = 0;
    /** Salon fermé (ou serveur à l'arrêt) : plus de minuteur ni de nouvelle partie automatique. */
    this.disposed = false;
    this.updatedAt = now();
  }

  touch() {
    this.version += 1;
    this.updatedAt = this.now();
    this.onChange?.(this);
  }

  player(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) throw new GameError('Vous ne faites pas partie de ce salon.');
    return player;
  }

  /** Niveau de l'ordinateur à cette place, ou null pour un joueur humain. */
  botLevelOf(playerId) {
    return this.players.find((p) => p.id === playerId)?.bot ?? null;
  }

  /** Les joueurs humains (sans l'ordinateur). */
  get humans() {
    return this.players.filter((p) => !p.bot);
  }

  /** L'ordinateur est toujours « en ligne » : on n'attend jamais après lui. */
  isConnected(playerId) {
    if (this.botLevelOf(playerId)) return true;
    return (this.connections.get(playerId) ?? 0) > 0;
  }

  /** Joueurs humains connectés : un salon où seul l'ordinateur reste est un salon vide. */
  get connectedCount() {
    return this.players.filter((p) => !p.bot && this.isConnected(p.id)).length;
  }

  connect(playerId) {
    this.connections.set(playerId, (this.connections.get(playerId) ?? 0) + 1);
    this.offlineSince.delete(playerId);
    this.touch();
    // Un joueur prêt qui revient alors que plus personne n'est attendu : la revanche part (la
    // connexion est ensuite diffusée par l'appelant, comme toute entrée dans le salon).
    this.#checkRematch();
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
    // Une coupure ne lance jamais la revanche tout de suite : celui qui part sans avoir répondu
    // est encore attendu HOST_GRACE_MS (voir #awaitedForRematch), puis elle part sans lui.
    this.#scheduleRematch();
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

  /** L'hôte ajoute l'ordinateur au salon d'attente, au niveau choisi. */
  addBot(playerId, level) {
    this.#assertHost(playerId);
    if (this.status !== 'lobby') throw new GameError('L’ordinateur s’ajoute dans le salon d’attente, avant de lancer la partie.');
    if (!this.planBot) throw new GameError('L’ordinateur n’est pas disponible.');
    if (!BOT_LEVELS.includes(level)) throw new GameError(LEVEL_ERROR);
    if (this.players.length >= MAX_PLAYERS) throw new GameError('Ce salon est complet (4 joueurs maximum).');
    const base = BOT_NAMES[level];
    let name = base;
    for (let n = 2; this.players.some((p) => sameName(p.name, name)); n++) name = `${base} ${n}`;
    const bot = { id: randomUUID(), token: null, name, joinedAt: this.now(), bot: level };
    this.players.push(bot);
    this.touch();
    return bot;
  }

  /** L'hôte retire l'ordinateur du salon d'attente. */
  removeBot(playerId, botId) {
    this.#assertHost(playerId);
    if (this.status !== 'lobby') throw new GameError('L’ordinateur se retire dans le salon d’attente.');
    const bot = this.players.find((p) => p.id === botId && p.bot);
    if (!bot) throw new GameError('Cet ordinateur n’est plus dans le salon.');
    this.players = this.players.filter((p) => p !== bot);
    this.touch();
  }

  /** Jamais l'ordinateur : il n'a pas de jeton de reprise. */
  playerByToken(token) {
    if (typeof token !== 'string') return null;
    return this.players.find((p) => !p.bot && p.token === token) ?? null;
  }

  /** Prochain hôte : un humain connecté, sinon le premier humain, sinon personne. */
  #nextHost() {
    const humans = this.humans;
    return (humans.find((p) => this.isConnected(p.id)) ?? humans[0])?.id ?? null;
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
    this.rematchVotes.delete(playerId);
    if (this.hostId === playerId) this.hostId = this.#nextHost();
    this.touch();
    this.#checkRematch(this.random);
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

  /** L'hôte est-il parti (ou hors ligne depuis HOST_GRACE_MS au moins) ? */
  #hostAway() {
    if (!this.hostId || !this.players.some((p) => p.id === this.hostId && !p.bot)) return true;
    const since = this.offlineSinceOf(this.hostId);
    return since !== null && this.now() - since >= HOST_GRACE_MS;
  }

  /**
   * Fin de partie dont l'hôte est absent : le rôle passe au premier humain connecté, sans
   * attendre que quelqu'un clique (appelé par le nettoyage périodique).
   * Au salon d'attente, le salon ne change pas tout seul (sa place est libérée au bout de
   * LOBBY_SEAT_MS) : les joueurs présents y voient les commandes de l'hôte dès HOST_GRACE_MS,
   * et le premier qui s'en sert devient l'hôte (#assertHost ; canTakeOver dans public/app.js).
   * @returns {boolean} vrai si l'hôte a changé
   */
  handOverHost() {
    if (this.status !== 'ended' || !this.#hostAway()) return false;
    const next = this.humans.find((p) => this.isConnected(p.id));
    if (!next || next.id === this.hostId) return false;
    this.hostId = next.id;
    this.touch();
    return true;
  }

  /**
   * Hors partie, un joueur présent peut agir à la place d'un hôte hors ligne depuis
   * HOST_GRACE_MS : il devient l'hôte.
   */
  #assertHost(playerId) {
    const player = this.player(playerId);
    if (this.hostId === playerId) return;
    if (this.status !== 'playing' && !player.bot && this.#hostAway()) {
      this.hostId = playerId;
      this.touch();
      return;
    }
    throw new GameError('Seul l’hôte du salon peut faire cela.');
  }

  /**
   * Change les réglages fournis (les autres restent). Renvoie false si rien ne change : le
   * salon n'est alors ni modifié ni diffusé.
   */
  updateSettings(playerId, settings) {
    this.#assertHost(playerId);
    if (this.status === 'playing') throw new GameError('Les réglages ne changent pas en cours de partie.');
    const next = { ...this.settings };
    let provided = 0;
    if (settings?.turnSeconds !== undefined) {
      const turnSeconds = Number(settings.turnSeconds);
      if (!TURN_DURATIONS.includes(turnSeconds)) throw new GameError('Durée de tour invalide.');
      next.turnSeconds = turnSeconds;
      provided += 1;
    }
    if (settings?.wordCheck !== undefined) {
      if (typeof settings.wordCheck !== 'boolean') {
        throw new GameError('Choisissez si la vérification des mots est autorisée ou interdite.');
      }
      next.wordCheck = settings.wordCheck;
      provided += 1;
    }
    if (provided === 0) throw new GameError('Aucun réglage à changer.');
    if (next.turnSeconds === this.settings.turnSeconds && next.wordCheck === this.settings.wordCheck) return false;
    this.settings = next;
    this.touch();
    return true;
  }

  start(playerId, random) {
    this.#assertHost(playerId);
    if (this.status === 'playing') throw new GameError('La partie est déjà lancée.');
    this.#startGame(random);
  }

  /** Nouvelle partie avec les joueurs du salon, dans un ordre tiré au sort. */
  #startGame(random) {
    if (this.players.length < MIN_PLAYERS) throw new GameError('Il faut au moins deux joueurs.');
    const order = shuffle(this.players.map(({ id, name }) => ({ id, name })), random);
    this.game = new Game({ players: order, isWord: this.isWord, random });
    this.status = 'playing';
    this.round += 1;
    this.rematchVotes.clear();
    this.#clearRematchTimer();
    this.touch();
    this.#afterGameChange();
  }

  /** Retour au salon après une partie, avec les mêmes joueurs. */
  backToLobby(playerId) {
    this.#assertHost(playerId);
    if (this.status !== 'ended') throw new GameError('La partie n’est pas terminée.');
    this.status = 'lobby';
    this.game = null;
    this.rematchVotes.clear();
    this.#clearRematchTimer();
    this.touch();
  }

  /**
   * « Revanche » : chaque joueur se dit prêt (ou ne l'est plus). Quand tous les humains
   * attendus sont prêts (voir #awaitedForRematch), une nouvelle partie commence avec les mêmes
   * réglages, sans l'hôte.
   * @returns {{started: boolean}}
   */
  rematch(playerId, random) {
    const player = this.player(playerId);
    if (this.status !== 'ended') throw new GameError('La partie n’est pas terminée.');
    if (player.bot) throw new GameError('L’ordinateur est toujours prêt.');
    if (this.rematchVotes.has(playerId)) {
      this.rematchVotes.delete(playerId);
    } else {
      if (this.players.length < MIN_PLAYERS) {
        throw new GameError('Il faut au moins deux joueurs pour une revanche. Invitez quelqu’un ou ajoutez l’ordinateur.');
      }
      this.rematchVotes.add(playerId);
    }
    this.touch();
    return { started: this.#checkRematch(random) };
  }

  /**
   * Un humain qui n'a pas répondu est attendu pour la revanche tant qu'il est connecté, et
   * pendant HOST_GRACE_MS après son départ (une coupure passagère ne le laisse pas de côté).
   * Le client affiche le même compte (rematchView, public/app.js).
   */
  #awaitedForRematch(playerId) {
    const since = this.offlineSinceOf(playerId);
    return since === null || this.now() - since < HOST_GRACE_MS;
  }

  /**
   * Lance la revanche si chaque humain a voté ou n'est plus attendu, et qu'au moins un des
   * joueurs prêts est là.
   */
  #maybeStartRematch(random) {
    if (this.disposed || this.status !== 'ended' || this.rematchVotes.size === 0 || this.players.length < MIN_PLAYERS) {
      return false;
    }
    const humans = this.humans;
    if (!humans.some((p) => this.rematchVotes.has(p.id) && this.isConnected(p.id))) return false;
    if (!humans.every((p) => this.rematchVotes.has(p.id) || !this.#awaitedForRematch(p.id))) return false;
    this.#startGame(random);
    return true;
  }

  /** Lance la revanche si elle est prête, sinon programme le moment où elle pourra l'être. */
  #checkRematch(random = this.random) {
    if (this.#maybeStartRematch(random)) return true;
    this.#scheduleRematch();
    return false;
  }

  /**
   * Si la revanche n'attend plus que des absents qui n'ont pas répondu, elle part quand le
   * dernier d'entre eux cesse d'être attendu, sans que personne ait à revoter.
   */
  #scheduleRematch() {
    this.#clearRematchTimer();
    if (this.disposed || this.status !== 'ended' || this.rematchVotes.size === 0) return;
    let at = -Infinity;
    for (const p of this.humans) {
      if (this.rematchVotes.has(p.id)) continue;
      const since = this.offlineSinceOf(p.id);
      // Un joueur présent n'a pas répondu : c'est son vote (ou son départ) qui décidera.
      if (since === null) return;
      at = Math.max(at, since + HOST_GRACE_MS);
    }
    const wait = at - this.now();
    if (!(wait > 0)) return;
    this.rematchTimer = this.timers.set(() => {
      this.rematchTimer = null;
      if (this.#maybeStartRematch(this.random)) this.onUpdate?.(this);
    }, wait);
  }

  #clearRematchTimer() {
    if (this.rematchTimer) this.timers.clear(this.rematchTimer);
    this.rematchTimer = null;
  }

  /**
   * Filet de sécurité du nettoyage périodique : lance une revanche prête dont le minuteur
   * aurait manqué. @returns {boolean} vrai si une partie a commencé
   */
  startRematchIfReady() {
    return this.#maybeStartRematch(this.random);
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
    if (typeof rawText !== 'string') throw new GameError('Message vide.');
    const text = rawText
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
    this.#endBotOnlyGame();
    if (this.game.status === 'ended') {
      this.status = 'ended';
      this.#recordResult();
      return;
    }
    this.#armTurn();
  }

  /** Chronomètre du tour d'un humain, ou coup de l'ordinateur après un court délai. */
  #armTurn() {
    // Salon fermé ou serveur à l'arrêt : plus aucun minuteur.
    if (this.disposed) return;
    const turn = this.game.turn;
    if (this.botLevelOf(this.game.currentPlayer.id)) {
      const delay = BOT_DELAY_MIN_MS + Math.floor(this.random() * BOT_DELAY_SPREAD_MS);
      this.timer = this.timers.set(() => this.#botTurn(turn), delay);
      return;
    }
    const seconds = this.settings.turnSeconds;
    if (seconds > 0) {
      this.turnDeadline = this.now() + seconds * 1000;
      this.timer = this.timers.set(() => this.#onTimeout(turn), seconds * 1000);
    }
  }

  /**
   * Plus aucun humain en lice (tous ont abandonné) : l'ordinateur ne joue pas seul contre
   * lui-même. Ses places abandonnent à leur tour, la plus faible d'abord, jusqu'à la fin de la
   * partie : le mieux placé l'emporte, et la revanche devient possible tout de suite.
   */
  #endBotOnlyGame() {
    const game = this.game;
    if (game?.status !== 'playing') return;
    const active = game.activePlayers;
    if (active.some((p) => !this.botLevelOf(p.id))) return;
    // Tri stable : à score égal, l'ordre de jeu départage.
    for (const bot of [...active].sort((a, b) => a.score - b.score)) {
      if (game.status !== 'playing') break;
      game.resign(bot.id);
    }
  }

  /** Résultat de la partie finie, ajouté une seule fois par partie. */
  #recordResult() {
    const end = this.game?.end;
    if (!end || this.series.at(-1)?.round === this.round) return;
    this.series.push({
      round: this.round,
      winnerIds: [...end.winnerIds],
      scores: Object.fromEntries(this.game.players.map((p) => [p.id, p.score])),
    });
    if (this.series.length > SERIES_LIMIT) this.series.splice(0, this.series.length - SERIES_LIMIT);
  }

  #onTimeout(turn) {
    this.timer = null;
    const game = this.game;
    if (!game || game.status !== 'playing' || game.turn !== turn) return;
    game.pass(game.currentPlayer.id, 'timeout');
    this.#afterGameChange();
    this.onUpdate?.(this);
  }

  /**
   * Coup de l'ordinateur. Game reste le seul arbitre : un coup refusé (ou une panne du
   * générateur) passe le tour, pour que la partie ne reste jamais bloquée.
   */
  #botTurn(turn) {
    this.timer = null;
    const game = this.game;
    if (!game || game.status !== 'playing' || game.turn !== turn) return;
    const bot = game.currentPlayer;
    const level = this.botLevelOf(bot.id);
    if (!level) return;
    const started = performance.now();
    try {
      if (!this.planBot) throw new Error('ordinateur indisponible');
      const action = this.planBot(game, bot.id, level);
      if (action?.type === 'play') game.play(bot.id, action.placements);
      else if (action?.type === 'exchange') game.exchange(bot.id, action.tileIds);
      else game.pass(bot.id);
    } catch (error) {
      this.logger?.warn?.(`Salon ${this.code} : coup de l’ordinateur impossible (${error?.message ?? error}), tour passé.`);
      if (game.status === 'playing' && game.turn === turn) {
        try {
          game.pass(bot.id);
        } catch {
          // Rien de plus à faire : le prochain tour de l'ordinateur sera retenté.
        }
      }
    }
    const elapsed = performance.now() - started;
    if (elapsed > BOT_SLOW_MS) this.logger?.warn?.(`Salon ${this.code} : l’ordinateur a mis ${Math.round(elapsed)} ms à préparer son coup.`);
    this.#afterGameChange();
    this.onUpdate?.(this);
  }

  #clearTimer() {
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
    this.turnDeadline = null;
  }

  dispose() {
    this.disposed = true;
    this.#clearTimer();
    this.#clearRematchTimer();
  }

  /** Relance le chronomètre du tour en cours pour `ms` millisecondes (reprise après redémarrage). */
  resumeTurnTimer(ms) {
    this.#clearTimer();
    if (!this.game || this.game.status !== 'playing') return;
    const turn = this.game.turn;
    this.turnDeadline = this.now() + ms;
    this.timer = this.timers.set(() => this.#onTimeout(turn), ms);
  }

  /**
   * Instantané du salon pour la sauvegarde. Les jetons de reprise sont gardés (ils permettent
   * de reprendre sa place), mais pas les connexions, le minuteur, les votes de revanche ni
   * l'adresse du créateur. `idleMs` est le temps déjà passé sans activité ni joueur connecté,
   * celui que compte le nettoyage : il vaut 0 tant que quelqu'un est là.
   */
  toJSON(now) {
    const at = typeof now === 'number' ? now : this.now();
    return {
      code: this.code,
      players: this.players.map(({ id, token, name, joinedAt, bot }) =>
        bot ? { id, token: null, name, joinedAt, bot } : { id, token, name, joinedAt },
      ),
      hostId: this.hostId,
      status: this.status,
      // wordCheck n'est écrit que s'il diffère de la valeur par défaut : un salon sans réglage
      // nouveau garde exactement le contenu des fichiers d'avant.
      settings:
        this.settings.wordCheck === DEFAULT_SETTINGS.wordCheck ? { turnSeconds: this.settings.turnSeconds } : { ...this.settings },
      chat: this.chat.map((message) => ({ ...message })),
      turnRemainingMs: this.turnDeadline ? Math.max(0, this.turnDeadline - at) : null,
      idleMs: this.connectedCount > 0 ? 0 : Math.max(0, at - this.updatedAt),
      round: this.round,
      series: structuredClone(this.series),
      game: this.game?.toJSON() ?? null,
    };
  }

  /**
   * Recrée un salon sauvegardé. Au démarrage, tout le monde est considéré comme parti à
   * `bootNow` : les délais de grâce (tour d'un absent, places d'attente) repartent de zéro,
   * et le temps d'arrêt du serveur n'est pas décompté du tour en cours.
   * L'inactivité déjà écoulée (`idleMs`) est reprise, sans le temps d'arrêt : un salon
   * abandonné est supprimé au bout du même temps, même si le serveur redémarre entre-temps.
   * Si c'était au tour de l'ordinateur, il rejoue après son délai habituel.
   */
  static fromJSON(data, deps, bootNow = deps.now()) {
    const room = new Room({ ...deps, code: data.code });
    room.players = data.players.map(({ id, token, name, joinedAt, bot }) => {
      const player = { id, token: BOT_LEVELS.includes(bot) ? null : token, name, joinedAt: Number.isFinite(joinedAt) ? joinedAt : bootNow };
      if (BOT_LEVELS.includes(bot)) player.bot = bot;
      return player;
    });
    const humans = room.humans;
    room.hostId = humans.some((p) => p.id === data.hostId) ? data.hostId : (humans[0]?.id ?? null);
    room.status = data.status;
    room.settings = restoredSettings(data.settings);
    room.chat = (data.chat ?? [])
      .filter((m) => m && typeof m.text === 'string' && typeof m.name === 'string')
      .slice(-CHAT_LIMIT)
      .map((m) => ({ ...m }));
    room.series = restoredSeries(data.series);
    room.game = data.game ? Game.fromJSON(data.game, { isWord: deps.isWord, random: deps.random }) : null;
    if (room.status !== 'lobby' && !room.game) throw new GameError('Partie sauvegardée manquante.');
    if (room.status === 'lobby') room.game = null;
    // Sauvegardes d'avant le décompte des parties : la partie en cours (ou finie) est la dernière.
    room.round = Number.isInteger(data.round) && data.round >= 0 ? data.round : (room.series.at(-1)?.round ?? 0) + (room.game ? 1 : 0);
    for (const p of room.players) room.offlineSince.set(p.id, bootNow);
    // Sans cela, chaque redémarrage remettrait à zéro le délai de nettoyage des salons abandonnés.
    room.updatedAt = bootNow - (Number.isFinite(data.idleMs) ? Math.max(0, data.idleMs) : 0);
    // Sauvegarde d'avant cette règle : une partie où seul l'ordinateur restait en lice s'arrête.
    if (room.status === 'playing') room.#endBotOnlyGame();
    if (room.status === 'playing' && room.game.status === 'ended') {
      room.status = 'ended';
      room.#recordResult();
    }
    if (room.status === 'playing') {
      const full = room.settings.turnSeconds * 1000;
      if (room.botLevelOf(room.game.currentPlayer.id)) {
        room.#armTurn();
      } else if (full > 0) {
        const saved = Number.isFinite(data.turnRemainingMs) ? data.turnRemainingMs : full;
        room.resumeTurnTimer(Math.min(full, Math.max(RESUME_MIN_TURN_MS, saved)));
      }
    }
    return room;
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
        bot: p.bot ?? null,
        connected: this.isConnected(p.id),
        offlineSince: this.offlineSinceOf(p.id),
      })),
      chat: this.chat.slice(-50),
      turnDeadline: this.turnDeadline,
      serverTime: this.now(),
      rematchVotes: [...this.rematchVotes],
      round: this.round,
      series: this.series,
      game: this.game ? this.game.viewFor(playerId) : null,
    };
  }
}

export class RoomManager {
  /**
   * @param {object} options
   * @param {{planTurn: (game: Game, playerId: string, level: string) => object}|null} [options.bot]
   *   l'ordinateur (null : on ne peut pas l'ajouter à un salon)
   * @param {number} [options.missLimit] codes inconnus tentés au plus par client en 10 minutes
   */
  constructor({
    isWord,
    now = Date.now,
    random,
    onUpdate,
    maxRooms = 1000,
    createLimit = CREATE_LIMIT,
    openLobbyLimit = OPEN_LOBBY_LIMIT,
    missLimit = MISS_LIMIT,
    timers = { set: (fn, ms) => setTimeout(fn, ms), clear: (t) => clearTimeout(t) },
    store = null,
    bot = null,
    logger = null,
  }) {
    this.isWord = isWord;
    this.now = now;
    this.random = random;
    this.onUpdate = onUpdate;
    this.maxRooms = maxRooms;
    this.createLimit = createLimit;
    this.openLobbyLimit = openLobbyLimit;
    this.missLimit = missLimit;
    this.timers = timers;
    this.store = store;
    this.bot = bot;
    this.logger = logger;
    this.rooms = new Map();
    this.creations = new Map();
    /** Codes inconnus tentés, par client : dates des essais récents. */
    this.misses = new Map();
    this.store?.attach(
      (code) => this.rooms.get(code)?.toJSON() ?? null,
      () => [...this.rooms.keys()],
    );
  }

  /** Dépendances communes à tous les salons. */
  #roomDeps() {
    return {
      isWord: this.isWord,
      now: this.now,
      random: this.random,
      onUpdate: this.onUpdate,
      onChange: (room) => this.store?.markDirty(room.code),
      timers: this.timers,
      planBot: this.bot?.planTurn ?? null,
      logger: this.logger,
    };
  }

  /** Ferme un salon et efface sa sauvegarde. */
  #delete(code) {
    this.rooms.get(code)?.dispose();
    this.rooms.delete(code);
    this.store?.remove(code);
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
    const room = new Room({ ...this.#roomDeps(), code: this.#newCode(), creatorKey: clientKey ?? null });
    const player = room.addPlayer(name);
    this.rooms.set(room.code, room);
    return { room, player };
  }

  /**
   * Partie seul contre l'ordinateur : un salon avec l'ordinateur, lancé tout de suite. Mêmes
   * limites que la création d'un salon.
   */
  createSolo(name, level, { clientKey, random } = {}) {
    if (!this.bot?.planTurn) throw new GameError('L’ordinateur n’est pas disponible.');
    if (!BOT_LEVELS.includes(level)) throw new GameError(LEVEL_ERROR);
    const { room, player } = this.create(name, { clientKey });
    try {
      room.addBot(player.id, level);
      room.start(player.id, random);
    } catch (error) {
      this.#delete(room.code);
      throw error;
    }
    return { room, player };
  }

  /** Le salon de ce code, ou null. */
  find(rawCode) {
    return this.rooms.get(cleanCode(rawCode)) ?? null;
  }

  get(rawCode) {
    const room = this.find(rawCode);
    if (!room) throw new GameError('Salon introuvable. Vérifiez le code.', { reason: 'salon-introuvable' });
    return room;
  }

  #recentMisses(clientKey) {
    const now = this.now();
    return (this.misses.get(clientKey) ?? []).filter((t) => now - t < MISS_WINDOW_MS);
  }

  /**
   * Salon cherché par un client qui tape ou reçoit un code. Au-delà de `missLimit` codes
   * inconnus en 10 minutes, le client est refusé, même avec un bon code : la limite ne doit pas
   * dire elle-même si un code existe.
   */
  #lookup(rawCode, clientKey) {
    if (clientKey) {
      const recent = this.#recentMisses(clientKey);
      if (recent.length >= this.missLimit) throw new GameError(MISS_ERROR, { reason: 'trop-de-codes' });
      const room = this.find(rawCode);
      if (room) return room;
      recent.push(this.now());
      this.misses.set(clientKey, recent);
    }
    return this.get(rawCode);
  }

  join(code, name, { clientKey } = {}) {
    const room = this.#lookup(code, clientKey);
    const player = room.addPlayer(name);
    return { room, player };
  }

  /** Ce que montre une invitation avant d'entrer : compte dans les codes tentés. */
  peek(code, { clientKey } = {}) {
    return this.#lookup(code, clientKey);
  }

  /**
   * Reprise d'une place avec son jeton. Salon inconnu et jeton faux donnent la même erreur :
   * la reprise ne permet pas de savoir si un code de salon existe.
   */
  resume(code, token) {
    const room = this.find(code);
    const player = room && typeof token === 'string' ? room.playerByToken(token) : null;
    if (!player) throw new GameError('Votre place dans ce salon n’existe plus.', { reason: 'place-perdue' });
    return { room, player };
  }

  /**
   * Recrée les salons sauvegardés (voir Room.fromJSON). Les codes déjà ouverts sont ignorés.
   * @returns {{restored: number, failed: Array<{code: string, error: Error}>}}
   */
  restore(list, bootNow = this.now()) {
    let restored = 0;
    const failed = [];
    for (const data of list ?? []) {
      const code = data?.code;
      if (typeof code === 'string' && this.rooms.has(code)) continue;
      try {
        const room = Room.fromJSON(data, this.#roomDeps(), bootNow);
        this.rooms.set(room.code, room);
        restored += 1;
      } catch (error) {
        failed.push({ code, error });
      }
    }
    return { restored, failed };
  }

  /** Arrête les minuteurs de tous les salons (arrêt du serveur), sans rien effacer. */
  disposeAll() {
    for (const room of this.rooms.values()) room.dispose();
  }

  /**
   * Supprime les salons vides ou abandonnés, libère les places d'attente fantômes, passe
   * l'hôte absent d'une partie finie à un joueur présent, et lance une revanche prête.
   * Un salon où ne reste que l'ordinateur est vide.
   * @returns {Room[]} salons modifiés, encore ouverts, dont il faut diffuser l'état.
   */
  sweep() {
    const now = this.now();
    const changed = new Set();
    for (const [code, room] of this.rooms) {
      if (room.releaseStaleSeats()) changed.add(room);
      if (room.handOverHost()) changed.add(room);
      // Filet de sécurité : le minuteur de la revanche la lance normalement à l'heure.
      if (room.startRematchIfReady()) changed.add(room);
      const idle = now - room.updatedAt;
      const empty = room.humans.length === 0;
      const nobodyHere = room.connectedCount === 0;
      const limit = room.status === 'playing' ? 6 * 3600_000 : 10 * 60_000;
      if (empty || (nobodyHere && idle > limit)) this.#delete(code);
    }
    for (const [key, times] of this.creations) {
      const recent = times.filter((t) => now - t < CREATE_WINDOW_MS);
      if (recent.length) this.creations.set(key, recent);
      else this.creations.delete(key);
    }
    for (const [key, times] of this.misses) {
      const recent = times.filter((t) => now - t < MISS_WINDOW_MS);
      if (recent.length) this.misses.set(key, recent);
      else this.misses.delete(key);
    }
    return [...changed].filter((room) => this.rooms.has(room.code));
  }

  /** Ferme tout de suite un salon d'attente où ce joueur était seul, sans autre onglet ouvert. */
  discardIfAbandoned(room, playerId) {
    const humans = room.humans;
    const alone = humans.length === 1 && humans[0].id === playerId;
    if (room.status === 'lobby' && alone && room.connectedCount === 0) this.#delete(room.code);
  }

  get size() {
    return this.rooms.size;
  }
}
