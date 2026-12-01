import { BOARD_SIZE, CENTER, RACK_SIZE, BINGO_BONUS, BLANK, PREMIUMS, letterValue } from './constants.js';

/**
 * Générateur de coups (algorithme d'Appel et Jacobson) pour l'ordinateur.
 *
 * Module pur : il ne touche ni au plateau ni au chevalet et ne valide rien lui-même.
 * Chaque coup proposé doit être rejoué par Game.play, qui reste le seul arbitre.
 */

const N = BOARD_SIZE;
const ALPHABET = 26;
const ALL_LETTERS = (1 << ALPHABET) - 1;
/** Case du chevalet réservée aux jokers. */
const BLANK_SLOT = ALPHABET;
const CODE_A = 65;

const CHARS = Array.from({ length: ALPHABET }, (_, i) => String.fromCharCode(CODE_A + i));
const VALUES = Int32Array.from(CHARS, (letter) => letterValue(letter));

/** Multiplicateurs des cases bonus, indexés par ligne × N + colonne (sens réel du plateau). */
const LETTER_MUL = new Int8Array(N * N).fill(1);
const WORD_MUL = new Int8Array(N * N).fill(1);
for (let r = 0; r < N; r++) {
  for (let c = 0; c < N; c++) {
    const premium = PREMIUMS[r][c];
    const i = r * N + c;
    if (premium === 'LD') LETTER_MUL[i] = 2;
    else if (premium === 'LT') LETTER_MUL[i] = 3;
    else if (premium === 'MD') WORD_MUL[i] = 2;
    else if (premium === 'MT') WORD_MUL[i] = 3;
  }
}

const isPlayable = (word) => typeof word === 'string' && /^[A-Z]{2,15}$/.test(word);

/**
 * Arbre lexical « premier enfant / frère suivant » dans des tableaux typés,
 * agrandis pendant la construction puis recopiés à leur taille exacte.
 */
function buildTrie(words) {
  let capacity = 1 << 16;
  let firstChild = new Int32Array(capacity).fill(-1);
  let nextSib = new Int32Array(capacity).fill(-1);
  let letter = new Uint8Array(capacity);
  let terminal = new Uint8Array(capacity);
  let count = 1;
  /** Mots distincts rangés dans l'arbre (les doublons et les mots injouables ne comptent pas). */
  let wordCount = 0;

  const grow = () => {
    capacity *= 2;
    const fc = new Int32Array(capacity).fill(-1);
    fc.set(firstChild);
    firstChild = fc;
    const ns = new Int32Array(capacity).fill(-1);
    ns.set(nextSib);
    nextSib = ns;
    const lt = new Uint8Array(capacity);
    lt.set(letter);
    letter = lt;
    const tm = new Uint8Array(capacity);
    tm.set(terminal);
    terminal = tm;
  };

  for (const word of words) {
    if (!isPlayable(word)) continue;
    let node = 0;
    for (let i = 0; i < word.length; i++) {
      const code = word.charCodeAt(i) - CODE_A;
      let child = firstChild[node];
      while (child !== -1 && letter[child] !== code) child = nextSib[child];
      if (child === -1) {
        if (count === capacity) grow();
        child = count++;
        letter[child] = code;
        nextSib[child] = firstChild[node];
        firstChild[node] = child;
      }
      node = child;
    }
    if (terminal[node] === 0) wordCount++;
    terminal[node] = 1;
  }

  // Lettres possibles après chaque nœud (bit i = lettre A + i), pour élaguer sans parcourir les enfants.
  const childMask = new Int32Array(count);
  for (let node = 0; node < count; node++) {
    let mask = 0;
    for (let child = firstChild[node]; child !== -1; child = nextSib[child]) mask |= 1 << letter[child];
    childMask[node] = mask;
  }

  return {
    count,
    wordCount,
    firstChild: firstChild.slice(0, count),
    nextSib: nextSib.slice(0, count),
    letter: letter.slice(0, count),
    terminal: terminal.slice(0, count),
    childMask,
  };
}

/**
 * @param {Iterable<string>} words mots normalisés (A–Z, 2 à 15 lettres), par exemple
 *   dictionary.coreWords() pour l'adversaire ordinateur (voir createBot dans src/app.js)
 * @param {{ maxCandidates?: number }} [options] nombre maximal de coups renvoyés par generate().
 *   Au-delà, tout le plateau est quand même parcouru et seuls les meilleurs scores sont gardés.
 * @returns {{ nodeCount:number, wordCount:number, generate:Function }} `wordCount` : mots
 *   distincts que le générateur peut former, ceux de `words` (doublons et mots injouables exclus)
 */
