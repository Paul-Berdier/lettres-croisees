/* global io */
// Lettres croisées : interface du jeu (sans framework).

import { rankPlayers, gameHighlights } from './ranking.js';

const SESSION_KEY = 'lc:session';
const PLACES_KEY = 'lc:places';
const NAME_KEY = 'lc:name';

const PREMIUM_LABELS = {
  LD: ['lettre', '×2'],
  LT: ['lettre', '×3'],
  MD: ['mot', '×2'],
  MT: ['mot', '×3'],
};

/** Initiale affichée à la place du mot « lettre » ou « mot » sur les petits plateaux. */
const PREMIUM_KINDS = { LD: 'L', LT: 'L', MD: 'M', MT: 'M' };

const BOARD_HELP =
  'Flèches pour choisir une case, lettres pour écrire, Espace pour changer de sens, Entrée pour jouer, Échap pour tout reprendre.';

const KEYBOARD_HINT = 'Au clavier : allez sur le plateau avec Tab, choisissez une case avec les flèches, puis tapez votre mot.';

const TABS = [
  ['history', 'Coups'],
  ['chat', 'Discussion'],
  ['unseen', 'Lettres'],
];

const state = {
  config: null,
  room: null,
  session: null,
  connected: false,
  resuming: false,
  clockOffset: 0,
  pending: [],
  typed: [],
  rackOrder: [],
  selectedTileId: null,
  cursor: null,
  exchange: null,
  preview: null,
  previewSeq: 0,
  tab: 'history',
  unread: 0,
  lastChatId: undefined,
  lastHistoryN: null,
  endDismissed: false,
  freshCells: new Set(),
};

let socket;
let drag = null;
let suppressClickUntil = 0;
let previewTimer = null;

// ---------- Outils ----------

const $ = (selector, root = document) => root.querySelector(selector);

function esc(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
}

const plural = (n, one, many) => (Math.abs(n) >= 2 ? many : one);

/** « de Bob », mais « d’Alice » devant une voyelle ou un h. */
const ofName = (name) => (/^[aeiouyhàâäéèêëîïôöûü]/i.test(String(name)) ? `d’${name}` : `de ${name}`);

function load(key, storage) {
  try {
    return JSON.parse(storage.getItem(key));
  } catch {
    return null;
  }
}

function save(key, value, storage) {
  try {
    if (value == null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    /* stockage indisponible : on continue sans */
  }
}

const cleanCode = (raw) =>
  String(raw ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 5);

function normalizeLetter(key) {
  const letter = key.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  return /^[A-Z]$/.test(letter) ? letter : null;
}

const letterValue = (letter) => state.config.letters[letter]?.value ?? 0;

function toast(text, kind = 'info', ms = 3600) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = text;
  box.append(el);
  while (box.children.length > 3) box.firstElementChild.remove();
  setTimeout(() => el.remove(), ms);
}

function send(event, payload = {}) {
  return new Promise((resolve) => {
    if (!socket?.connected) {
      resolve({ ok: false, error: 'Connexion au serveur perdue, nouvelle tentative en cours.' });
      return;
    }
    socket.timeout(10000).emit(event, payload, (err, res) => {
      resolve(err ? { ok: false, error: 'Le serveur ne répond pas. Réessayez.' } : res);
    });
  });
}

// ---------- Session ----------

function setUrl(code) {
  history.replaceState(null, '', code ? `/?salon=${encodeURIComponent(code)}` : '/');
}

function rememberSession({ code, token, playerId, name }) {
  state.session = { code, token, playerId, name };
  save(SESSION_KEY, state.session, sessionStorage);
  const places = load(PLACES_KEY, localStorage) ?? {};
  places[code] = { token, name, at: Date.now() };
  const recent = Object.entries(places)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, 10);
  save(PLACES_KEY, Object.fromEntries(recent), localStorage);
  setUrl(code);
}

function forgetSession({ keepPlace = false } = {}) {
  if (state.session && !keepPlace) {
    const places = load(PLACES_KEY, localStorage) ?? {};
    delete places[state.session.code];
    save(PLACES_KEY, places, localStorage);
  }
  state.session = null;
  state.room = null;
  save(SESSION_KEY, null, sessionStorage);
  resetMoveState();
  state.lastHistoryN = null;
  state.lastChatId = undefined;
  state.unread = 0;
  setUrl(null);
}

function resetMoveState() {
  state.pending = [];
  state.typed = [];
  state.selectedTileId = null;
  state.cursor = null;
  state.exchange = null;
  state.preview = null;
}

async function resume(code, token) {
  state.resuming = true;
  render();
  const res = await send('room:resume', { code, token });
  state.resuming = false;
  if (res.ok) {
    rememberSession(res);
  } else {
    forgetSession();
    toast(res.error, 'error');
  }
  render();
}

// ---------- État reçu du serveur ----------

const me = () => state.room?.you;
const game = () => state.room?.game ?? null;
const isMyTurn = () => {
  const g = game();
  return Boolean(g && g.status === 'playing' && g.currentPlayerId === me());
};
const playerName = (id) => {
  const fromGame = game()?.players.find((p) => p.id === id);
  const fromRoom = state.room?.players.find((p) => p.id === id);
  return (fromGame ?? fromRoom)?.name ?? '?';
};

function onState(view) {
  const previous = state.room;
  state.clockOffset = view.serverTime - Date.now();
  const startedNow = view.status === 'playing' && previous?.status !== 'playing';
  if (startedNow || !view.game) {
    resetMoveState();
    state.rackOrder = [];
    state.endDismissed = false;
    timerWarning = { turn: null, last: null, minute: false, seconds: false };
    if (startedNow) state.lastHistoryN = null;
  }
  const wasMyTurn = isMyTurn();
  state.room = view;

  const lastChat = view.chat.at(-1);
  if (state.lastChatId !== undefined && lastChat && lastChat.id !== state.lastChatId) {
    if (state.tab !== 'chat' && lastChat.playerId !== view.you) state.unread += 1;
  }
  state.lastChatId = lastChat?.id ?? null;

  if (view.game) syncGame(view.game, previous?.game);
  if (!wasMyTurn && isMyTurn() && previous?.game) toast('À vous de jouer.', 'info', 2500);

  document.title = isMyTurn() ? '(À vous) Lettres croisées' : 'Lettres croisées';
  render();
  // La fin de partie n'est pas annoncée à part : la boîte de résultats s'ouvre et prend le
  // focus, et les lecteurs d'écran lisent son titre et sa raison (aria-describedby).
  if (state.freshCells.size) setTimeout(() => (state.freshCells = new Set()), 450);
}

function syncGame(g, previousGame) {
  const rackIds = g.rack.map((t) => t.id);
  state.rackOrder = [
    ...state.rackOrder.filter((id) => rackIds.includes(id)),
    ...rackIds.filter((id) => !state.rackOrder.includes(id)),
  ];
  const before = state.pending.length;
  state.pending = state.pending.filter((p) => rackIds.includes(p.tileId) && !g.board[p.row][p.col]);
  state.typed = state.typed.filter((id) => state.pending.some((p) => p.tileId === id));
  if (!rackIds.includes(state.selectedTileId)) state.selectedTileId = null;
  if (state.exchange) {
    state.exchange = new Set([...state.exchange].filter((id) => rackIds.includes(id)));
    if (!isMyTurnFor(g)) state.exchange = null;
  }
  if (state.cursor && g.board[state.cursor.row][state.cursor.col] && !previousGame) state.cursor = null;

  state.freshCells = new Set();
  if (previousGame) {
    for (const { row, col } of g.lastMove) {
      if (!previousGame.board[row][col]) state.freshCells.add(`${row},${col}`);
    }
  }

  const last = g.history.at(-1);
  if (state.lastHistoryN === null) {
    state.lastHistoryN = last?.n ?? 0;
  } else if (last && last.n > state.lastHistoryN) {
    for (const entry of g.history.filter((e) => e.n > state.lastHistoryN)) {
      if (entry.playerId !== me() || entry.type === 'timeout' || entry.type === 'skip') {
        toast(describeEntry(entry), 'info');
      }
    }
    state.lastHistoryN = last.n;
  }

  if (state.pending.length !== before || (state.pending.length && previousGame?.turn !== g.turn)) {
    schedulePreview();
  }
}

const isMyTurnFor = (g) => g.status === 'playing' && g.currentPlayerId === me();

function describeEntry(entry) {
  const who = playerName(entry.playerId);
  switch (entry.type) {
    case 'play': {
      const words = entry.words.map((w) => w.word).join(', ');
      return `${who} joue ${words} : ${entry.score} ${plural(entry.score, 'point', 'points')}${entry.bingo ? ' (7 lettres !)' : ''}.`;
    }
    case 'exchange':
      return `${who} échange ${entry.count} ${plural(entry.count, 'lettre', 'lettres')}.`;
    case 'pass':
      return `${who} passe son tour.`;
    case 'timeout':
      return `${who} : temps écoulé, tour passé.`;
    case 'skip':
      return `${who} est absent·e : tour passé.`;
    case 'resign':
      return `${who} abandonne la partie.`;
    default:
      return '';
  }
}

// ---------- Rendu ----------

// L'accueil et le salon d'attente sont réécrits en entier (ils sont petits). La partie est
// découpée en régions (data-region) : seules celles dont le HTML a changé sont remplacées, et
// le plateau case par case. Le focus, les champs, le défilement et l'élément #board survivent
// ainsi aux mises à jour envoyées par le serveur.

let renderDeferred = false;
let rendering = false;
let renderAgain = false;
/** Vue affichée dans #app : 'loading', 'connecting', 'home', 'lobby' ou 'game'. */
let lastKind = null;
/** Dernier HTML écrit dans chaque région de la partie. */
const regionCache = new Map();
/** Dernier HTML de chaque case du plateau (ligne par ligne). */
let boardCache = [];
/** Clé de l'élément à focaliser au lieu de celui qui avait le focus (onglets au clavier). */
let focusOverride = null;
/** Vrai pendant un focus posé par le code (et non par Tab ou un clic). */
let restoringFocus = false;
let endHtml = '';

