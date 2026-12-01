// Mouvements de Lettres croisées : chaque mouvement dit ce qui se passe dans la partie (une
// lettre qui se pose, le coup d'un adversaire, un score qui monte, un mot refusé).
//
// Règles (voir docs/conception.md, « Mouvements ») :
// - API Web Animations seulement, sur translate, scale, rotate et opacity ; moins de 500 ms
//   (délai compris), sauf la fête des sept lettres (1,2 s au plus) ;
// - le rendu écrit toujours l'état final : un mouvement part de l'état précédent et y revient,
//   il ne porte jamais l'état, et rien n'attend sa fin ;
// - déclenché par un événement (un coup reçu, un geste), jamais par une classe laissée dans le
//   HTML : une région redessinée pour une autre raison ne rejoue rien ;
// - rien au premier affichage, à la reprise d'une place ni après une reconnexion (hold/release) ;
// - mouvements réduits : aucun mouvement (la règle CSS n'arrête pas el.animate(), d'où
//   canAnimate()).
//
// Aucun accès au DOM ni à matchMedia au chargement du module : les tests Node l'importent.

/* Courbes : copies de --ease-out, --ease-in-out et --ease-settle (style.css, :root). Les deux
   copies doivent rester identiques : l'API Web Animations ne lit pas var(). */
export const EASE = {
  out: 'cubic-bezier(0.23, 1, 0.32, 1)',
  inOut: 'cubic-bezier(0.77, 0, 0.175, 1)',
  settle: 'cubic-bezier(0.34, 1.56, 0.64, 1)',
  shake: 'cubic-bezier(0.36, 0.07, 0.19, 0.97)',
};

/** Durées en millisecondes (dialogIn et dialogOut sont dans style.css, transitions de .dialog). */
export const DUR = {
  lift: 140,
  select: 140,
  flight: 240,
  settle: 140,
  /** Son propre coup accepté : les lettres se posent ensemble. */
  confirm: 160,
  returnFlight: 220,
  recallStep: 20,
  shuffle: 300,
  pose: 220,
  stagger: 35,
  count: 380,
  shake: 320,
  flash: 280,
  glow: 360,
  chrono: 280,
  arrive: 240,
  reveal: 240,
  revealStep: 80,
  toastIn: 180,
  toastOut: 140,
  toastShift: 180,
  dialogIn: 200,
  dialogOut: 140,
  burst: 1000,
};

/** Effets en attente plus vieux que ça : abandonnés (rendu différé pendant un glisser). */
const QUEUE_MAX_AGE = 400;
/** Un geste armé et pas encore rendu (joker en attente de sa lettre) : oublié après ça. */
const ARM_MAX_AGE = 1500;

// ---------- Outils purs (testés dans test/motion.test.js) ----------

/** Cases dans l'ordre de lecture : ligne par ligne, puis colonne par colonne. */
export function readingOrder(cells) {
  return [...(cells ?? [])].sort((a, b) => a.row - b.row || a.col - b.col);
}

/** Délais d'une cascade : 0, step, 2 × step… */
export function staggerDelays(n, step) {
  return Array.from({ length: Math.max(0, n) }, (_, i) => i * step);
}

/** Délais d'un classement révélé du dernier au premier : le dernier d'abord (0). */
export function revealDelays(n, step) {
  return Array.from({ length: Math.max(0, n) }, (_, i) => (n - 1 - i) * step);
}

/**
 * Écart d'une boîte à l'autre, de centre à centre (FLIP) : la translation qui ramène l'élément,
 * posé en `toRect`, là où il était (`fromRect`), et l'échelle qui lui rend sa taille d'avant.
 */
export function flipDelta(fromRect, toRect) {
  const dx = fromRect.left + fromRect.width / 2 - (toRect.left + toRect.width / 2);
  const dy = fromRect.top + fromRect.height / 2 - (toRect.top + toRect.height / 2);
  const s = toRect.width > 0 ? fromRect.width / toRect.width : 1;
  return { dx, dy, s };
}

/**
 * Un seul coup de plus dans l'historique depuis le dernier état (numéro n + 1) ? Faux au premier
 * état (prevN nul), après un saut (plusieurs coups d'un coup, reconnexion) ou sans nouveau coup.
 */
export function isSingleNewMove(prevN, history) {
  if (prevN === null || prevN === undefined || !Number.isFinite(prevN)) return false;
  const last = history?.at(-1);
  return Boolean(last) && last.n === prevN + 1;
}