export function createSolver(words, { maxCandidates = 20000 } = {}) {
  const { count, wordCount, firstChild, nextSib, letter, terminal, childMask } = buildTrie(words);
  const limit = Math.max(1, Math.floor(maxCandidates));

  const childOf = (node, code) => {
    let child = firstChild[node];
    while (child !== -1 && letter[child] !== code) child = nextSib[child];
    return child;
  };

  /**
   * Tous les coups jouables, dans l'ordre où ils sont trouvés.
   *
   * S'il y en a plus que maxCandidates (cela arrive avec deux jokers), on garde les coups
   * aux meilleurs scores, quelle que soit leur place sur le plateau (à score égal, les premiers
   * trouvés), plus le meilleur coup sans joker, dont le niveau « fort » a besoin.
   *
   * @param {Array<Array<null|{letter:string, blank?:boolean}>>} board plateau de Game
   * @param {string[]} rackLetters lettres du chevalet, 'A' à 'Z' ou '?' pour un joker
   * @returns {Array<{ placements:Array<{row:number, col:number, letter:string, blank:boolean}>,
   *   score:number, words:Array<{word:string, score:number}>, bingo:boolean }>}
   *   le mot principal est toujours le premier de `words`.
   */
  function generate(board, rackLetters) {
    const rack = new Int8Array(ALPHABET + 1);
    let rackCount = 0;
    for (const raw of rackLetters ?? []) {
      if (raw === BLANK) rack[BLANK_SLOT]++;
      else if (typeof raw === 'string' && /^[A-Z]$/.test(raw)) rack[raw.charCodeAt(0) - CODE_A]++;
      else continue;
      rackCount++;
    }
    const out = [];
    if (rackCount === 0) return out;
    /** Lettres (hors joker) encore présentes sur le chevalet pendant la recherche. */
    let rackMask = 0;
    for (let code = 0; code < ALPHABET; code++) if (rack[code] > 0) rackMask |= 1 << code;

    // Plateau à plat, dans le sens réel (H) et transposé (V) : code de lettre (-1 si vide) et valeur.
    const H = new Int8Array(N * N).fill(-1);
    const HV = new Int8Array(N * N);
    const V = new Int8Array(N * N).fill(-1);
    const VV = new Int8Array(N * N);
    let empty = true;
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        const cell = board[r][c];
        if (!cell) continue;
        const code = cell.letter.charCodeAt(0) - CODE_A;
        const value = cell.blank ? 0 : VALUES[code];
        H[r * N + c] = code;
        HV[r * N + c] = value;
        V[c * N + r] = code;
        VV[c * N + r] = value;
        empty = false;
      }
    }

    const maxTiles = Math.min(RACK_SIZE, rackCount);
    const singles = new Set();

    // Coups gardés. Une fois la limite atteinte, `out` devient un tas dont la racine est le
    // coup le moins intéressant : le plus petit score, et à score égal le dernier trouvé.
    // `seqs[i]` est le rang de découverte de `out[i]`, pour rendre les coups dans cet ordre.
    const seqs = [];
    let heap = false;
    let found = 0;
    /** Meilleur coup sans joker (le premier trouvé à score égal), gardé même hors du tas. */
    let bestPlain = null;
    let bestPlainScore = -1;
    let bestPlainSeq = -1;

    const worse = (a, b) => out[a].score < out[b].score || (out[a].score === out[b].score && seqs[a] > seqs[b]);

    function siftDown(i) {
      const size = out.length;
      for (;;) {
        const left = 2 * i + 1;
        if (left >= size) return;
        const right = left + 1;
        const child = right < size && worse(right, left) ? right : left;
        if (!worse(child, i)) return;
        [out[i], out[child]] = [out[child], out[i]];
        [seqs[i], seqs[child]] = [seqs[child], seqs[i]];
        i = child;
      }
    }

    // État de la passe en cours.
    let G = H;
    let GV = HV;
    let transposed = false;
    const anchors = new Uint8Array(N * N);
    const cross = new Int32Array(N * N);
    const crossScore = new Int32Array(N * N);
    const crossBefore = new Array(N * N);
    const crossAfter = new Array(N * N);
    const newLetter = new Int8Array(N).fill(-1);
    const newBlank = new Uint8Array(N);
    const leftLetters = new Int8Array(N);
    const leftBlanks = new Uint8Array(N);
    let row = 0;
    let rowBase = 0;
    let anchor = 0;
    let wordStart = 0;
    let leftLength = 0;
    let placed = 0;

    function computeCrossChecks() {
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const i = r * N + c;
          crossScore[i] = -1;
          if (G[i] >= 0) {
            cross[i] = 0;
            continue;
          }
          const hasBefore = r > 0 && G[i - N] >= 0;
          const hasAfter = r < N - 1 && G[i + N] >= 0;
          if (!hasBefore && !hasAfter) {
            cross[i] = ALL_LETTERS;
            continue;
          }
          let top = r;
          while (top > 0 && G[(top - 1) * N + c] >= 0) top--;
          let bottom = r;
          while (bottom < N - 1 && G[(bottom + 1) * N + c] >= 0) bottom++;
          let sum = 0;
          let before = '';
          let after = '';
          let node = 0;
          for (let k = top; k < r; k++) {
            const j = k * N + c;
            sum += GV[j];
            before += CHARS[G[j]];
            if (node !== -1) node = childOf(node, G[j]);
          }
          for (let k = r + 1; k <= bottom; k++) {
            const j = k * N + c;
            sum += GV[j];
            after += CHARS[G[j]];
          }
          let mask = 0;
          if (node !== -1) {
            for (let child = firstChild[node]; child !== -1; child = nextSib[child]) {
              let n = child;
              for (let k = r + 1; k <= bottom && n !== -1; k++) n = childOf(n, G[k * N + c]);
              if (n !== -1 && terminal[n]) mask |= 1 << letter[child];
            }
          }
          cross[i] = mask;
          crossScore[i] = sum;
          crossBefore[i] = before;
          crossAfter[i] = after;
        }
      }
    }

    /** Construit l'objet du coup posé entre wordStart et end, dont record() a déjà calculé les scores. */
    function buildMove(end, score, mainScore, bingo) {
      let mainWord = '';
      const placements = [];
      const words = [null];
      for (let c = wordStart; c < end; c++) {
        const i = rowBase + c;
        if (G[i] >= 0) {
          mainWord += CHARS[G[i]];
          continue;
        }
        const code = newLetter[c];
        const blank = newBlank[c] === 1;
        const realRow = transposed ? c : row;
        const realCol = transposed ? row : c;
        const ch = CHARS[code];
        mainWord += ch;
        placements.push({ row: realRow, col: realCol, letter: ch, blank });
        if (crossScore[i] >= 0) {
          const p = realRow * N + realCol;
          const value = (blank ? 0 : VALUES[code]) * LETTER_MUL[p];
          words.push({ word: crossBefore[i] + ch + crossAfter[i], score: (crossScore[i] + value) * WORD_MUL[p] });
        }
      }
      words[0] = { word: mainWord, score: mainScore };
      return { placements, score, words, bingo };
    }

    function record(end) {
      // Score et clé d'abord, sans rien allouer : la plupart des coups refusés par le tas s'arrêtent ici.
      let mainSum = 0;
      let mainMul = 1;
      let crossTotal = 0;
      let tiles = 0;
      let blanks = 0;
      let key = -1;
      for (let c = wordStart; c < end; c++) {
        const i = rowBase + c;
        if (G[i] >= 0) {
          mainSum += GV[i];
          continue;
        }
        const code = newLetter[c];
        const blank = newBlank[c] === 1;
        const p = transposed ? c * N + row : rowBase + c;
        const value = (blank ? 0 : VALUES[code]) * LETTER_MUL[p];
        const wordMul = WORD_MUL[p];
        mainSum += value;
        mainMul *= wordMul;
        if (crossScore[i] >= 0) crossTotal += (crossScore[i] + value) * wordMul;
        tiles++;
        if (blank) blanks++;
        key = p * 64 + code * 2 + (blank ? 1 : 0);
      }
      // Un coup d'une seule lettre peut être trouvé dans les deux sens : on garde le premier,
      // celui où le mot principal est horizontal, comme le fait analyzeMove.
      if (tiles === 1) {
        if (singles.has(key)) return;
        singles.add(key);
      }
      const bingo = tiles === RACK_SIZE;
      const mainScore = mainSum * mainMul;
      const score = mainScore + crossTotal + (bingo ? BINGO_BONUS : 0);
      const seq = found++;
      const newBestPlain = blanks === 0 && score > bestPlainScore;
      // Tas plein : un nouveau coup n'entre que s'il bat strictement la racine (à score égal,
      // il a été trouvé après elle).
      const accepted = !heap || score > out[0].score;
      if (!accepted && !newBestPlain) return;
      const move = buildMove(end, score, mainScore, bingo);
      if (newBestPlain) {
        bestPlain = move;
        bestPlainScore = score;
        bestPlainSeq = seq;
      }
      if (!accepted) return;
      if (!heap) {
        out.push(move);
        seqs.push(seq);
        if (out.length === limit) {
          heap = true;
          for (let i = (limit >> 1) - 1; i >= 0; i--) siftDown(i);
        }
        return;
      }
      out[0] = move;
      seqs[0] = seq;
      siftDown(0);
    }

    function extendRight(c, node) {
      if (c < N && G[rowBase + c] >= 0) {
        const child = childOf(node, G[rowBase + c]);
        if (child !== -1) extendRight(c + 1, child);
        return;
      }
      if (c > anchor && terminal[node]) record(c);
      if (c >= N || placed >= maxTiles) return;
      const blanks = rack[BLANK_SLOT];
      const mask = cross[rowBase + c] & childMask[node] & (blanks > 0 ? ALL_LETTERS : rackMask);
      if (mask === 0) return;
      for (let child = firstChild[node]; child !== -1; child = nextSib[child]) {
        const code = letter[child];
        const bit = 1 << code;
        if ((mask & bit) === 0) continue;
        if (rack[code] > 0) {
          if (--rack[code] === 0) rackMask &= ~bit;
          newLetter[c] = code;
          newBlank[c] = 0;
          placed++;
          extendRight(c + 1, child);
          placed--;
          newLetter[c] = -1;
          if (rack[code]++ === 0) rackMask |= bit;
        }
        if (blanks > 0) {
          rack[BLANK_SLOT]--;
          newLetter[c] = code;
          newBlank[c] = 1;
          placed++;
          extendRight(c + 1, child);
          placed--;
          newLetter[c] = -1;
          newBlank[c] = 0;
          rack[BLANK_SLOT]++;
        }
      }
    }

    /** Partie gauche posée sur les cases vides (non ancres) juste avant l'ancre. */
    function leftPart(node, room) {
      const start = anchor - leftLength;
      for (let k = 0; k < leftLength; k++) {
        newLetter[start + k] = leftLetters[k];
        newBlank[start + k] = leftBlanks[k];
      }
      wordStart = start;
      extendRight(anchor, node);
      for (let k = 0; k < leftLength; k++) {
        newLetter[start + k] = -1;
        newBlank[start + k] = 0;
      }
      if (room === 0) return;
      const blanks = rack[BLANK_SLOT];
      const mask = childMask[node] & (blanks > 0 ? ALL_LETTERS : rackMask);
      if (mask === 0) return;
      for (let child = firstChild[node]; child !== -1; child = nextSib[child]) {
        const code = letter[child];
        const bit = 1 << code;
        if ((mask & bit) === 0) continue;
        if (rack[code] > 0) {
          if (--rack[code] === 0) rackMask &= ~bit;
          leftLetters[leftLength] = code;
          leftBlanks[leftLength] = 0;
          leftLength++;
          placed++;
          leftPart(child, room - 1);
          placed--;
          leftLength--;
          if (rack[code]++ === 0) rackMask |= bit;
        }
        if (blanks > 0) {
          rack[BLANK_SLOT]--;
          leftLetters[leftLength] = code;
          leftBlanks[leftLength] = 1;
          leftLength++;
          placed++;
          leftPart(child, room - 1);
          placed--;
          leftLength--;
          rack[BLANK_SLOT]++;
        }
      }
    }

    function runPass() {
      for (let r = 0; r < N; r++) {
        for (let c = 0; c < N; c++) {
          const i = r * N + c;
          anchors[i] =
            G[i] < 0 &&
            (empty
              ? r === CENTER && c === CENTER
              : (r > 0 && G[i - N] >= 0) ||
                (r < N - 1 && G[i + N] >= 0) ||
                (c > 0 && G[i - 1] >= 0) ||
                (c < N - 1 && G[i + 1] >= 0))
              ? 1
              : 0;
        }
      }
      computeCrossChecks();
      for (row = 0; row < N; row++) {
        rowBase = row * N;
        for (anchor = 0; anchor < N; anchor++) {
          const i = rowBase + anchor;
          if (!anchors[i] || cross[i] === 0) continue;
          if (anchor > 0 && G[i - 1] >= 0) {
            // Lettres déjà posées juste avant l'ancre : elles forment le début du mot.
            let start = anchor - 1;
            while (start > 0 && G[rowBase + start - 1] >= 0) start--;
            let node = 0;
            for (let c = start; c < anchor && node !== -1; c++) node = childOf(node, G[rowBase + c]);
            if (node === -1) continue;
            wordStart = start;
            leftLength = 0;
            placed = 0;
            extendRight(anchor, node);
          } else {
            let room = 0;
            let c = anchor - 1;
            while (c >= 0 && room < maxTiles - 1 && G[rowBase + c] < 0 && !anchors[rowBase + c]) {
              room++;
              c--;
            }
            leftLength = 0;
            placed = 0;
            leftPart(0, room);
          }
        }
      }
    }

    runPass();
    G = V;
    GV = VV;
    transposed = true;
    runPass();
    if (!heap) return out;

    // Plafond atteint : le meilleur coup sans joker prend la place de la racine s'il a été écarté
    // (la racine n'est jamais le meilleur coup dès que la limite dépasse 1).
    if (bestPlain && limit > 1 && !out.includes(bestPlain)) {
      out[0] = bestPlain;
      seqs[0] = bestPlainSeq;
    }
    const order = Array.from(out.keys()).sort((a, b) => seqs[a] - seqs[b]);
    return order.map((i) => out[i]);
  }

  return { nodeCount: count, wordCount, generate };
}
