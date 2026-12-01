import { BLANK, LETTERS, RACK_SIZE, tileValue } from './constants.js';
import { analyzeMove, createBoard, isBoardEmpty } from './move.js';
import { secureRandom, shuffle } from './random.js';

/** Erreur « métier » dont le message peut être montré tel quel au joueur. */
export class GameError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'GameError';
    this.details = details;
  }
}

export function createBag(random = secureRandom) {
  const bag = [];
  let n = 0;
  for (const [letter, { count }] of Object.entries(LETTERS)) {
    for (let i = 0; i < count; i++) bag.push({ id: `t${++n}`, letter });
  }
  return shuffle(bag, random);
}

const rackValue = (rack) => rack.reduce((sum, tile) => sum + tileValue(tile), 0);

export class Game {
  /**
   * @param {object} options
   * @param {Array<{id:string, name:string}>} options.players dans l'ordre de jeu
   * @param {(word:string) => boolean} options.isWord
   * @param {() => number} [options.random]
   */
  constructor({ players, isWord, random = secureRandom }) {
    if (!Array.isArray(players) || players.length < 2 || players.length > 4) {
      throw new GameError('Une partie se joue de 2 à 4 joueurs.');
    }
    this.isWord = isWord;
    this.random = random;
    this.board = createBoard();
    this.bag = createBag(random);
    this.players = players.map(({ id, name }) => ({
      id,
      name,
      score: 0,
      rack: [],
      resigned: false,
      endAdjustment: 0,
    }));
    for (const player of this.players) this.#draw(player);
    this.currentIndex = 0;
    this.turn = 1;
    this.status = 'playing';
    this.history = [];
    this.scorelessStreak = 0;
    this.lastMove = [];
    this.end = null;
  }

  get currentPlayer() {
    return this.players[this.currentIndex];
  }

  get activePlayers() {
    return this.players.filter((p) => !p.resigned);
  }

