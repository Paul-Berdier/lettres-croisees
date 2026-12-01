/* global io */
// Lettres croisées : interface du jeu (sans framework).

import { rankPlayers, gameHighlights } from './ranking.js';
import * as motion from './motion.js';

const SESSION_KEY = 'lc:session';
const PLACES_KEY = 'lc:places';
const NAME_KEY = 'lc:name';
const SOUND_KEY = 'lc:sound';
const LEVEL_KEY = 'lc:niveau';

/** Niveaux de l'ordinateur, tels que les envoie le serveur (/api/config). */
const LEVEL_LABELS = { facile: 'Facile', moyen: 'Moyen', fort: 'Fort' };
/** Définitions : un simple lien vers le Wiktionnaire, rien n'en est chargé ni copié. */
const WIKTIONARY = 'https://fr.wiktionary.org/wiki/';
/** Sources et licences des listes de mots (attribution demandée par CC BY-SA 4.0). */
const SOURCES_URL = 'https://github.com/Paul-Berdier/lettres-croisees/blob/main/data/SOURCES.md';
const WORD_CHECK_OFF = 'La vérification des mots est désactivée pour cette partie.';

const TITLE = 'Lettres croisées';
const TITLE_TURN = '(À vous) Lettres croisées';
const TITLE_BLINK = '• À vous de jouer';
const FAVICON = '/favicon.svg';
const FAVICON_TURN = '/favicon-turn.svg';

/** Erreurs de reprise définitives : la place n'existe plus, inutile de réessayer. */
const LOST_REASONS = new Set(['place-perdue', 'salon-introuvable']);
const RESUME_RETRY_MS = 3000;
const RESUME_MAX_ATTEMPTS = 5;

/** Glisser au doigt : la case visée est à cette distance au-dessus du doigt. */
const TOUCH_LIFT = 56;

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
/** La même aide, en court sous le chevalet (trois lignes au plus dans la colonne de droite). */
const KEYBOARD_HINT_SHORT = 'Au clavier : Tab, les flèches, puis tapez votre mot.';

const TABS = [
  ['history', 'Coups'],
  ['chat', 'Discussion'],
  ['unseen', 'Lettres'],
  ['dico', 'Dico'],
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
  /** Le serveur a annoncé un redémarrage (« serveur:arret ») : la reprise suivra. */
  restarting: false,
  /** Reprise automatique refusée pour de bon : { code } du salon perdu, affiché à l'accueil. */
  lostRoom: null,
  /** Lien d'invitation ouvert : { code, loading } puis { code, status, players } ou { code, missing }. */
  invite: null,
  /** Reprise automatique toujours en échec après plusieurs essais. */
  resumeFailed: false,
  /** Onglet « Dico » : mot vérifié, réponse du serveur ({word, valid, forms}) ou erreur. */
  dico: { query: '', result: null, error: null, busy: false },
  /** Cette place a été reprise dans un autre onglet : celui-ci est déconnecté pour de bon. */
  kicked: false,
  /** Connexion refusée par le serveur (trop de connexions) : son message. */
  connectError: null,
};

let socket;
let drag = null;
let suppressClickUntil = 0;
let previewTimer = null;
let resumeAttempts = 0;
let resumeRetryTimer = null;
let connectRetryTimer = null;
const CONNECT_RETRY_MS = 15_000;

/** Écran tactile (doigt) plutôt que souris : les consignes parlent de « toucher ». */
const coarsePointer = () => matchMedia('(pointer: coarse)').matches;

/**
 * Mise en page téléphone (même seuil que style.css) : « Abandonner » quitte la barre du haut,
 * trop étroite, pour le bas de la page (et le menu « ⋯ »). Un seul bouton existe à la fois.
 */
const phoneLayout = matchMedia('(max-width: 640px)');

/** Grand écran (même seuil que style.css) : le bandeau du joueur est dans la colonne de droite. */
const wideLayout = matchMedia('(min-width: 901px)');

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

/**
 * Notification passagère. Avec `onClick`, c'est un bouton (seul cas cliquable : un message de
 * la discussion, qui ouvre l'onglet) ; `action` dit en petit ce que fait le toucher. `suffix`
 * (« À vous de jouer. ») suit le texte dans son propre élément : il est toujours lu, mais le
 * téléphone ne l'affiche pas, la ligne du tour le dit déjà. `more` : une dernière phrase,
 * affichée partout (une lettre préparée revenue au chevalet). `text` est une chaîne, ou une
 * liste de morceaux : une chaîne, ou { shown, spoken } (affiché d'une façon, lu d'une autre).
 */
function toast(text, kind = 'info', ms = 3600, { onClick, action, suffix, more } = {}) {
  const box = $('#toasts');
  const el = document.createElement(onClick ? 'button' : 'div');
  el.className = `toast toast--${kind}`;
  const parts = [text].flat().filter(Boolean);
  if (parts.length) appendParts(el, parts);
  else el.textContent = suffix?.trim() || '';
  if (suffix && parts.length) {
    const turn = document.createElement('span');
    turn.className = 'toast__turn';
    turn.textContent = suffix;
    el.append(turn);
  }
  if (more) el.append(el.textContent ? ` ${more}` : more);
  if (onClick) {
    el.type = 'button';
    if (action) {
      const hint = document.createElement('span');
      hint.className = 'toast__action';
      hint.textContent = action;
      el.append(hint);
    }
    el.addEventListener('click', () => {
      el.remove();
      onClick();
    });
  }
  box.append(el);
  // Trois au plus : les plus anciennes s'en vont (celles qui partent déjà ne comptent plus).
  const shown = [...box.querySelectorAll(':scope > .toast:not(.toast--leaving)')];
  for (const old of shown.slice(0, -3)) motion.leaveToast(old);
  placeToasts(box, el);
  // Animée par le script, pas par CSS : déplacée dans une boîte de dialogue et revenue (voir
  // placeFeedback), elle ne rejoue pas son arrivée.
  motion.enterToast(el);
  setTimeout(() => motion.leaveToast(el), ms);
  return el;
}

/** Morceaux de texte d'une notification ; { shown, spoken } : l'un à l'écran, l'autre lu. */
function appendParts(el, parts) {
  for (const part of parts) {
    if (typeof part === 'string') {
      el.append(part);
      continue;
    }
    const shown = document.createElement('span');
    shown.setAttribute('aria-hidden', 'true');
    shown.textContent = part.shown;
    const spoken = document.createElement('span');
    spoken.className = 'sr-only';
    spoken.textContent = part.spoken;
    el.append(shown, spoken);
  }
}

/**
 * Le texte d'une notification avec le nom de l'ordinateur en court à l'écran (« Ordi ·
 * facile », comme sur les pastilles et la carte des scores) et en entier pour les lecteurs
 * d'écran : le message tient sur une ligne de plus petit téléphone.
 */
function withShortBots(text) {
  const names = (state.room?.players ?? []).filter((p) => p.bot && botShort(p.name) !== p.name).map((p) => p.name);
  if (!text || !names.length) return text;
  const pattern = new RegExp(`(${names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`);
  return text
    .split(pattern)
    .filter(Boolean)
    .map((piece) => (names.includes(piece) ? { shown: botShort(piece), spoken: piece } : piece));
}

/**
 * Partie : la notification ne cache ni le plateau, ni le bandeau du joueur, ni le champ de la
 * discussion (--toast-bottom, lu par style.css). Mesuré à chaque notification, et à chaque
 * rendu tant qu'il y en a une (un onglet ouvert, un bandeau qui change de hauteur).
 * - Grand écran : au bas de la colonne de droite, au-dessus du champ de la discussion s'il est
 *   à l'écran.
 * - Téléphone et tablette : sous le bandeau s'il reste la place en bas de l'écran (le bandeau
 *   n'y est collé que si la page dépasse), sinon entre le plateau et le bandeau s'il y a la
 *   place, sinon sur la ligne de l'aperçu, entre le chevalet et les actions, si elle y tient.
 *   Un message qui ne tient nulle part (trois lignes : un long coup et une case prise, en
 *   375 px) essaie encore en lettres plus petites (data-tight sur elle, voir style.css) : deux
 *   lignes, sous le bandeau ou sur l'aperçu. En dernier recours (le même message en 320 px, ou
 *   un nom et un mot très longs), juste au-dessus du bandeau, sur le bas du plateau.
 */
function placeToasts(box = $('#toasts'), el = box?.querySelector(':scope > .toast:last-child')) {
  if (!box) return;
  delete box.dataset.over;
  delete box.dataset.single;
  if (el) delete el.dataset.tight;
  const inGame = box.parentElement === document.body && el && $('#app .game');
  if (!inGame) {
    box.style.removeProperty('--toast-bottom');
    return;
  }
  const set = (offset) => box.style.setProperty('--toast-bottom', `${Math.round(offset)}px`);
  if (wideLayout.matches) {
    const form = $('#app .game__tabs .chat__form');
    const formTop = form?.getClientRects().length ? form.getBoundingClientRect().top : Infinity;
    const offset = formTop < innerHeight ? innerHeight - formTop + 8 : 16;
    set(offset);
    // Plusieurs notifications qui monteraient jusqu'au bandeau, ou au-dessus des messages de la
    // discussion ouverte : seule la plus récente reste à l'écran (les autres restent lues, voir
    // style.css).
    const dock = $('#app .game__dock')?.getBoundingClientRect();
    const list = formTop < innerHeight ? $('#app .game__tabs .chat__list') : null;
    const limit = Math.max(dock ? dock.bottom + 8 : -Infinity, list?.getClientRects().length ? list.getBoundingClientRect().top : -Infinity);
    const shown = [...box.querySelectorAll(':scope > .toast:not(.toast--leaving)')];
    const stack = shown.reduce((sum, toastEl) => sum + toastEl.getBoundingClientRect().height, 0) + 8 * (shown.length - 1);
    if (shown.length > 1 && innerHeight - offset - stack < limit) box.dataset.single = '';
    return;
  }
  const dock = $('#app .game__dock');
  if (!dock) return;
  const { top, bottom } = dock.getBoundingClientRect();
  const above = () => set(innerHeight - top + 6);
  const board = $('#board')?.getBoundingClientRect();
  const preview = $('#app .dock__preview')?.getBoundingClientRect();
  const rack = $('#rack')?.getBoundingClientRect();
  const actions = $('#app .actions')?.getBoundingClientRect();
  // La place d'une notification de cette hauteur, ou null si elle n'en a aucune hors du plateau.
  const spot = (height) => {
    if (innerHeight - bottom >= height + 12 || top <= 0) return () => set(6);
    if (!board || top - board.bottom >= height + 6) return above;
    // Sur l'aperçu, centrée sur sa ligne, sans toucher le chevalet ni les actions.
    if (!preview?.height || !rack || !actions || actions.top - rack.bottom < height + 2) return null;
    return () => {
      const middle = (Math.max(rack.bottom, preview.top) + Math.min(actions.top, preview.bottom)) / 2;
      const center = Math.min(actions.top - 1 - height / 2, Math.max(rack.bottom + 1 + height / 2, middle));
      set(innerHeight - center - height / 2);
      // L'aperçu s'efface le temps de la notification (style.css) : pas de texte qui dépasse.
      box.dataset.over = 'preview';
    };
  };
  let place = spot(el.getBoundingClientRect().height);
  if (!place) {
    el.dataset.tight = '';
    place = spot(el.getBoundingClientRect().height);
    if (!place) delete el.dataset.tight;
  }
  (place ?? above)();
}

/**
 * Demande au serveur. Les échecs propres au client (onglet remplacé, connexion perdue, délai
 * dépassé) portent `local: true` : seul un refus du serveur dit quelque chose du coup lui-même.
 */
function send(event, payload = {}) {
  return new Promise((resolve) => {
    if (state.kicked) {
      resolve({ ok: false, local: true, error: 'Cette partie est ouverte dans un autre onglet. Rechargez la page pour la reprendre ici.' });
      return;
    }
    if (!socket?.connected) {
      resolve({ ok: false, local: true, error: 'Connexion au serveur perdue, nouvelle tentative en cours.' });
      return;
    }
    socket.timeout(10000).emit(event, payload, (err, res) => {
      resolve(err ? { ok: false, local: true, error: 'Le serveur ne répond pas. Réessayez.' } : res);
    });
  });
}

// ---------- Session ----------

function setUrl(code) {
  history.replaceState(null, '', code ? `/?salon=${encodeURIComponent(code)}` : '/');
}