/** Courbe de Bézier cubique (mêmes points que la propriété CSS), de 0 à 1. */
function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s) => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s) => ((ay * s + by) * s + cy) * s;
  const slopeX = (s) => (3 * ax * s + 2 * bx) * s + cx;
  return (t) => {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    // Newton, puis dichotomie si la pente est trop faible.
    let s = t;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(s) - t;
      if (Math.abs(error) < 1e-7) return sampleY(s);
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-6) break;
      s = Math.min(1, Math.max(0, s - error / slope));
    }
    let lo = 0;
    let hi = 1;
    s = t;
    for (let i = 0; i < 40 && hi - lo > 1e-7; i++) {
      if (sampleX(s) < t) lo = s;
      else hi = s;
      s = (lo + hi) / 2;
    }
    return sampleY(s);
  };
}

/** La courbe EASE.out, pour un compteur : vite au début, lent à la fin. */
export const easeOut = cubicBezier(0.23, 1, 0.32, 1);

/** Valeur d'un compteur à l'instant t (0 à 1) : exacte à t = 1. */
export function countValue(from, to, t) {
  if (!(t > 0)) return from;
  if (t >= 1) return to;
  return from + (to - from) * easeOut(t);
}

// ---------- Garde-fous ----------

let reduceQuery = null;
let forcedQuery = null;

/** Mouvements réduits demandés par le système. Au changement, tout mouvement en cours finit. */
export function reducedMotion() {
  if (typeof matchMedia !== 'function') return false;
  if (!reduceQuery) {
    reduceQuery = matchMedia('(prefers-reduced-motion: reduce)');
    reduceQuery.addEventListener?.('change', finishAll);
  }
  return reduceQuery.matches;
}

/** Contraste élevé de Windows : pas d'ornement (éclairs, lueurs, fête). */
export function forcedColors() {
  if (typeof matchMedia !== 'function') return false;
  forcedQuery ??= matchMedia('(forced-colors: active)');
  return forcedQuery.matches;
}

function finishAll() {
  if (typeof document === 'undefined') return;
  for (const anim of document.getAnimations()) {
    if (!isOurs(anim)) continue;
    try {
      anim.finish();
    } catch {
      anim.cancel();
    }
  }
}

const isOurs = (anim) => typeof anim.id === 'string' && anim.id.startsWith('lc-');

// Interrupteur des mouvements, sur <html data-motion> : « off » au chargement (index.html), à
// la reprise d'une place et pendant une coupure ; « on » deux images après la fin du premier
// affichage. Les transitions des boîtes de dialogue (style.css) le lisent aussi.

let holdToken = 0;

/** Plus aucun mouvement jusqu'au prochain release(). */
export function hold() {
  holdToken += 1;
  document.documentElement.dataset.motion = 'off';
}

/** Les mouvements reprennent deux images plus tard, sauf si hold() a été appelé entre-temps. */
export function release() {
  const token = holdToken;
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (token === holdToken) document.documentElement.dataset.motion = 'on';
    }),
  );
}

export const isOn = () => document.documentElement.dataset.motion === 'on';

export const canAnimate = () => !reducedMotion() && !document.hidden && isOn();

/**
 * Joue un mouvement sur `el` (id « lc-… ») et le renvoie, ou null s'il ne faut pas bouger : le
 * DOM reste alors tel que le rendu l'a écrit, dans son état final. Les autres mouvements « lc- »
 * de l'élément sont annulés (seulement ceux du même id avec `keep`).
 */
export function play(el, keyframes, options = {}) {
  if (!el?.isConnected || !canAnimate()) return null;
  const { keep = false, ...timing } = options;
  for (const anim of el.getAnimations()) {
    if (isOurs(anim) && (!keep || anim.id === timing.id)) anim.cancel();
  }
  return el.animate(keyframes, { fill: 'backwards', ...timing });
}

/** Appelle `fn` à la fin du mouvement, qu'il aille à son terme ou soit annulé. */
function done(anim, fn) {
  anim.finished.then(fn, fn);
}

const ended = (anim) => anim.playState === 'finished';

/** Une erreur d'effet ne casse pas le rendu, mais reste visible (console, tests). */
function report(error) {
  if (typeof reportError === 'function') reportError(error);
  else setTimeout(() => {
    throw error;
  });
}

// ---------- File des effets ----------

let queue = [];

/** Effet à jouer après le prochain rendu (les nœuds sont cherchés une fois le DOM à jour). */
export function afterRender(fn) {
  queue.push({ fn, at: performance.now() });
}

/**
 * Appelé une fois par rendu, après la mise à jour du DOM : joue les effets récents, oublie les
 * autres (un coup reçu pendant un glisser s'affiche sans mouvement au lâcher), et recale les
 * lettres en vol sur les nœuds redessinés.
 */
export function flush() {
  const ready = queue;
  queue = [];
  syncFlights();
  if (!ready.length || !canAnimate()) return;
  const now = performance.now();
  for (const { fn, at } of ready) {
    if (now - at > QUEUE_MAX_AGE) continue;
    try {
      fn();
    } catch (error) {
      report(error);
    }
  }
}

let endRevealAt = 0;