function viewKind() {
  if (!state.config) return 'loading';
  if (!state.room && (state.resuming || state.session)) return 'connecting';
  if (!state.room) return 'home';
  if (state.room.status === 'lobby') return 'lobby';
  return 'game';
}

function render() {
  if (drag) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  // Un focus posé pendant le rendu peut en demander un autre : il passe juste après.
  if (rendering) {
    renderAgain = true;
    return;
  }
  rendering = true;
  try {
    do {
      renderAgain = false;
      renderView();
    } while (renderAgain);
  } finally {
    rendering = false;
    focusOverride = null;
  }
  renderBanner();
  updateTimer();
}

function renderView() {
  const app = $('#app');
  const kind = viewKind();
  if (kind === 'game' && lastKind === 'game' && app.querySelector('.game')) {
    patchGame(app, gameRegions(state.room));
  } else {
    const snapshot = captureUi(app);
    regionCache.clear();
    boardCache = [];
    let html;
    if (kind === 'loading') html = '<p class="loading">Chargement…</p>';
    else if (kind === 'connecting') html = '<p class="loading">Connexion au salon…</p>';
    else if (kind === 'home') html = homeView();
    else if (kind === 'lobby') html = lobbyView(state.room);
    else {
      const regions = gameRegions(state.room);
      html = gameSkeleton(regions);
      for (const name of ['heading', 'topbar', 'dock', 'scores', 'tabs']) regionCache.set(name, regions[name]);
      boardCache = regions.board;
    }
    app.innerHTML = html;
    lastKind = kind;
    restoreUi(app, snapshot);
  }
  syncBoardCursor();
  renderEnd(kind);
}

function patchGame(app, regions) {
  for (const name of ['heading', 'topbar', 'scores', 'tabs']) {
    const html = regions[name];
    if (regionCache.get(name) === html) continue;
    replaceContent(app.querySelector(`[data-region="${name}"]`), html);
    regionCache.set(name, html);
  }
  patchDock(app.querySelector('[data-region="dock"]'), regions.dock);
  patchBoard(regions.board);
}

function replaceContent(el, html) {
  const snapshot = captureUi(el);
  el.innerHTML = html;
  restoreUi(el, snapshot);
}

function replaceElement(el, html) {
  const parent = el.parentElement;
  const index = [...parent.children].indexOf(el);
  const snapshot = captureUi(el);
  el.outerHTML = html;
  restoreUi(parent.children[index], snapshot);
}

/** Le bandeau du joueur : chaque partie (tour, chevalet, aperçu, actions) est comparée à part. */
function patchDock(el, dock) {
  const cached = regionCache.get('dock');
  regionCache.set('dock', dock);
  const wrapper = el.firstElementChild;
  const sameShape =
    Array.isArray(dock) &&
    Array.isArray(cached) &&
    cached.length === dock.length &&
    wrapper?.classList.contains('dock') &&
    wrapper.children.length === dock.length;
  if (!sameShape) {
    if (dock !== cached) replaceContent(el, dockHtml(dock));
    return;
  }
  dock.forEach((html, i) => {
    if (html !== cached[i]) replaceElement(wrapper.children[i], html);
  });
}

function patchBoard(cells) {
  const board = $('#board');
  const size = state.config.boardSize;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === boardCache[i]) continue;
    board.children[Math.floor(i / size)].children[i % size].outerHTML = cells[i];
  }
  boardCache = cells;
}

/** Le curseur est annoncé par aria-activedescendant : #board garde le focus. */
function syncBoardCursor() {
  const board = $('#board');
  if (!board) return;
  const c = state.cursor;
  const id = c ? `cell-${c.row}-${c.col}` : null;
  if (id && board.getAttribute('aria-activedescendant') !== id) board.setAttribute('aria-activedescendant', id);
  else if (!id && board.hasAttribute('aria-activedescendant')) board.removeAttribute('aria-activedescendant');
}

// Focus : chaque élément focalisable a une clé stable (id, lettre, action), retrouvée après
// le remplacement d'une région.

function focusKeyOf(el) {
  if (!el || el === document.body || !el.dataset) return null;
  if (el.id) return `#${el.id}`;
  if (el.dataset.tileId) return `tile:${el.dataset.tileId}`;
  if (el.dataset.action) return `action:${el.dataset.action}:${el.dataset.tab ?? el.dataset.code ?? ''}`;
  return null;
}

function selectorOf(key) {
  if (key.startsWith('#')) return `#${CSS.escape(key.slice(1))}`;
  if (key.startsWith('tile:')) return `[data-tile-id="${CSS.escape(key.slice(5))}"]`;
  const match = /^action:([^:]*):(.*)$/.exec(key);
  if (!match) return null;
  const [, action, extra] = match;
  const base = `[data-action="${CSS.escape(action)}"]`;
  return extra ? `${base}:is([data-tab="${CSS.escape(extra)}"], [data-code="${CSS.escape(extra)}"])` : base;
}

function findFocusable(root, key) {
  const selector = key && selectorOf(key);
  if (!root || !selector) return null;
  const el = root.matches?.(selector) ? root : root.querySelector(selector);
  if (!el || el.disabled || el.closest('[hidden], [inert]')) return null;
  return el;
}

/** Focus posé par le code : sans défilement, et sans placer le curseur du plateau. */
function focusQuietly(el) {
  if (!el) return;
  restoringFocus = true;
  try {
    el.focus({ preventScroll: true });
  } finally {
    restoringFocus = false;
  }
}

/** L'élément focalisé a disparu : le plateau, sinon la première action, sinon le titre. */
function focusFallback() {
  const app = $('#app');
  const target =
    app.querySelector('#board') ??
    [...app.querySelectorAll('.actions .btn')].find((btn) => !btn.disabled) ??
    app.querySelector('h1[tabindex="-1"], h2[tabindex="-1"]');
  focusQuietly(target);
}

/**
 * Le focus est perdu : sur la page elle-même, ou encore dans une boîte qui vient de se fermer
 * (le navigateur ne le retire qu'au rendu suivant).
 */
const focusLost = (closed = null) =>
  !document.activeElement || document.activeElement === document.body || Boolean(closed?.contains(document.activeElement));

function captureUi(root) {
  const active = document.activeElement;
  const hadFocus = Boolean(active && active !== document.body && root.contains(active));
  const inputs = {};
  for (const el of root.querySelectorAll('input[id], select[id]')) inputs[el.id] = el.value;
  const scrolls = {};
  for (const el of root.querySelectorAll('[data-scroll]')) {
    scrolls[el.dataset.scroll] = {
      top: el.scrollTop,
      atBottom: el.scrollHeight - el.scrollTop - el.clientHeight < 8,
    };
  }
  return {
    hadFocus,
    focusKey: hadFocus ? focusKeyOf(active) : null,
    selection: hadFocus && active.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null,
    inputs,
    scrolls,
  };
}

function restoreUi(root, snap, fallback = focusFallback) {
  for (const [id, value] of Object.entries(snap.inputs)) {
    const el = root.querySelector(`#${CSS.escape(id)}`);
    if (el && el.dataset.keep !== 'false') el.value = value;
  }
  for (const el of root.querySelectorAll('[data-scroll]')) {
    const s = snap.scrolls[el.dataset.scroll];
    if (el.dataset.stick === 'bottom' && (!s || s.atBottom)) el.scrollTop = el.scrollHeight;
    else if (s) el.scrollTop = s.top;
  }
  // Seulement si le focus était dans ce qui vient d'être remplacé, et qu'il s'est perdu.
  if (!snap.hadFocus || !focusLost()) return;
  const target = findFocusable(root, focusOverride ?? snap.focusKey);
  if (target) focusQuietly(target);
  if (!target || document.activeElement !== target) {
    fallback();
    return;
  }
  if (snap.selection && typeof target.setSelectionRange === 'function') {
    try {
      target.setSelectionRange(...snap.selection);
    } catch {
      /* champ sans sélection */
    }
  }
}

// Annonces pour les lecteurs d'écran : une seule zone, créée une fois pour toutes (index.html).
// On la vide puis on la remplit à l'image suivante, pour qu'un même texte soit relu.

let announceFrame = 0;

function announce(text) {
  const box = $('#sr-status');
  if (!box || !text) return;
  cancelAnimationFrame(announceFrame);
  box.textContent = '';
  announceFrame = requestAnimationFrame(() => {
    box.textContent = text;
  });
}

// Une boîte modale ouverte rend tout le reste de la page inerte : sous le voile, et absent
// pour les lecteurs d'écran. Le bandeau de connexion, les notifications et la zone d'annonces
// passent donc dans la boîte ouverte, puis reviennent dans la page à sa fermeture.

let feedbackNodes = null;

/** `leaving` : boîte dont le contenu va être réécrit, et qui ne doit donc rien garder. */
function placeFeedback(leaving = null) {
  feedbackNodes ??= { banner: $('#banner'), toasts: $('#toasts'), status: $('#sr-status') };
  const { banner, toasts, status } = feedbackNodes;
  const host = [$('#dialog'), $('#end-dialog')].find((dialog) => dialog?.open && dialog !== leaving);
  // On ne déplace que ce qui n'est pas à sa place : une zone d'annonces déplacée est
  // recréée par les lecteurs d'écran.
  if (host) {
    if (host.firstElementChild !== banner) host.prepend(banner);
    if (toasts.parentElement !== host) host.append(toasts);
    if (status.parentElement !== host) host.append(status);
    return;
  }
  const app = $('#app');
  if (app.previousElementSibling !== banner) app.before(banner);
  if (toasts.parentElement !== document.body) app.after(toasts);
  if (status.parentElement !== document.body) toasts.after(status);
}

function renderBanner() {
  const banner = $('#banner');
  const show = Boolean(socket) && !state.connected;
  banner.hidden = !show;
  banner.textContent = show ? 'Connexion perdue. Reconnexion en cours…' : '';
}

function plaque(small = false) {
  return `<span class="plaque ${small ? 'plaque--small' : ''}"><span class="plaque__inner">${
    small ? '' : '<span class="plaque__top">2 à 4 joueurs</span>'
  }<span class="plaque__name">Lettres croisées</span></span></span>`;
}

