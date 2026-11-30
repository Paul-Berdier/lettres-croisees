/* global io */
// Lettres croisées : interface du jeu (sans framework).

const SESSION_KEY = 'lc:session';
const PLACES_KEY = 'lc:places';
const NAME_KEY = 'lc:name';

const PREMIUM_LABELS = {
  LD: ['lettre', '×2'],
  LT: ['lettre', '×3'],
  MD: ['mot', '×2'],
  MT: ['mot', '×3'],
};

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

let renderDeferred = false;

function render() {
  if (drag) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  const app = $('#app');
  const snapshot = captureUi(app);
  let html;
  if (!state.config) html = '<p class="loading">Chargement…</p>';
  else if (!state.room && (state.resuming || state.session)) html = '<p class="loading">Connexion au salon…</p>';
  else if (!state.room) html = homeView();
  else if (state.room.status === 'lobby') html = lobbyView(state.room);
  else html = gameView(state.room);
  app.innerHTML = html;
  restoreUi(app, snapshot);
  renderBanner();
  updateTimer();
}

function captureUi(root) {
  const active = document.activeElement;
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
    activeId: active && root.contains(active) ? active.id || null : null,
    activeTile: active?.dataset?.tileId ?? null,
    selection: active?.selectionStart != null ? [active.selectionStart, active.selectionEnd] : null,
    inputs,
    scrolls,
  };
}