/** La partie vient de finir sous les yeux du joueur : le classement se révélera. */
export function setEndReveal() {
  endRevealAt = performance.now();
}

/** Vrai une seule fois, et seulement juste après setEndReveal(). */
export function takeEndReveal() {
  const at = endRevealAt;
  endRevealAt = 0;
  return at > 0 && performance.now() - at < QUEUE_MAX_AGE;
}

// ---------- Calque des mouvements ----------

let layer = null;

/**
 * Calque fixe au-dessus du plateau et du bandeau (30), sous le bandeau de connexion (60), les
 * notifications (70), la lettre glissée (1000) et les boîtes de dialogue. Hors de #app : le
 * rendu par régions ne le voit pas. Le plateau et le bandeau sont des conteneurs de taille, avec
 * leur propre empilement : une lettre qui vole de l'un à l'autre passe donc par ici.
 */
export function fx() {
  if (!layer?.isConnected) {
    layer = document.createElement('div');
    layer.className = 'fx';
    layer.setAttribute('aria-hidden', 'true');
    layer.inert = true;
    document.body.append(layer);
  }
  return layer;
}

/** Ornement posé sur un élément (lueur, éclair) : retiré à la fin de son mouvement. */
function overlay(host, className, keyframes, options, label = null) {
  if (!host?.isConnected || !canAnimate() || forcedColors()) return null;
  const el = document.createElement('span');
  el.className = className;
  el.setAttribute('aria-hidden', 'true');
  if (label) el.append(label);
  host.append(el);
  const anim = play(el, keyframes, options);
  if (!anim) {
    el.remove();
    return null;
  }
  anim.finished.catch(() => {}).finally(() => el.remove());
  return anim;
}

// ---------- Lettres du joueur : gestes armés, vols et FLIP ----------

let armed = null;

/**
 * Un geste (clic, toucher, glisser) va déplacer des lettres : le prochain rendu les fera aller
 * de leur place d'avant à la nouvelle. `ids` : lettres concernées ; `rack` : tout le chevalet
 * (Mélanger, ou les voisines d'une lettre rangée) ; `origin` : boîte de départ imposée (lettre
 * glissée) ; `stagger` : écart entre les lettres, dans l'ordre de `ids`. Le clavier n'arme rien.
 */
export function arm({ ids = [], rack = false, origin = null, stagger = 0 } = {}) {
  armed = canAnimate() ? { ids: ids.filter(Boolean), rack, origin, stagger, at: performance.now() } : null;
}

/** Où est l'élément : 'rack', 'board' ou null. */
const areaOf = (el) => (el.closest('#rack') ? 'rack' : el.closest('#board') ? 'board' : null);

const tileNode = (id) => document.querySelector(`#app [data-tile-id="${CSS.escape(id)}"]`);

/** Aucun geste armé : seules les lettres qui glissaient déjà continuent (voir captureArmed). */
const NO_ARMING = { ids: [], rack: false, origin: null, stagger: 0 };

/** Ce qui est à l'écran d'une lettre : la copie qui vole s'il y en a une, sinon son nœud. */
function seenAt(id, el, arming) {
  const flight = flights.get(id);
  if (flight?.clone.isConnected) return { rect: flight.clone.getBoundingClientRect(), area: null, override: true, arming };
  return el ? { rect: el.getBoundingClientRect(), area: areaOf(el), override: false, arming } : null;
}

/** Le glissement en cours d'une lettre du chevalet (Mélanger, lettre choisie ou voisine). */
function sliding(el) {
  const live = (anim) => anim.playState === 'running' || anim.playState === 'paused';
  return el.getAnimations().find((anim) => (anim.id === 'lc-shuffle' || anim.id === 'lc-select') && live(anim)) ?? null;
}

/** Ce qu'il reste d'un mouvement, délai compris (en millisecondes). */
function remaining(anim) {
  const { delay = 0, duration = 0 } = anim.effect?.getTiming() ?? {};
  return Math.max(0, delay + Number(duration) - (Number(anim.currentTime) || 0));
}

/**
 * Avant le rendu : la boîte actuelle de chaque lettre armée (mouvement en cours compris, pour
 * reprendre sans à-coup). Les lettres du chevalet qui glissent encore (Mélanger interrompu par
 * un toucher, « Reprendre »…) sont gardées aussi, armées ou non : un chevalet redessiné ne les
 * fait pas sauter à leur place. Map id → { rect, area, override, arming, carry }.
 */