function rememberSession({ code, token, playerId, name }) {
  state.session = { code, token, playerId, name };
  state.invite = null;
  state.lostRoom = null;
  state.resumeFailed = false;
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
  state.dico = { query: '', result: null, error: null, busy: false };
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

/** Retire une place mémorisée sur l'appareil. */
function forgetPlace(code) {
  const places = load(PLACES_KEY, localStorage) ?? {};
  if (!(code in places)) return;
  delete places[code];
  save(PLACES_KEY, places, localStorage);
}

/**
 * Reprend une place avec son jeton. `auto` : reprise lancée par la connexion (rechargement,
 * redémarrage du serveur), et non par un bouton.
 *
 * La place n'est oubliée que sur une erreur définitive (raison renvoyée par le serveur). Un
 * délai dépassé, une connexion coupée ou une limite anti-abus gardent la session et la place :
 * on réessaie quelques fois, puis à chaque reconnexion.
 */
async function resume(code, token, { auto = false } = {}) {
  // La place reprise s'affiche telle quelle : aucun mouvement avant la fin du premier rendu.
  motion.hold();
  clearTimeout(resumeRetryTimer);
  resumeRetryTimer = null;
  state.resuming = true;
  state.resumeFailed = false;
  render();
  const res = await send('room:resume', { code, token });
  state.resuming = false;
  if (res.ok) {
    resumeAttempts = 0;
    rememberSession(res);
    if (state.restarting) toast(state.room?.status === 'lobby' ? 'Vous êtes de retour dans le salon.' : 'Partie reprise.', 'success');
    state.restarting = false;
  } else if (LOST_REASONS.has(res.reason)) {
    resumeAttempts = 0;
    state.restarting = false;
    forgetPlace(code);
    forgetSession();
    if (auto) {
      state.lostRoom = { code };
      announce(lostRoomText(code));
    } else {
      toast(res.error, 'error');
    }
  } else if (!auto) {
    toast(res.error, 'error');
  } else if (socket?.connected) {
    if (resumeAttempts < RESUME_MAX_ATTEMPTS) {
      resumeAttempts += 1;
      toast('Reprise impossible pour l’instant, nouvelle tentative…', 'info', RESUME_RETRY_MS);
      resumeRetryTimer = setTimeout(() => {
        resumeRetryTimer = null;
        if (state.session?.code === code && socket.connected) resume(code, token, { auto: true });
      }, RESUME_RETRY_MS);
    } else {
      state.restarting = false;
      state.resumeFailed = true;
      if (state.room) toast('La partie n’a pas pu être reprise. Rechargez la page pour réessayer.', 'error', 8000);
    }
  }
  // Sinon la connexion est tombée : l'événement « connect » relancera la reprise.
  render();
  // Connexion retombée pendant la reprise : les mouvements attendent la prochaine.
  if (socket?.connected) motion.release();
}

const lostRoomText = (code) =>
  `La partie du salon ${code} n’est plus disponible : le salon a été fermé, ou votre place a été libérée après une longue absence. Créez un nouveau salon et renvoyez le lien à vos amis.`;

/** Code du lien d'invitation (?salon=CODE), s'il est complet. */
function urlRoomCode() {
  const code = cleanCode(new URLSearchParams(location.search).get('salon'));
  return code.length === 5 ? code : null;
}

/** Lien d'invitation : qui est dans le salon, et peut-on encore y entrer ? */
async function peekInvite() {
  const invite = state.invite;
  if (!invite?.loading) return;
  const res = await send('room:peek', { code: invite.code });
  if (state.invite !== invite) return;
  if (res.ok) {
    state.invite = { code: res.code, status: res.status, players: res.players ?? [] };
  } else if (res.reason === 'salon-introuvable') {
    state.invite = { code: invite.code, missing: true };
  } else if (!socket?.connected) {
    return; // « connect » relancera la demande
  } else {
    // Réponse inattendue : l'accueil habituel, avec le code déjà saisi.
    state.invite = null;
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
  // Pour les alertes, un vrai passage du salon à la partie (pas une page rechargée en cours de jeu).
  const launchedNow = startedNow && Boolean(previous);
  const endedNow = view.game?.status === 'ended' && previous?.game?.status === 'playing';
  state.room = view;

  const lastChat = view.chat.at(-1);
  let incoming = null;
  if (state.lastChatId !== undefined && lastChat && lastChat.id !== state.lastChatId && lastChat.playerId !== view.you) {
    // Le salon d'attente affiche toujours la discussion : rien n'y reste « non lu ».
    if (view.status !== 'lobby' && state.tab !== 'chat') state.unread += 1;
    incoming = lastChat;
  }
  state.lastChatId = lastChat?.id ?? null;

  const feedback = view.game ? syncGame(view.game, previous?.game) : { entries: [], taken: 0, takenIds: [], move: null };
  const turnBack = !wasMyTurn && isMyTurn() && Boolean(previous?.game) && !startedNow;

  // Mouvements : seulement pour un changement vu en direct. Pas au premier état, ni à la
  // reprise d'une place (le serveur envoie l'état avant de répondre : state.resuming est encore
  // vrai), ni tant que les mouvements sont suspendus (chargement, coupure).
  const live = Boolean(previous) && !state.resuming && motion.isOn();
  if (live) planMotion(view, previous, feedback, { startedNow, endedNow });

  // Tout ce qu'apporte un état tient dans une seule notification : les coups joués, « À vous
  // de jouer » et les lettres préparées revenues au chevalet. Le texte lu reste « Bob joue
  // MOT : 12 points. À vous de jouer. » ; sur téléphone, où une seule notification est à
  // l'écran, rien n'est caché par la suivante.
  const lines = feedback.entries.map(describeEntry).filter(Boolean);
  // Court : après le coup, le message tient en deux lignes sur un téléphone de 375 px avec un nom
  // et un mot de longueur courante (la phrase d'avant en prenait trois et recouvrait le bas du
  // plateau). Seules les lettres des cases prises reviennent : le pluriel dit combien.
  const takenCount = feedback.takenIds.length;
  const taken = takenCount
    ? takenCount > 1
      ? `Cases prises : ${takenCount} lettres sont revenues sur votre chevalet.`
      : 'Case prise : la lettre est revenue sur votre chevalet.'
    : '';
  if (lines.length || turnBack || taken) {
    toast(withShortBots(lines.join(' ')), 'info', taken || lines.length > 1 ? 5000 : 3600, {
      suffix: turnBack ? ' À vous de jouer.' : '',
      more: taken,
    });
  }

  if (launchedNow) notifyTurn('start');
  else if (turnBack) notifyTurn('turn');
  else if (endedNow) notifyTurn('end');
  if (!isMyTurn()) stopBlink();
  else if (!blinkTimer) document.title = TITLE_TURN;

  render();
  // Après le rendu : on sait alors si la discussion est à l'écran.
  if (incoming && !chatOnScreen()) {
    toast(`${incoming.name} : ${clip(incoming.text, 140)}`, 'chat', 5000, { onClick: openChat, action: 'Ouvrir la discussion' });
  }
  // La fin de partie n'est pas annoncée à part : la boîte de résultats s'ouvre et prend le
  // focus, et les lecteurs d'écran lisent son titre et sa raison (aria-describedby).
}

/**
 * Les mouvements d'un état reçu en direct, joués après le rendu (motion.afterRender) sur les
 * nœuds à jour. Ils dépendent de ce qui vient de se passer (un coup, un score, la main qui
 * passe, une arrivée), jamais du HTML : une discussion, un point de connexion, un onglet ou un
 * changement de mise en page ne rejouent rien.
 */
function planMotion(view, previous, feedback, { startedNow, endedNow }) {
  const g = view.game;
  const before = previous.game;
  const playing = g?.status === 'playing';
  const { move } = feedback;
  const own = Boolean(move) && move.playerId === view.you;

  // Un coup posé (pas le dernier : la boîte de fin couvre le plateau).
  if (playing && move?.type === 'play' && before?.status === 'playing') {
    const cells = motion.readingOrder(g.lastMove);
    // Le sien se pose (sans la cascade de l'adversaire), celui d'un autre arrive lettre à lettre.
    motion.afterRender(() => (own ? motion.settleMove(cells) : motion.pose(cells)));
    motion.afterRender(() => motion.flashWords(cells, state.config.premiums, { own }));
    if (move.bingo) motion.afterRender(() => motion.burst(cells, { delay: own ? 0 : 160 }));
  }

  // Scores qui montent : le nombre compte jusqu'au nouveau total (le texte lu l'a déjà).
  if (playing && before) {
    const scores = new Map(before.players.map((p) => [p.id, p.score]));
    const changes = g.players
      .filter((p) => scores.has(p.id) && p.score > scores.get(p.id))
      .map((p) => ({ id: p.id, from: scores.get(p.id), to: p.score }));
    if (changes.length) motion.afterRender(() => motion.countScores(changes, { delay: own ? 0 : 80 }));
  }

  // La main passe (ou la partie commence) : le joueur qui doit jouer s'éclaire.
  const turnChanged = playing && ((before?.status === 'playing' && before.currentPlayerId !== g.currentPlayerId) || startedNow);
  if (turnChanged) {
    const current = g.currentPlayerId;
    const delay = move?.type === 'play' ? 120 : 0;
    motion.afterRender(() => motion.glowTurn(current, { mine: current === view.you, delay }));
  }

  if (endedNow) motion.setEndReveal();

  // Salon d'attente : chaque nouvel arrivant entre dans la liste (pas les départs).
  if (previous.status === 'lobby' && view.status === 'lobby') {
    const known = new Set(previous.players.map((p) => p.id));
    const arrivals = view.players.filter((p) => !known.has(p.id)).map((p) => p.id);
    if (arrivals.length) motion.afterRender(() => motion.arrive(arrivals));
  }

  // Lettres préparées dont la case vient d'être prise : elles rentrent au chevalet.
  if (feedback.takenIds.length) motion.arm({ ids: feedback.takenIds });
}

const clip = (text, max) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** La discussion est-elle visible : onglet choisi (en partie) et panneau dans la fenêtre ? */
function chatOnScreen() {
  const kind = viewKind();
  if (kind === 'game' && state.tab !== 'chat') return false;
  if (kind !== 'game' && kind !== 'lobby') return true;
  if ($('#dialog')?.open || $('#end-dialog')?.open) return false;
  const panel = $(kind === 'game' ? '.game__tabs' : '.lobby .tabs');
  if (!panel) return false;
  const box = panel.getBoundingClientRect();
  return box.height > 0 && box.bottom > 40 && box.top < innerHeight - 40;
}

/** Notification de discussion touchée : l'onglet Discussion s'ouvre et vient à l'écran. */
function openChat() {
  if ($('#dialog').open) $('#dialog').close();
  if ($('#end-dialog')?.open) $('#end-dialog').close();
  if (viewKind() === 'game') selectTab('chat');
  const panel = $('.game__tabs, .lobby .tabs');
  panel?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  // Au clavier ou à la souris, on peut répondre tout de suite ; au doigt, le clavier de
  // l'écran couvrirait la discussion qu'on veut lire.
  if (!coarsePointer()) focusQuietly($('#chat-input'));
}

/**
 * Met le coup en préparation d'accord avec l'état reçu. Renvoie les coups à annoncer
 * (`entries`), les lettres préparées dont la case vient d'être prise par un adversaire
 * (`takenIds`, et leur nombre `taken`), et le coup qui vient d'être joué (`move`) s'il est seul
 * nouveau dans l'historique (sinon null : premier état, plusieurs coups d'un coup).
 */
function syncGame(g, previousGame) {
  const rackIds = g.rack.map((t) => t.id);
  state.rackOrder = [
    ...state.rackOrder.filter((id) => rackIds.includes(id)),
    ...rackIds.filter((id) => !state.rackOrder.includes(id)),
  ];
  const before = state.pending.length;
  const takenIds = previousGame
    ? state.pending.filter((p) => rackIds.includes(p.tileId) && g.board[p.row][p.col]).map((p) => p.tileId)
    : [];
  state.pending = state.pending.filter((p) => rackIds.includes(p.tileId) && !g.board[p.row][p.col]);
  state.typed = state.typed.filter((id) => state.pending.some((p) => p.tileId === id));
  if (!rackIds.includes(state.selectedTileId)) state.selectedTileId = null;
  if (state.exchange) {
    state.exchange = new Set([...state.exchange].filter((id) => rackIds.includes(id)));
    if (!isMyTurnFor(g)) state.exchange = null;
  }
  if (state.cursor && g.board[state.cursor.row][state.cursor.col] && !previousGame) state.cursor = null;

  const entries = [];
  const last = g.history.at(-1);
  const move = previousGame && motion.isSingleNewMove(state.lastHistoryN, g.history) ? last : null;
  if (state.lastHistoryN === null) {
    state.lastHistoryN = last?.n ?? 0;
  } else if (last && last.n > state.lastHistoryN) {
    for (const entry of g.history.filter((e) => e.n > state.lastHistoryN)) {
      if (entry.playerId !== me() || entry.type === 'timeout' || entry.type === 'skip') entries.push(entry);
    }
    state.lastHistoryN = last.n;
  }

  if (state.pending.length !== before || (state.pending.length && previousGame?.turn !== g.turn)) {
    schedulePreview();
  }
  return { entries, taken: takenIds.length, takenIds, move };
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
/**
 * Vue affichée dans #app : 'loading', 'connecting', 'resume-failed', 'invite', 'home', 'lobby'
 * ou 'game'.
 */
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
  if (!state.room && (state.resuming || state.session)) return state.resumeFailed && !state.resuming ? 'resume-failed' : 'connecting';
  if (!state.room && state.invite) return 'invite';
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
  // Lettres déplacées par un geste : leur place avant le rendu, pour les y faire partir.
  const before = motion.captureArmed();
  try {
    do {
      renderAgain = false;
      renderView();
    } while (renderAgain);
  } finally {
    rendering = false;
    focusOverride = null;
  }
  // Le DOM est à jour : les lettres vont à leur nouvelle place, puis les effets de l'état reçu.
  motion.moveTiles(before);
  motion.flush();
  renderBanner();
  updateTimer();
  // Un onglet ouvert ou un bandeau qui change de hauteur : la notification reste à l'écart.
  if ($('#toasts')?.childElementCount) placeToasts();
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
    else if (kind === 'resume-failed') html = resumeFailedView();
    else if (kind === 'invite') html = inviteView(state.invite);
    else if (kind === 'home') html = homeView();
    else if (kind === 'lobby') html = lobbyView(state.room);
    else {
      const regions = gameRegions(state.room);
      html = gameSkeleton(regions);
      for (const name of ['heading', 'topbar', 'dock', 'scores', 'tabs', 'footer']) regionCache.set(name, regions[name]);
      boardCache = regions.board;
    }
    const changed = kind !== lastKind;
    app.innerHTML = html;
    lastKind = kind;
    if (kind === 'game') observeDock(app.querySelector('.game__dock'));
    else forgetDock();
    // Nouvelle vue (salon puis partie, par exemple) : elle s'affiche depuis le haut. Sinon, sur
    // téléphone, la partie s'ouvrirait au défilement du salon, le haut du plateau caché.
    if (changed) window.scrollTo(0, 0);
    restoreUi(app, snapshot);
    if (kind === 'invite') focusInvite();
  }
  syncBoardCursor();
  renderEnd(kind);
}

// Hauteur du bandeau du joueur (--dock-h, sur <html>) : la tablette en hauteur règle la taille
// du plateau sur la place qui reste, et les notifications du téléphone se posent juste
// au-dessus du bandeau. Réglée par CSSOM (les attributs style sont bloqués par la politique de
// sécurité), et hors de #app : le rendu par régions n'en voit rien.

let dockObserver = null;
let dockHeight = null;

function observeDock(el) {
  if (!el || typeof ResizeObserver !== 'function') return;
  dockObserver ??= new ResizeObserver((entries) => {
    const entry = entries.at(-1);
    const size = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
    const value = `${Math.ceil(size)}px`;
    if (value === dockHeight) return;
    dockHeight = value;
    document.documentElement.style.setProperty('--dock-h', value);
  });
  dockObserver.disconnect();
  dockObserver.observe(el);
}

function forgetDock() {
  dockObserver?.disconnect();
  if (dockHeight === null) return;
  dockHeight = null;
  document.documentElement.style.removeProperty('--dock-h');
}

function patchGame(app, regions) {
  for (const name of ['heading', 'scores', 'tabs', 'footer']) {
    const html = regions[name];
    if (regionCache.get(name) === html) continue;
    replaceContent(app.querySelector(`[data-region="${name}"]`), html);
    regionCache.set(name, html);
  }
  const topbar = app.querySelector('[data-region="topbar"]');
  const cachedTopbar = regionCache.get('topbar');
  regionCache.set('topbar', regions.topbar);
  if (!patchParts(topbar, regions.topbar, cachedTopbar)) replaceContent(topbar, regions.topbar.join(''));
  patchDock(app.querySelector('[data-region="dock"]'), regions.dock);
  patchBoard(regions.board);
}

/**
 * Une région faite de parties (un élément chacune, enfants directs de `container`) : seules
 * les parties dont le HTML a changé sont remplacées. Un message reçu ne recrée donc pas le
 * bouton « Règles » de la barre du haut, ni une lettre touchée le reste du bandeau.
 * Renvoie false si la forme a changé : c'est alors à l'appelant de tout réécrire.
 */
function patchParts(container, parts, cached) {
  const sameShape =
    Array.isArray(parts) &&
    Array.isArray(cached) &&
    cached.length === parts.length &&
    container?.children.length === parts.length;
  if (!sameShape) return false;
  parts.forEach((html, i) => {
    if (html !== cached[i]) replaceElement(container.children[i], html);
  });
  return true;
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
  const wrapper = el.firstElementChild?.classList.contains('dock') ? el.firstElementChild : null;
  if (patchParts(wrapper, dock, cached)) return;
  if (dock !== cached) replaceContent(el, dockHtml(dock));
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

/**
 * L'élément focalisé a disparu : le plateau, sinon la première action, sinon une lettre du
 * chevalet, sinon le titre. En échange, le plateau ne sert à rien : « Annuler » d'abord.
 */
function focusFallback() {
  const app = $('#app');
  const board = state.exchange ? null : app.querySelector('#board');
  const target =
    board ??
    [...app.querySelectorAll('.actions .btn')].find((btn) => !btn.disabled) ??
    app.querySelector('.tile--rack') ??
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

/**
 * `leaving` : boîte dont le contenu va être réécrit, et qui ne doit donc rien garder.
 * `opening` : boîte qui va s'ouvrir. Tout y entre avant showModal() : son premier style voit
 * déjà une notification présente, et l'ouvre alors en fondu seul (voir .dialog, style.css).
 */
function placeFeedback(leaving = null, opening = null) {
  feedbackNodes ??= { banner: $('#banner'), toasts: $('#toasts'), status: $('#sr-status') };
  const { banner, toasts, status } = feedbackNodes;
  const host = opening ?? [$('#dialog'), $('#end-dialog')].find((dialog) => dialog?.open && dialog !== leaving);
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
  if (toasts.parentElement !== document.body) {
    app.after(toasts);
    // Une notification arrivée pendant que la boîte était ouverte n'a pas été placée pour la
    // partie : sans cela, les notifications restent empilées et peuvent cacher « Jouer ».
    placeToasts(toasts);
  }
  if (status.parentElement !== document.body) toasts.after(status);
}

/**
 * Bandeau du haut : connexion perdue, ou redémarrage annoncé par le serveur (mise à jour),
 * jusqu'à la reprise de la partie.
 */
function renderBanner() {
  const banner = $('#banner');
  const show = Boolean(socket) && (!state.connected || state.restarting);
  let text = '';
  if (show && state.kicked) {
    text = 'Cette partie est ouverte dans un autre onglet. Rechargez la page pour la reprendre ici.';
  } else if (show && state.connectError) {
    text = `${state.connectError} Fermez les onglets du jeu dont vous n’avez plus besoin : nouvelle tentative dans quelques secondes.`;
  } else if (show && state.restarting) {
    if (!state.session) text = 'Mise à jour du serveur. Reconnexion dans quelques secondes…';
    else if (state.room?.status === 'lobby') text = 'Mise à jour du serveur. Retour au salon dans quelques secondes…';
    else text = 'Mise à jour du serveur. La partie reprend dans quelques secondes…';
  } else if (show) {
    text = 'Connexion perdue. Reconnexion en cours…';
  }
  banner.hidden = !show;
  banner.classList.toggle('banner--update', show && state.restarting && !state.kicked && !state.connectError);
  // Même texte : on n'y touche pas, pour que les lecteurs d'écran ne le relisent pas.
  if (banner.textContent !== text) banner.textContent = text;
}

/** La plaque du nom du jeu ; « 2 à 4 joueurs » est un ornement : le titre lu est le nom seul. */
function plaque(small = false) {
  return `<span class="plaque ${small ? 'plaque--small' : ''}"><span class="plaque__inner">${
    small ? '' : '<span class="plaque__top" aria-hidden="true">2 à 4 joueurs</span>'
  }<span class="plaque__name">Lettres croisées</span></span></span>`;
}

/**
 * `noValue` : sans la valeur en points (code du salon, où 5 et S se confondraient avec un
 * chiffre). Un joker sans lettre (« ? ») porte une étoile dessinée en CSS : son texte reste
 * vide, et son nom (« Joker ») est sur le bouton qui le porte.
 */
function tileHtml(letter, { blank = false, tag = 'span', classes = '', attrs = '', noValue = false } = {}) {
  const joker = letter === '?';
  const value = noValue || blank || joker ? 0 : letterValue(letter);
  return `<${tag} class="tile ${blank || joker ? 'tile--blank' : ''} ${classes}" ${attrs}><span class="tile__l${
    joker ? ' tile__joker' : ''
  }">${joker ? '' : esc(letter)}</span>${value > 0 ? `<span class="tile__v">${value}</span>` : ''}</${tag}>`;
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

const nameField = (name) => `<label class="field"><span>Votre pseudo</span>
        <input id="name" name="name" maxlength="20" autocomplete="nickname" required value="${esc(name)}" placeholder="Comment vous appeler ?">
      </label>`;

/** Partie introuvable à la reprise automatique : un message qui reste, et quoi faire. */
function lostRoomView(lost) {
  return `<section class="lost card" aria-labelledby="lost-title">
      <h2 id="lost-title">Partie introuvable</h2>
      <p>${esc(lostRoomText(lost.code))}</p>
      <div class="lost__actions">
        <button type="button" class="btn btn--primary" data-action="create-again">Créer un salon</button>
        <button type="button" class="btn btn--link" data-action="lost-dismiss">Fermer</button>
      </div>
    </section>`;
}

function homeView() {
  const code = cleanCode(new URLSearchParams(location.search).get('salon'));
  const places = recentPlaces(code);
  const name = load(NAME_KEY, localStorage) ?? '';
  const lost = state.lostRoom ? lostRoomView(state.lostRoom) : '';
  const resume = places
    .map(
      ([placeCode, place]) => `<div class="resume card"><p>Vous étiez dans le salon <strong>${esc(placeCode)}</strong> sous le nom <strong>${esc(
        place.name,
      )}</strong>.</p><button type="button" class="btn ${placeCode === code ? 'btn--primary' : ''}" data-action="resume-place" data-code="${esc(
        placeCode,
      )}">Reprendre ma place</button></div>`,
    )
    .join('');
  // Une seule action principale : rejoindre (lien d'invitation), sinon jouer contre
  // l'ordinateur, sinon créer un salon. Après un salon perdu, la carte « Partie introuvable »
  // porte la sienne.
  const solo = botLevels().length > 0;
  let primary = 'create';
  if (code) primary = 'join';
  else if (lost) primary = null;
  else if (solo) primary = 'solo';
  const btn = (action) => `btn ${primary === action ? 'btn--primary' : ''}`;
  return `
  <main class="home">
    <h1 tabindex="-1">${plaque()}</h1>
    <div class="hero-tiles" aria-hidden="true">${[...'JOUER'].map((letter) => tileHtml(letter)).join('')}</div>
    ${lost}
    <p class="home__lead">Des mots croisés à plusieurs, chacun sur son écran.</p>
    ${resume}
    <form class="home__form card" id="home-form" novalidate>
      ${nameField(name)}
      <div class="home__choices ${solo ? '' : 'home__choices--single'}">
        ${soloChoice(btn('solo'))}
        <div class="choice choice--friends">
          <h2>Avec des amis</h2>
          <p>Créez un salon et envoyez-leur le code, ou entrez celui qu’on vous a donné.</p>
          <div class="choice__actions">
            <button type="button" class="${btn('create')}" data-action="create">Créer un salon</button>
            <div class="join-row">
              <label class="field"><span>Code reçu</span>
                <input id="code" name="code" maxlength="5" autocapitalize="characters" autocomplete="off" spellcheck="false" value="${esc(code)}" placeholder="ex. K7RQ2">
              </label>
              <button type="button" class="${btn('join')}" data-action="join">Rejoindre</button>
            </div>
          </div>
        </div>
      </div>
    </form>
    <button class="btn btn--link" data-action="rules">Règles du jeu</button>
  </main>`;
}

/** Niveaux proposés par le serveur ([] : l'ordinateur n'est pas disponible). */
const botLevels = () => state.config?.botLevels ?? [];

/** Dernier niveau choisi sur cet appareil, sinon « facile ». */
function preferredLevel() {
  const saved = load(LEVEL_KEY, localStorage);
  const levels = botLevels();
  return levels.includes(saved) ? saved : (levels[0] ?? '');
}

function levelOptions(selected) {
  return botLevels()
    .map((level) => `<option value="${esc(level)}" ${level === selected ? 'selected' : ''}>${esc(LEVEL_LABELS[level] ?? level)}</option>`)
    .join('');
}

/** Premier choix de l'accueil : une partie seul contre l'ordinateur, lancée tout de suite. */
function soloChoice(buttonClass) {
  if (!botLevels().length) return '';
  return `<div class="choice choice--solo">
          <h2>Jouer maintenant</h2>
          <p>Contre l’ordinateur, tout de suite.</p>
          <div class="choice__actions choice__row">
            <label class="field"><span>Niveau</span>
              <select id="solo-level" name="level">${levelOptions(preferredLevel())}</select>
            </label>
            <button type="button" class="${buttonClass}" data-action="solo">Lancer la partie</button>
          </div>
        </div>`;
}

/** Reprise toujours en échec (serveur injoignable ou trop sollicité) : réessayer, ou l'accueil. */
function resumeFailedView() {
  return `<main class="home">
    <h1 tabindex="-1">${plaque()}</h1>
    <section class="lost card" aria-labelledby="lost-title">
      <h2 id="lost-title">Reprise impossible pour l’instant</h2>
      <p>Le serveur ne répond pas à la demande de reprise. Votre place est gardée sur cet appareil : réessayez dans un moment.</p>
      <div class="lost__actions">
        <button type="button" class="btn btn--primary" data-action="retry-resume">Réessayer</button>
        <button type="button" class="btn btn--link" data-action="go-home">Retour à l’accueil</button>
      </div>
    </section>
  </main>`;
}

// Invitation (lien ?salon=CODE)

/** « Alice vous attend », « Alice et Bob vous attendent ». */
function waitingText(players, status) {
  const n = players.length;
  const names = listWords(players.map(esc));
  if (n === 0) return `Personne n’est encore arrivé (0/4).`;
  if (status === 'ended') {
    return `${names} ${n > 1 ? 'viennent' : 'vient'} de finir une partie (${n}/4). Entrez dans le salon pour jouer la suivante.`;
  }
  return `${names} ${n > 1 ? 'vous attendent' : 'vous attend'} (${n}/4).`;
}

function inviteView(invite) {
  const code = esc(invite.code);
  if (invite.loading) {
    return `<main class="home invite-page">
      <div class="invite-page__plaque">${plaque()}</div>
      <p class="loading">Ouverture de l’invitation au salon ${code}…</p>
    </main>`;
  }
  const name = load(NAME_KEY, localStorage) ?? '';
  const full = invite.full || (invite.players?.length ?? 0) >= 4;
  let text;
  let intent = 'create';
  let link = '<button type="button" class="btn btn--link" data-action="invite-refresh">Vérifier à nouveau</button>';
  if (invite.missing) {
    text = 'Ce lien ne mène plus à aucun salon : il a peut-être été fermé. Créez votre salon et envoyez le lien à vos amis.';
    link = '<button type="button" class="btn btn--link" data-action="invite-dismiss">Retour à l’accueil</button>';
  } else if (invite.status === 'playing') {
    text = 'La partie a déjà commencé dans ce salon. Vous pourrez la rejoindre quand l’hôte relancera une partie, ou créez votre salon.';
  } else if (full) {
    text = 'Ce salon est complet (4 joueurs). Créez votre salon, ou réessayez si une place se libère.';
  } else {
    text = waitingText(invite.players ?? [], invite.status);
    intent = 'join';
    link = '<button type="button" class="btn btn--link" data-action="invite-dismiss">Créer un autre salon</button>';
  }
  return `<main class="home invite-page">
    <div class="invite-page__plaque">${plaque()}</div>
    <form class="home__form card invite-card" id="home-form" data-intent="${intent}" novalidate>
      <h1 tabindex="-1">Invitation au salon ${code}</h1>
      <p class="invite-card__text ${intent === 'join' ? '' : 'invite-card__text--stop'}">${text}</p>
      <input type="hidden" id="code" name="code" value="${code}">
      ${nameField(name)}
      <button type="button" class="btn btn--primary" data-action="${intent}">${intent === 'join' ? 'Rejoindre la partie' : 'Créer un salon'}</button>
    </form>
    ${link}
  </main>`;
}

/** Arrivée sur l'invitation : le pseudo s'il est vide, sinon le titre (une fois par état). */
let invitePrepared = null;
function focusInvite() {
  const invite = state.invite;
  if (!invite || invite.loading || invitePrepared === invite) return;
  invitePrepared = invite;
  const active = document.activeElement;
  if (active && active !== document.body && $('#app').contains(active)) return;
  const name = $('#name');
  focusQuietly(name && !name.value ? name : $('#app h1'));
}

// Salon d'attente

function durationLabel(seconds) {
  if (!seconds) return 'Sans limite';
  const minutes = seconds / 60;
  return `${minutes} ${plural(minutes, 'minute', 'minutes')}`;
}

/** « Vérifier un mot pendant la partie » est autorisé (réglage absent : autorisé). */
const wordCheckAllowed = (room) => room?.settings?.wordCheck !== false;

/** Victoires de chaque joueur du salon dans les parties déjà jouées, du plus au moins. */
function seriesTally(room) {
  const series = room.series ?? [];
  if (!series.length) return null;
  const wins = new Map(room.players.map((p) => [p.id, 0]));
  for (const result of series) {
    for (const id of result.winnerIds) if (wins.has(id)) wins.set(id, wins.get(id) + 1);
  }
  const ranked = room.players
    .map((p) => ({ name: p.name, wins: wins.get(p.id) }))
    .sort((a, b) => b.wins - a.wins);
  // « Alice 2 victoires · Bob 1 » : le mot n'est écrit qu'une fois, au premier.
  const parts = ranked.map((p, i) => (i === 0 ? `${p.name} ${p.wins} ${plural(p.wins, 'victoire', 'victoires')}` : `${p.name} ${p.wins}`));
  return { round: series.at(-1).round || series.length, played: series.length, text: parts.join(' · ') };
}

/** Ligne des manches : au salon, après une première partie ; en fin de partie, dès la deuxième. */
function seriesLine(room, where) {
  const tally = seriesTally(room);
  if (!tally || (where === 'end' && tally.played < 2)) return '';
  const head =
    where === 'end' ? `Manche ${tally.round}` : `${tally.played} ${plural(tally.played, 'manche jouée', 'manches jouées')}`;
  return `<p class="series">${esc(`${head} · ${tally.text}`)}</p>`;
}

function takeOverHint(room) {
  const host = room.players.find((p) => p.id === room.hostId);
  const who = host ? `${host.name}, l’hôte, est hors ligne` : 'L’hôte a quitté le salon';
  return `${who} : vous pouvez lancer la partie ou changer les réglages à sa place.`;
}

function lobbyView(room) {
  // Hôte hors ligne depuis 30 s : les joueurs présents ont ses commandes (voir canTakeOver).
  const takeOver = canTakeOver(room);
  lobbyTakeover = takeOver;
  const isHost = room.hostId === room.you || takeOver;
  const link = `${location.origin}/?salon=${room.code}`;
  // Chaque place est un jeton : l'initiale du joueur (et son point « en ligne »), la tête de
  // robot de l'ordinateur, ou un jeton en pointillés pour une place libre.
  const seats = Array.from({ length: 4 }, (_, i) => {
    const p = room.players[i];
    if (!p) return `<li class="empty-seat"><span class="seat__tile seat__tile--empty" aria-hidden="true"></span>Place libre</li>`;
    if (p.bot) {
      const remove = isHost
        ? `<button type="button" class="btn btn--quiet lobby__remove" id="remove-${esc(p.id)}" data-action="remove-bot" data-bot-id="${esc(
            p.id,
          )}">Retirer<span class="sr-only"> ${esc(p.name)}</span></button>`
        : '';
      return `<li class="is-bot" data-player-id="${esc(p.id)}"><span class="seat__tile seat__tile--bot" aria-hidden="true">${botMark()}</span>
      <span class="seat__who"><span class="seat__name">${esc(p.name)}</span> <span class="tag tag--bot">ordinateur</span></span>${remove}</li>`;
    }
    const initial = ([...String(p.name).trim()][0] ?? '?').toUpperCase();
    return `<li data-player-id="${esc(p.id)}"><span class="seat__mark">${tileHtml(initial, {
      noValue: true,
      classes: 'seat__tile',
      attrs: 'aria-hidden="true"',
    })}<span class="dot ${p.connected ? 'dot--on' : ''}" title="${p.connected ? 'En ligne' : 'Hors ligne'}" aria-hidden="true"></span></span>
      <span class="seat__who"><span class="seat__name">${esc(p.name)}</span>
      ${p.id === room.hostId ? '<span class="tag">hôte</span>' : ''}
      ${p.id === room.you ? '<span class="hint">(vous)</span>' : ''}</span>
      <span class="sr-only">, ${p.connected ? 'en ligne' : 'hors ligne'}</span></li>`;
  }).join('');
  const options = state.config.turnDurations
    .map((s) => `<option value="${s}" ${s === room.settings.turnSeconds ? 'selected' : ''}>${durationLabel(s)}</option>`)
    .join('');
  const check = wordCheckAllowed(room);
  const enough = room.players.length >= 2;
  const addBot =
    isHost && botLevels().length && room.players.length < 4
      ? `<div class="lobby__bot">
          <label class="field"><span>Niveau de l’ordinateur</span><select id="bot-level">${levelOptions(preferredLevel())}</select></label>
          <button type="button" class="btn" data-action="add-bot">Ajouter l’ordinateur</button>
        </div>`
      : '';
  // À gauche (en haut sur téléphone) : l'invitation, les joueurs et « Lancer la partie », qui
  // reste au bas de l'écran du téléphone. À droite : les réglages et la discussion.
  return `
  <header class="topbar">${plaque(true)}<span class="topbar__spacer"></span>
    <button class="btn btn--quiet" data-action="rules">Règles</button>
    <button class="btn btn--quiet" data-action="leave"><span>Quitter<span class="leave__more"> le salon</span></span></button>
  </header>
  <main class="lobby">
    <section class="lobby__main card">
      <div class="invite">
        <h1 tabindex="-1">Salon d’attente</h1>
        <div class="code-tiles">
          <span class="sr-only">Code du salon : ${esc(room.code.split('').join(' '))}</span>
          ${[...room.code].map((ch) => tileHtml(ch, { noValue: true, attrs: 'aria-hidden="true"' })).join('')}
        </div>
        <p>Envoyez ce code ou le lien d’invitation aux autres joueurs (4 au maximum).</p>
        <div class="invite__actions">
          <button class="btn" data-action="copy-link" data-link="${esc(link)}">Copier le lien d’invitation</button>
          ${navigator.share ? `<button class="btn btn--quiet" data-action="share-link" data-link="${esc(link)}">Partager…</button>` : ''}
        </div>
      </div>
      <div class="lobby__seats">
        <h2>Joueurs (${room.players.length}/4)</h2>
        ${seriesLine(room, 'lobby')}
        <ul class="lobby__players">${seats}</ul>
        ${addBot}
      </div>
      <div class="lobby__start">
        ${
          isHost
            ? `${takeOver ? `<p class="hint lobby__takeover">${esc(takeOverHint(room))}</p>` : ''}
               <button class="btn btn--primary" data-action="start" ${enough ? '' : 'disabled'}>Lancer la partie</button>
               <p class="hint">${enough ? 'L’ordre de jeu sera tiré au sort.' : 'Il faut au moins deux joueurs pour lancer la partie.'}</p>`
            : `<p class="hint">En attente du lancement par ${esc(playerName(room.hostId))}…</p>`
        }
      </div>
    </section>
    <aside class="lobby__side">
      <section class="card lobby__prefs" aria-labelledby="prefs-title">
        <h2 id="prefs-title">Réglages</h2>
        <div class="lobby__settings">
          ${
            isHost
              ? `<label class="field"><span>Temps par tour</span><select id="turn-seconds" data-keep="false">${options}</select></label>
                 <label class="field"><span>Vérifier un mot pendant la partie</span><select id="word-check" data-keep="false">
                   <option value="oui" ${check ? 'selected' : ''}>Autorisé</option>
                   <option value="non" ${check ? '' : 'selected'}>Interdit</option>
                 </select></label>`
              : `<p class="hint">Temps par tour : ${durationLabel(room.settings.turnSeconds)}</p>
                 <p class="hint">Vérifier un mot pendant la partie : ${check ? 'autorisé' : 'interdit'}</p>`
          }
        </div>
        <div class="alerts">
          <h3>Alertes</h3>
          <p class="hint">${alertsHint()}</p>
          <div class="alerts__actions">
            ${soundButton()}
            ${notifyButton()}
          </div>
        </div>
      </section>
      <section class="card tabs">
        <div class="tabs__list"><h2 class="tabs__tab tabs__title">Discussion</h2></div>
        <div class="tabs__panel">${chatView(room)}</div>
      </section>
    </aside>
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
    topbar: topbarParts(room, g, canAct),
    board: boardCells(g),
    dock: dockView(room, g, mine, canAct),
    scores: scoresView(room, g),
    tabs: tabsView(room, g),
    footer: footerView(canAct),
  };
}

function gameSkeleton(regions) {
  return `
  <header class="topbar topbar--game" data-region="topbar">${regions.topbar.join('')}</header>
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
    <div class="game__footer" data-region="footer">${regions.footer}</div>
  </main>`;
}

/**
 * La barre du haut, partie par partie (un élément chacune). Sur téléphone, la plaque, le code
 * et « Abandonner » laissent la place aux scores en une ligne (ils passent dans le menu) ; sur
 * grand écran, les scores sont dans leur carte. Le menu « ⋯ » (son, alertes, lien, discussion)
 * est le dernier bouton partout : Tab passe de lui au plateau.
 */
function topbarParts(room, g, canAct) {
  const unread = state.unread;
  const unreadText = unread ? `, ${unread} ${plural(unread, 'nouveau message', 'nouveaux messages')}` : '';
  return [
    plaque(true),
    `<span class="topbar__room">Salon <strong>${esc(room.code)}</strong></span>`,
    chipsView(room, g),
    '<span class="topbar__spacer"></span>',
    '<button class="btn btn--quiet" data-action="rules">Règles</button>',
    // Sur téléphone, une case vide garde la forme de la barre (comparée partie par partie).
    phoneLayout.matches ? '<span class="topbar__wide" hidden></span>' : leaveButton(canAct, 'Abandonner', 'topbar__wide'),
    `<button type="button" class="btn btn--quiet topbar__menu" data-action="game-menu" aria-haspopup="dialog"><span class="topbar__dots" aria-hidden="true">⋯</span><span class="sr-only">Menu de la partie${unreadText}</span>${
      unread ? `<span class="badge" aria-hidden="true">${unread}</span>` : ''
    }</button>`,
  ];
}

/** « Abandonner » pendant qu'on joue, sinon « Quitter le salon ». */
function leaveButton(canAct, resignLabel, classes = '') {
  return canAct
    ? `<button class="btn btn--quiet btn--danger ${classes}" data-action="resign">${resignLabel}</button>`
    : `<button class="btn btn--quiet ${classes}" data-action="leave">Quitter le salon</button>`;
}

/** Bas de la page sur téléphone : le bouton que la barre du haut n'a plus la place d'afficher. */
const footerView = (canAct) => (phoneLayout.matches ? leaveButton(canAct, 'Abandonner la partie') : '');

/** Résumé lu d'un joueur : points, lettres, connexion, tour, abandon. */
/** Ce joueur de la partie est-il l'ordinateur ? */
const isBot = (room, id) => Boolean(room.players.find((rp) => rp.id === id)?.bot);

function playerSummary(room, g, p) {
  const online = room.players.find((rp) => rp.id === p.id)?.connected;
  return [
    `${p.score} ${plural(p.score, 'point', 'points')}`,
    p.resigned ? '' : `${p.rackCount} ${plural(p.rackCount, 'lettre', 'lettres')} sur le chevalet`,
    isBot(room, p.id) ? 'joueur ordinateur' : online ? 'en ligne' : 'hors ligne',
    p.id === g.currentPlayerId ? 'à son tour de jouer' : '',
    p.resigned ? 'a abandonné' : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** Nom affiché de l'ordinateur, là où la place manque : « Ordi · facile » (le nom entier est lu). */
const botShort = (name) => String(name).replace(/^Ordinateur \((.+)\)$/, 'Ordi · $1');

/** Marque de l'ordinateur : une tête de robot dessinée, de la couleur du texte (currentColor). */
const botMark = () =>
  '<svg class="bot-mark" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="evenodd" d="M8 .4a1.2 1.2 0 1 1 0 2.4A1.2 1.2 0 0 1 8 .4ZM7.4 2.8h1.2v1.7H7.4ZM4 4.5h8a2 2 0 0 1 2 2V12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2Zm1.5 2.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6Zm5 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6ZM5.5 11h5v1.2h-5ZM.6 7.6H2V11H.6Zm13.4 0h1.4V11H14Z"/></svg>';

/**
 * Scores sur téléphone et tablette, en une ligne : « Bob 14 », le joueur qui a la main
 * souligné, sa propre pastille marquée « vous » à la place du nom. À trois ou quatre joueurs,
 * chaque pastille passe sur deux lignes (nom, puis points) : voir style.css.
 */
function chipsView(room, g) {
  const current = g.status === 'playing' ? g.currentPlayerId : null;
  const items = g.players
    .map((p) => {
      const online = room.players.find((rp) => rp.id === p.id)?.connected;
      const you = p.id === room.you;
      const bot = isBot(room, p.id);
      const classes = ['chip', p.id === current ? 'is-current' : '', p.resigned ? 'is-out' : '', you ? 'is-you' : ''].join(' ');
      // L'ordinateur : sa tête de robot à la place du point « en ligne ».
      const mark = bot ? botMark() : `<span class="dot ${online ? 'dot--on' : ''}" aria-hidden="true"></span>`;
      return `<li class="${classes}" data-player-id="${esc(p.id)}">${mark}<span class="chip__name" aria-hidden="true">${esc(
        bot ? botShort(p.name) : p.name,
      )}</span>${you ? '<small class="chip__you" aria-hidden="true">vous</small>' : ''}<span class="chip__pts" aria-hidden="true">${
        p.score
      }</span><span class="sr-only">${esc(p.name)}${you ? ' (vous)' : ''} : ${esc(playerSummary(room, g, p))}</span></li>`;
    })
    .join('');
  return `<div class="topbar__chips"><h2 class="sr-only">Scores</h2><ol class="chips chips--${g.players.length}">${items}</ol><span class="chips__bag"><span>Sac</span> <span>${
    g.bagCount
  }</span><span class="sr-only"> ${plural(g.bagCount, 'lettre', 'lettres')}</span></span></div>`;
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
        inner = tileHtml(placed.letter, { blank: placed.blank, classes: last.has(key) ? 'tile--last' : '' });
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
    return `<p class="preview">${
      n
        ? `Échange : ${n} ${plural(n, 'lettre choisie', 'lettres choisies')}.`
        : `Échange : ${coarsePointer() ? 'touchez' : 'cliquez sur'} les lettres à remettre dans le sac.`
    }</p>`;
  }
  const verb = coarsePointer() ? 'Touchez' : 'Cliquez sur';
  if (state.selectedTileId && !state.pending.length) {
    const tile = rackTile(state.selectedTileId);
    const what = tile?.letter === '?' ? 'le joker' : `le ${tile?.letter ?? ''}`;
    return `<p class="preview">${verb} une case pour poser ${esc(what)}.</p>`;
  }
  // Un toucher sur la case : vers la droite ; un deuxième : vers le bas ; un troisième : plus
  // de curseur (voir onClick).
  if (state.cursor && state.pending.length === 0) {
    if (state.cursor.horizontal) {
      return coarsePointer()
        ? '<p class="preview">Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour écrire vers le bas.</p>'
        : '<p class="preview">Tapez votre mot, ou cliquez sur vos lettres dans l’ordre. Pour écrire vers le bas, appuyez sur Espace ou cliquez encore sur la case.</p>';
    }
    return coarsePointer()
      ? '<p class="preview">Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour enlever le curseur.</p>'
      : '<p class="preview">Tapez votre mot, ou cliquez sur vos lettres dans l’ordre. Espace écrit vers la droite ; cliquez encore sur la case pour enlever le curseur.</p>';
  }
  if (state.pending.length === 0) {
    let hint = 'Vous pouvez préparer votre coup en attendant votre tour.';
    if (isMyTurn()) {
      hint = coarsePointer()
        ? 'Touchez une case puis vos lettres dans l’ordre, ou glissez-les sur le plateau.'
        : `Glissez vos lettres sur le plateau, ou cliquez sur une case puis sur vos lettres.<span class="kbd-hint"> ${KEYBOARD_HINT_SHORT}</span>`;
    }
    return `<p class="preview">${hint}</p>`;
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

const SHOW_END = '<button class="btn" data-action="show-end">Voir les résultats</button>';

function dockView(room, g, mine, canAct) {
  const showEnd = g.status === 'ended' && state.endDismissed;
  if (!mine || mine.resigned) {
    let text = 'Vous regardez cette partie : vous pourrez jouer à la prochaine.';
    if (mine && g.status === 'ended') text = 'Partie terminée. Vous aviez abandonné.';
    else if (mine) text = 'Vous avez abandonné cette partie. Vous pouvez suivre la fin ou quitter le salon.';
    return `<div class="notice"><p>${text}</p>${showEnd ? SHOW_END : ''}</div>`;
  }
  const myTurn = isMyTurn();
  const current = g.players.find((p) => p.id === g.currentPlayerId);
  const pendingIds = new Set(state.pending.map((p) => p.tileId));
  const rackById = new Map(g.rack.map((t) => [t.id, t]));
  // Curseur posé sur le plateau : toucher une lettre l'écrit à la suite, elle ne se « choisit »
  // pas. Les lettres ne sont donc pas des boutons à bascule ; la consigne les décrit.
  const atCursor = Boolean(state.cursor) && !state.selectedTileId && !state.exchange;
  const rack = state.rackOrder
    .map((id) => rackById.get(id))
    .filter(Boolean)
    .map((t) => {
      if (pendingIds.has(t.id)) return `<span class="rack__slot" aria-hidden="true"></span>`;
      const selected = state.exchange ? state.exchange.has(t.id) : state.selectedTileId === t.id;
      const label = t.letter === '?' ? 'Joker' : `${t.letter}, ${letterValue(t.letter)} ${plural(letterValue(t.letter), 'point', 'points')}`;
      const role = atCursor ? 'aria-describedby="dock-hint"' : `aria-pressed="${selected}"`;
      return tileHtml(t.letter, {
        tag: 'button',
        classes: 'tile--rack',
        attrs: `type="button" data-tile-id="${esc(t.id)}" data-drag="rack" ${role} aria-label="${esc(label)}"`,
      });
    })
    .join('');

  // Toujours un élément par partie (masqué au besoin), pour comparer les parties une à une.
  // La ligne du tour a la même hauteur à chaque tour : le bouton pour passer le tour d'un
  // absent y tient, et rien ne bouge au-dessus du chevalet pendant qu'on joue.
  let turn = '<div class="turn" hidden></div>';
  if (g.status === 'playing') {
    let who = `Au tour ${esc(ofName(current?.name))}`;
    if (myTurn) who = 'À vous de jouer';
    else if (current && isBot(room, current.id)) who = `${esc(current.name)} cherche un mot…`;
    turn = `<div class="turn ${myTurn ? 'turn--mine' : ''}"><span class="turn__who">${who}</span><span class="timer" id="turn-timer"></span>${skipButton(
      room,
      g,
    )}</div>`;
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
    // Sur téléphone, « Échanger » et « Passer » passent dans « Plus… » (voir style.css).
    actions = `
      <button class="btn" data-action="recall" ${state.pending.length ? '' : 'disabled'}>Reprendre</button>
      <button class="btn" data-action="shuffle">Mélanger</button>
      <button class="btn actions__exchange" data-action="exchange" ${canExchange ? '' : 'disabled'} title="${
        g.bagCount < state.config.rackSize ? 'Il reste moins de 7 lettres dans le sac' : 'Remettre des lettres dans le sac'
      }">Échanger</button>
      <button class="btn actions__pass" data-action="pass" ${myTurn ? '' : 'disabled'}>Passer</button>
      <button class="btn actions__more" data-action="more" aria-haspopup="dialog" ${myTurn ? '' : 'disabled'}>Plus…</button>
      <span class="actions__spacer"></span>
      <button class="btn btn--primary" data-action="play" ${myTurn && state.pending.length ? '' : 'disabled'}>Jouer${
        score != null ? `<span class="play__score"> (${score} ${plural(score, 'point', 'points')})</span>` : ''
      }</button>`;
  } else if (showEnd) {
    actions = SHOW_END;
  }

  return [
    '<h2 class="sr-only">Votre chevalet</h2>',
    turn,
    `<div class="rack" id="rack" role="group" aria-label="Votre chevalet">${rack}</div>`,
    `<div class="dock__preview" id="dock-hint">${previewView(g, canAct)}</div>`,
    `<div class="actions">${actions}</div>`,
  ];
}

/** « Passer le tour » d'un adversaire hors ligne, dans la ligne du tour (sinon rien). */
function skipButton(room, g) {
  const current = g.currentPlayerId;
  const currentPlayer = g.players.find((p) => p.id === current);
  const offlineSince = room.players.find((p) => p.id === current)?.offlineSince ?? null;
  const absent =
    g.status === 'playing' &&
    currentPlayer &&
    current !== room.you &&
    offlineSince !== null &&
    g.players.some((p) => p.id === room.you && !p.resigned);
  if (!absent) return '';
  // À l'écran, « Au tour de Bob » précède le bouton ; lu seul (au Tab), il nomme le joueur.
  // Un seul élément dans le bouton (flex) : le libellé garde des espaces ordinaires.
  const who = `<span class="sr-only"> ${esc(ofName(currentPlayer.name))}</span>`;
  return `<button class="btn btn--quiet turn__skip" data-action="skip-absent" data-offline-since="${offlineSince}" ${
    skipWait(offlineSince) > 0 ? 'disabled' : ''
  }><span>Passer le tour${who} <span class="turn__skip-when">${skipWhen(offlineSince)}</span></span></button>`;
}

function scoresView(room, g) {
  const current = g.currentPlayerId;
  const rows = g.players
    .map((p) => {
      const online = room.players.find((rp) => rp.id === p.id)?.connected;
      const classes = [p.id === current ? 'is-current' : '', p.resigned ? 'is-out' : ''].join(' ');
      const summary = playerSummary(room, g, p);
      const bot = isBot(room, p.id);
      const dot = bot
        ? botMark()
        : `<span class="dot ${online ? 'dot--on' : ''}" title="${online ? 'En ligne' : 'Hors ligne'}" aria-hidden="true"></span>`;
      // L'ordinateur s'affiche en court (« Ordi · facile »), mais son nom entier est lu.
      const name = bot ? `<span aria-hidden="true">${esc(botShort(p.name))}</span><span class="sr-only">${esc(p.name)}</span>` : esc(p.name);
      // Lettres sur le chevalet : une réglette de petits jetons, un par lettre, et leur nombre
      // (lisible d'un coup d'œil en fin de partie, quand il compte).
      const count = Math.max(0, p.rackCount);
      const pips = `<span class="pips">${'<i></i>'.repeat(count)}</span><span class="carnet__count">${count}</span>`;
      return `<li class="${classes}" data-player-id="${esc(p.id)}">
        ${dot}
        <span class="carnet__name">${name}${p.id === room.you ? ' <small>(vous)</small>' : ''}</span>
        <span class="carnet__rack" title="Lettres sur le chevalet" aria-hidden="true">${p.resigned ? 'abandon' : pips}</span>
        <span class="carnet__pts" aria-hidden="true">${p.score}</span>
        <span class="sr-only">${esc(summary)}</span>
      </li>`;
    })
    .join('');
  return `
    <h2 class="side__title">Scores</h2>
    <ol class="carnet">${rows}</ol>
    <div class="scores__meta">
      <span>Sac : ${g.bagCount} ${plural(g.bagCount, 'lettre', 'lettres')}</span>
      <span>Tour ${g.turn}</span>
      <span class="scores__room">Salon ${esc(room.code)}</span>
      ${room.settings.turnSeconds ? `<span class="scores__timer">${durationLabel(room.settings.turnSeconds)} par tour</span>` : ''}
    </div>`;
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
  if (state.tab === 'history') panel = historyView(room, g);
  else if (state.tab === 'chat') panel = chatView(room);
  else if (state.tab === 'dico') panel = dicoView(room);
  else panel = unseenView(g);
  // Sans champ à l'intérieur, le panneau reçoit lui-même le focus (pour le faire défiler).
  const focusable = state.tab === 'chat' || (state.tab === 'dico' && canCheckWords(room)) ? '' : ' tabindex="0"';
  return `<div class="tabs__list" role="tablist" aria-label="Informations de la partie">${list}</div><div class="tabs__panel" id="tabpanel" role="tabpanel" aria-labelledby="tab-${state.tab}"${focusable} data-scroll="tab-${state.tab}">${panel}</div>`;
}

/** On peut vérifier un mot : réglage du salon, ou partie finie (le réglage ne vaut qu'en jeu). */
const canCheckWords = (room) => room.status !== 'playing' || wordCheckAllowed(room);

/** Un mot joué : un bouton qui l'ouvre dans l'onglet « Dico » quand on peut le vérifier. */
function playedWord(room, word) {
  if (!canCheckWords(room)) return esc(word);
  return `<button type="button" class="history__word" data-action="check-word" data-word="${esc(word)}" aria-label="${esc(
    `${word} : vérifier dans le dictionnaire`,
  )}">${esc(word)}</button>`;
}

function historyView(room, g) {
  if (g.history.length === 0) {
    return '<p class="empty">Aucun coup pour l’instant. Le premier mot doit passer par l’étoile au centre du plateau.</p>';
  }
  const items = [...g.history]
    .reverse()
    .map((e) => {
      const who = `<span class="history__who">${esc(playerName(e.playerId))}</span>`;
      if (e.type === 'play') {
        const words = e.words.map((w) => `${playedWord(room, w.word)} <small>${w.score}</small>`).join(', ');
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

/** Onglet « Dico » : « Ce mot existe ? », puis des liens vers ses définitions. */
function dicoView(room) {
  if (!canCheckWords(room)) {
    return `<p class="empty">${esc(WORD_CHECK_OFF)} L’hôte peut l’autoriser dans le salon d’attente, avant la prochaine partie.</p>`;
  }
  const { query, result, error, busy } = state.dico;
  let answer = '';
  if (busy) {
    answer = '<p class="dico__answer">Recherche…</p>';
  } else if (error) {
    answer = `<p class="dico__answer dico__answer--bad">${esc(error)}</p>`;
  } else if (result && !result.word) {
    answer = '<p class="dico__answer">Tapez un seul mot de 2 à 15 lettres, sans espace, tiret ni apostrophe.</p>';
  } else if (result) {
    const links = result.valid
      ? `<ul class="dico__links">${result.forms
          .map(
            (form) =>
              `<li><a href="${esc(WIKTIONARY + encodeURIComponent(form))}" target="_blank" rel="noopener noreferrer">Définition de « ${esc(
                form,
              )} »<span class="sr-only"> (Wiktionnaire, nouvel onglet)</span></a></li>`,
          )
          .join('')}</ul><p class="hint">Les définitions s’ouvrent sur le Wiktionnaire, dans un nouvel onglet.</p>`
      : '';
    answer = `<p class="dico__answer ${result.valid ? 'dico__answer--ok' : 'dico__answer--bad'}"><strong>${esc(result.word)}</strong> : ${
      result.valid ? 'accepté' : 'absent du dictionnaire'
    }</p>${links}`;
  }
  return `<div class="dico">
    <form class="dico__form" id="dico-form">
      <label class="sr-only" for="dico-input">Mot à vérifier</label>
      <input id="dico-input" name="word" maxlength="40" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Ce mot existe ?" value="${esc(
        query,
      )}">
      <button class="btn" type="submit">Vérifier</button>
    </form>
    ${answer || '<p class="empty">Tapez un mot pour savoir s’il est accepté. Les accents sont facultatifs.</p>'}
  </div>`;
}

/** Vérifie un mot auprès du serveur et affiche la réponse dans l'onglet « Dico ». */
async function checkWord(raw) {
  const query = String(raw ?? '').trim();
  if (!query) {
    state.dico = { query: '', result: null, error: 'Tapez le mot à vérifier.', busy: false };
    render();
    return;
  }
  const asked = { query, result: null, error: null, busy: true };
  state.dico = asked;
  render();
  const res = await send('word:check', { word: query });
  // Une autre recherche a pu partir entre-temps : seule la dernière compte.
  if (state.dico !== asked) return;
  state.dico = res.ok ? { query, result: res.result, error: null, busy: false } : { query, result: null, error: res.error, busy: false };
  render();
  const r = state.dico.result;
  announce(
    state.dico.error ??
      (r?.word ? `${r.word} : ${r.valid ? 'accepté' : 'absent du dictionnaire'}` : 'Tapez un seul mot de 2 à 15 lettres.'),
  );
}

function chatView(room) {
  const items = room.chat
    .map((m) => `<li><b>${esc(m.name)}</b>${esc(m.text)}</li>`)
    .join('');
  return `<div class="chat">
    ${items ? `<ul class="chat__list" data-scroll="chat" data-stick="bottom">${items}</ul>` : '<p class="empty">Pas encore de message. Dites bonjour !</p>'}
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
        `<div class="unseen__item ${n <= 0 ? 'is-zero' : ''}">${tileHtml(letter)}<span>${
          letter === '?' ? '<span class="sr-only">joker </span>' : ' '
        }×${Math.max(0, n)}</span></div>`,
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

/** Un mot en petits jetons (dessin seulement), suivi du mot lu par les lecteurs d'écran. */
const miniWord = (word) =>
  `<span class="mini-word" aria-hidden="true">${[...String(word)].map((ch) => tileHtml(ch, { noValue: true })).join('')}</span><span class="sr-only">${esc(
    word,
  )}</span>`;

function highlightsView(g, { perPlayer, topMove, longestWord }) {
  // Lignes en HTML : chaque partie de texte est échappée.
  const lines = [];
  if (topMove) {
    lines.push(
      `${esc(`Meilleur coup : ${playerName(topMove.playerId)}, `)}${listWords(topMove.words.map(miniWord))}${esc(
        `, ${topMove.score} ${plural(topMove.score, 'point', 'points')}${topMove.turn ? ` (tour ${topMove.turn})` : ''}`,
      )}`,
    );
  }
  const bingos = g.players
    .filter((p) => perPlayer[p.id]?.bingos > 0)
    .sort((a, b) => perPlayer[b.id].bingos - perPlayer[a.id].bingos)
    .map((p) => `${p.name} ×${perPlayer[p.id].bingos}`);
  if (bingos.length) lines.push(esc(`7 lettres : ${bingos.join(', ')}`));
  // En petits jetons, comme le meilleur coup : le même mot s'y lit de la même façon.
  if (longestWord) lines.push(`${esc('Mot le plus long : ')}${miniWord(longestWord.word)}${esc(` (${playerName(longestWord.playerId)})`)}`);
  if (!lines.length) return '';
  return `<section class="highlights" aria-labelledby="highlights-title">
      <h3 id="highlights-title">Faits marquants</h3>
      <ul>${lines.map((line) => `<li>${line}</li>`).join('')}</ul>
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
  // Le titre est le nom de la boîte (lu à l'ouverture) : son texte ne change pas, l'étoile
  // du gagnant est dessinée en CSS. « Revanche » et les autres boutons restent au bas de la
  // boîte, visibles sans la faire défiler.
  return `<div class="end ${winners.length ? 'end--won' : ''}">
      <h2 id="end-title" tabindex="-1">${esc(endTitle(room, g))}</h2>
      <p class="end__reason" id="end-reason">${esc(reasons[g.end?.reason] ?? 'Partie terminée.')}</p>
      ${seriesLine(room, 'end')}
      <ol class="ranking">${rows}</ol>
      ${highlightsView(g, highlights)}
      <div class="end__footer">
        ${rematchView(room)}
        <div class="end__actions">
          ${isHost ? '<button class="btn btn--quiet" data-action="back-to-lobby">Changer les réglages</button>' : ''}
          <button class="btn btn--quiet" data-action="hide-end">Voir le plateau</button>
          <button class="btn btn--quiet" data-action="leave">Quitter le salon</button>
        </div>
      </div>
    </div>`;
}

/**
 * « Revanche » : chacun se dit prêt, et la partie suivante commence quand tous les joueurs
 * attendus le sont (l'ordinateur l'est toujours). Même règle que le serveur : un joueur qui
 * n'a pas répondu est attendu tant qu'il est en ligne, et encore 30 s après son départ.
 */
function rematchView(room) {
  const mine = (room.rematchVotes ?? []).includes(room.you);
  const enough = room.players.length >= 2;
  return `<div class="rematch">
      <button class="btn ${mine ? '' : 'btn--primary'}" data-action="rematch" ${enough ? '' : 'disabled'} aria-describedby="rematch-hint">${
        mine ? 'Annuler ma revanche' : 'Revanche'
      }</button>
      <p class="hint" id="rematch-hint">${esc(rematchHint(room))}</p>
    </div>`;
}

/** Texte sous « Revanche » : qui est prêt, et qui l'on attend encore (mis à jour chaque seconde). */
function rematchHint(room) {
  if (room.players.length < 2) {
    return 'Il faut au moins deux joueurs pour une revanche : invitez quelqu’un, ou passez par le salon pour ajouter l’ordinateur.';
  }
  const votes = new Set(room.rematchVotes ?? []);
  const counted = room.players.filter((p) => !p.bot && (votes.has(p.id) || graceLeft(p) > 0));
  const ready = counted.filter((p) => votes.has(p.id));
  const away = counted.filter((p) => !votes.has(p.id) && !p.connected);
  let hint;
  if (!ready.length) {
    hint =
      counted.length > 1
        ? 'La revanche commence quand tous les joueurs présents sont prêts.'
        : 'La revanche commence tout de suite, avec les mêmes réglages.';
  } else if (ready.length === counted.length) {
    // Le dernier absent attendu vient de cesser de l'être : le serveur lance la partie.
    hint = 'La revanche commence…';
  } else {
    hint = `Prêts : ${listWords(ready.map((p) => p.name))} (${ready.length}/${counted.length})`;
  }
  if (!away.length) return hint;
  const wait = Math.max(...away.map(graceLeft));
  const names = listWords(away.map((p) => p.name));
  const note =
    away.length > 1 ? `${names} sont hors ligne : on les attend encore ${wait} s.` : `${names} est hors ligne : on l’attend encore ${wait} s.`;
  return `${hint.endsWith('.') ? hint : `${hint}.`} ${note}`;
}

function updateRematchHint() {
  const el = $('#rematch-hint');
  if (!el || state.room?.status !== 'ended') return;
  const text = rematchHint(state.room);
  if (el.textContent !== text) el.textContent = text;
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
    placeFeedback(null, dialog);
    dialog.showModal();
    dialog.scrollTop = 0;
    focusQuietly($('#end-title'));
    // Partie finie sous les yeux du joueur : le classement se révèle du dernier au premier (pas
    // à « Voir les résultats », ni après un rechargement, ni quand les votes de revanche
    // réécrivent la boîte).
    if (motion.takeEndReveal()) motion.revealRanking(dialog.querySelectorAll('.end-content .ranking > li'));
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

const serverNow = () => Date.now() + state.clockOffset;
/** Même délai que le serveur (HOST_GRACE_MS) : au-delà, un absent n'est plus attendu. */
const hostGraceMs = () => (state.config?.hostGraceSeconds ?? 30) * 1000;

/** Secondes pendant lesquelles un joueur hors ligne reste attendu (0 : il ne l'est plus). */
function graceLeft(player) {
  if (player.connected || player.offlineSince == null) return Infinity;
  return Math.max(0, Math.ceil((player.offlineSince + hostGraceMs() - serverNow()) / 1000));
}

/**
 * Salon d'attente dont l'hôte est hors ligne depuis 30 s : un joueur présent a les commandes
 * de l'hôte, et devient l'hôte à sa première action (même règle que le serveur, avec une
 * seconde de marge pour l'écart d'horloge).
 */
function canTakeOver(room) {
  if (room?.status !== 'lobby' || room.hostId === room.you) return false;
  const host = room.players.find((p) => p.id === room.hostId);
  if (!host) return true;
  return !host.connected && host.offlineSince != null && serverNow() - host.offlineSince >= hostGraceMs() + 1000;
}

/** Valeur de canTakeOver au dernier affichage du salon : le salon se redessine quand elle change. */
let lobbyTakeover = false;

function skipWait(offlineSince) {
  const elapsed = Date.now() + state.clockOffset - offlineSince;
  return Math.max(0, Math.ceil((state.config.skipGraceSeconds * 1000 - elapsed) / 1000));
}

/** Fin du bouton « Passer le tour » d'un absent : quand on pourra le passer. */
function skipWhen(offlineSince) {
  const wait = skipWait(offlineSince);
  return wait > 0 ? `(dans ${wait} s)` : '(hors ligne)';
}

function updateSkipButton() {
  const button = $('[data-action="skip-absent"]');
  const when = button?.querySelector('.turn__skip-when');
  if (!when) return;
  const since = Number(button.dataset.offlineSince);
  button.disabled = skipWait(since) > 0;
  const label = skipWhen(since);
  if (when.textContent !== label) when.textContent = label;
}

function updateTimer() {
  updateSkipButton();
  updateRematchHint();
  if (viewKind() === 'lobby' && canTakeOver(state.room) !== lobbyTakeover) {
    render();
    return;
  }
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
  // Sous 15 secondes, le chronomètre bat chaque seconde (la couleur vient de .timer--low).
  motion.pulseTimer(el, game().turn, remaining);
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
    playTick();
  } else if (!timerWarning.minute && last > 60 && remaining <= 60) {
    timerWarning.minute = true;
    announce('Plus qu’une minute');
  }
  timerWarning.last = remaining;
}

// ---------- Alertes de tour ----------

// Quand c'est mon tour, au début et à la fin de la partie : un son, une notification système
// si la page est en arrière-plan (et seulement après un accord donné d'un bouton), le titre de
// l'onglet qui clignote et une courte vibration au doigt. Tout est détecté avant usage : sur
// iOS, Notification ou le service worker manquent souvent, et rien ne doit casser pour autant.

/** Son activé sauf choix contraire, mémorisé sur l'appareil. */
const soundOn = () => load(SOUND_KEY, localStorage) !== false;

let audio = null;

/** Un navigateur ne joue un son qu'après un geste : l'audio est prêt dès le premier appui. */
function unlockAudio() {
  if (!soundOn()) return;
  const AudioContextClass = window.AudioContext ?? window.webkitAudioContext;
  if (!AudioContextClass) return;
  try {
    audio ??= new AudioContextClass();
    if (audio.state === 'suspended') audio.resume().catch(() => {});
  } catch {
    audio = null;
  }
}

/** Notes brèves synthétisées : [fréquence en Hz, départ en secondes], ~250 ms chacune. */
function playNotes(notes, volume = 0.16) {
  if (!soundOn() || !audio || audio.state !== 'running') return;
  try {
    const start = audio.currentTime + 0.02;
    for (const [frequency, at] of notes) {
      const t = start + at;
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.25);
      oscillator.connect(gain);
      gain.connect(audio.destination);
      oscillator.start(t);
      oscillator.stop(t + 0.27);
    }
  } catch {
    /* audio indisponible : on s'en passe */
  }
}

/** Deux notes qui montent (à vous, début), trois qui descendent (fin). */
const playChime = (kind) => playNotes(kind === 'end' ? [[784, 0], [659, 0.15], [523, 0.3]] : [[659, 0], [988, 0.15]]);
/** Un seul petit son : plus que 15 secondes. */
const playTick = () => playNotes([[1320, 0]], 0.08);

function toggleSound() {
  save(SOUND_KEY, !soundOn(), localStorage);
  if (soundOn()) {
    // Le clic est un geste : l'audio peut démarrer, et on fait entendre le son choisi.
    unlockAudio();
    playChime('turn');
  }
  render();
}

/**
 * Interrupteur du son : un nom fixe (« Son des alertes ») et son état (aria-pressed), lu et
 * dessiné. `attr` : data-action (salon) ou data-menu (menu « ⋯ »).
 */
function soundButton(attr = 'data-action') {
  return `<button type="button" class="btn btn--toggle" ${attr}="sound" aria-pressed="${soundOn()}"><span>Son des alertes</span><span class="switch" aria-hidden="true"></span></button>`;
}

/** Notifications système : service worker et page sûre (https, ou le poste local). */
const notificationsSupported = () =>
  typeof window.Notification === 'function' && 'serviceWorker' in navigator && window.isSecureContext;

const notificationPermission = () => (notificationsSupported() ? Notification.permission : 'unsupported');

let workerReady = null;

/**
 * public/sw.js ne fait qu'une chose : ramener à la partie quand on touche la notification. Il
 * n'intercepte aucune requête et ne met rien en cache. Android refuse `new Notification()` :
 * on passe par le service worker (showNotification).
 */
function registerWorker() {
  if (!workerReady && notificationsSupported()) {
    workerReady = navigator.serviceWorker
      .register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      .catch(() => null);
  }
  return workerReady;
}

async function systemNotify(title, body) {
  if (!document.hidden || notificationPermission() !== 'granted') return;
  try {
    const registration = await registerWorker();
    const code = state.room?.code;
    await registration?.showNotification(title, {
      body,
      tag: 'lc-turn',
      renotify: true,
      icon: '/favicon.svg',
      data: { url: code ? `/?salon=${code}` : '/' },
    });
  } catch {
    /* notification refusée par le système : le titre clignote quand même */
  }
}

/** Bouton du salon et du menu : seul endroit où l'on demande l'accord du navigateur. */
function notifyButton() {
  if (notificationPermission() !== 'default') return '';
  return '<button type="button" class="btn" data-action="notify">Me prévenir quand c’est mon tour</button>';
}

function alertsHint() {
  const parts = [soundOn() ? 'Un son vous prévient quand c’est votre tour.' : 'Le son est coupé.'];
  const permission = notificationPermission();
  if (permission === 'granted') parts.push('Une notification s’affiche aussi quand la page est en arrière-plan.');
  else if (permission === 'denied') {
    parts.push('Les notifications sont bloquées pour ce site : vous pouvez les autoriser dans les réglages du navigateur.');
  } else if (permission === 'default') parts.push('Une notification peut aussi vous prévenir quand la page est en arrière-plan.');
  return parts.join(' ');
}

async function requestTurnNotifications() {
  if (!notificationsSupported()) return;
  let permission = Notification.permission;
  try {
    permission = await Notification.requestPermission();
  } catch {
    /* ancienne signature, ou demande impossible : on garde l'état connu */
  }
  if (permission === 'granted') {
    registerWorker();
    toast('C’est noté : une notification vous préviendra quand la page sera en arrière-plan.', 'success', 5000);
  } else if (permission === 'denied') {
    toast('Les notifications sont bloquées pour ce site. Vous pouvez les autoriser dans les réglages du navigateur.', 'info', 7000);
  }
  render();
  return permission;
}

let blinkTimer = null;

function setFavicon(href) {
  const link = $('#favicon');
  if (link && link.getAttribute('href') !== href) link.setAttribute('href', href);
}

/** Onglet en arrière-plan à mon tour : le titre alterne chaque seconde, l'icône a un point. */
function startBlink() {
  if (blinkTimer || !document.hidden) return;
  setFavicon(FAVICON_TURN);
  document.title = TITLE_TURN;
  let alternate = false;
  blinkTimer = setInterval(() => {
    alternate = !alternate;
    document.title = alternate ? TITLE_BLINK : TITLE_TURN;
  }, 1000);
}

/** Titre et icône habituels (le titre dit encore « À vous » tant que c'est mon tour). */
function stopBlink() {
  clearInterval(blinkTimer);
  blinkTimer = null;
  setFavicon(FAVICON);
  const title = isMyTurn() ? TITLE_TURN : TITLE;
  if (document.title !== title) document.title = title;
}

/** `kind` : 'turn' (la main revient), 'start' (la partie commence) ou 'end' (elle est finie). */
function notifyTurn(kind) {
  playChime(kind);
  const g = game();
  const code = state.room?.code;
  const where = code ? ` · Salon ${code}` : '';
  if (kind === 'turn') {
    const last = g?.history.at(-1);
    systemNotify('À vous de jouer', `${last ? describeEntry(last) : 'C’est votre tour.'}${where}`);
  } else if (kind === 'start') {
    const first = isMyTurn() ? 'À vous de jouer.' : `Au tour ${ofName(playerName(g?.currentPlayerId))}.`;
    systemNotify('La partie commence', `${first}${where}`);
  } else if (g) {
    systemNotify('Partie terminée', `${endTitle(state.room, g)}${where}`);
  }
  if (isMyTurn()) startBlink();
  // Vibration au doigt, page visible : Chrome la refuse avant tout geste sur la page.
  if (!document.hidden && coarsePointer() && navigator.userActivation?.hasBeenActive !== false) {
    try {
      navigator.vibrate?.(120);
    } catch {
      /* vibration indisponible */
    }
  }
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
  // Posée hors du curseur (lettre choisie puis case, ou glisser) : la flèche n'a plus de sens.
  state.cursor = null;
  state.typed = [];
  schedulePreview();
  render();
}

function returnTile(tileId, beforeId) {
  const placed = state.pending.find((p) => p.tileId === tileId);
  // Lettre écrite au curseur : le curseur revient sur sa case (l'effacement, au doigt).
  if (placed && state.cursor && state.typed.includes(tileId)) {
    state.cursor = { ...state.cursor, row: placed.row, col: placed.col };
  }
  state.pending = state.pending.filter((p) => p.tileId !== tileId);
  state.typed = state.typed.filter((id) => id !== tileId);
  if (beforeId !== undefined) moveInRack(tileId, beforeId);
  schedulePreview();
  render();
}

/**
 * Pose une lettre du chevalet au curseur, puis avance le curseur (lettre tapée au clavier, ou
 * touchée sur le chevalet). `letter` : lettre choisie pour un joker ; sans elle, on la demande.
 */
async function placeAtCursor(tile, letter = null) {
  if (!state.cursor || !tile) return;
  if (!cellFree(state.cursor.row, state.cursor.col)) {
    advanceCursor();
    if (!cellFree(state.cursor.row, state.cursor.col)) {
      toast('Plus de place dans ce sens.', 'info', 2000);
      return;
    }
  }
  let chosen = tile.letter === '?' ? letter : tile.letter;
  if (!chosen) {
    chosen = await pickBlankLetter();
    if (!chosen) return;
    // L'état a pu changer pendant le choix (coup adverse, fin de partie, autre lettre posée).
    const g = game();
    if (!rackTile(tile.id) || !g || g.status !== 'playing' || !state.cursor) return;
    if (state.pending.some((p) => p.tileId === tile.id) || !cellFree(state.cursor.row, state.cursor.col)) return;
  }
  state.pending.push({ tileId: tile.id, row: state.cursor.row, col: state.cursor.col, letter: chosen });
  state.typed.push(tile.id);
  state.selectedTileId = null;
  advanceCursor();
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
  // Mot écrit au curseur : le curseur revient sur sa première case, pour le récrire. Lettres
  // posées autrement : plus de curseur, on peut de nouveau choisir une lettre puis une case.
  const start = state.cursor && state.pending.find((p) => p.tileId === state.typed[0]);
  state.cursor = start ? { ...state.cursor, row: start.row, col: start.col } : null;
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
  // Une lettre encore en vol arrive tout de suite : le coup part tel qu'il est affiché.
  motion.finishFlights();
  const res = await send('game:play', { placements: placementsPayload() });
  if (res.ok) {
    // L'état du coup est déjà arrivé (le serveur l'envoie avant de répondre) : les lettres se
    // sont posées, il ne reste que le message et le coup préparé à vider.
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
    // Refus du serveur (pas une connexion perdue) : les lettres du tour font non de la tête.
    if (!res.local) motion.shake(document.querySelectorAll('#board .tile--pending'));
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
  placeFeedback(null, dialog);
  dialog.showModal();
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
      <p>Les cases encadrées multiplient le mot. Quand le plateau est petit (téléphone ou fenêtre étroite), les cases bonus portent ces codes : L pour lettre, M pour mot.</p>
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
        <li>Touchez une case pour y écrire, une deuxième fois pour écrire vers le bas, une troisième fois pour enlever le curseur.</li>
        <li class="kbd-hint">${KEYBOARD_HINT} <kbd>Espace</kbd> change de sens, <kbd>Retour arrière</kbd> efface, <kbd>Entrée</kbd> joue, <kbd>Échap</kbd> reprend tout.</li>
      </ul>
      <h3>Dictionnaire</h3>
      <p class="hint">Listes de mots libres : liste « Letterpress » (CC0), lexique Grammalecte (MPL 2.0), Morphalou 3.1 de l’ATILF (LGPL-LR) et Wiktionnaire, par ses contributeurs, extrait par kaikki.org (CC BY-SA 4.0). <a href="${SOURCES_URL}" target="_blank" rel="noopener noreferrer">Sources et licences<span class="sr-only"> (nouvel onglet)</span></a></p>
    </div>
    <div class="dialog__actions"><button class="btn btn--primary" value="ok">Fermer</button></div>
  </form>`);
}

/**
 * Menu « ⋯ » de la partie : sur téléphone, tout ce que la barre du haut n'affiche plus, et
 * partout le son, les notifications et le lien du salon. Les boutons qui ferment le menu
 * rendent leur valeur (form method="dialog") ; les réglages agissent sans le fermer.
 */
function showGameMenu() {
  const room = state.room;
  const g = room?.game;
  if (!g) return;
  const mine = g.players.find((p) => p.id === room.you);
  const canAct = Boolean(mine && !mine.resigned && g.status === 'playing');
  const link = `${location.origin}/?salon=${room.code}`;
  const unread = state.unread;
  const chatLabel = unread ? `Discussion (${unread} ${plural(unread, 'nouveau message', 'nouveaux messages')})` : 'Discussion';
  const facts = [
    ['Salon', room.code],
    ['Tour', String(g.turn)],
    ['Temps par tour', durationLabel(room.settings.turnSeconds)],
    ['Sac', `${g.bagCount} ${plural(g.bagCount, 'lettre', 'lettres')}`],
  ]
    .map(([term, value]) => `<div><dt>${esc(term)}</dt><dd>${esc(value)}</dd></div>`)
    .join('');
  const notify = notifyButton()
    ? '<button type="button" class="btn" data-menu="notify">Me prévenir quand c’est mon tour</button>'
    : '';
  const dialog = openDialog(
    `<form method="dialog" class="dialog__body menu">
      <h2 id="dialog-title" tabindex="-1" autofocus>Menu de la partie</h2>
      <dl class="menu__facts">${facts}</dl>
      <div class="menu__list">
        <button class="btn" value="chat">${esc(chatLabel)}</button>
        <button type="button" class="btn" data-menu="copy">Copier le lien du salon</button>
        ${soundButton('data-menu')}
        ${notify}
        <button class="btn" value="rules">Règles du jeu</button>
        ${
          canAct
            ? '<button class="btn btn--danger" value="resign">Abandonner la partie</button>'
            : '<button class="btn" value="leave">Quitter le salon</button>'
        }
      </div>
      <div class="dialog__actions"><button class="btn btn--primary" value="">Fermer</button></div>
    </form>`,
    {
      onClose: (value) => {
        if (value === 'chat') openChat();
        else if (value === 'rules') showRules();
        else if (value === 'resign') actions.resign();
        else if (value === 'leave') actions.leave();
      },
    },
  );
  const onMenuClick = async (event) => {
    const button = event.target.closest('[data-menu]');
    if (!button) return;
    const what = button.dataset.menu;
    if (what === 'copy') {
      copyLink(link);
    } else if (what === 'sound') {
      toggleSound();
      button.setAttribute('aria-pressed', String(soundOn()));
    } else if (what === 'notify') {
      const permission = await requestTurnNotifications();
      if (permission && permission !== 'default' && button.isConnected) {
        // Réponse donnée : le bouton n'a plus lieu d'être, le focus passe au son.
        const next = dialog.querySelector('[data-menu="sound"]');
        button.remove();
        focusQuietly(next);
      }
    }
  };
  dialog.addEventListener('click', onMenuClick);
  dialog.addEventListener('close', () => dialog.removeEventListener('click', onMenuClick), { once: true });
}

/** « Plus… » du bandeau sur petit écran : Échanger et Passer, avec leurs étapes habituelles. */
function showMoreActions() {
  const g = game();
  if (!g || !isMyTurn()) return;
  const canExchange = g.bagCount >= state.config.rackSize;
  openDialog(
    `<form method="dialog" class="dialog__body">
      <h2 id="dialog-title" tabindex="-1">Autres actions</h2>
      <div class="menu__list">
        <button class="btn" value="exchange" ${canExchange ? 'autofocus' : 'disabled'}>Échanger des lettres</button>
        ${
          canExchange
            ? ''
            : `<p class="hint">Il reste moins de ${state.config.rackSize} lettres dans le sac : l’échange n’est plus possible.</p>`
        }
        <button class="btn" value="pass" ${canExchange ? '' : 'autofocus'}>Passer mon tour</button>
      </div>
      <div class="dialog__actions"><button class="btn" value="">Annuler</button></div>
    </form>`,
    {
      onClose: (value) => {
        if (!value) return;
        if (!isMyTurn()) {
          toast('Ce n’est plus votre tour.', 'info');
          return;
        }
        if (value === 'exchange') actions.exchange();
        else if (value === 'pass') actions.pass();
      },
    },
  );
}

async function copyLink(link) {
  try {
    await navigator.clipboard.writeText(link);
    toast('Lien copié. Collez-le dans un message à vos amis.', 'success');
  } catch {
    toast(`Copiez ce lien : ${link}`, 'info', 8000);
  }
}

// ---------- Actions ----------

const actions = {
  create(el) {
    submitHome(el.form, 'create');
  },
  join(el) {
    submitHome(el.form, 'join');
  },
  solo(el) {
    submitHome(el.form, 'solo');
  },
  async 'add-bot'() {
    const level = $('#bot-level')?.value ?? preferredLevel();
    save(LEVEL_KEY, level, localStorage);
    const res = await send('room:add-bot', { level });
    if (!res.ok) toast(res.error, 'error');
  },
  async 'remove-bot'(el) {
    const res = await send('room:remove-bot', { botId: el.dataset.botId });
    if (!res.ok) toast(res.error, 'error');
    // Le bouton a disparu avec la place : le focus va au bouton d'ajout, toujours là.
    else focusQuietly($('[data-action="add-bot"]'));
  },
  async rematch() {
    const res = await send('room:rematch');
    if (!res.ok) toast(res.error, 'error');
  },
  'check-word'(el) {
    // L'onglet s'ouvre avec le mot déjà saisi : checkWord le dessine (sans reprendre l'ancien
    // contenu du champ, qui n'était pas à l'écran).
    state.tab = 'dico';
    checkWord(el.dataset.word);
    focusQuietly($('#tab-dico'));
  },
  /** Depuis la carte « Partie introuvable » : même pseudo, nouveau salon. */
  'create-again'() {
    submitHome($('#home-form'), 'create');
  },
  'lost-dismiss'() {
    state.lostRoom = null;
    render();
    focusQuietly($('#name'));
  },
  'retry-resume'() {
    resumeAttempts = 0;
    if (state.session) resume(state.session.code, state.session.token, { auto: true });
  },
  'go-home'() {
    // La place reste proposée à l'accueil (« Reprendre ma place »).
    forgetSession({ keepPlace: true });
    state.resumeFailed = false;
    render();
  },
  'invite-dismiss'() {
    state.invite = null;
    setUrl(null);
    render();
    focusQuietly($('#name'));
  },
  'invite-refresh'() {
    if (!state.invite) return;
    state.invite = { code: state.invite.code, loading: true };
    render();
    peekInvite();
  },
  'game-menu': showGameMenu,
  more: showMoreActions,
  sound: toggleSound,
  notify: requestTurnNotifications,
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
  'copy-link'(el) {
    copyLink(el.dataset.link);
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
  // Clic ou toucher (detail > 0) : les lettres déplacées y vont en mouvement. Au clavier, ou
  // par el.click() (detail 0), tout change sur place, sans mouvement.
  const gesture = event.detail > 0;
  const actionEl = event.target.closest('[data-action]');
  if (actionEl && !actionEl.disabled) {
    const action = actionEl.dataset.action;
    if (gesture && action === 'shuffle') motion.arm({ rack: true });
    // « Reprendre » : la dernière lettre posée rentre la première.
    if (gesture && action === 'recall') motion.arm({ ids: state.pending.map((p) => p.tileId).reverse(), stagger: motion.DUR.recallStep });
    actions[action]?.(actionEl, event);
    return;
  }
  const g = game();
  if (!g || g.status !== 'playing') return;
  const mine = g.players.find((p) => p.id === me());
  if (!mine || mine.resigned) return;

  const rackTileEl = event.target.closest('.tile--rack');
  if (rackTileEl) {
    const id = rackTileEl.dataset.tileId;
    // La lettre touchée et celle qui était choisie (qui redescend), ou celle posée au curseur.
    if (gesture) motion.arm({ ids: [id, state.selectedTileId] });
    if (state.exchange) {
      if (state.exchange.has(id)) state.exchange.delete(id);
      else state.exchange.add(id);
    } else if (state.cursor && !state.selectedTileId) {
      // Une case a été touchée d'abord : les lettres touchées s'écrivent à la suite.
      placeAtCursor(rackTile(id));
      return;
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
      // Une lettre choisie prend la place (l'autre rentre au chevalet) ; sinon celle-ci rentre.
      if (gesture) motion.arm({ ids: [state.selectedTileId, pend.tileId] });
      if (state.selectedTileId) placeTile(state.selectedTileId, row, col);
      else returnTile(pend.tileId);
      return;
    }
    if (g.board[row][col]) return;
    if (state.selectedTileId) {
      if (gesture) motion.arm({ ids: [state.selectedTileId] });
      placeTile(state.selectedTileId, row, col);
      return;
    }
    const same = state.cursor && state.cursor.row === row && state.cursor.col === col;
    // Troisième toucher sur la même case (après « vers la droite » puis « vers le bas ») : le
    // curseur s'en va. Le plateau garde le focus.
    if (same && !state.cursor.horizontal && state.typed.length === 0) {
      state.cursor = null;
      state.typed = [];
      render();
      focusQuietly($('#board'));
      return;
    }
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
  } else if (form.id === 'dico-form') {
    event.preventDefault();
    checkWord(form.elements.word.value);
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

/**
 * Entrée dans un champ de l'accueil : rejoindre si un code complet est saisi, sinon l'action
 * principale affichée (jouer contre l'ordinateur), sinon créer. L'invitation dit elle-même ce
 * que fait son bouton principal (data-intent).
 */
function homeIntent(form) {
  if (form.dataset.intent) return form.dataset.intent;
  if (cleanCode(form.elements.code.value).length === 5) return 'join';
  return form.querySelector('.btn--primary')?.dataset.action === 'solo' ? 'solo' : 'create';
}

/**
 * Entrée refusée depuis une invitation : la page d'invitation passe dans l'état qui convient
 * (partie lancée, salon complet ou fermé) au lieu d'un message passager. Renvoie true si c'est
 * le cas.
 */
function inviteRefused(res) {
  const invite = state.invite;
  if (!invite || invite.loading) return false;
  if (res.reason === 'salon-introuvable') state.invite = { code: invite.code, missing: true };
  else if (/déjà commencé/.test(res.error ?? '')) state.invite = { ...invite, status: 'playing' };
  else if (/complet/.test(res.error ?? '')) state.invite = { ...invite, full: true };
  else return false;
  render();
  focusQuietly($('#app h1'));
  return true;
}

async function submitHome(form, intent) {
  if (homeBusy || !form) return;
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
    } else if (intent === 'solo') {
      const level = form.elements.level?.value ?? preferredLevel();
      save(LEVEL_KEY, level, localStorage);
      res = await send('room:solo', { name, level });
    } else {
      res = await send('room:create', { name });
    }
  } finally {
    homeBusy = false;
  }
  if (res.ok) {
    rememberSession(res);
    render();
  } else if (!(intent === 'join' && inviteRefused(res))) {
    toast(res.error, 'error');
  }
}

function onChange(event) {
  if (event.target.id === 'turn-seconds') {
    send('room:settings', { turnSeconds: Number(event.target.value) }).then((res) => {
      if (!res.ok) toast(res.error, 'error');
    });
  }
  if (event.target.id === 'word-check') {
    send('room:settings', { wordCheck: event.target.value === 'oui' }).then((res) => {
      if (!res.ok) toast(res.error, 'error');
    });
  }
  // Le niveau choisi est retenu sur l'appareil pour la fois suivante.
  if (event.target.id === 'bot-level' || event.target.id === 'solo-level') save(LEVEL_KEY, event.target.value, localStorage);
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

/** Lettre tapée au clavier : la lettre du chevalet, sinon un joker qui la prend. */
function typeLetter(letter) {
  const g = game();
  if (!state.cursor || !g) return;
  const used = new Set(state.pending.map((p) => p.tileId));
  const available = state.rackOrder.map((id) => g.rack.find((t) => t.id === id)).filter((t) => t && !used.has(t.id));
  const tile = available.find((t) => t.letter === letter) ?? available.find((t) => t.letter === '?');
  if (!tile) {
    toast(`Vous n’avez pas de ${letter} sur votre chevalet.`, 'error', 2000);
    return;
  }
  placeAtCursor(tile, letter);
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
  // Au doigt, la lettre glissée monte au-dessus du doigt, qui cacherait sinon la case visée.
  const touch = event.pointerType !== 'mouse';
  const cellWidth = $('.cell')?.getBoundingClientRect().width ?? 30;
  drag = {
    tileId: el.dataset.tileId,
    from: el.dataset.drag,
    startX: event.clientX,
    startY: event.clientY,
    source: el,
    /** Boîte de la lettre au départ : la lettre glissée part de sa taille. */
    sourceRect: el.getBoundingClientRect(),
    ghost: null,
    over: null,
    lift: touch ? TOUCH_LIFT : 0,
    cellWidth,
    size: Math.round(Math.min(54, Math.max(36, cellWidth * 1.6))),
  };
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', cancelDrag);
}

/**
 * Où vise le glisser. À la souris, sous le pointeur. Au doigt, la case visée est au-dessus du
 * doigt (`lift`), qui la cacherait sinon ; près du haut du plateau, le point visé reste sur la
 * première ligne tant que le doigt est sur le plateau. Sans case visée, le chevalet compte sous
 * le doigt lui-même : on y range une lettre comme on la poserait sur une table.
 */
function dropTarget(current, x, y) {
  const under = document.elementFromPoint(x, y);
  let aimY = y - current.lift;
  if (current.lift) {
    const board = $('#board')?.getBoundingClientRect();
    const first = $('#cell-0-0')?.getBoundingClientRect();
    if (board && first && y >= board.top && y <= board.bottom && x >= board.left && x <= board.right) {
      aimY = Math.max(aimY, first.top + 1);
    }
  }
  const aimed = current.lift ? document.elementFromPoint(x, aimY) : under;
  const cell = aimed?.closest('#board .cell') ?? null;
  const rack = cell ? null : (under?.closest('#rack') ?? null);
  return { cell, rack, under, aimY };
}

function onPointerMove(event) {
  if (!drag) return;
  if (!drag.ghost) {
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
    const tile = rackTile(drag.tileId);
    if (!tile) return cancelDrag();
    const letter = drag.from === 'board' ? state.pending.find((p) => p.tileId === drag.tileId)?.letter : tile.letter;
    const holder = document.createElement('div');
    holder.innerHTML = tileHtml(letter ?? '?', { blank: tile.letter === '?', classes: `drag-ghost ${drag.lift ? 'drag-ghost--lifted' : ''}` });
    drag.ghost = holder.firstElementChild;
    // Taille réglée par CSSOM (les attributs style sont bloqués par la politique de sécurité).
    drag.ghost.style.setProperty('--ghost', `${drag.size}px`);
    document.body.append(drag.ghost);
    drag.source.classList.add('is-dragging');
    // La lettre se soulève (taille et inclinaison seulement : left et top suivent le pointeur).
    motion.lift(drag.ghost, { touch: drag.lift > 0, from: (drag.sourceRect.width || drag.size) / drag.size });
  }
  event.preventDefault();
  const { cell: target, aimY } = dropTarget(drag, event.clientX, event.clientY);
  // Au doigt, la lettre flotte juste au-dessus de la case visée, sans la couvrir : son bas est
  // à plus d'une case du point visé, où qu'il tombe dans la case.
  const top = drag.lift ? aimY - drag.cellWidth - 4 - drag.size / 2 : event.clientY;
  drag.ghost.style.left = `${event.clientX}px`;
  drag.ghost.style.top = `${top}px`;
  if (target !== drag.over) {
    drag.over?.classList.remove('cell--drop');
    drag.over = target;
    drag.over?.classList.add('cell--drop');
  }
}

function onPointerUp(event) {
  const current = drag;
  // Lue avant de retirer la lettre glissée : la lettre lâchée part de là.
  const ghostRect = current?.ghost?.getBoundingClientRect() ?? null;
  cleanupDrag();
  if (!current?.ghost) {
    // Simple appui : le clic qui suit fait son propre rendu ; sinon on rattrape un rendu différé.
    if (renderDeferred) setTimeout(() => renderDeferred && render(), 0);
    return;
  }
  suppressClickUntil = Date.now() + 300;
  const id = current.tileId;
  const origin = { [id]: ghostRect };
  const { cell, rack, under } = dropTarget(current, event.clientX, event.clientY);
  if (cell) {
    const row = Number(cell.dataset.row);
    const col = Number(cell.dataset.col);
    if (!game().board[row][col]) {
      // Lâchée sur une case libre : elle s'y pose (une lettre du tour déjà là rentre).
      const occupant = state.pending.find((p) => p.row === row && p.col === col && p.tileId !== id);
      motion.arm({ ids: [id, occupant?.tileId], origin });
      placeTile(id, row, col);
      return;
    }
  }
  if (rack) {
    // Rangée sur le chevalet : elle glisse à sa place, ses voisines s'écartent.
    const before = under.closest('[data-tile-id]')?.dataset.tileId ?? null;
    motion.arm({ ids: [id], rack: true, origin });
    returnTile(id, before);
    return;
  }
  // Lâchée ailleurs : elle retourne d'où elle venait.
  motion.arm({ ids: [id], origin });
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
  // Le premier affichage ne bouge pas : les mouvements reprennent deux images après (release).
  motion.hold();
  try {
    const res = await fetch('/api/config');
    state.config = await res.json();
  } catch {
    $('#app').innerHTML = '<p class="loading">Impossible de joindre le serveur. Rechargez la page.</p>';
    return;
  }
  state.session = load(SESSION_KEY, sessionStorage);
  // Lien d'invitation sans place connue pour ce salon : la page d'invitation, en attendant la
  // réponse du serveur (qui est là, la partie a-t-elle commencé ?).
  const invited = urlRoomCode();
  if (invited && !state.session && !(load(PLACES_KEY, localStorage) ?? {})[invited]) {
    state.invite = { code: invited, loading: true };
  }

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
  // Premier geste sur la page : l'audio des alertes peut démarrer (règle des navigateurs).
  document.addEventListener('pointerdown', unlockAudio, { capture: true, passive: true });
  document.addEventListener('keydown', unlockAudio, { capture: true });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) stopBlink();
  });
  // Accord déjà donné : le service worker des notifications est prêt pour le prochain tour.
  if (notificationPermission() === 'granted') registerWorker();
  // Passage d'une mise en page à l'autre (rotation, fenêtre redimensionnée).
  phoneLayout.addEventListener('change', () => render());
  setInterval(updateTimer, 500);

  socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect', () => {
    state.connected = true;
    state.connectError = null;
    resumeAttempts = 0;
    if (state.session) {
      resume(state.session.code, state.session.token, { auto: true });
    } else {
      // Rien à reprendre : le bandeau de mise à jour n'a plus de raison d'être.
      state.restarting = false;
      if (state.invite?.loading) peekInvite();
      motion.release();
    }
    renderBanner();
  });
  socket.on('disconnect', (reason) => {
    // Pendant la coupure et jusqu'à la reprise, l'écran change sans mouvement.
    motion.hold();
    state.connected = false;
    // Fermeture voulue par le serveur : la même place vient d'être ouverte dans un autre onglet
    // (le plus ancien laisse sa place). Pas de reconnexion ni de reprise automatique ici.
    if (reason === 'io server disconnect') state.kicked = true;
    renderBanner();
  });
  // Connexion refusée par le serveur (trop de connexions depuis ce réseau) : le client ne
  // réessaie pas de lui-même, on le relance un peu plus tard. Les pannes réseau, elles, sont
  // réessayées par socket.io et gardent le bandeau habituel.
  socket.on('connect_error', (error) => {
    if (!error?.data?.reason) return;
    state.connectError = error.message;
    renderBanner();
    clearTimeout(connectRetryTimer);
    connectRetryTimer = setTimeout(() => {
      if (!socket.connected && !state.kicked) socket.connect();
    }, CONNECT_RETRY_MS);
  });
  // Le serveur va redémarrer (mise à jour) : la partie est sauvegardée et reprendra seule.
  socket.on('serveur:arret', () => {
    state.restarting = true;
    renderBanner();
  });
  socket.on('state', onState);
  render();
  motion.release();
}

boot();
