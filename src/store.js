import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { BLANK, BOARD_SIZE, LETTERS, RACK_SIZE } from './game/constants.js';
import { BOT_LEVELS, MAX_PLAYERS, SERIES_LIMIT, TURN_DURATIONS } from './rooms.js';

/**
 * Sauvegarde des salons : un fichier JSON par salon, `<CODE>.json`, écrit de façon atomique
 * (fichier temporaire puis renommage). Le contenu est
 * `{"format":1,"savedAt":ms,"final":bool,"room":{...}}`, où `room` vient de Room#toJSON().
 *
 * Un seul processus écrit dans le dossier : sur Railway, un volume interdit les réplicas et
 * deux déploiements actifs en même temps.
 */

/** Version du format des fichiers. À augmenter seulement pour un changement incompatible. */
export const FORMAT = 1;

/**
 * Migrations : `MIGRATIONS[n]` transforme un salon au format n en salon au format n + 1.
 * Un champ ajouté et facultatif (valeur par défaut au chargement) ne demande pas de migration :
 * c'est le cas de l'ordinateur (`players[].bot`, jeton null), de `settings.wordCheck`, de
 * `round` et de `series`, lus avec leur valeur par défaut dans un fichier qui ne les a pas.
 */
export const MIGRATIONS = {};

const ROOM_FILE = /^[A-HJ-NP-Z2-9]{5}\.json$/;
const ROOM_CODE = /^[A-HJ-NP-Z2-9]{5}$/;
const STATUSES = ['lobby', 'playing', 'ended'];
const GAME_STATUSES = ['playing', 'ended'];
const QUARANTINE_DIR = 'corrompus';
const QUARANTINE_KEEP = 20;
/**
 * Au-delà de cette inactivité, temps d'arrêt compris, un salon n'est pas restauré : le
 * nettoyage l'aurait supprimé.
 */
const MAX_AGE_PLAYING_MS = 6 * 3600_000;
const MAX_AGE_OTHER_MS = 30 * 60_000;
const ERROR_LOG_INTERVAL_MS = 30_000;
const RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
// Les fichiers contiennent les jetons de reprise : lisibles par le seul propriétaire (sans effet sous Windows).
const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const TILE_TOTAL = Object.values(LETTERS).reduce((sum, { count }) => sum + count, 0);

/**
 * Dossier de sauvegarde : STATE_DIR, sinon `salons/` dans le volume Railway monté.
 * Renvoie null quand aucun des deux n'est défini : la sauvegarde est alors désactivée.
 */
export function resolveStateDir(env = process.env) {
  const explicit = env.STATE_DIR?.trim();
  if (explicit) return path.resolve(explicit);
  const volume = env.RAILWAY_VOLUME_MOUNT_PATH?.trim();
  if (volume) return path.join(volume, 'salons');
  return null;
}

/** Erreur de contenu d'un fichier de sauvegarde (message sans donnée personnelle). */
class SnapshotError extends Error {}

const fail = (message) => {
  throw new SnapshotError(message);
};
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.length > 0;
const isTile = (tile) => isObject(tile) && isText(tile.id) && Object.hasOwn(LETTERS, tile.letter);

/**
 * Vérifie qu'un salon sauvegardé est cohérent avant de le restaurer. Lève une erreur sinon.
 * @param {object} room contenu de `room` dans le fichier
 * @param {string} [expectedCode] code attendu (nom du fichier)
 */