export function captureArmed() {
  const arming = armed;
  armed = null;
  const before = new Map();
  if (!canAnimate()) return before;
  const fresh = Boolean(arming) && performance.now() - arming.at <= ARM_MAX_AGE;
  if (fresh) {
    for (const id of arming.ids) {
      const origin = arming.origin?.[id];
      const seen = origin ? { rect: origin, area: null, override: true, arming } : seenAt(id, tileNode(id), arming);
      if (seen) before.set(id, seen);
    }
    if (arming.rack) {
      for (const el of document.querySelectorAll('#rack [data-tile-id]')) {
        const id = el.dataset.tileId;
        if (!before.has(id)) before.set(id, seenAt(id, el, arming));
      }
    }
  }
  for (const el of document.querySelectorAll('#rack [data-tile-id]')) {
    const id = el.dataset.tileId;
    const anim = before.has(id) ? null : sliding(el);
    if (anim) before.set(id, { rect: el.getBoundingClientRect(), area: 'rack', override: false, arming: fresh ? arming : NO_ARMING, carry: remaining(anim) });
  }
  return before;
}

const px = (n) => `${Math.round(n * 10) / 10}px`;

/**
 * Après le rendu : chaque lettre armée va de son ancienne boîte à la nouvelle. Dans le même
 * conteneur (chevalet → chevalet), elle glisse sur place ; d'un conteneur à l'autre, ou depuis
 * la lettre glissée, une copie vole dans le calque fx.
 */
export function moveTiles(before) {
  if (!before?.size || !canAnimate()) return;
  for (const [id, { rect: from, area, override, arming, carry }] of before) {
    const el = tileNode(id);
    if (!el) {
      cancelFlight(id);
      continue;
    }
    // Lettre qui glissait sur le chevalet sans être touchée : si son nœud est gardé tel quel, à
    // la même place, elle continue toute seule ; sinon elle repart d'où elle était.
    if (carry !== undefined && sliding(el)) {
      const now = el.getBoundingClientRect();
      if (Math.abs(now.left - from.left) < 0.5 && Math.abs(now.top - from.top) < 0.5) continue;
    }
    cancelFlight(id);
    // Un nœud gardé tel quel (case inchangée) peut encore bouger : on mesure sa vraie place.
    for (const anim of el.getAnimations()) if (isOurs(anim)) anim.cancel();
    const to = el.getBoundingClientRect();
    if (!from?.width || !to.width) continue;
    const destArea = areaOf(el);
    const index = arming.ids.indexOf(id);
    const delay = arming.stagger && index > 0 ? index * arming.stagger : 0;
    if (!override && area && area === destArea) {
      const { dx, dy } = flipDelta(from, to);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      if (carry !== undefined) {
        play(el, [{ translate: `${px(dx)} ${px(dy)}` }, { translate: '0 0' }], {
          id: 'lc-shuffle',
          duration: Math.round(Math.min(DUR.shuffle, Math.max(120, carry))),
          easing: EASE.out,
        });
      } else if (area === 'rack' && arming.rack && !arming.ids.length) {
        // Mélanger : chaque lettre déplacée passe en arc au-dessus des autres.
        if (Math.abs(dx) < 0.5) continue;
        const arc = 0.08 * to.width;
        play(el, [{ translate: `${px(dx)} ${px(dy)}` }, { translate: `${px(dx / 2)} ${px(dy / 2 - arc)}`, offset: 0.5 }, { translate: '0 0' }], {
          id: 'lc-shuffle',
          duration: DUR.shuffle,
          easing: EASE.inOut,
        });
      } else if (area === 'rack' && !arming.rack) {
        // Lettre choisie (ou rendue) : elle monte ou redescend de 6 px.
        play(el, [{ translate: `${px(dx)} ${px(dy)}` }, { translate: '0 0' }], { id: 'lc-select', duration: DUR.select, easing: EASE.out });
      } else {
        // Voisines d'une lettre rangée sur le chevalet, ou lettre déplacée sur le plateau.
        play(el, [{ translate: `${px(dx)} ${px(dy)}` }, { translate: '0 0' }], { id: 'lc-shuffle', duration: DUR.returnFlight, easing: EASE.out });
      }
      continue;
    }
    if (!destArea) continue;
    const toBoard = destArea === 'board';
    flyTile(from, el, { duration: toBoard ? DUR.flight : DUR.returnFlight, settle: toBoard, delay });
  }
}

/** Lettres en vol : id → { clone, anim, hide, dest, cellId, area, to, end }. */
export const flights = new Map();

/**
 * Une copie de `destEl` vole de `fromRect` jusqu'à lui, dans le calque fx ; `destEl`, déjà à sa
 * place, reste invisible (mais cliquable) pendant le vol. `settle` : petit rebond à l'arrivée.
 */