  player(playerId) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player) throw new GameError('Vous ne participez pas à cette partie.');
    return player;
  }

  /** Prépare les lettres posées à partir des identifiants de jetons du chevalet. */
  #resolvePlacements(player, placements) {
    if (!Array.isArray(placements) || placements.length === 0) {
      throw new GameError('Posez au moins une lettre.');
    }
    if (placements.length > RACK_SIZE) {
      throw new GameError(`Vous ne pouvez pas poser plus de ${RACK_SIZE} lettres.`);
    }
    const used = new Set();
    return placements.map((p) => {
      const tile = player.rack.find((t) => t.id === p?.tileId);
      if (!tile) throw new GameError('Cette lettre n’est pas sur votre chevalet.');
      if (used.has(tile.id)) throw new GameError('Une même lettre est utilisée deux fois.');
      used.add(tile.id);
      const blank = tile.letter === BLANK;
      const letter = blank ? String(p.letter ?? '').toUpperCase() : tile.letter;
      if (blank && !/^[A-Z]$/.test(letter)) {
        throw new GameError('Choisissez la lettre que représente le joker.');
      }
      return { tileId: tile.id, row: p.row, col: p.col, letter, blank };
    });
  }

  #assertTurn(playerId) {
    if (this.status !== 'playing') throw new GameError('La partie est terminée.');
    const player = this.player(playerId);
    if (player.resigned) throw new GameError('Vous avez abandonné cette partie.');
    if (this.currentPlayer.id !== playerId) throw new GameError('Ce n’est pas votre tour.');
    return player;
  }

  #draw(player) {
    while (player.rack.length < RACK_SIZE && this.bag.length > 0) {
      player.rack.push(this.bag.pop());
    }
  }

  #record(entry) {
    this.history.push({ n: this.history.length + 1, turn: this.turn, ...entry });
  }

  #advance() {
    if (this.status !== 'playing') return;
    const count = this.players.length;
    for (let step = 1; step <= count; step++) {
      const index = (this.currentIndex + step) % count;
      if (!this.players[index].resigned) {
        this.currentIndex = index;
        break;
      }
    }
    this.turn += 1;
  }

  #scoreless() {
    this.scorelessStreak += 1;
    if (this.scorelessStreak >= 2 * this.activePlayers.length) {
      this.#finish('blocked');
    }
  }

  #finish(reason, finisher = null) {
    this.status = 'ended';
    const active = this.activePlayers;
    if (reason === 'out' && finisher) {
      let bonus = 0;
      for (const p of active) {
        if (p === finisher) continue;
        const value = rackValue(p.rack);
        p.score -= value;
        p.endAdjustment = -value;
        bonus += value;
      }
      finisher.score += bonus;
      finisher.endAdjustment = bonus;
    } else if (reason === 'blocked') {
      for (const p of active) {
        const value = rackValue(p.rack);
        p.score -= value;
        p.endAdjustment = -value;
      }
    }
    const contenders = active.length > 0 ? active : this.players;
    const best = Math.max(...contenders.map((p) => p.score));
    this.end = {
      reason,
      finisherId: finisher?.id ?? null,
      winnerIds: contenders.filter((p) => p.score === best).map((p) => p.id),
    };
  }

  preview(playerId, placements) {
    const player = this.player(playerId);
    const resolved = this.#resolvePlacements(player, placements);
    return analyzeMove(this.board, resolved, { isWord: this.isWord });
  }

  play(playerId, placements) {
    const player = this.#assertTurn(playerId);
    const resolved = this.#resolvePlacements(player, placements);
    const result = analyzeMove(this.board, resolved, { isWord: this.isWord });
    if (!result.ok) throw new GameError(result.error, { invalidWords: result.invalidWords });

    for (const p of resolved) {
      this.board[p.row][p.col] = { letter: p.letter, blank: p.blank, playerId, turn: this.turn };
    }
    const usedIds = new Set(resolved.map((p) => p.tileId));
    player.rack = player.rack.filter((t) => !usedIds.has(t.id));
    player.score += result.score;
    this.#draw(player);
    this.lastMove = resolved.map(({ row, col }) => ({ row, col }));
    this.scorelessStreak = 0;
    this.#record({
      type: 'play',
      playerId,
      words: result.words.map(({ word, score }) => ({ word, score })),
      score: result.score,
      bingo: result.bingo,
    });

    if (player.rack.length === 0 && this.bag.length === 0) {
      this.#finish('out', player);
    } else {
      this.#advance();
    }
    return result;
  }

  exchange(playerId, tileIds) {
    const player = this.#assertTurn(playerId);
    if (this.bag.length < RACK_SIZE) {
      throw new GameError(`Échange impossible : il reste moins de ${RACK_SIZE} lettres dans le sac.`);
    }
    if (!Array.isArray(tileIds) || tileIds.length === 0) {
      throw new GameError('Choisissez les lettres à échanger.');
    }
    const ids = new Set(tileIds);
    if (ids.size !== tileIds.length) throw new GameError('Une même lettre est choisie deux fois.');
    const returned = player.rack.filter((t) => ids.has(t.id));
    if (returned.length !== ids.size) throw new GameError('Cette lettre n’est pas sur votre chevalet.');

    player.rack = player.rack.filter((t) => !ids.has(t.id));
    this.#draw(player);
    this.bag.push(...returned);
    shuffle(this.bag, this.random);
    this.lastMove = [];
    this.#record({ type: 'exchange', playerId, count: returned.length });
    this.#scoreless();
    this.#advance();
  }

  /** @param {'pass'|'timeout'|'skip'} reason */
  pass(playerId, reason = 'pass') {
    this.#assertTurn(playerId);
    this.lastMove = [];
    this.#record({ type: reason, playerId });
    this.#scoreless();
    this.#advance();
  }

  resign(playerId) {
    if (this.status !== 'playing') throw new GameError('La partie est terminée.');
    const player = this.player(playerId);
    if (player.resigned) throw new GameError('Vous avez déjà abandonné.');
    const wasCurrent = this.currentPlayer.id === playerId;
    player.resigned = true;
    this.bag.push(...player.rack);
    player.rack = [];
    shuffle(this.bag, this.random);
    this.#record({ type: 'resign', playerId });
    if (this.activePlayers.length < 2) {
      this.#finish('resign');
      return;
    }
    // Le seuil d'arrêt dépend du nombre de joueurs actifs : on repart de zéro.
    this.scorelessStreak = 0;
    if (wasCurrent) this.#advance();
  }

  /** Vue de la partie pour un joueur : seul son propre chevalet est visible. */
  viewFor(playerId) {
    const me = this.players.find((p) => p.id === playerId);
    return {
      status: this.status,
      turn: this.turn,
      currentPlayerId: this.status === 'playing' ? this.currentPlayer.id : null,
      board: this.board.map((row) =>
        row.map((cell) => (cell ? { letter: cell.letter, blank: cell.blank, turn: cell.turn } : null)),
      ),
      isFirstMove: isBoardEmpty(this.board),
      bagCount: this.bag.length,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        rackCount: p.rack.length,
        resigned: p.resigned,
        endAdjustment: p.endAdjustment,
        // Les chevalets sont révélés une fois la partie terminée.
        rack: this.status === 'ended' ? p.rack.map((t) => t.letter) : undefined,
      })),
      rack: me ? me.rack.map((t) => ({ ...t })) : [],
      lastMove: this.lastMove,
      history: this.history.slice(-200),
      end: this.end,
    };
  }

  /**
   * Instantané complet de la partie, pour la sauvegarde. Le sac garde son ordre :
   * après restauration, les tirages continuent à l'identique.
   */
  toJSON() {
    const tile = ({ id, letter }) => ({ id, letter });
    return {
      board: this.board.map((row) =>
        row.map((cell) =>
          cell ? { letter: cell.letter, blank: cell.blank, playerId: cell.playerId, turn: cell.turn } : null,
        ),
      ),
      bag: this.bag.map(tile),
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        rack: p.rack.map(tile),
        resigned: p.resigned,
        endAdjustment: p.endAdjustment,
      })),
      currentIndex: this.currentIndex,
      turn: this.turn,
      status: this.status,
      history: structuredClone(this.history),
      scorelessStreak: this.scorelessStreak,
      lastMove: this.lastMove.map(({ row, col }) => ({ row, col })),
      end: this.end ? structuredClone(this.end) : null,
    };
  }

  /**
   * Reconstruit une partie sauvegardée par toJSON(). Passe par le constructeur, sans quoi
   * les méthodes privées seraient inaccessibles, puis remplace chaque champ par une copie.
   * Les champs facultatifs absents prennent leur valeur par défaut.
   */
  static fromJSON(data, { isWord, random } = {}) {
    const game = new Game({ players: data.players.map(({ id, name }) => ({ id, name })), isWord, random });
    const tile = ({ id, letter }) => ({ id, letter });
    game.board = data.board.map((row) =>
      row.map((cell) =>
        cell
          ? { letter: cell.letter, blank: Boolean(cell.blank), playerId: cell.playerId ?? null, turn: cell.turn ?? 0 }
          : null,
      ),
    );
    game.bag = data.bag.map(tile);
    game.players = data.players.map((p) => ({
      id: p.id,
      name: p.name,
      score: p.score ?? 0,
      rack: (p.rack ?? []).map(tile),
      resigned: Boolean(p.resigned),
      endAdjustment: p.endAdjustment ?? 0,
    }));
    game.currentIndex = data.currentIndex ?? 0;
    game.turn = data.turn ?? 1;
    game.status = data.status ?? 'playing';
    game.history = structuredClone(data.history ?? []);
    game.scorelessStreak = data.scorelessStreak ?? 0;
    game.lastMove = (data.lastMove ?? []).map(({ row, col }) => ({ row, col }));
    game.end = data.end ? structuredClone(data.end) : null;
    return game;
  }
}