function tileHtml(letter, { blank = false, tag = 'span', classes = '', attrs = '' } = {}) {
  const shown = letter === '?' ? '' : letter;
  const value = blank || letter === '?' ? 0 : letterValue(letter);
  return `<${tag} class="tile ${blank || letter === '?' ? 'tile--blank' : ''} ${classes}" ${attrs}><span class="tile__l">${esc(
    shown,
  )}</span>${value > 0 ? `<span class="tile__v">${value}</span>` : ''}</${tag}>`;
}

// Accueil

const PLACE_MAX_AGE = 24 * 3600_000;

function recentPlaces(preferredCode) {
  const places = load(PLACES_KEY, localStorage) ?? {};
  return Object.entries(places)
    .filter(([, place]) => place && Date.now() - place.at < PLACE_MAX_AGE)
    .sort((a, b) => (a[0] === preferredCode ? -1 : b[0] === preferredCode ? 1 : b[1].at - a[1].at))
    .slice(0, 3);
}

function homeView() {
  const code = cleanCode(new URLSearchParams(location.search).get('salon'));
  const places = recentPlaces(code);
  const name = load(NAME_KEY, localStorage) ?? '';
  const resume = places
    .map(
      ([placeCode, place]) => `<div class="resume card"><p>Vous étiez dans le salon <strong>${esc(placeCode)}</strong> sous le nom <strong>${esc(
        place.name,
      )}</strong>.</p><button type="button" class="btn ${placeCode === code ? 'btn--primary' : ''}" data-action="resume-place" data-code="${esc(
        placeCode,
      )}">Reprendre ma place</button></div>`,
    )
    .join('');
  return `
  <main class="home">
    <h1 tabindex="-1">${plaque()}</h1>
    <p class="home__lead">Le jeu de mots croisés à plusieurs, chacun sur son écran. Créez un salon, envoyez le code à vos amis et jouez avec le dictionnaire français.</p>
    ${resume}
    <form class="home__form card" id="home-form" novalidate>
      <label class="field"><span>Votre pseudo</span>
        <input id="name" name="name" maxlength="20" autocomplete="nickname" required value="${esc(name)}" placeholder="Comment vous appeler ?">
      </label>
      <div class="home__choices">
        <div class="choice">
          <h2>Nouvelle partie</h2>
          <p>Vous serez l’hôte : vous lancez la partie quand tout le monde est arrivé.</p>
          <button type="button" class="btn ${code ? '' : 'btn--primary'}" data-action="create">Créer un salon</button>
        </div>
        <div class="choice">
          <h2>Rejoindre un salon</h2>
          <label class="field"><span>Code reçu</span>
            <input id="code" name="code" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false" value="${esc(code)}" placeholder="K7RQ2">
          </label>
          <button type="button" class="btn ${code ? 'btn--primary' : ''}" data-action="join">Rejoindre</button>
        </div>
      </div>
    </form>
    <button class="btn btn--link" data-action="rules">Règles du jeu</button>
  </main>`;
}

// Salon d'attente

function durationLabel(seconds) {
  if (!seconds) return 'Sans limite';
  const minutes = seconds / 60;
  return `${minutes} ${plural(minutes, 'minute', 'minutes')}`;
}

function lobbyView(room) {
  const isHost = room.hostId === room.you;
  const link = `${location.origin}/?salon=${room.code}`;
  const seats = Array.from({ length: 4 }, (_, i) => {
    const p = room.players[i];
    if (!p) return `<li class="empty-seat">Place libre</li>`;
    return `<li><span class="dot ${p.connected ? 'dot--on' : ''}" title="${p.connected ? 'En ligne' : 'Hors ligne'}" aria-hidden="true"></span>
      <span>${esc(p.name)}</span>
      ${p.id === room.hostId ? '<span class="tag">hôte</span>' : ''}
      ${p.id === room.you ? '<span class="hint">(vous)</span>' : ''}
      <span class="sr-only">, ${p.connected ? 'en ligne' : 'hors ligne'}</span></li>`;
  }).join('');
  const options = state.config.turnDurations
    .map((s) => `<option value="${s}" ${s === room.settings.turnSeconds ? 'selected' : ''}>${durationLabel(s)}</option>`)
    .join('');
  const enough = room.players.length >= 2;
  return `
  <header class="topbar">${plaque(true)}<span class="topbar__spacer"></span>
    <button class="btn btn--quiet" data-action="rules">Règles</button>
    <button class="btn btn--quiet" data-action="leave">Quitter le salon</button>
  </header>
  <main class="lobby">
    <section class="lobby__main card">
      <div class="invite">
        <h1 tabindex="-1">Salon d’attente</h1>
        <div class="code-tiles">
          <span class="sr-only">Code du salon : ${esc(room.code.split('').join(' '))}</span>
          ${[...room.code].map((ch) => tileHtml(ch, { classes: '', attrs: 'aria-hidden="true"' })).join('')}
        </div>
        <p>Envoyez ce code ou le lien d’invitation aux autres joueurs (4 au maximum).</p>
        <div class="invite__actions">
          <button class="btn" data-action="copy-link" data-link="${esc(link)}">Copier le lien d’invitation</button>
          ${navigator.share ? `<button class="btn btn--quiet" data-action="share-link" data-link="${esc(link)}">Partager…</button>` : ''}
        </div>
      </div>
      <div>
        <h2>Joueurs (${room.players.length}/4)</h2>
        <ul class="lobby__players">${seats}</ul>
      </div>
      <div>
        ${
          isHost
            ? `<label class="field"><span>Temps par tour</span><select id="turn-seconds" data-keep="false">${options}</select></label>`
            : `<p class="hint">Temps par tour : ${durationLabel(room.settings.turnSeconds)}</p>`
        }
      </div>
      <div class="lobby__start">
        ${
          isHost
            ? `<button class="btn btn--primary" data-action="start" ${enough ? '' : 'disabled'}>Lancer la partie</button>
               <p class="hint">${enough ? 'L’ordre de jeu sera tiré au sort.' : 'Il faut au moins deux joueurs pour lancer la partie.'}</p>`
            : `<p class="hint">En attente du lancement par ${esc(playerName(room.hostId))}…</p>`
        }
      </div>
    </section>
    <section class="card tabs">
      <div class="tabs__list"><h2 class="tabs__tab tabs__title">Discussion</h2></div>
      <div class="tabs__panel">${chatView(room)}</div>
    </section>
  </main>`;
}

// Partie

/**
 * La partie, région par région. Chaque valeur ne dépend que de l'état : deux chaînes égales
 * donnent le même affichage. `board` est la liste des 225 cases, `dock` celle des parties du
 * bandeau du joueur (ou un simple message pour un spectateur).
 */
function gameRegions(room) {
  const g = room.game;
  const mine = g.players.find((p) => p.id === room.you);
  const canAct = Boolean(mine && !mine.resigned && g.status === 'playing');
  return {
    heading: esc(`${g.status === 'ended' ? 'Partie terminée' : 'Partie en cours'}, salon ${room.code}`),
    topbar: topbarView(room, canAct),
    board: boardCells(g),
    dock: dockView(room, g, mine, canAct),
    scores: scoresView(room, g),
    tabs: tabsView(room, g),
  };
}

function gameSkeleton(regions) {
  return `
  <header class="topbar" data-region="topbar">${regions.topbar}</header>
  <main class="game">
    <h1 class="sr-only" tabindex="-1" data-region="heading">${regions.heading}</h1>
    <section class="game__board" data-region="board">
      <h2 class="sr-only">Plateau</h2>
      <p class="sr-only" id="board-help">${esc(BOARD_HELP)}</p>
      <div class="board-frame"><div class="board" id="board" role="grid" tabindex="0" aria-label="Plateau" aria-describedby="board-help">${boardRows(
        regions.board,
      )}</div></div>
    </section>
    <section class="game__dock" data-region="dock">${dockHtml(regions.dock)}</section>
    <section class="game__scores card scores" data-region="scores">${regions.scores}</section>
    <section class="game__tabs card tabs" data-region="tabs">${regions.tabs}</section>
  </main>`;
}

function topbarView(room, canAct) {
  return `${plaque(true)}
    <span class="topbar__room">Salon <strong>${esc(room.code)}</strong></span>
    <span class="topbar__spacer"></span>
    <button class="btn btn--quiet" data-action="rules">Règles</button>
    ${
      canAct
        ? '<button class="btn btn--quiet btn--danger" data-action="resign">Abandonner</button>'
        : '<button class="btn btn--quiet" data-action="leave">Quitter le salon</button>'
    }`;
}

/** Les lignes du plateau ne portent que la sémantique (display: contents en CSS). */
function boardRows(cells) {
  const size = state.config.boardSize;
  let html = '';
  for (let r = 0; r < size; r++) {
    // Un nom court : sinon la ligne prendrait pour nom ceux de ses 15 cases.
    html += `<div class="board__row" role="row" aria-label="Ligne ${r + 1}">${cells.slice(r * size, (r + 1) * size).join('')}</div>`;
  }
  return html;
}