export function flyTile(fromRect, destEl, { duration = DUR.flight, easing = EASE.out, settle = false, delay = 0 } = {}) {
  if (!canAnimate() || !destEl?.isConnected || !fromRect?.width) return null;
  const to = destEl.getBoundingClientRect();
  if (!to.width) return null;
  const id = destEl.dataset.tileId;
  cancelFlight(id);
  // La copie a l'allure de la lettre (buis, joker, lettre du tour) sans ses classes de rôle :
  // aucun sélecteur de lettre du chevalet ou du tour (.tile--rack, .tile--pending) ne la voit.
  const clone = document.createElement('span');
  const look = [...destEl.classList].filter((name) => name === 'tile' || name === 'tile--blank');
  if (destEl.classList.contains('tile--pending')) look.push('tile--flight-pending');
  clone.className = [...look, 'tile--flight'].join(' ');
  for (const child of destEl.childNodes) clone.append(child.cloneNode(true));
  const computed = getComputedStyle(destEl);
  // CSSOM : les attributs style sont bloqués par la politique de sécurité.
  clone.style.left = `${to.left}px`;
  clone.style.top = `${to.top}px`;
  clone.style.width = `${to.width}px`;
  clone.style.height = `${to.height}px`;
  clone.style.fontSize = computed.fontSize;
  clone.style.borderRadius = computed.borderRadius;
  fx().append(clone);
  const { dx, dy, s } = flipDelta(fromRect, to);
  const anim = play(clone, [{ translate: `${px(dx)} ${px(dy)}`, scale: String(Math.round(s * 1000) / 1000) }, { translate: '0 0', scale: '1' }], {
    id: 'lc-fly',
    duration,
    delay,
    easing,
  });
  if (!anim) {
    clone.remove();
    return null;
  }
  const hide = play(destEl, [{ opacity: 0 }, { opacity: 0 }], { id: 'lc-fly-hide', duration: delay + duration });
  const entry = {
    clone,
    anim,
    hide,
    dest: destEl,
    cellId: destEl.closest('.cell')?.id ?? null,
    area: areaOf(destEl),
    to,
    settle,
    end: performance.now() + delay + duration,
  };
  if (id) flights.set(id, entry);
  done(anim, () => {
    clone.remove();
    if (id && flights.get(id) === entry) flights.delete(id);
    if (!ended(anim)) return;
    const dest = entry.dest;
    if (entry.hide?.playState === 'running') entry.hide.cancel();
    if (settle && dest.isConnected) {
      play(dest, [{ scale: '0.92' }, { scale: '1' }], { id: 'lc-settle', duration: DUR.settle, easing: EASE.settle });
    }
  });
  return anim;
}

/** Arrête un vol : la copie disparaît, la lettre se montre à sa place. */
function cancelFlight(id) {
  const entry = id ? flights.get(id) : null;
  if (!entry) return;
  flights.delete(id);
  entry.hide?.cancel();
  entry.anim.cancel();
  entry.clone.remove();
}

/** Coup joué pendant un vol : chaque lettre arrive tout de suite. */
export function finishFlights() {
  for (const entry of [...flights.values()]) {
    try {
      entry.anim.finish();
    } catch {
      entry.anim.cancel();
    }
  }
}

/** Après un rendu : la lettre d'un vol a pu être redessinée (on la cache encore) ou déplacée. */
function syncFlights() {
  for (const [id, entry] of [...flights]) {
    const el = tileNode(id);
    if (!el || areaOf(el) !== entry.area || (el.closest('.cell')?.id ?? null) !== entry.cellId) {
      cancelFlight(id);
      continue;
    }
    if (el === entry.dest) continue;
    const rect = el.getBoundingClientRect();
    if (Math.abs(rect.left - entry.to.left) > 1 || Math.abs(rect.top - entry.to.top) > 1) {
      cancelFlight(id);
      continue;
    }
    entry.dest = el;
    const left = entry.end - performance.now();
    entry.hide = left > 0 ? play(el, [{ opacity: 0 }, { opacity: 0 }], { id: 'lc-fly-hide', duration: left }) : null;
  }
}

/** Lettre glissée qui se soulève : un peu plus grande, penchée à la souris, droite au doigt. */
export function lift(ghost, { touch = false, from = 1 } = {}) {
  const start = touch ? '0.92' : String(Math.round(from * 1000) / 1000);
  return play(
    ghost,
    [
      { scale: start, rotate: '0deg' },
      { scale: touch ? '1.04' : '1.06', rotate: touch ? '0deg' : '-2deg' },
    ],
    { id: 'lc-lift', duration: DUR.lift, easing: EASE.out, fill: 'forwards' },
  );
}

/** Mot refusé par le serveur : les lettres du tour font non de la tête. */
export function shake(nodes) {
  for (const el of nodes ?? []) {
    play(
      el,
      [
        { translate: '0 0' },
        { translate: '-4px 0' },
        { translate: '4px 0' },
        { translate: '-3px 0' },
        { translate: '2px 0' },
        { translate: '-1px 0' },
        { translate: '0 0' },
      ],
      { id: 'lc-shake', duration: DUR.shake, easing: EASE.shake },
    );
  }
}

// ---------- Coups joués ----------