function restoreUi(root, snap) {
  for (const [id, value] of Object.entries(snap.inputs)) {
    const el = root.querySelector(`#${CSS.escape(id)}`);
    if (el && el.dataset.keep !== 'false') el.value = value;
  }
  for (const el of root.querySelectorAll('[data-scroll]')) {
    const s = snap.scrolls[el.dataset.scroll];
    if (el.dataset.stick === 'bottom' && (!s || s.atBottom)) el.scrollTop = el.scrollHeight;
    else if (s) el.scrollTop = s.top;
  }
  let target = null;
  if (snap.activeId) target = root.querySelector(`#${CSS.escape(snap.activeId)}`);
  else if (snap.activeTile) target = root.querySelector(`[data-tile-id="${CSS.escape(snap.activeTile)}"]`);
  if (target) {
    target.focus({ preventScroll: true });
    if (snap.selection && typeof target.setSelectionRange === 'function') {
      try {
        target.setSelectionRange(...snap.selection);
      } catch {
        /* champ sans sélection */
      }
    }
  }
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
    <h1>${plaque()}</h1>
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
    return `<li><span class="dot ${p.connected ? 'dot--on' : ''}" title="${p.connected ? 'En ligne' : 'Hors ligne'}"></span>
      <span>${esc(p.name)}</span>
      ${p.id === room.hostId ? '<span class="tag">hôte</span>' : ''}
      ${p.id === room.you ? '<span class="hint">(vous)</span>' : ''}</li>`;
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
        <h1>Salon d’attente</h1>
        <div class="code-tiles" aria-label="Code du salon : ${esc(room.code.split('').join(' '))}">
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
      <div class="tabs__list"><span class="tabs__tab" aria-selected="true">Discussion</span></div>
      <div class="tabs__panel">${chatView(room)}</div>
    </section>
  </main>`;
}

// Partie

function gameView(room) {
  const g = room.game;
  const mine = g.players.find((p) => p.id === room.you);
  const canAct = Boolean(mine && !mine.resigned && g.status === 'playing');
  return `
  <header class="topbar">${plaque(true)}
    <span class="topbar__room">Salon <strong>${esc(room.code)}</strong></span>
    <span class="topbar__spacer"></span>
    <button class="btn btn--quiet" data-action="rules">Règles</button>
    ${
      canAct
        ? '<button class="btn btn--quiet btn--danger" data-action="resign">Abandonner</button>'
        : '<button class="btn btn--quiet" data-action="leave">Quitter le salon</button>'
    }
  </header>
  <main class="game">
    <section class="game__board" aria-label="Plateau">${boardView(g)}</section>
    <section class="game__dock">${dockView(room, g, mine, canAct)}</section>
    <section class="game__scores card scores">${scoresView(room, g)}</section>
    <section class="game__tabs card tabs">${tabsView(room, g)}</section>
  </main>
  ${g.status === 'ended' && !state.endDismissed ? endView(room, g) : ''}`;
}

function boardView(g) {
  const size = state.config.boardSize;
  const center = state.config.center;
  const pending = new Map(state.pending.map((p) => [`${p.row},${p.col}`, p]));
  const last = new Set(g.lastMove.map(({ row, col }) => `${row},${col}`));
  const rack = new Map(g.rack.map((t) => [t.id, t]));
  let cells = '';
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
        label += `, ${placed.letter}${placed.blank ? ' (joker)' : ''}`;
      } else if (pend) {
        const blank = rack.get(pend.tileId)?.letter === '?';
        inner = tileHtml(pend.letter, {
          blank,
          classes: 'tile--pending',
          attrs: `data-tile-id="${esc(pend.tileId)}" data-drag="board"`,
        });
        label += `, ${pend.letter} posé ce tour`;
      } else if (isCenter) {
        inner = '<span class="cell__star" aria-hidden="true">★</span>';
        label += ', case départ, mot compte double';
      } else if (premium) {
        const [kind, factor] = PREMIUM_LABELS[premium];
        inner = `<span class="cell__label" aria-hidden="true"><small>${kind}</small>${factor}</span>`;
        label += `, ${kind} ${factor.replace('×', 'fois ')}`;
      }
      cells += `<div class="${classes.join(' ')}" data-row="${r}" data-col="${c}" role="gridcell" aria-label="${esc(label)}">${inner}</div>`;
    }
  }
  return `<div class="board-frame"><div class="board" id="board" role="grid" tabindex="0" aria-label="Plateau de jeu. Flèches pour se déplacer, lettres pour écrire.">${cells}</div></div>`;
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
        ? 'Glissez vos lettres sur le plateau, ou touchez une lettre puis une case.<span class="kbd-hint"> Au clavier : cliquez une case et tapez.</span>'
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

  let turn = '';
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

  return `<div class="dock">
    ${turn}
    <div class="rack" id="rack" aria-label="Votre chevalet">${rack}</div>
    <div aria-live="polite">${previewView(g, canAct)}</div>
    <div class="actions">${actions}</div>
  </div>`;
}

function scoresView(room, g) {
  const current = g.currentPlayerId;
  const rows = g.players
    .map((p) => {
      const online = room.players.find((rp) => rp.id === p.id)?.connected;
      const classes = [p.id === current ? 'is-current' : '', p.resigned ? 'is-out' : ''].join(' ');
      return `<li class="${classes}">
        <span class="dot ${online ? 'dot--on' : ''}" title="${online ? 'En ligne' : 'Hors ligne'}"></span>
        <span class="carnet__name">${esc(p.name)}${p.id === room.you ? ' <small>(vous)</small>' : ''}</span>
        <span class="carnet__rack" title="Lettres sur le chevalet">${p.resigned ? 'abandon' : `${p.rackCount} l.`}</span>
        <span class="carnet__pts">${p.score}</span>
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
  const tabs = [
    ['history', 'Coups'],
    ['chat', 'Discussion'],
    ['unseen', 'Lettres'],
  ];
  const list = tabs
    .map(
      ([id, label]) =>
        `<button class="tabs__tab" role="tab" data-action="tab" data-tab="${id}" aria-selected="${state.tab === id}">${label}${
          id === 'chat' && state.unread ? `<span class="badge">${state.unread}</span>` : ''
        }</button>`,
    )
    .join('');
  let panel = '';
  if (state.tab === 'history') panel = historyView(g);
  else if (state.tab === 'chat') panel = chatView(room);
  else panel = unseenView(g);
  return `<div class="tabs__list" role="tablist">${list}</div><div class="tabs__panel" role="tabpanel" data-scroll="tab-${state.tab}">${panel}</div>`;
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

function endView(room, g) {
  const ranking = [...g.players].sort((a, b) => b.score - a.score);
  const winners = g.end?.winnerIds ?? [];
  const iWon = winners.includes(room.you);
  let title;
  if (winners.length > 1) title = `Égalité entre ${winners.map(playerName).join(' et ')}`;
  else if (iWon) title = 'Vous avez gagné !';
  else title = `Victoire ${ofName(playerName(winners[0]))}`;
  const reasons = {
    out: `${playerName(g.end?.finisherId)} a posé toutes ses lettres.`,
    blocked: 'Plus personne ne pouvait jouer : chaque joueur a passé ou échangé deux fois de suite.',
    resign: 'Il ne reste qu’un seul joueur en lice.',
  };
  let position = 0;
  let previousScore = null;
  const rows = ranking
    .map((p, i) => {
      if (p.score !== previousScore) position = i + 1;
      previousScore = p.score;
      let detail = '';
      if (p.resigned) detail = 'a abandonné';
      else if (p.endAdjustment > 0) detail = `+${p.endAdjustment} : lettres restantes des adversaires`;
      else if (p.endAdjustment < 0) detail = `${p.endAdjustment} : lettres restantes (${(p.rack ?? []).map((l) => (l === '?' ? 'joker' : l)).join(' ')})`;
      return `<li class="${winners.includes(p.id) ? 'is-winner' : ''}">
        <span class="ranking__pos">${position}</span>
        <span class="ranking__name">${esc(p.name)}${p.id === room.you ? ' (vous)' : ''}</span>
        <span class="ranking__pts">${p.score}</span>
        ${detail ? `<span class="ranking__detail">${esc(detail)}</span>` : ''}
      </li>`;
    })
    .join('');
  const isHost = room.hostId === room.you;
  return `<div class="overlay" role="dialog" aria-modal="true" aria-labelledby="end-title">
    <div class="end card">
      <h2 id="end-title">${esc(title)}</h2>
      <p class="end__reason">${esc(reasons[g.end?.reason] ?? 'Partie terminée.')}</p>
      <ol class="ranking">${rows}</ol>
      <div class="end__actions">
        ${
          isHost
            ? '<button class="btn btn--primary" data-action="back-to-lobby">Rejouer avec ce salon</button>'
            : `<p class="hint">${esc(playerName(room.hostId))} peut relancer une partie dans ce salon.</p>`
        }
        <button class="btn" data-action="hide-end">Voir le plateau</button>
        <button class="btn btn--quiet" data-action="leave">Quitter le salon</button>
      </div>
    </div>
  </div>`;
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
  render();
}

function schedulePreview() {
  clearTimeout(previewTimer);
  if (state.pending.length === 0) {
    state.preview = null;
    return;
  }
  state.preview = null;
  const seq = ++state.previewSeq;
  previewTimer = setTimeout(async () => {
    const res = await send('game:preview', { placements: placementsPayload() });
    if (seq !== state.previewSeq) return;
    state.preview = res.ok ? res.preview : { valid: false, kind: 'error', error: res.error };
    render();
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
    render();
  } else {
    toast(res.error, 'error', 5000);
  }
}

// ---------- Boîtes de dialogue ----------

function openDialog(html, { onClose } = {}) {
  const dialog = $('#dialog');
  dialog.innerHTML = html;
  dialog.returnValue = '';
  dialog.onclose = () => onClose?.(dialog.returnValue);
  dialog.showModal();
  return dialog;
}

function confirmDialog(title, text, confirmLabel, { danger = false } = {}) {
  return new Promise((resolve) => {
    openDialog(
      `<form method="dialog" class="dialog__body">
        <h2>${esc(title)}</h2><p>${esc(text)}</p>
        <div class="dialog__actions">
          <button class="btn" value="cancel">Annuler</button>
          <button class="btn ${danger ? 'btn--danger' : 'btn--primary'}" value="ok" autofocus>${esc(confirmLabel)}</button>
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
        <h2>Lettre du joker</h2>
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
    <h2>Règles du jeu</h2>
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
        <span><i class="sw sw--LD"></i>Lettre compte double</span>
        <span><i class="sw sw--LT"></i>Lettre compte triple</span>
        <span><i class="sw sw--MD"></i>Mot compte double (et ★)</span>
        <span><i class="sw sw--MT"></i>Mot compte triple</span>
      </div>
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
        <li>Au clavier : cliquez une case, tapez votre mot. <kbd>Espace</kbd> change de sens, <kbd>Retour arrière</kbd> efface, <kbd>Entrée</kbd> joue, <kbd>Échap</kbd> reprend tout.</li>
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
    state.tab = el.dataset.tab;
    if (state.tab === 'chat') state.unread = 0;
    render();
    if (state.tab === 'chat') $('#chat-input')?.focus();
  },
};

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
  const c = state.cursor ?? { row: state.config.center, col: state.config.center, horizontal: true };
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
  const g = game();
  if (!g || g.status !== 'playing' || $('#dialog').open) return;
  if (event.target.closest('input, textarea, select')) return;
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  const mine = g.players.find((p) => p.id === me());
  if (!mine || mine.resigned || state.exchange) return;

  const onBoard = event.target.closest('#board') || state.cursor;
  const arrows = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] };
  if (event.key === 'Enter' && state.pending.length && !event.target.closest('button')) {
    event.preventDefault();
    playMove();
  } else if (event.key === 'Escape') {
    state.cursor = null;
    recallAll();
  } else if (arrows[event.key] && onBoard) {
    event.preventDefault();
    moveCursor(...arrows[event.key]);
    render();
  } else if (event.key === ' ' && state.cursor && !event.target.closest('button, [role="tab"]')) {
    event.preventDefault();
    state.cursor = { ...state.cursor, horizontal: !state.cursor.horizontal };
    render();
  } else if (event.key === 'Backspace' && state.cursor) {
    event.preventDefault();
    backspace();
  } else if (event.key.length === 1 && state.cursor) {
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