function boardCells(g) {
  const size = state.config.boardSize;
  const center = state.config.center;
  const pending = new Map(state.pending.map((p) => [`${p.row},${p.col}`, p]));
  const last = new Set(g.lastMove.map(({ row, col }) => `${row},${col}`));
  const rack = new Map(g.rack.map((t) => [t.id, t]));
  const cells = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const key = `${r},${c}`;
      const placed = g.board[r][c];
      const pend = pending.get(key);
      const premium = state.config.premiums[r][c];
      const isCenter = r === center && c === center;
      const cursor = state.cursor && state.cursor.row === r && state.cursor.col === c;
      const classes = ['cell'];
      if (premium) classes.push(`cell--${premium}`);
      if (cursor) classes.push('cell--cursor', state.cursor.horizontal ? 'cursor-h' : 'cursor-v');
      let inner = '';
      let label = `Ligne ${r + 1}, colonne ${c + 1}`;
      if (placed) {
        const extra = [last.has(key) ? 'tile--last' : '', state.freshCells.has(key) ? 'tile--fresh' : ''].join(' ');
        inner = tileHtml(placed.letter, { blank: placed.blank, classes: extra });
        label += `, ${placed.letter}${placed.blank ? ' (joker)' : ''}${last.has(key) ? ', dernier coup' : ''}`;
      } else if (pend) {
        const blank = rack.get(pend.tileId)?.letter === '?';
        inner = tileHtml(pend.letter, {
          blank,
          classes: 'tile--pending',
          attrs: `data-tile-id="${esc(pend.tileId)}" data-drag="board"`,
        });
        label += `, ${pend.letter}${blank ? ' (joker)' : ''} posé ce tour`;
      } else if (isCenter) {
        inner = '<span class="cell__star" aria-hidden="true">★</span>';
        label += ', case départ, mot compte double';
      } else if (premium) {
        const [kind, factor] = PREMIUM_LABELS[premium];
        inner = `<span class="cell__label" data-kind="${PREMIUM_KINDS[premium]}" aria-hidden="true"><small>${kind}</small>${factor}</span>`;
        label += `, ${kind} ${factor.replace('×', 'fois ')}`;
      }
      if (cursor) label += state.cursor.horizontal ? ', curseur vers la droite' : ', curseur vers le bas';
      cells.push(
        `<div class="${classes.join(' ')}" id="cell-${r}-${c}" data-row="${r}" data-col="${c}" role="gridcell" aria-label="${esc(
          label,
        )}">${inner}</div>`,
      );
    }
  }
  return cells;
}

function previewView(g, canAct) {
  if (!canAct) return '';
  if (state.exchange) {
    const n = state.exchange.size;
    return `<p class="preview">${n ? `${n} ${plural(n, 'lettre choisie', 'lettres choisies')}.` : 'Touchez les lettres à remettre dans le sac.'}</p>`;
  }
  if (state.pending.length === 0) {
    return `<p class="preview">${
      isMyTurn()
        ? `Glissez vos lettres sur le plateau, ou touchez une lettre puis une case.<span class="kbd-hint"> ${KEYBOARD_HINT}</span>`
        : 'Vous pouvez préparer votre coup en attendant votre tour.'
    }</p>`;
  }
  const p = state.preview;
  if (!p) return '<p class="preview">Calcul…</p>';
  if (p.valid) {
    const single = p.words.length === 1 && !p.bingo;
    const words = p.words
      .map((w) => `<span class="w">${esc(w.word)}</span>${single ? '' : ` ${w.score}`}`)
      .join(', ');
    return `<p class="preview preview--ok">${words}${p.bingo ? ', bonus 7 lettres +50' : ''} : <strong>${p.score} ${plural(
      p.score,
      'point',
      'points',
    )}</strong></p>`;
  }
  if (p.kind === 'dictionary') {
    return `<p class="preview preview--bad">${esc(p.error)}</p>`;
  }
  return `<p class="preview">${esc(p.error)}</p>`;
}

/** Le résultat de l'aperçu en texte simple, tel qu'il s'affiche (pour les lecteurs d'écran). */
function previewText(p) {
  if (!p) return '';
  if (p.valid) {
    const single = p.words.length === 1 && !p.bingo;
    const words = p.words.map((w) => (single ? w.word : `${w.word} ${w.score}`)).join(', ');
    return `${words}${p.bingo ? ', bonus 7 lettres +50' : ''} : ${p.score} ${plural(p.score, 'point', 'points')}`;
  }
  return p.error ?? '';
}

/** Le bandeau : une chaîne (message) ou la liste de ses parties, un élément chacune. */
function dockHtml(dock) {
  return Array.isArray(dock) ? `<div class="dock">${dock.join('')}</div>` : dock;
}

function dockView(room, g, mine, canAct) {
  if (!mine) {
    return '<p class="notice">Vous regardez cette partie : vous pourrez jouer à la prochaine.</p>';
  }
  if (mine.resigned) {
    return '<p class="notice">Vous avez abandonné cette partie. Vous pouvez suivre la fin ou quitter le salon.</p>';
  }
  const myTurn = isMyTurn();
  const current = g.players.find((p) => p.id === g.currentPlayerId);
  const pendingIds = new Set(state.pending.map((p) => p.tileId));
  const rackById = new Map(g.rack.map((t) => [t.id, t]));
  const rack = state.rackOrder
    .map((id) => rackById.get(id))
    .filter(Boolean)
    .map((t) => {
      if (pendingIds.has(t.id)) return `<span class="rack__slot" aria-hidden="true"></span>`;
      const selected = state.exchange ? state.exchange.has(t.id) : state.selectedTileId === t.id;
      const label = t.letter === '?' ? 'Joker' : `${t.letter}, ${letterValue(t.letter)} ${plural(letterValue(t.letter), 'point', 'points')}`;
      return tileHtml(t.letter, {
        tag: 'button',
        classes: 'tile--rack',
        attrs: `type="button" data-tile-id="${esc(t.id)}" data-drag="rack" aria-pressed="${selected}" aria-label="${esc(label)}"`,
      });
    })
    .join('');

  // Toujours un élément par partie (masqué au besoin), pour comparer les parties une à une.
  let turn = '<div class="turn" hidden></div>';
  if (g.status === 'playing') {
    turn = myTurn
      ? `<div class="turn turn--mine"><span class="turn__who">À vous de jouer</span><span class="timer" id="turn-timer"></span></div>`
      : `<div class="turn"><span class="turn__who">Au tour ${esc(ofName(current?.name))}</span><span class="timer" id="turn-timer"></span></div>`;
  }

  let actions = '';
  if (canAct && state.exchange) {
    const n = state.exchange.size;
    actions = `
      <button class="btn" data-action="exchange-cancel">Annuler</button>
      <span class="actions__spacer"></span>
      <button class="btn btn--primary" data-action="exchange-confirm" ${n ? '' : 'disabled'}>Échanger ${n || ''} ${plural(n, 'lettre', 'lettres')}</button>`;
  } else if (canAct) {
    const canExchange = myTurn && g.bagCount >= state.config.rackSize;
    const score = state.preview?.valid ? state.preview.score : null;
    actions = `
      <button class="btn" data-action="recall" ${state.pending.length ? '' : 'disabled'}>Reprendre</button>
      <button class="btn" data-action="shuffle">Mélanger</button>
      <button class="btn" data-action="exchange" ${canExchange ? '' : 'disabled'} title="${
        g.bagCount < state.config.rackSize ? 'Il reste moins de 7 lettres dans le sac' : 'Remettre des lettres dans le sac'
      }">Échanger</button>
      <button class="btn" data-action="pass" ${myTurn ? '' : 'disabled'}>Passer</button>
      <span class="actions__spacer"></span>
      <button class="btn btn--primary" data-action="play" ${myTurn && state.pending.length ? '' : 'disabled'}>Jouer${
        score != null ? ` (${score} ${plural(score, 'point', 'points')})` : ''
      }</button>`;
  }

  return [
    '<h2 class="sr-only">Votre chevalet</h2>',
    turn,
    `<div class="rack" id="rack" role="group" aria-label="Votre chevalet">${rack}</div>`,
    `<div class="dock__preview">${previewView(g, canAct)}</div>`,
    `<div class="actions">${actions}</div>`,
  ];
}

function scoresView(room, g) {
  const current = g.currentPlayerId;
  const rows = g.players
    .map((p) => {
      const online = room.players.find((rp) => rp.id === p.id)?.connected;
      const classes = [p.id === current ? 'is-current' : '', p.resigned ? 'is-out' : ''].join(' ');
      const summary = [
        `${p.score} ${plural(p.score, 'point', 'points')}`,
        p.resigned ? '' : `${p.rackCount} ${plural(p.rackCount, 'lettre', 'lettres')} sur le chevalet`,
        online ? 'en ligne' : 'hors ligne',
        p.id === current ? 'à son tour de jouer' : '',
        p.resigned ? 'a abandonné' : '',
      ]
        .filter(Boolean)
        .join(', ');
      return `<li class="${classes}">
        <span class="dot ${online ? 'dot--on' : ''}" title="${online ? 'En ligne' : 'Hors ligne'}" aria-hidden="true"></span>
        <span class="carnet__name">${esc(p.name)}${p.id === room.you ? ' <small>(vous)</small>' : ''}</span>
        <span class="carnet__rack" title="Lettres sur le chevalet" aria-hidden="true">${p.resigned ? 'abandon' : `${p.rackCount} l.`}</span>
        <span class="carnet__pts" aria-hidden="true">${p.score}</span>
        <span class="sr-only">${esc(summary)}</span>
      </li>`;
    })
    .join('');
  const currentPlayer = g.players.find((p) => p.id === current);
  const offlineSince = room.players.find((p) => p.id === current)?.offlineSince ?? null;
  const absent =
    g.status === 'playing' &&
    currentPlayer &&
    current !== room.you &&
    offlineSince !== null &&
    g.players.some((p) => p.id === room.you && !p.resigned);
  return `
    <h2 class="side__title">Scores</h2>
    <ol class="carnet">${rows}</ol>
    <div class="scores__meta">
      <span>Sac : ${g.bagCount} ${plural(g.bagCount, 'lettre', 'lettres')}</span>
      <span>Tour ${g.turn}</span>
      <span class="scores__room">Salon ${esc(room.code)}</span>
      ${room.settings.turnSeconds ? `<span>${durationLabel(room.settings.turnSeconds)} par tour</span>` : ''}
    </div>
    ${
      absent
        ? `<button class="btn" data-action="skip-absent" data-offline-since="${offlineSince}" data-who="${esc(
            ofName(currentPlayer.name),
          )}">${skipLabel(ofName(currentPlayer.name), offlineSince)}</button>`
        : ''
    }
    ${g.status === 'ended' && state.endDismissed ? '<button class="btn" data-action="show-end">Voir les résultats</button>' : ''}`;
}

function tabsView(room, g) {
  // Onglets à focus mobile : seul l'onglet choisi est dans l'ordre de tabulation, les flèches
  // passent d'un onglet à l'autre.
  const list = TABS.map(([id, label]) => {
    const selected = state.tab === id;
    const badge =
      id === 'chat' && state.unread
        ? `<span class="badge" aria-hidden="true">${state.unread}</span><span class="sr-only">, ${state.unread} ${plural(
            state.unread,
            'nouveau message',
            'nouveaux messages',
          )}</span>`
        : '';
    return `<button class="tabs__tab" type="button" role="tab" id="tab-${id}" aria-controls="tabpanel" data-action="tab" data-tab="${id}" aria-selected="${selected}" tabindex="${
      selected ? 0 : -1
    }">${label}${badge}</button>`;
  }).join('');
  let panel = '';
  if (state.tab === 'history') panel = historyView(g);
  else if (state.tab === 'chat') panel = chatView(room);
  else panel = unseenView(g);
  // Sans champ à l'intérieur, le panneau reçoit lui-même le focus (pour le faire défiler).
  const focusable = state.tab === 'chat' ? '' : ' tabindex="0"';
  return `<div class="tabs__list" role="tablist" aria-label="Informations de la partie">${list}</div><div class="tabs__panel" id="tabpanel" role="tabpanel" aria-labelledby="tab-${state.tab}"${focusable} data-scroll="tab-${state.tab}">${panel}</div>`;
}