const tileAt = ({ row, col }) => document.querySelector(`#cell-${row}-${col} > .tile`);

/** Coup adverse : ses lettres arrivent l'une après l'autre, dans l'ordre de lecture. */
export function pose(cells) {
  readingOrder(cells).forEach((cell, i) => {
    play(
      tileAt(cell),
      [
        { opacity: 0, translate: '0 -40%', scale: '1.15' },
        { opacity: 1, translate: '0 0', scale: '0.96', offset: 0.75 },
        { opacity: 1, translate: '0 0', scale: '1' },
      ],
      { id: 'lc-pose', delay: i * DUR.stagger, duration: DUR.pose, easing: EASE.out, fill: 'backwards' },
    );
  });
}

/** Son propre coup accepté : les lettres, déjà là, se posent ensemble. */
export function settleMove(cells) {
  for (const cell of readingOrder(cells)) {
    play(
      tileAt(cell),
      [
        { translate: '0 -6%', scale: '1.04' },
        { translate: '0 0', scale: '1' },
      ],
      { id: 'lc-settle', duration: DUR.confirm, easing: EASE.out },
    );
  }
}

/**
 * Cases « mot ×2 » et « mot ×3 » couvertes par le coup : un éclair et son facteur. Les cases
 * « lettre » ne s'éclairent pas.
 */
export function flashWords(cells, premiums, { own = false } = {}) {
  readingOrder(cells).forEach(({ row, col }, i) => {
    const kind = premiums?.[row]?.[col];
    if (kind !== 'MD' && kind !== 'MT') return;
    const label = document.createElement('span');
    label.className = 'cell-flash__label';
    label.textContent = kind === 'MT' ? '×3' : '×2';
    overlay(
      document.getElementById(`cell-${row}-${col}`),
      `cell-flash cell-flash--${kind}`,
      [
        { opacity: 0, scale: '0.9' },
        { opacity: 1, scale: '1.08', offset: 0.35 },
        { opacity: 0, scale: '1.16' },
      ],
      { id: 'lc-flash', duration: DUR.flash, delay: own ? 60 : Math.min(i * DUR.stagger + 120, 200), easing: EASE.out },
      label,
    );
  });
}

/** Centre des cases du coup, en coordonnées de la fenêtre. */
function centerOf(cells) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const { row, col } of cells) {
    const box = document.getElementById(`cell-${row}-${col}`)?.getBoundingClientRect();
    if (!box) continue;
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }
  return Number.isFinite(left) ? { x: (left + right) / 2, y: (top + bottom) / 2 } : null;
}

/** Écart du « +50 » au-dessus du centre du mot (bottom de .burst__label, style.css). */
const BURST_LABEL_BOTTOM = 14;

/** Plus grande échelle de l'éclair d'une case (images clés de flashWords). */
const FLASH_MAX_SCALE = 1.16;

/**
 * Boîte du facteur d'un éclair à sa plus grande taille : l'éclair grandit depuis le centre de
 * sa case, et l'étiquette avec lui.
 */
function flashLabelBox(el) {
  const host = el.parentElement;
  const cell = host.parentElement.getBoundingClientRect();
  const cx = cell.left + cell.width / 2;
  const cy = cell.top + cell.height / 2;
  const k = FLASH_MAX_SCALE / (Number.parseFloat(getComputedStyle(host).scale) || 1);
  const r = el.getBoundingClientRect();
  return { left: cx + (r.left - cx) * k, right: cx + (r.right - cx) * k, top: cy + (r.top - cy) * k, bottom: cy + (r.bottom - cy) * k };
}

/**
 * Le « +50 » ne couvre jamais le facteur d'une case « mot ×2 » ou « mot ×3 » qui s'éclaire
 * (mot de sept lettres centré sur l'étoile, par exemple) : il monte au-dessus. Mesuré à
 * l'image 0 de son mouvement (échelle 0,9), puis là où il se tient, entier et 12 à 16 px plus
 * haut, tant que l'éclair dure.
 */
function clearFlashLabels(label) {
  const flashes = [...document.querySelectorAll('.cell-flash__label')].map(flashLabelBox);
  if (!flashes.length) return;
  const start = label.getBoundingClientRect();
  const width = start.width / 0.9;
  const height = start.height / 0.9;
  const cx = (start.left + start.right) / 2;
  const cy = (start.top + start.bottom) / 2;
  const left = cx - width / 2;
  const right = cx + width / 2;
  const gap = 4;
  let lift = 0;
  for (let pass = 0; pass < flashes.length; pass++) {
    const top = cy - 16 - height / 2 - lift;
    const bottom = cy - 12 + height / 2 - lift;
    const hit = flashes.find((f) => left < f.right + gap && right > f.left - gap && top < f.bottom + gap && bottom > f.top - gap);
    if (!hit) break;
    lift += bottom - (hit.top - gap);
  }
  if (lift > 0) label.style.bottom = `${Math.ceil(BURST_LABEL_BOTTOM + lift)}px`;
}

