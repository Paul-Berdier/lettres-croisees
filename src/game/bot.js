import { BLANK, RACK_SIZE } from './constants.js';
import { secureRandom } from './random.js';

/**
 * Choix du coup de l'ordinateur. Module pur : il propose un coup, et c'est Game.play
 * (ou exchange / pass) qui l'arbitre, exactement comme pour un joueur humain.
 */

export const BOT_LEVELS = ['facile', 'moyen', 'fort'];

/** Écart minimal, en points, pour que le niveau « fort » accepte de dépenser un joker. */
const BLANK_MARGIN = 15;
/** Longueur maximale du mot principal au niveau « facile » (quand c'est possible). */
const EASY_MAX_LENGTH = 5;

const usesBlank = (move) => move.placements.some((p) => p.blank);
const mainWordLength = (move) => move.words?.[0]?.word.length ?? move.placements.length;

function assertLevel(level) {
  if (!BOT_LEVELS.includes(level)) throw new TypeError(`Niveau inconnu : ${level}`);
}

function pickRandom(items, random) {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))];
}

/** Le coup dont le score est le plus proche de `target` (le premier trouvé en cas d'égalité). */
function closestTo(moves, target) {
  let pick = moves[0];
  for (const move of moves) {
    if (Math.abs(move.score - target) < Math.abs(pick.score - target)) pick = move;
  }
  return pick;
}

/** Percentile (0 à 1) par interpolation linéaire sur des scores triés par ordre croissant. */
function percentile(sorted, q) {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.min(sorted.length - 1, low + 1);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
}

function strongest(moves) {
  let best = null;
  let bestPlain = null;
  for (const move of moves) {
    if (!best || move.score > best.score) best = move;
    if (!usesBlank(move) && (!bestPlain || move.score > bestPlain.score)) bestPlain = move;
  }
  if (usesBlank(best) && bestPlain && best.score - bestPlain.score < BLANK_MARGIN) return bestPlain;
  return best;
}

function medium(moves, random) {
  const best = moves.reduce((max, m) => Math.max(max, m.score), -Infinity);
  // Comparaisons en entiers : 55 % à 85 % du meilleur score.
  const band = moves.filter((m) => 100 * m.score >= 55 * best && 100 * m.score <= 85 * best);
  return band.length > 0 ? pickRandom(band, random) : closestTo(moves, (70 * best) / 100);
}

function easy(moves, random) {
  const short = moves.filter((m) => mainWordLength(m) <= EASY_MAX_LENGTH);
  const pool = short.length > 0 ? short : moves;
  const scores = pool.map((m) => m.score).sort((a, b) => a - b);
  const low = percentile(scores, 0.25);
  const high = percentile(scores, 0.6);
  const band = pool.filter((m) => m.score >= low && m.score <= high);
  return band.length > 0 ? pickRandom(band, random) : closestTo(pool, (low + high) / 2);
}

/**
 * Choisit un coup parmi ceux du générateur, selon le niveau.
 * - fort : le meilleur score ; un joker n'est dépensé que s'il rapporte au moins
 *   15 points de plus que le meilleur coup sans joker ;
 * - moyen : au hasard parmi les coups entre 55 % et 85 % du meilleur score ;
 * - facile : mots principaux de 5 lettres au plus si possible, puis au hasard
 *   entre le 25e et le 60e percentile des scores.
 * Si aucun coup ne tombe dans la fourchette, on prend celui qui est le plus proche de son milieu.
 * @returns {object|null} null s'il n'y a aucun coup
 */
export function chooseMove(moves, level, random = secureRandom) {
  assertLevel(level);
  if (!Array.isArray(moves) || moves.length === 0) return null;
  if (level === 'fort') return strongest(moves);
  if (level === 'moyen') return medium(moves, random);
  return easy(moves, random);
}

/**
 * Associe chaque lettre posée à un jeton du chevalet ; un joker posé prend un jeton « ? »
 * et garde la lettre choisie.
 */
export function assignTiles(move, rack) {
  const used = new Set();
  return move.placements.map((p) => {
    const tile = rack.find((t) => !used.has(t.id) && (p.blank ? t.letter === BLANK : t.letter === p.letter));
    if (!tile) throw new Error(`Aucun jeton du chevalet pour la lettre ${p.blank ? '? (joker)' : p.letter}.`);
    used.add(tile.id);
    return { tileId: tile.id, row: p.row, col: p.col, letter: p.letter };
  });
}

/** Jetons à échanger : tout sauf les jokers et au plus un E ou un S (le S d'abord). */
function tilesToExchange(rack) {
  const keep = rack.find((t) => t.letter === 'S') ?? rack.find((t) => t.letter === 'E');
  return rack.filter((t) => t.letter !== BLANK && t !== keep).map((t) => t.id);
}

/**
 * Prépare le tour de l'ordinateur.
 *
 * @param {object} options
 * @param {Array<Array<null|{letter:string, blank:boolean}>>} options.board plateau de Game
 * @param {Array<{id:string, letter:string}>} options.rack chevalet de l'ordinateur
 * @param {number} options.bagCount lettres restant dans le sac
 * @param {{ generate:Function }} options.solver résultat de createSolver
 * @param {'facile'|'moyen'|'fort'} options.level
 * @param {() => number} [options.random]
 * @returns {{type:'play', placements:Array<{tileId:string, row:number, col:number, letter:string}>}
 *   | {type:'exchange', tileIds:string[]} | {type:'pass'}}
 */
export function planBotTurn({ board, rack, bagCount, solver, level, random = secureRandom }) {
  assertLevel(level);
  const tiles = Array.isArray(rack) ? rack : [];
  const moves = tiles.length > 0 ? solver.generate(board, tiles.map((t) => t.letter)) : [];
  const move = chooseMove(moves, level, random);
  if (move) return { type: 'play', placements: assignTiles(move, tiles) };
  if (bagCount >= RACK_SIZE) {
    const tileIds = tilesToExchange(tiles);
    if (tileIds.length > 0) return { type: 'exchange', tileIds };
  }
  return { type: 'pass' };
}