function historyView(g) {
  if (g.history.length === 0) {
    return '<p class="empty">Aucun coup pour l’instant. Le premier mot doit passer par l’étoile au centre du plateau.</p>';
  }
  const items = [...g.history]
    .reverse()
    .map((e) => {
      const who = `<span class="history__who">${esc(playerName(e.playerId))}</span>`;
      if (e.type === 'play') {
        const words = e.words.map((w) => `${esc(w.word)} <small>${w.score}</small>`).join(', ');
        return `<li>${who}<span class="history__pts">+${e.score}</span><span class="history__words">${words}${
          e.bingo ? ' <span class="history__bingo">7 lettres, +50</span>' : ''
        }</span></li>`;
      }
      const notes = {
        exchange: `a échangé ${e.count} ${plural(e.count, 'lettre', 'lettres')}`,
        pass: 'a passé son tour',
        timeout: 'temps écoulé, tour passé',
        skip: 'hors ligne, tour passé',
        resign: 'a abandonné',
      };
      return `<li>${who}<span class="history__note">${notes[e.type] ?? ''}</span></li>`;
    })
    .join('');
  return `<ol class="history">${items}</ol>`;
}

function chatView(room) {
  const items = room.chat
    .map((m) => `<li><b>${esc(m.name)}</b>${esc(m.text)}</li>`)
    .join('');
  return `<div class="chat">
    ${items ? `<ul class="chat__list" data-scroll="chat" data-stick="bottom">${items}</ul>` : '<p class="empty">Pas encore de message.</p>'}
    <form class="chat__form" id="chat-form">
      <label class="sr-only" for="chat-input">Message</label>
      <input id="chat-input" name="text" maxlength="300" autocomplete="off" placeholder="Écrire un message">
      <button class="btn" type="submit">Envoyer</button>
    </form>
  </div>`;
}

function unseenView(g) {
  const counts = {};
  for (const [letter, { count }] of Object.entries(state.config.letters)) counts[letter] = count;
  for (const row of g.board) {
    for (const cell of row) if (cell) counts[cell.blank ? '?' : cell.letter] -= 1;
  }
  for (const tile of g.rack) counts[tile.letter] -= 1;
  const total = Object.values(counts).reduce((a, b) => a + Math.max(0, b), 0);
  const items = Object.entries(counts)
    .map(
      ([letter, n]) =>
        `<div class="unseen__item ${n <= 0 ? 'is-zero' : ''}">${tileHtml(letter)}<span>${letter === '?' ? 'joker' : ''} ×${Math.max(0, n)}</span></div>`,
    )
    .join('');
  return `<p class="empty unseen__intro">${total} ${plural(total, 'lettre', 'lettres')} encore en jeu, dans le sac ou chez vos adversaires.</p><div class="unseen">${items}</div>`;
}

function endTitle(room, g) {
  const winners = g.end?.winnerIds ?? [];
  if (winners.length > 1) return `Égalité entre ${listWords(winners.map(playerName))}`;
  if (winners.includes(room.you)) return 'Vous avez gagné !';
  return `Victoire ${ofName(playerName(winners[0]))}`;
}

/** « A », « A et B », « A, B et C ». */
function listWords(words) {
  if (words.length <= 1) return words.join('');
  return `${words.slice(0, -1).join(', ')} et ${words.at(-1)}`;
}

function highlightsView(g, { perPlayer, topMove, longestWord }) {
  const lines = [];
  if (topMove) {
    lines.push(
      `Meilleur coup : ${playerName(topMove.playerId)}, ${listWords(topMove.words)}, ${topMove.score} ${plural(
        topMove.score,
        'point',
        'points',
      )}${topMove.turn ? ` (tour ${topMove.turn})` : ''}`,
    );
  }
  const bingos = g.players
    .filter((p) => perPlayer[p.id]?.bingos > 0)
    .sort((a, b) => perPlayer[b.id].bingos - perPlayer[a.id].bingos)
    .map((p) => `${p.name} ×${perPlayer[p.id].bingos}`);
  if (bingos.length) lines.push(`7 lettres : ${bingos.join(', ')}`);
  if (longestWord) lines.push(`Mot le plus long : ${longestWord.word} (${playerName(longestWord.playerId)})`);
  if (!lines.length) return '';
  return `<section class="highlights" aria-labelledby="highlights-title">
      <h3 id="highlights-title">Faits marquants</h3>
      <ul>${lines.map((line) => `<li>${esc(line)}</li>`).join('')}</ul>
    </section>`;
}

function endView(room, g) {
  const winners = g.end?.winnerIds ?? [];
  const highlights = gameHighlights(g.history, g.players);
  const { perPlayer } = highlights;
  const reasons = {
    out: `${playerName(g.end?.finisherId)} a posé toutes ses lettres.`,
    blocked: 'Plus personne ne pouvait jouer : chaque joueur a passé ou échangé deux fois de suite.',
    resign: 'Il ne reste qu’un seul joueur en lice.',
  };
  const rows = rankPlayers(g.players, winners)
    .map((p) => {
      let detail = '';
      if (p.resigned) detail = 'a abandonné';
      else if (p.endAdjustment > 0) detail = `+${p.endAdjustment} : lettres restantes des adversaires`;
      else if (p.endAdjustment < 0) detail = `${p.endAdjustment} : lettres restantes (${(p.rack ?? []).map((l) => (l === '?' ? 'joker' : l)).join(' ')})`;
      const stats = perPlayer[p.id];
      const statsLine = stats?.moves
        ? `${stats.moves} ${plural(stats.moves, 'coup', 'coups')} · ${stats.average} ${plural(stats.average, 'point', 'points')} en moyenne`
        : '';
      const classes = [winners.includes(p.id) && !p.resigned ? 'is-winner' : '', p.resigned ? 'is-out' : ''].join(' ');
      return `<li class="${classes}">
        <span class="ranking__pos">${p.position ?? '<span aria-hidden="true">—</span>'}</span>
        <span class="ranking__name">${esc(p.name)}${p.id === room.you ? ' (vous)' : ''}</span>
        <span class="ranking__pts">${p.score}<span class="sr-only"> ${plural(p.score, 'point', 'points')}</span></span>
        ${detail ? `<span class="ranking__detail">${esc(detail)}</span>` : ''}
        ${statsLine ? `<span class="ranking__detail ranking__stats">${esc(statsLine)}</span>` : ''}
      </li>`;
    })
    .join('');
  const isHost = room.hostId === room.you;
  return `<div class="end">
      <h2 id="end-title" tabindex="-1">${esc(endTitle(room, g))}</h2>
      <p class="end__reason" id="end-reason">${esc(reasons[g.end?.reason] ?? 'Partie terminée.')}</p>
      <ol class="ranking">${rows}</ol>
      ${highlightsView(g, highlights)}
      <div class="end__actions">
        ${
          isHost
            ? '<button class="btn btn--primary" data-action="back-to-lobby">Rejouer avec ce salon</button>'
            : `<p class="hint">${esc(playerName(room.hostId))} peut relancer une partie dans ce salon.</p>`
        }
        <button class="btn" data-action="hide-end">Voir le plateau</button>
        <button class="btn btn--quiet" data-action="leave">Quitter le salon</button>
      </div>
    </div>`;
}

/** La fin de partie s'affiche dans une vraie boîte de dialogue (#end-dialog, index.html). */
function renderEnd(kind) {
  const dialog = $('#end-dialog');
  if (!dialog) return;
  const room = state.room;
  const g = room?.game;
  const show = kind === 'game' && g?.status === 'ended' && !state.endDismissed;
  if (!show) {
    endHtml = '';
    if (dialog.open) {
      // Retour au salon, nouvelle partie ou départ : le focus passe à la nouvelle vue.
      const hadFocus = dialog.contains(document.activeElement);
      dialog.close();
      placeFeedback();
      if (hadFocus && focusLost(dialog)) focusFallback();
    }
    return;
  }
  const html = endView(room, g);
  if (html !== endHtml) {
    // Le résultat a sa propre case : le bandeau et les notifications, placés dans la boîte
    // pendant qu'elle est ouverte, ne sont pas effacés quand il change.
    let content = dialog.querySelector(':scope > .end-content');
    if (!content) {
      content = document.createElement('div');
      content.className = 'end-content';
      dialog.prepend(content);
    }
    const snapshot = captureUi(content);
    content.innerHTML = html;
    endHtml = html;
    restoreUi(content, snapshot, () => focusQuietly($('#end-title')));
  }
  if (!dialog.open) {
    // Une autre boîte (règles, joker, confirmation) n'a plus lieu d'être : la partie est finie.
    if ($('#dialog').open) $('#dialog').close();
    dialog.showModal();
    placeFeedback();
    dialog.scrollTop = 0;
    focusQuietly($('#end-title'));
  }
}