const BURST_COLORS = ['ocre', 'garance', 'vert', 'ciel', 'buis'];
const BURST_SIZES = ['s', 'm', 'l'];

/**
 * Sept lettres posées (+50) : une gerbe de petits jetons aux couleurs du jeu et « +50 », au
 * centre du mot. Dans le calque fx, sans jamais capter un clic.
 */
export function burst(cells, { delay = 0 } = {}) {
  if (!canAnimate() || forcedColors()) return null;
  const point = centerOf(cells);
  if (!point) return null;
  const boardWidth = document.getElementById('board')?.getBoundingClientRect().width ?? 400;
  const reach = Math.max(40, Math.min(110, 0.25 * boardWidth));
  const box = document.createElement('div');
  box.className = 'burst';
  box.setAttribute('aria-hidden', 'true');
  box.style.left = `${point.x}px`;
  box.style.top = `${point.y}px`;
  fx().append(box);
  const anims = [];
  const count = 14;
  for (let i = 0; i < count; i++) {
    const bit = document.createElement('span');
    bit.className = `burst__bit burst__bit--${BURST_SIZES[i % BURST_SIZES.length]} burst__bit--${BURST_COLORS[i % BURST_COLORS.length]}`;
    box.append(bit);
    // Des angles répartis autour du mot, chacun un peu au hasard.
    const angle = ((i + Math.random() * 0.8) / count) * Math.PI * 2;
    const distance = 40 + Math.random() * (reach - 40);
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance;
    const turn = Math.round((Math.random() - 0.5) * 540);
    anims.push(
      play(
        bit,
        [
          { translate: '0 0', scale: '0.6', rotate: '0deg', opacity: 1 },
          { opacity: 1, offset: 0.7 },
          { translate: `${px(dx)} ${px(dy + 18)}`, scale: '1', rotate: `${turn}deg`, opacity: 0 },
        ],
        { id: 'lc-burst', duration: 700 + Math.round(Math.random() * 300), delay, easing: EASE.out },
      ),
    );
  }
  const label = document.createElement('span');
  label.className = 'burst__label';
  label.textContent = '+50';
  box.append(label);
  anims.push(
    play(
      label,
      [
        { opacity: 0, translate: '-50% 0', scale: '0.9' },
        { opacity: 1, translate: '-50% -12px', scale: '1', offset: 0.25 },
        { opacity: 1, translate: '-50% -16px', offset: 0.75 },
        { opacity: 0, translate: '-50% -28px' },
      ],
      { id: 'lc-burst-label', duration: DUR.burst, delay, easing: EASE.out },
    ),
  );
  clearFlashLabels(label);
  Promise.allSettled(anims.filter(Boolean).map((anim) => anim.finished)).then(() => box.remove());
  return box;
}

