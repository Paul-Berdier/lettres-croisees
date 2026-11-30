// Classement et faits marquants de fin de partie : fonctions pures, sans DOM, partagées par
// l'interface (public/app.js) et les tests unitaires (test/ranking.test.js).

const byScore = (a, b) => b.score - a.score;

/**
 * Classement final. Les gagnants d'abord, puis les autres joueurs encore en lice par score
 * décroissant, puis ceux qui ont abandonné (par score décroissant aussi).
 * La place est calculée sur les joueurs en lice : deux scores égaux partagent la même place.
 * Un joueur qui a abandonné n'a pas de place (`position: null`).
 *
 * @template {{ id: string, score: number, resigned?: boolean }} P
 * @param {P[]} players
 * @param {string[]} [winnerIds]
 * @returns {(P & { position: number | null })[]}
 */
export function rankPlayers(players = [], winnerIds = []) {
  const winners = new Set(winnerIds ?? []);
  let active = players.filter((p) => !p.resigned);
  let out = players.filter((p) => p.resigned);
  // Cas limite : personne n'est resté en lice. Le serveur désigne alors les gagnants parmi
  // tout le monde ; on classe tout le monde de la même façon.
  if (active.length === 0) {
    active = [...players];
    out = [];
  }
  const ordered = [
    ...active.filter((p) => winners.has(p.id)).sort(byScore),
    ...active.filter((p) => !winners.has(p.id)).sort(byScore),
  ];
  let position = 0;
  let previous = null;
  const ranked = ordered.map((p, index) => {
    if (index === 0 || p.score !== previous) position = index + 1;
    previous = p.score;
    return { ...p, position };
  });
  return [...ranked, ...[...out].sort(byScore).map((p) => ({ ...p, position: null }))];
}

/**
 * Faits marquants calculés à partir de l'historique des coups (entrées `play`).
 * Le premier mot d'un coup (`words[0]`) est le mot principal.
 *
 * @param {Array<{ type: string, playerId: string, turn?: number, score?: number, bingo?: boolean, words?: { word: string, score: number }[] }>} history
 * @param {{ id: string }[]} players
 */
export function gameHighlights(history = [], players = []) {
  const totals = new Map();
  const perPlayer = {};
  const statsOf = (id) => {
    if (!perPlayer[id]) {
      perPlayer[id] = { moves: 0, bingos: 0, best: null, average: 0 };
      totals.set(id, 0);
    }
    return perPlayer[id];
  };
  for (const p of players) statsOf(p.id);

  let topMove = null;
  let longestWord = null;
  for (const entry of history ?? []) {
    if (!entry || entry.type !== 'play') continue;
    const score = Number(entry.score) || 0;
    const words = (entry.words ?? []).map((w) => w.word);
    const turn = entry.turn ?? null;
    const stats = statsOf(entry.playerId);
    stats.moves += 1;
    totals.set(entry.playerId, totals.get(entry.playerId) + score);
    if (entry.bingo) stats.bingos += 1;
    if (!stats.best || score > stats.best.score) stats.best = { words, score, turn };
    if (!topMove || score > topMove.score) topMove = { playerId: entry.playerId, words, score, turn };
    const main = words[0];
    if (main && (!longestWord || main.length > longestWord.word.length)) {
      longestWord = { word: main, playerId: entry.playerId };
    }
  }
  for (const [id, stats] of Object.entries(perPlayer)) {
    stats.average = stats.moves ? Math.round(totals.get(id) / stats.moves) : 0;
  }
  return { perPlayer, topMove, longestWord };
}