function onEndClose() {
  placeFeedback();
  const g = game();
  if (viewKind() === 'game' && g?.status === 'ended' && !state.endDismissed) {
    // Échap ou « Voir le plateau » : on garde un bouton pour revenir aux résultats.
    state.endDismissed = true;
    render();
    focusQuietly($('[data-action="show-end"]'));
  } else if (focusLost($('#end-dialog'))) {
    // Fermée parce que le salon a changé de vue (retour au salon, départ).
    focusFallback();
  }
}

// ---------- Chronomètre ----------

function skipWait(offlineSince) {
  const elapsed = Date.now() + state.clockOffset - offlineSince;
  return Math.max(0, Math.ceil((state.config.skipGraceSeconds * 1000 - elapsed) / 1000));
}

function skipLabel(who, offlineSince) {
  const wait = skipWait(offlineSince);
  return esc(wait > 0 ? `Passer le tour ${who} (possible dans ${wait} s)` : `Passer le tour ${who} (hors ligne)`);
}

function updateSkipButton() {
  const button = $('[data-action="skip-absent"]');
  if (!button) return;
  const since = Number(button.dataset.offlineSince);
  button.disabled = skipWait(since) > 0;
  button.innerHTML = skipLabel(button.dataset.who, since);
}

function updateTimer() {
  updateSkipButton();
  const el = $('#turn-timer');
  const deadline = state.room?.turnDeadline;
  if (!el) return;
  if (!deadline || game()?.status !== 'playing') {
    el.textContent = '';
    return;
  }
  const remaining = Math.max(0, Math.ceil((deadline - (Date.now() + state.clockOffset)) / 1000));
  const m = Math.floor(remaining / 60);
  const s = String(remaining % 60).padStart(2, '0');
  el.textContent = `${m}:${s}`;
  el.classList.toggle('timer--low', remaining <= 15);
  if (isMyTurn()) warnTimer(game().turn, remaining);
}

let timerWarning = { turn: null, last: null, minute: false, seconds: false };

/** Annonce le passage sous une minute puis sous 15 secondes, une fois par tour. */
function warnTimer(turn, remaining) {
  if (timerWarning.turn !== turn) timerWarning = { turn, last: remaining, minute: false, seconds: false };
  const { last } = timerWarning;
  if (!timerWarning.seconds && last > 15 && remaining <= 15) {
    timerWarning.seconds = true;
    timerWarning.minute = true;
    announce('Plus que 15 secondes');
  } else if (!timerWarning.minute && last > 60 && remaining <= 60) {
    timerWarning.minute = true;
    announce('Plus qu’une minute');
  }
  timerWarning.last = remaining;
}

// ---------- Coups en préparation ----------

function rackTile(tileId) {
  return game()?.rack.find((t) => t.id === tileId) ?? null;
}

function cellFree(row, col) {
  const g = game();
  return Boolean(g) && !g.board[row][col] && !state.pending.some((p) => p.row === row && p.col === col);
}

async function placeTile(tileId, row, col, letter = null) {
  const g = game();
  const tile = rackTile(tileId);
  if (!g || !tile || g.board[row][col]) return;
  let chosen = tile.letter;
  if (tile.letter === '?') {
    chosen = letter ?? state.pending.find((p) => p.tileId === tileId)?.letter ?? (await pickBlankLetter());
    if (!chosen) return;
    // L'état a pu changer pendant le choix (coup adverse, fin de partie).
    if (!rackTile(tileId) || !game() || game().status !== 'playing' || game().board[row][col]) return;
  }
  const occupant = state.pending.find((p) => p.row === row && p.col === col && p.tileId !== tileId);
  state.pending = state.pending.filter((p) => p.tileId !== tileId && p !== occupant);
  state.pending.push({ tileId, row, col, letter: chosen });
  state.selectedTileId = null;
  schedulePreview();
  render();
}

function returnTile(tileId, beforeId) {
  state.pending = state.pending.filter((p) => p.tileId !== tileId);
  state.typed = state.typed.filter((id) => id !== tileId);
  if (beforeId !== undefined) moveInRack(tileId, beforeId);
  schedulePreview();
  render();
}

function moveInRack(tileId, beforeId) {
  if (tileId === beforeId) return;
  const order = state.rackOrder.filter((id) => id !== tileId);
  const index = beforeId ? order.indexOf(beforeId) : -1;
  if (index === -1) order.push(tileId);
  else order.splice(index, 0, tileId);
  state.rackOrder = order;
}

function recallAll() {
  state.pending = [];
  state.typed = [];
  state.preview = null;
  lastPreviewAnnounced = null;
  render();
}

/** Dernier aperçu lu aux lecteurs d'écran (on ne relit pas un résultat inchangé). */
let lastPreviewAnnounced = null;

function schedulePreview() {
  clearTimeout(previewTimer);
  if (state.pending.length === 0) {
    state.preview = null;
    lastPreviewAnnounced = null;
    return;
  }
  state.preview = null;
  const seq = ++state.previewSeq;
  previewTimer = setTimeout(async () => {
    const res = await send('game:preview', { placements: placementsPayload() });
    if (seq !== state.previewSeq) return;
    state.preview = res.ok ? res.preview : { valid: false, kind: 'error', error: res.error };
    render();
    const text = state.pending.length ? previewText(state.preview) : '';
    if (text && text !== lastPreviewAnnounced) {
      lastPreviewAnnounced = text;
      announce(text);
    }
  }, 160);
}

const placementsPayload = () => state.pending.map(({ tileId, row, col, letter }) => ({ tileId, row, col, letter }));

async function playMove() {
  if (!isMyTurn() || state.pending.length === 0) return;
  const res = await send('game:play', { placements: placementsPayload() });
  if (res.ok) {
    const words = res.words.map((w) => w.word).join(', ');
    toast(`${words} : ${res.score} ${plural(res.score, 'point', 'points')}${res.bingo ? ', dont 50 de bonus' : ''}.`, 'success');
    state.pending = [];
    state.typed = [];
    state.cursor = null;
    state.preview = null;
    lastPreviewAnnounced = null;
    render();
  } else {
    toast(res.error, 'error', 5000);
  }
}

// ---------- Boîtes de dialogue ----------

// Chaque modèle de boîte porte un titre <h2 id="dialog-title"> (aria-labelledby de #dialog).
// À la fermeture, le focus revient à l'élément d'où la boîte a été ouverte, ou à son
// équivalent s'il a été redessiné entre-temps.
function openDialog(html, { onClose } = {}) {
  const dialog = $('#dialog');
  const opener = document.activeElement;
  const returnKey = opener && $('#app').contains(opener) ? focusKeyOf(opener) : null;
  // Bandeau et notifications sortent avant que le contenu soit remplacé (voir placeFeedback).
  placeFeedback(dialog);
  dialog.innerHTML = html;
  dialog.returnValue = '';
  dialog.onclose = async () => {
    try {
      await onClose?.(dialog.returnValue);
    } finally {
      setTimeout(() => {
        if (!returnKey || dialog.open || !focusLost(dialog)) return;
        const target = findFocusable($('#app'), returnKey);
        if (target) focusQuietly(target);
        if (!target || document.activeElement !== target) focusFallback();
      }, 0);
    }
  };
  dialog.showModal();
  placeFeedback();
  const first = dialog.querySelector('[autofocus]');
  if (first && document.activeElement !== first) first.focus({ preventScroll: true });
  // Les règles sont longues : on les ouvre en haut, pas au bouton du bas.
  dialog.scrollTop = 0;
  return dialog;
}

function confirmDialog(title, text, confirmLabel, { danger = false } = {}) {
  // Pour une action risquée, Entrée par mégarde doit annuler.
  return new Promise((resolve) => {
    openDialog(
      `<form method="dialog" class="dialog__body">
        <h2 id="dialog-title" tabindex="-1">${esc(title)}</h2><p>${esc(text)}</p>
        <div class="dialog__actions">
          <button class="btn" value="cancel" ${danger ? 'autofocus' : ''}>Annuler</button>
          <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" value="ok" ${danger ? '' : 'autofocus'}>${esc(confirmLabel)}</button>
        </div>
      </form>`,
      { onClose: (value) => resolve(value === 'ok') },
    );
  });
}

function pickBlankLetter() {
  return new Promise((resolve) => {
    const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
      .split('')
      .map((l) => `<button class="tile" value="${l}" aria-label="${l}"><span class="tile__l">${l}</span></button>`)
      .join('');
    const dialog = openDialog(
      `<form method="dialog" class="dialog__body">
        <h2 id="dialog-title" tabindex="-1">Lettre du joker</h2>
        <p>Choisissez la lettre que représente ce joker. Il vaut zéro point.</p>
        <div class="letters-grid">${letters}</div>
        <div class="dialog__actions"><button class="btn" value="">Annuler</button></div>
      </form>`,
      { onClose: (value) => resolve(/^[A-Z]$/.test(value) ? value : null) },
    );
    const onKey = (e) => {
      const letter = normalizeLetter(e.key);
      if (letter && e.key.length === 1) {
        e.preventDefault();
        dialog.close(letter);
      }
    };
    dialog.addEventListener('keydown', onKey);
    dialog.addEventListener('close', () => dialog.removeEventListener('keydown', onKey), { once: true });
  });
}