export function validateRoomData(room, expectedCode) {
  if (!isObject(room)) fail('salon absent');
  if (typeof room.code !== 'string' || !ROOM_CODE.test(room.code)) fail('code de salon invalide');
  if (expectedCode !== undefined && room.code !== expectedCode) fail('le code ne correspond pas au nom du fichier');

  const { players } = room;
  if (!Array.isArray(players) || players.length < 1 || players.length > MAX_PLAYERS) fail('nombre de joueurs invalide');
  for (const p of players) {
    if (!isObject(p) || !isText(p.id) || !isText(p.name)) fail('joueur invalide');
    // L'ordinateur n'a pas de jeton de reprise ; un humain en a toujours un.
    if (p.bot === undefined ? !isText(p.token) : !BOT_LEVELS.includes(p.bot) || p.token !== null) fail('joueur invalide');
  }
  if (new Set(players.map((p) => p.id)).size !== players.length) fail('joueur en double');
  const tokens = players.filter((p) => p.bot === undefined).map((p) => p.token);
  if (new Set(tokens).size !== tokens.length) fail('jeton de reprise en double');

  if (!STATUSES.includes(room.status)) fail('état du salon invalide');
  if (room.settings !== undefined && (!isObject(room.settings) || !TURN_DURATIONS.includes(room.settings.turnSeconds))) {
    fail('durée de tour invalide');
  }
  if (room.settings?.wordCheck !== undefined && typeof room.settings.wordCheck !== 'boolean') {
    fail('réglage de vérification des mots invalide');
  }
  if (room.round !== undefined && !(Number.isInteger(room.round) && room.round >= 0)) fail('numéro de partie invalide');
  if (room.series !== undefined) {
    const valid =
      Array.isArray(room.series) &&
      room.series.length <= SERIES_LIMIT &&
      room.series.every((r) => isObject(r) && Array.isArray(r.winnerIds) && isObject(r.scores));
    if (!valid) fail('résultats des parties invalides');
  }
  if (room.chat !== undefined && !Array.isArray(room.chat)) fail('discussion invalide');
  if (room.turnRemainingMs != null && !Number.isFinite(room.turnRemainingMs)) fail('temps de tour invalide');
  if (room.idleMs != null && !(Number.isFinite(room.idleMs) && room.idleMs >= 0)) fail('durée d’inactivité invalide');

  if (room.game == null) {
    if (room.status !== 'lobby') fail('partie absente');
    return;
  }
  validateGameData(room.game);
  // Une partie finie peut rester marquée « en cours » côté salon (corrigé à la restauration),
  // mais un salon terminé avec une partie en cours n'arrive jamais.
  if (room.status === 'ended' && room.game.status !== 'ended') fail('salon terminé avec une partie en cours');
}