/** Les chiffres d'un score qui monte, avec un petit sursaut. */
export function countUp(el, from, to, { delay = 0 } = {}) {
  // Jamais sur un texte lu (résumés .sr-only) ni sur le classement final.
  if (!el?.isConnected || from === to || el.closest('.sr-only, .ranking__pts')) return null;
  const anim = play(
    el,
    [
      { scale: '1' },
      { scale: '1.08', offset: 0.25 },
      { scale: '1' },
    ],
    { id: 'lc-count', duration: DUR.count, delay, easing: EASE.out },
  );
  if (!anim) return null;
  const write = (value) => {
    const text = String(value);
    if (el.textContent !== text) el.textContent = text;
  };
  write(from);
  const step = () => {
    const playState = anim.playState;
    if (!el.isConnected || document.hidden || playState === 'finished' || playState === 'idle') {
      write(to);
      return;
    }
    write(Math.round(countValue(from, to, ((anim.currentTime ?? 0) - delay) / DUR.count)));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  done(anim, () => write(to));
  return anim;
}

/** Scores qui ont monté : sur la carte des scores et sur les pastilles du téléphone. */
export function countScores(changes, { delay = 0 } = {}) {
  for (const { id, from, to } of changes) {
    const who = `[data-player-id="${CSS.escape(id)}"]`;
    for (const el of document.querySelectorAll(`.carnet li${who} .carnet__pts, .chip${who} .chip__pts`)) {
      if (el.getClientRects().length) countUp(el, from, to, { delay });
    }
  }
}

const GLOW = [{ opacity: 0 }, { opacity: 1, offset: 0.3 }, { opacity: 0 }];

/** Une lueur d'ocre sous le texte d'une ligne (joueur qui prend la main, arrivée au salon). */
export function glow(host, { delay = 0 } = {}) {
  return overlay(host, 'turn-glow', GLOW, { id: 'lc-glow', duration: DUR.glow, delay, easing: EASE.out });
}

/** La main passe : la ligne et la pastille du joueur qui joue s'éclairent (et « À vous »). */
export function glowTurn(playerId, { mine = false, delay = 0 } = {}) {
  const who = `[data-player-id="${CSS.escape(playerId)}"]`;
  for (const host of document.querySelectorAll(`.carnet li${who}, .chips .chip${who}`)) {
    if (host.getClientRects().length) glow(host, { delay });
  }
  if (mine) glow(document.querySelector('.turn--mine .turn__who'), { delay });
}

let chrono = { turn: null, second: null };

/** Chronomètre sous 15 secondes : il bat une fois par seconde (pas au changement de tour). */
export function pulseTimer(el, turn, remaining) {
  if (chrono.turn !== turn) {
    chrono = { turn, second: remaining };
    return;
  }
  if (chrono.second === remaining) return;
  chrono.second = remaining;
  if (remaining < 1 || remaining > 15) return;
  play(
    el,
    [
      { scale: '1' },
      { scale: '1.16', offset: 0.35 },
      { scale: '1' },
    ],
    { id: 'lc-chrono', duration: DUR.chrono, easing: EASE.out },
  );
}

// ---------- Écrans ----------

/** Salon d'attente : chaque joueur qui arrive entre dans la liste, avec une lueur. */
export function arrive(ids) {
  for (const id of ids) {
    const li = document.querySelector(`.lobby__players li[data-player-id="${CSS.escape(id)}"]`);
    if (!li) continue;
    play(
      li,
      [
        { opacity: 0, translate: '0 8px', scale: '0.98' },
        { opacity: 1, translate: '0 0', scale: '1' },
      ],
      { id: 'lc-arrive', duration: DUR.arrive, easing: EASE.out },
    );
    glow(li, { delay: 120 });
  }
}

/** Fin de partie : le classement se révèle du dernier au premier. */
export function revealRanking(rows) {
  const list = [...(rows ?? [])];
  const delays = revealDelays(list.length, DUR.revealStep);
  list.forEach((li, i) => {
    const winner = li.classList.contains('is-winner');
    play(
      li,
      [
        { opacity: 0, translate: '0 10px', ...(winner ? { scale: '0.97' } : {}) },
        { opacity: 1, translate: '0 0', ...(winner ? { scale: '1' } : {}) },
      ],
      { id: 'lc-reveal', duration: DUR.reveal, delay: delays[i], easing: EASE.out, fill: 'backwards' },
    );
  });
}

/** Sens d'arrivée des notifications (--toast-dir de style.css : 1 du bas, -1 du haut). */
const toastDir = (box) => (box ? Number(getComputedStyle(box).getPropertyValue('--toast-dir')) || 1 : 1);

/** Une notification arrive de son côté de l'écran. */
export function enterToast(el) {
  const dir = toastDir(el?.parentElement);
  return play(
    el,
    [
      { opacity: 0, translate: `0 ${8 * dir}px` },
      { opacity: 1, translate: '0 0' },
    ],
    { id: 'lc-toast-in', duration: DUR.toastIn, easing: EASE.out },
  );
}

/** Une notification s'en va, puis les autres referment le vide (FLIP). */
export function leaveToast(el) {
  if (!el?.isConnected || el.classList.contains('toast--leaving')) return;
  el.classList.add('toast--leaving');
  el.setAttribute('aria-hidden', 'true');
  const box = el.parentElement;
  const dir = toastDir(box);
  const anim = play(
    el,
    [
      { opacity: 1 },
      { opacity: 0, translate: `0 ${4 * dir}px`, scale: '0.98' },
    ],
    { id: 'lc-toast-out', duration: DUR.toastOut, easing: EASE.out, fill: 'forwards' },
  );
  if (!anim) {
    el.remove();
    return;
  }
  done(anim, () => {
    // Mesurées au départ : une nouvelle notification a pu arriver pendant la sortie.
    const host = el.parentElement;
    const others = host ? [...host.children].filter((other) => other !== el) : [];
    const before = new Map(others.map((other) => [other, other.getBoundingClientRect()]));
    el.remove();
    for (const [other, rect] of before) {
      if (!other.isConnected || other.classList.contains('toast--leaving')) continue;
      // Une notification masquée (téléphone : une seule à l'écran, les autres réduites à un
      // pixel pour rester lues) apparaît sur place.
      const now = other.getBoundingClientRect();
      if (rect.width < 2 || now.width < 2) continue;
      const { dx, dy } = flipDelta(rect, now);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      play(other, [{ translate: `${px(dx)} ${px(dy)}` }, { translate: '0 0' }], {
        id: 'lc-toast-shift',
        duration: DUR.toastShift,
        easing: EASE.out,
        keep: true,
      });
    }
  });
}