function showRules() {
  const letters = state.config.letters;
  const groups = {};
  for (const [letter, { value }] of Object.entries(letters)) {
    if (letter === '?') continue;
    (groups[value] ??= []).push(letter);
  }
  const values = Object.entries(groups)
    .sort((a, b) => a[0] - b[0])
    .map(([v, ls]) => `<span><strong>${v} ${plural(Number(v), 'point', 'points')}</strong> : ${ls.join(' ')}</span>`)
    .join('');
  openDialog(`<form method="dialog" class="dialog__body">
    <h2 id="dialog-title" tabindex="-1" autofocus>Règles du jeu</h2>
    <div class="rules">
      <p>Chaque joueur a sept lettres sur son chevalet. À son tour, on pose un mot sur le plateau, on échange des lettres, ou on passe.</p>
      <h3>Poser un mot</h3>
      <ul>
        <li>Les lettres posées sont sur une seule ligne ou une seule colonne, sans case vide entre elles.</li>
        <li>Le premier mot passe par l’étoile centrale. Les suivants s’appuient sur des lettres déjà posées.</li>
        <li>Tous les mots formés, y compris ceux en travers, doivent exister dans le dictionnaire français. Les accents ne comptent pas : É s’écrit E.</li>
        <li>Après un coup, le chevalet est complété à sept lettres depuis le sac.</li>
      </ul>
      <h3>Compter les points</h3>
      <div class="legend">
        <span><i class="sw sw--LD" aria-hidden="true">L×2</i>Lettre compte double</span>
        <span><i class="sw sw--LT" aria-hidden="true">L×3</i>Lettre compte triple</span>
        <span><i class="sw sw--MD" aria-hidden="true">M×2</i>Mot compte double (et ★)</span>
        <span><i class="sw sw--MT" aria-hidden="true">M×3</i>Mot compte triple</span>
      </div>
      <p>Les cases encadrées multiplient le mot. Sur un petit écran, les cases bonus portent ces mêmes codes : L pour lettre, M pour mot.</p>
      <ul>
        <li>Une case bonus ne compte que le tour où une lettre y est posée.</li>
        <li>Poser ses sept lettres d’un coup rapporte 50 points de plus.</li>
        <li>Les deux jokers valent zéro point et prennent la lettre de votre choix.</li>
      </ul>
      <div class="values">${values}</div>
      <h3>Échanger et passer</h3>
      <ul>
        <li>On peut échanger des lettres s’il en reste au moins sept dans le sac. Cela compte comme son tour.</li>
        <li>Si un temps par tour est réglé, le tour passe automatiquement une fois le temps écoulé.</li>
      </ul>
      <h3>Fin de partie</h3>
      <ul>
        <li>Quand le sac est vide et qu’un joueur a posé toutes ses lettres, il gagne la valeur des lettres restantes des autres, qui la perdent.</li>
        <li>Si chaque joueur passe ou échange deux fois de suite, la partie s’arrête et chacun perd la valeur de ses lettres.</li>
      </ul>
      <h3>Commandes</h3>
      <ul>
        <li>Glissez une lettre sur une case, ou touchez une lettre puis une case. Touchez une lettre posée pour la reprendre.</li>
        <li class="kbd-hint">${KEYBOARD_HINT} <kbd>Espace</kbd> change de sens, <kbd>Retour arrière</kbd> efface, <kbd>Entrée</kbd> joue, <kbd>Échap</kbd> reprend tout.</li>
      </ul>
    </div>
    <div class="dialog__actions"><button class="btn btn--primary" value="ok">Fermer</button></div>
  </form>`);
}

// ---------- Actions ----------

const actions = {
  create(el) {
    submitHome(el.form, 'create');
  },
  join(el) {
    submitHome(el.form, 'join');
  },
  async 'resume-place'(el) {
    const code = el.dataset.code;
    const place = (load(PLACES_KEY, localStorage) ?? {})[code];
    if (place) await resume(code, place.token);
  },
  rules: showRules,
  async leave() {
    const g = game();
    const inGame = g && g.status === 'playing' && g.players.some((p) => p.id === me() && !p.resigned);
    if (inGame) return;
    const res = await send('room:leave');
    if (!res.ok) return toast(res.error, 'error');
    forgetSession();
    render();
  },
  async 'copy-link'(el) {
    try {
      await navigator.clipboard.writeText(el.dataset.link);
      toast('Lien copié. Collez-le dans un message à vos amis.', 'success');
    } catch {
      toast(`Copiez ce lien : ${el.dataset.link}`, 'info', 8000);
    }
  },
  async 'share-link'(el) {
    try {
      await navigator.share({ title: 'Lettres croisées', text: 'Rejoins ma partie de Lettres croisées', url: el.dataset.link });
    } catch {
      /* partage annulé */
    }
  },
  async start() {
    const res = await send('room:start');
    if (!res.ok) toast(res.error, 'error');
  },
  async 'back-to-lobby'() {
    const res = await send('room:lobby');
    if (!res.ok) toast(res.error, 'error');
  },
  'hide-end'() {
    // La fermeture de la boîte (comme Échap) fait le reste : voir onEndClose.
    const dialog = $('#end-dialog');
    if (dialog.open) {
      dialog.close();
      return;
    }
    state.endDismissed = true;
    render();
  },
  'show-end'() {
    state.endDismissed = false;
    render();
  },
  async resign() {
    const ok = await confirmDialog(
      'Abandonner la partie ?',
      'Vos lettres retournent dans le sac et vous ne jouez plus. Les autres continuent s’ils sont au moins deux.',
      'Abandonner',
      { danger: true },
    );
    if (!ok) return;
    const res = await send('game:resign');
    if (!res.ok) toast(res.error, 'error');
  },
  recall: recallAll,
  shuffle() {
    const order = [...state.rackOrder];
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    state.rackOrder = order;
    render();
  },
  exchange() {
    state.pending = [];
    state.typed = [];
    state.preview = null;
    state.cursor = null;
    state.selectedTileId = null;
    state.exchange = new Set();
    render();
  },
  'exchange-cancel'() {
    state.exchange = null;
    render();
  },
  async 'exchange-confirm'() {
    const tileIds = [...(state.exchange ?? [])];
    if (!tileIds.length) return;
    const res = await send('game:exchange', { tileIds });
    if (res.ok) {
      state.exchange = null;
      toast(`${tileIds.length} ${plural(tileIds.length, 'lettre échangée', 'lettres échangées')}.`, 'success');
      render();
    } else {
      toast(res.error, 'error');
    }
  },
  async pass() {
    const ok = await confirmDialog('Passer votre tour ?', 'Vous ne marquez aucun point ce tour-ci.', 'Passer mon tour');
    if (!ok) return;
    const res = await send('game:pass');
    if (res.ok) recallAll();
    else toast(res.error, 'error');
  },
  play: playMove,
  async 'skip-absent'() {
    const res = await send('game:skip-absent');
    if (!res.ok) toast(res.error, 'error');
  },
  tab(el) {
    selectTab(el.dataset.tab);
    if (state.tab === 'chat') $('#chat-input')?.focus();
  },
};

function selectTab(id) {
  state.tab = id;
  if (id === 'chat') state.unread = 0;
  render();
}

/** Flèches, Début et Fin dans la liste d'onglets : l'onglet voisin est choisi et focalisé. */
function onTabKey(event, tabEl) {
  const ids = TABS.map(([id]) => id);
  const index = ids.indexOf(tabEl.dataset.tab);
  const next = {
    ArrowRight: ids[(index + 1) % ids.length],
    ArrowLeft: ids[(index - 1 + ids.length) % ids.length],
    Home: ids[0],
    End: ids.at(-1),
  }[event.key];
  if (!next) return false;
  event.preventDefault();
  focusOverride = `#tab-${next}`;
  selectTab(next);
  const target = $(`#tab-${next}`);
  if (document.activeElement !== target) focusQuietly(target);
  return true;
}

/** Curseur posé par onFocusIn : il disparaît si le joueur quitte le plateau sans s'en servir. */
let autoCursor = null;

/** Arrivée au clavier sur le plateau sans curseur : il se place sur l'étoile centrale. */
function onFocusIn(event) {
  if (event.target.id !== 'board' || restoringFocus || state.cursor || state.exchange) return;
  const g = game();
  const mine = g?.players.find((p) => p.id === me());
  if (!g || g.status !== 'playing' || !mine || mine.resigned) return;
  if (!event.target.matches(':focus-visible')) return;
  state.cursor = { row: state.config.center, col: state.config.center, horizontal: true };
  autoCursor = state.cursor;
  state.typed = [];
  render();
}

/** Tab traverse le plateau sans s'y arrêter : le curseur posé à l'arrivée ne reste pas. */
function onFocusOut(event) {
  if (event.target.id !== 'board' || !autoCursor) return;
  const next = event.relatedTarget;
  // Fenêtre quittée, ou clic hors de tout élément focalisable : le curseur reste.
  if (!next || event.target.contains(next)) return;
  const placed = autoCursor;
  autoCursor = null;
  // Déplacé, tourné ou utilisé pour écrire : c'est un autre objet, on le garde.
  if (state.cursor !== placed || state.pending.length) return;
  state.cursor = null;
  // Après le changement de focus, pour ne pas redessiner l'élément qui le reçoit.
  setTimeout(render, 0);
}

function onClick(event) {
  if (Date.now() < suppressClickUntil) return;
  const actionEl = event.target.closest('[data-action]');
  if (actionEl && !actionEl.disabled) {
    actions[actionEl.dataset.action]?.(actionEl, event);
    return;
  }
  const g = game();
  if (!g || g.status !== 'playing') return;
  const mine = g.players.find((p) => p.id === me());
  if (!mine || mine.resigned) return;

  const rackTileEl = event.target.closest('.tile--rack');
  if (rackTileEl) {
    const id = rackTileEl.dataset.tileId;
    if (state.exchange) {
      if (state.exchange.has(id)) state.exchange.delete(id);
      else state.exchange.add(id);
    } else {
      state.selectedTileId = state.selectedTileId === id ? null : id;
    }
    render();
    return;
  }

  const cell = event.target.closest('.cell');
  if (cell && !state.exchange) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    const pend = state.pending.find((p) => p.row === row && p.col === col);
    if (pend) {
      if (state.selectedTileId) placeTile(state.selectedTileId, row, col);
      else returnTile(pend.tileId);
      return;
    }
    if (g.board[row][col]) return;
    if (state.selectedTileId) {
      placeTile(state.selectedTileId, row, col);
      return;
    }
    const same = state.cursor && state.cursor.row === row && state.cursor.col === col;
    state.cursor = { row, col, horizontal: same ? !state.cursor.horizontal : (state.cursor?.horizontal ?? true) };
    state.typed = [];
    render();
    $('#board')?.focus({ preventScroll: true });
  }
}

function onSubmit(event) {
  const form = event.target;
  if (form.id === 'home-form') {
    event.preventDefault();
    submitHome(form, homeIntent(form));
  } else if (form.id === 'chat-form') {
    event.preventDefault();
    const input = form.elements.text;
    const text = input.value.trim();
    if (!text) return;
    send('chat:send', { text }).then((res) => {
      if (res.ok) {
        input.value = '';
        const kept = $('#chat-input');
        if (kept) kept.value = '';
      } else toast(res.error, 'error');
    });
  }
}