function validateGameData(game) {
  if (!isObject(game)) fail('partie invalide');
  const { board, bag, players } = game;
  if (!Array.isArray(board) || board.length !== BOARD_SIZE) fail('plateau invalide');
  const counts = Object.fromEntries(Object.keys(LETTERS).map((letter) => [letter, 0]));
  for (const row of board) {
    if (!Array.isArray(row) || row.length !== BOARD_SIZE) fail('plateau invalide');
    for (const cell of row) {
      if (cell === null) continue;
      if (!isObject(cell) || typeof cell.letter !== 'string' || !/^[A-Z]$/.test(cell.letter)) fail('case invalide');
      counts[cell.blank ? BLANK : cell.letter] += 1;
    }
  }

  if (!Array.isArray(players) || players.length < 2 || players.length > MAX_PLAYERS) fail('joueurs de la partie invalides');
  const ids = new Set();
  const tiles = [];
  if (!Array.isArray(bag)) fail('sac invalide');
  tiles.push(...bag);
  for (const p of players) {
    if (!isObject(p) || !isText(p.id) || typeof p.name !== 'string') fail('joueur de la partie invalide');
    if (!Number.isFinite(p.score ?? 0)) fail('score invalide');
    if (!Array.isArray(p.rack) || p.rack.length > RACK_SIZE) fail('chevalet invalide');
    ids.add(p.id);
    tiles.push(...p.rack);
  }
  if (ids.size !== players.length) fail('joueur de la partie en double');

  const tileIds = new Set();
  for (const tile of tiles) {
    if (!isTile(tile)) fail('lettre invalide');
    tileIds.add(tile.id);
    counts[tile.letter] += 1;
  }
  if (tileIds.size !== tiles.length) fail('lettre en double');
  let total = 0;
  for (const [letter, { count }] of Object.entries(LETTERS)) {
    if (counts[letter] !== count) fail(`nombre de lettres ${letter} incorrect (${counts[letter]} au lieu de ${count})`);
    total += counts[letter];
  }
  if (total !== TILE_TOTAL) fail('nombre total de lettres incorrect');

  if (!GAME_STATUSES.includes(game.status)) fail('état de la partie invalide');
  if (!Number.isInteger(game.currentIndex) || game.currentIndex < 0 || game.currentIndex >= players.length) {
    fail('joueur courant invalide');
  }
  if (game.status === 'playing' && players[game.currentIndex].resigned) fail('le joueur courant a abandonné');
  if (!Number.isInteger(game.turn) || game.turn < 1) fail('numéro de tour invalide');
  if (game.history !== undefined && !(Array.isArray(game.history) && game.history.every(isObject))) {
    fail('historique invalide');
  }
  if (game.lastMove !== undefined) {
    const inBoard = (n) => Number.isInteger(n) && n >= 0 && n < BOARD_SIZE;
    if (!Array.isArray(game.lastMove) || !game.lastMove.every((m) => isObject(m) && inBoard(m.row) && inBoard(m.col))) {
      fail('dernier coup invalide');
    }
  }
  if (game.end != null && !isObject(game.end)) fail('fin de partie invalide');
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Message d'erreur sans extrait de données : JSON.parse et certaines TypeError citent le
 * contenu, jetons de reprise compris. On ne garde que nos propres messages et les codes système.
 */
function describe(error) {
  if (error instanceof SnapshotError || error?.name === 'GameError') return error.message;
  if (error instanceof SyntaxError) return 'JSON illisible';
  return error?.code ?? error?.name ?? 'erreur inconnue';
}

export class RoomStore {
  /**
   * @param {object} options
   * @param {string} options.dir dossier des fichiers de salon
   * @param {{info?:Function, warn?:Function, error?:Function}} [options.logger]
   * @param {() => number} [options.now]
   * @param {number} [options.debounceMs] regroupement des écritures
   * @param {number} [options.format] format écrit (tests de migration)
   * @param {Record<number, (room: object) => object>} [options.migrations]
   */
  constructor({ dir, logger = console, now = Date.now, debounceMs = 200, format = FORMAT, migrations = MIGRATIONS }) {
    this.dir = path.resolve(dir);
    this.logger = logger;
    this.now = now;
    this.debounceMs = debounceMs;
    this.format = format;
    this.migrations = migrations;
    /** Vrai une fois le dossier vérifié en écriture par loadAll(). */
    this.active = false;
    /** Vrai pendant l'arrêt : plus aucune écriture n'est programmée. */
    this.closed = false;
    this.dirty = new Set();
    this.timer = null;
    this.chains = new Map();
    this.seq = 0;
    this.lastSavedAt = null;
    this.errors = 0;
    this.lastErrorLogAt = -Infinity;
    this.serialize = () => null;
    this.listCodes = () => [];
  }

  /**
   * Relie la sauvegarde aux salons.
   * @param {(code: string) => object|null} serialize instantané d'un salon, null s'il n'existe plus
   * @param {() => Iterable<string>} listCodes codes de tous les salons ouverts
   */
  attach(serialize, listCodes = () => []) {
    this.serialize = serialize;
    this.listCodes = listCodes;
  }

  #file(code) {
    return path.join(this.dir, `${code}.json`);
  }

  #tmpFile(code) {
    this.seq += 1;
    return path.join(this.dir, `${code}.json.${process.pid}.${this.seq}.tmp`);
  }

  /** Signale un salon modifié : il sera écrit au prochain regroupement. */
  markDirty(code) {
    if (this.closed || !this.active) return;
    this.dirty.add(code);
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
    this.timer.unref?.();
  }

  #cancelTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * Contenu du fichier d'un salon, sérialisé maintenant. null : le salon n'existe plus.
   * undefined : la sérialisation a échoué (erreur comptée).
   */
  #body(code, final) {
    try {
      const room = this.serialize(code);
      if (!room) return null;
      return JSON.stringify({ format: this.format, savedAt: this.now(), final, room });
    } catch (error) {
      this.#failed(code, error);
      return undefined;
    }
  }

  /** Ajoute une opération à la file du salon : les écritures d'un même salon restent dans l'ordre. */
  #enqueue(code, task) {
    const previous = this.chains.get(code) ?? Promise.resolve();
    const next = previous
      .then(task)
      .catch((error) => this.#failed(code, error))
      .then(() => {
        if (this.chains.get(code) === next) this.chains.delete(code);
      });
    this.chains.set(code, next);
    return next;
  }

  #queueBody(code, body) {
    if (body === undefined) return;
    if (body === null) {
      this.#queueUnlink(code);
      return;
    }
    this.#enqueue(code, () => this.#write(code, body));
  }

  async #write(code, body) {
    const file = this.#file(code);
    const tmp = this.#tmpFile(code);
    try {
      const handle = await fsp.open(tmp, 'w', FILE_MODE);
      try {
        await handle.writeFile(body, 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await fsp.rename(tmp, file);
      } catch (error) {
        // Sous Windows, un fichier ouvert ailleurs (antivirus, indexation) bloque un instant le renommage.
        if (!RETRY_CODES.has(error.code)) throw error;
        await delay(50);
        await fsp.rename(tmp, file);
      }
      this.lastSavedAt = this.now();
    } catch (error) {
      await fsp.unlink(tmp).catch(() => {});
      throw error;
    }
  }

  #queueUnlink(code) {
    this.#enqueue(code, async () => {
      try {
        await fsp.unlink(this.#file(code));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    });
  }

  /** Écrit maintenant les salons modifiés. La promesse se résout quand tout est écrit. */
  flush() {
    this.#cancelTimer();
    const codes = [...this.dirty];
    this.dirty.clear();
    for (const code of codes) this.#queueBody(code, this.#body(code, false));
    return this.drain();
  }

  /** Efface la sauvegarde d'un salon fermé. */
  remove(code) {
    this.dirty.delete(code);
    if (this.closed || !this.active) return;
    this.#queueUnlink(code);
  }

  /**
   * Arrêt du serveur : sérialise tout de suite chaque salon ouvert (avant l'arrêt des
   * minuteurs, pour garder le temps de tour restant) et programme leur écriture.
   * @returns {number} nombre de salons sauvegardés
   */
  snapshotAll() {
    this.#cancelTimer();
    this.dirty.clear();
    if (!this.active) return 0;
    let count = 0;
    for (const code of this.listCodes()) {
      const body = this.#body(code, true);
      if (typeof body === 'string') count += 1;
      this.#queueBody(code, body);
    }
    return count;
  }

  /** Attend la fin de toutes les écritures en cours. */
  async drain() {
    while (this.chains.size > 0) await Promise.all([...this.chains.values()]);
  }

  /**
   * Sauvegarde d'urgence, synchrone (plantage du processus) : écrit les salons modifiés et
   * ceux dont une écriture était en cours.
   * @returns {number} nombre de salons écrits
   */
  flushSync() {
    this.#cancelTimer();
    if (!this.active) return 0;
    const codes = new Set([...this.dirty, ...this.chains.keys()]);
    this.dirty.clear();
    let count = 0;
    for (const code of codes) {
      const body = this.#body(code, false);
      if (body === undefined) continue;
      const file = this.#file(code);
      try {
        if (body === null) {
          fs.rmSync(file, { force: true });
          continue;
        }
        const tmp = this.#tmpFile(code);
        const fd = fs.openSync(tmp, 'w', FILE_MODE);
        try {
          fs.writeFileSync(fd, body, 'utf8');
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        try {
          fs.renameSync(tmp, file);
        } catch (error) {
          if (!RETRY_CODES.has(error.code)) throw error;
          fs.renameSync(tmp, file);
        }
        this.lastSavedAt = this.now();
        count += 1;
      } catch (error) {
        this.#failed(code, error);
      }
    }
    return count;
  }

  /** Compte une erreur d'écriture et la journalise au plus une fois toutes les 30 s. */
  #failed(code, error) {
    this.errors += 1;
    const now = this.now();
    if (now - this.lastErrorLogAt < ERROR_LOG_INTERVAL_MS) return;
    this.lastErrorLogAt = now;
    this.logger.error?.(
      `Sauvegarde du salon ${code} impossible (${describe(error)}), ${this.errors} erreur(s) depuis le démarrage. ` +
        'La partie continue en mémoire.',
    );
  }

  /** État pour /health. */
  stats() {
    return {
      active: this.active,
      derniere: this.lastSavedAt === null ? null : new Date(this.lastSavedAt).toISOString(),
      erreurs: this.errors,
    };
  }

  /**
   * Lit les salons sauvegardés, au démarrage, de façon synchrone. Ne lève jamais d'erreur :
   * avec un volume, un plantage au démarrage serait une coupure du service.
   * - fichier d'un format plus récent : laissé en place (retour à une ancienne version) ;
   * - salon inactif depuis trop longtemps (inactivité sauvegardée et temps d'arrêt) : supprimé ;
   * - fichier illisible ou incohérent : déplacé dans `corrompus/` (20 au plus).
   * @returns {{rooms: object[], quarantined: number, skipped: number, expired: number}}
   */
  loadAll(bootNow = this.now()) {
    const result = { rooms: [], quarantined: 0, skipped: 0, expired: 0 };
    let names;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: DIR_MODE });
      const probe = path.join(this.dir, `.sonde-${process.pid}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
      names = fs.readdirSync(this.dir);
    } catch (error) {
      this.active = false;
      const hint = error.code === 'EACCES' ? ' Sur Railway, définissez la variable RAILWAY_RUN_UID=0.' : '';
      this.logger.error?.(
        `Sauvegarde désactivée : le dossier ${this.dir} n’est pas accessible en écriture (${describe(error)}).${hint}`,
      );
      return result;
    }
    this.active = true;

    for (const name of names) {
      if (!name.endsWith('.tmp')) continue;
      try {
        fs.rmSync(path.join(this.dir, name), { force: true });
      } catch {
        // Un reste d'écriture interrompue : sans importance s'il ne part pas.
      }
    }

    for (const name of names) {
      if (!ROOM_FILE.test(name)) continue;
      const code = name.slice(0, -'.json'.length);
      const file = path.join(this.dir, name);
      let room;
      let savedAt;
      try {
        const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!isObject(doc)) fail('contenu invalide');
        if (!Number.isInteger(doc.format) || doc.format < 1) fail('format absent');
        if (doc.format > this.format) {
          this.logger.warn?.(
            `Salon ${code} laissé de côté : format ${doc.format} plus récent que ce serveur (format ${this.format}).`,
          );
          result.skipped += 1;
          continue;
        }
        room = doc.room;
        for (let version = doc.format; version < this.format; version++) {
          const migrate = this.migrations[version];
          if (typeof migrate !== 'function') fail(`migration du format ${version} absente`);
          room = migrate(room);
        }
        validateRoomData(room, code);
        savedAt = doc.savedAt;
        if (!Number.isFinite(savedAt)) fail('date de sauvegarde absente');
      } catch (error) {
        if (this.#quarantine(name, error, bootNow)) result.quarantined += 1;
        else result.skipped += 1;
        continue;
      }
      // Âge : inactivité au moment de la sauvegarde, plus le temps écoulé depuis. La seule date
      // du fichier ne suffit pas : chaque arrêt réécrit tous les salons, même abandonnés.
      const maxAge = room.status === 'playing' ? MAX_AGE_PLAYING_MS : MAX_AGE_OTHER_MS;
      if (bootNow - savedAt + (room.idleMs ?? 0) > maxAge) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          // Le nettoyage périodique ne le restaurera pas non plus.
        }
        result.expired += 1;
        continue;
      }
      result.rooms.push(room);
    }
    return result;
  }

  /** Met de côté le fichier d'un salon qui n'a pas pu être restauré. */
  quarantine(code, error) {
    return this.#quarantine(`${code}.json`, error, this.now());
  }

  #quarantine(name, error, now) {
    const dir = path.join(this.dir, QUARANTINE_DIR);
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const target = `${stamp}-${name}`;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
      fs.renameSync(path.join(this.dir, name), path.join(dir, target));
      this.logger.error?.(`Salon ${name.slice(0, 5)} mis de côté (${describe(error)}) : ${QUARANTINE_DIR}/${target}`);
      this.#pruneQuarantine(dir);
      return true;
    } catch (moveError) {
      this.logger.error?.(
        `Salon ${name.slice(0, 5)} ignoré (${describe(error)}), impossible de le mettre de côté (${describe(moveError)}).`,
      );
      return false;
    }
  }

  #pruneQuarantine(dir) {
    try {
      const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
      for (const name of files.slice(0, Math.max(0, files.length - QUARANTINE_KEEP))) {
        fs.rmSync(path.join(dir, name), { force: true });
      }
    } catch {
      // Le ménage de corrompus/ n'est pas essentiel.
    }
  }
}