let homeBusy = false;

/** Entrée dans un champ de l'accueil : rejoindre si un code complet est saisi, sinon créer. */
const homeIntent = (form) => (cleanCode(form.elements.code.value).length === 5 ? 'join' : 'create');

async function submitHome(form, intent) {
  if (homeBusy) return;
  const name = form.elements.name.value.trim();
  if (!name) {
    toast('Choisissez un pseudo pour jouer.', 'error');
    form.elements.name.focus();
    return;
  }
  save(NAME_KEY, name, localStorage);
  let res;
  homeBusy = true;
  try {
    if (intent === 'join') {
      const code = cleanCode(form.elements.code.value);
      if (code.length !== 5) {
        toast('Le code du salon fait 5 caractères.', 'error');
        form.elements.code.focus();
        return;
      }
      res = await send('room:join', { code, name });
    } else {
      res = await send('room:create', { name });
    }
  } finally {
    homeBusy = false;
  }
  if (res.ok) {
    rememberSession(res);
    render();
  } else {
    toast(res.error, 'error');
  }
}

function onChange(event) {
  if (event.target.id === 'turn-seconds') {
    send('room:settings', { turnSeconds: Number(event.target.value) }).then((res) => {
      if (!res.ok) toast(res.error, 'error');
    });
  }
  if (event.target.id === 'code') event.target.value = cleanCode(event.target.value);
}

// ---------- Clavier ----------

function moveCursor(dRow, dCol) {
  const size = state.config.boardSize;
  if (!state.cursor) {
    // Première flèche : le curseur apparaît sur l'étoile, sans bouger.
    state.cursor = { row: state.config.center, col: state.config.center, horizontal: dRow === 0 };
    return;
  }
  const c = state.cursor;
  const row = Math.min(size - 1, Math.max(0, c.row + dRow));
  const col = Math.min(size - 1, Math.max(0, c.col + dCol));
  state.cursor = { row, col, horizontal: dCol !== 0 ? true : dRow !== 0 ? false : c.horizontal };
}

function advanceCursor(step = 1) {
  const size = state.config.boardSize;
  const c = state.cursor;
  let { row, col } = c;
  do {
    if (c.horizontal) col += step;
    else row += step;
  } while (row >= 0 && col >= 0 && row < size && col < size && !cellFree(row, col) && step > 0);
  if (row < 0 || col < 0 || row >= size || col >= size) return;
  state.cursor = { ...c, row, col };
}

function typeLetter(letter) {
  const g = game();
  const c = state.cursor;
  if (!c) return;
  if (!cellFree(c.row, c.col)) {
    advanceCursor();
    if (!cellFree(state.cursor.row, state.cursor.col)) return;
  }
  const used = new Set(state.pending.map((p) => p.tileId));
  const available = state.rackOrder.map((id) => g.rack.find((t) => t.id === id)).filter((t) => t && !used.has(t.id));
  const tile = available.find((t) => t.letter === letter) ?? available.find((t) => t.letter === '?');
  if (!tile) {
    toast(`Vous n’avez pas de ${letter} sur votre chevalet.`, 'error', 2000);
    return;
  }
  state.pending.push({ tileId: tile.id, row: state.cursor.row, col: state.cursor.col, letter });
  state.typed.push(tile.id);
  advanceCursor();
  schedulePreview();
  render();
}

function backspace() {
  const lastId = state.typed.pop();
  if (lastId) {
    const p = state.pending.find((x) => x.tileId === lastId);
    state.pending = state.pending.filter((x) => x.tileId !== lastId);
    if (p) state.cursor = { ...state.cursor, row: p.row, col: p.col };
  } else if (state.cursor) {
    const { row, col, horizontal } = state.cursor;
    const prev = horizontal ? { row, col: col - 1 } : { row: row - 1, col };
    if (prev.row >= 0 && prev.col >= 0) {
      state.cursor = { ...state.cursor, ...prev };
      state.pending = state.pending.filter((x) => !(x.row === prev.row && x.col === prev.col));
    }
  }
  schedulePreview();
  render();
}

function onKeyDown(event) {
  const homeField = event.target.closest?.('#home-form input');
  if (homeField && event.key === 'Enter') {
    event.preventDefault();
    submitHome(homeField.form, homeIntent(homeField.form));
    return;
  }
  const tabEl = event.target.closest?.('#app [role="tab"]');
  if (tabEl && !event.ctrlKey && !event.metaKey && !event.altKey && onTabKey(event, tabEl)) return;
  const g = game();
  if (!g || g.status !== 'playing' || $('#dialog').open || $('#end-dialog')?.open) return;
  if (event.target.closest('input, textarea, select')) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const mine = g.players.find((p) => p.id === me());
  if (!mine || mine.resigned || state.exchange) return;

  // Les touches du plateau ne valent que sur le plateau, ou quand rien n'a le focus. Ailleurs
  // (onglets, liste des coups, barre du haut), flèches, Espace et Entrée gardent leur effet
  // habituel. Les lettres et l'effacement suivent aussi depuis un bouton du chevalet ou des
  // actions : on touche une case, puis « Mélanger », puis on écrit son mot.
  const target = event.target;
  const onBoard = Boolean(target.closest('#board')) || target === document.body || target === document.documentElement;
  const typing = state.cursor && (onBoard || Boolean(target.closest('.dock button')));
  const arrows = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
  if (event.key === 'Enter' && state.pending.length && onBoard) {
    event.preventDefault();
    playMove();
  } else if (event.key === 'Escape') {
    state.cursor = null;
    recallAll();
  } else if (arrows[event.key] && onBoard) {
    event.preventDefault();
    moveCursor(...arrows[event.key]);
    render();
  } else if (event.key === ' ' && state.cursor && onBoard) {
    event.preventDefault();
    state.cursor = { ...state.cursor, horizontal: !state.cursor.horizontal };
    render();
    announce(state.cursor.horizontal ? 'Sens horizontal' : 'Sens vertical');
  } else if (event.key === 'Backspace' && typing) {
    event.preventDefault();
    backspace();
  } else if (event.key.length === 1 && typing) {
    const letter = normalizeLetter(event.key);
    if (letter) {
      event.preventDefault();
      typeLetter(letter);
    }
  }
}

// ---------- Glisser-déposer ----------

function onPointerDown(event) {
  if (event.button !== 0) return;
  const el = event.target.closest('[data-drag]');
  if (!el || state.exchange) return;
  const g = game();
  if (!g || g.status !== 'playing') return;
  drag = {
    tileId: el.dataset.tileId,
    from: el.dataset.drag,
    startX: event.clientX,
    startY: event.clientY,
    source: el,
    ghost: null,
    over: null,
  };
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', cancelDrag);
}

function onPointerMove(event) {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
    const tile = rackTile(drag.tileId);
    if (!tile) return cancelDrag();
    const letter = drag.from === 'board' ? state.pending.find((p) => p.tileId === drag.tileId)?.letter : tile.letter;
    const holder = document.createElement('div');
    holder.innerHTML = tileHtml(letter ?? '?', { blank: tile.letter === '?', classes: 'drag-ghost' });
    drag.ghost = holder.firstElementChild;
    document.body.append(drag.ghost);
    drag.source.classList.add('is-dragging');
  }
  event.preventDefault();
  drag.ghost.style.left = `${event.clientX}px`;
  drag.ghost.style.top = `${event.clientY}px`;
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.cell');
  if (target !== drag.over) {
    drag.over?.classList.remove('cell--drop');
    drag.over = target ?? null;
    drag.over?.classList.add('cell--drop');
  }
}

function onPointerUp(event) {
  const current = drag;
  cleanupDrag();
  if (!current?.ghost) {
    // Simple appui : le clic qui suit fait son propre rendu ; sinon on rattrape un rendu différé.
    if (renderDeferred) setTimeout(() => renderDeferred && render(), 0);
    return;
  }
  suppressClickUntil = Date.now() + 300;
  const under = document.elementFromPoint(event.clientX, event.clientY);
  const cell = under?.closest('.cell');
  const rack = under?.closest('#rack');
  if (cell) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    if (!game().board[row][col]) {
      placeTile(current.tileId, row, col);
      return;
    }
  }
  if (rack) {
    const before = under.closest('[data-tile-id]')?.dataset.tileId ?? null;
    returnTile(current.tileId, before);
    return;
  }
  render();
}

function cleanupDrag() {
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerup', onPointerUp);
  window.removeEventListener('pointercancel', cancelDrag);
  if (drag) {
    drag.ghost?.remove();
    drag.over?.classList.remove('cell--drop');
    drag.source?.classList.remove('is-dragging');
  }
  drag = null;
}

function cancelDrag() {
  cleanupDrag();
  render();
}

// ---------- Démarrage ----------

async function boot() {
  try {
    const res = await fetch('/api/config');
    state.config = await res.json();
  } catch {
    $('#app').innerHTML = '<p class="loading">Impossible de joindre le serveur. Rechargez la page.</p>';
    return;
  }
  state.session = load(SESSION_KEY, sessionStorage);

  const app = $('#app');
  app.addEventListener('click', onClick);
  app.addEventListener('submit', onSubmit);
  app.addEventListener('change', onChange);
  app.addEventListener('pointerdown', onPointerDown);
  app.addEventListener('focusin', onFocusIn);
  app.addEventListener('focusout', onFocusOut);
  const endDialog = $('#end-dialog');
  endDialog.addEventListener('click', onClick);
  endDialog.addEventListener('close', onEndClose);
  $('#dialog').addEventListener('close', () => placeFeedback());
  document.addEventListener('keydown', onKeyDown);
  setInterval(updateTimer, 500);

  socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect', () => {
    state.connected = true;
    renderBanner();
    if (state.session) resume(state.session.code, state.session.token);
  });
  socket.on('disconnect', () => {
    state.connected = false;
    renderBanner();
  });
  socket.on('state', onState);
  render();
}

boot();
