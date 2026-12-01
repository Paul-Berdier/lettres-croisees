// Mouvements : ce qui bouge pour dire ce qui se passe (coup adverse, lettres posées, mot refusé,
// sept lettres, main qui passe, notifications, fin de partie), et tout ce qui ne doit jamais
// bouger (premier affichage, reprise, reconnexion, rendu sans rapport, mouvements réduits).
// Les mouvements sont lus dans le journal de recordMotion (helpers.js) et dans
// document.getAnimations().
import { test, expect, currentPage, rackLetters, rackLabels, cell, captureSocket, motionLog, dragTo } from './helpers.js';

const isPhone = (testInfo) => testInfo.project.name === 'Pixel 7';
const otherOf = (pages, me) => pages.find((page) => page !== me);

/** Propriétés permises dans les images clés : rien qui relance la mise en page. */
const ALLOWED = new Set(['translate', 'scale', 'rotate', 'opacity', 'offset', 'easing']);

const ours = (log) => log.filter((e) => e.kind === 'waapi' && e.id.startsWith('lc-'));
const waapi = (log, id) => ours(log).filter((e) => e.id === id);
/** Ordonnée d'une translation « 0px 6px ». */
const yOf = (translate) => parseFloat(String(translate).split(/\s+/)[1] ?? '0');
const xOf = (translate) => parseFloat(String(translate).split(/\s+/)[0] ?? '0');

// Tout ce que lit un test est gardé, puis vérifié contre le budget à la fin du test.
let seen = [];
test.beforeEach(() => {
  seen = [];
});
test.afterEach(() => expectWithinBudget(seen));

/** Lit (et vide) le journal d'une page ; tout passe ensuite au contrôle du budget. */
async function read(page) {
  const log = await motionLog(page);
  seen.push(...log);
  return log;
}

/** Lit le journal jusqu'à ce que `check(entrées lues)` soit vrai ; renvoie tout ce qui a été lu. */
async function until(page, check, { timeout = 5_000 } = {}) {
  const log = [];
  await expect
    .poll(
      async () => {
        log.push(...(await read(page)));
        return check(log);
      },
      { timeout },
    )
    .toBe(true);
  return log;
}

/** Budget : moins de 500 ms délai compris (1,2 s pour la fête), transform et opacité seulement. */
function expectWithinBudget(log) {
  for (const e of ours(log)) {
    const total = e.delay + e.duration;
    if (e.id.startsWith('lc-burst')) expect(total, `${e.id} : délai + durée`).toBeLessThanOrEqual(1200);
    else expect(total, `${e.id} : délai + durée`).toBeLessThan(500);
    for (const prop of e.props) expect(ALLOWED.has(prop), `${e.id} anime ${prop}`).toBe(true);
  }
}

/** Les mouvements sont permis (fin du premier affichage, de la reprise). */
const motionOn = (page) => expect(page.locator('html')).toHaveAttribute('data-motion', 'on');

/** Mouvements « lc- » encore en cours dans la page. */
const running = (page) => page.evaluate(() => document.getAnimations().filter((a) => String(a.id).startsWith('lc-')).length);

/** Identifiant du joueur de la page (sa ligne de scores porte « (vous) »). */
const myId = (page) =>
  page.evaluate(() => [...document.querySelectorAll('.carnet li')].find((li) => li.textContent.includes('(vous)'))?.dataset.playerId);

/** Deux lettres au centre, au clavier, puis « Jouer ». */
async function playAtCenter(page, count = 2) {
  const letters = await rackLetters(page);
  await cell(page, 7, 7).click();
  for (const letter of letters.slice(0, count)) await page.keyboard.press(letter);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
}

/** Les sept lettres du chevalet sur la ligne du centre, de la case (7, 4) : +50. */
async function typeBingo(page) {
  const labels = await rackLabels(page);
  const letters = labels.filter((label) => !/^joker/i.test(label)).map((label) => label.match(/^([A-Z])/)[1]);
  // Chaque joker prend une lettre absente des autres : la frappe ne le confond avec aucune.
  const absent = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter((letter) => !letters.includes(letter));
  const word = [...letters, ...absent.slice(0, labels.length - letters.length)];
  await cell(page, 7, 4).click();
  for (const letter of word) await page.keyboard.press(letter);
  await expect(page.locator('.preview--ok')).toContainText('+50');
}

/**
 * Suit le compteur du score dans la page : sa valeur au départ, à +50 ms du début du compte,
 * puis 600 ms plus tard, et le texte lu (.sr-only) de la même ligne. Pour ne pas dépendre de la
 * charge de la machine, le mouvement est arrêté à +50 ms le temps de lire le nombre affiché
 * (le compteur suit l'horloge du mouvement), puis il repart.
 */
const sampleCount = () =>
  new Promise((resolve) => {
    const start = performance.now();
    const nextFrame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
    const follow = async (anim) => {
      const el = anim.effect.target;
      const row = el.closest('[data-player-id]');
      const { delay } = anim.effect.getTiming();
      const look = () => ({ text: el.textContent, sr: [...row.querySelectorAll('.sr-only')].at(-1)?.textContent ?? '' });
      const first = look();
      anim.pause();
      anim.currentTime = delay + 50;
      await nextFrame();
      await nextFrame();
      const mid = look();
      anim.play();
      setTimeout(() => resolve({ first, mid, final: el.textContent, cls: el.className, player: row.dataset.playerId }), 600);
    };
    const find = () => {
      const anim = document.getAnimations().find((a) => a.id === 'lc-count');
      if (anim) follow(anim);
      else if (performance.now() - start > 10_000) resolve(null);
      else requestAnimationFrame(find);
    };
    find();
  });

/**
 * État fabriqué (côté client seulement) : un adversaire pose une lettre sur `cells`. Sert à
 * couvrir une case « mot ×3 », hors de portée d'un premier coup. Demande captureSocket.
 */
const injectOpponentMove = (page, cells) =>
  page.evaluate((cells) => {
    const view = structuredClone(window.__lastState);
    const g = view.game;
    const opponent = g.players.find((p) => p.id !== view.you);
    for (const { row, col } of cells) g.board[row][col] = { letter: 'E', blank: false, turn: g.turn };
    g.lastMove = cells;
    const n = (g.history.at(-1)?.n ?? 0) + 1;
    g.history.push({ n, turn: g.turn, type: 'play', playerId: opponent.id, words: [{ word: 'EE', score: 30 }], score: 30, bingo: false });
    opponent.score += 30;
    g.turn += 1;
    g.currentPlayerId = view.you;
    view.serverTime = Date.now();
    for (const listener of window.__socket.listeners('state')) listener(view);
  }, cells);

test('interrupteur : aucun mouvement au chargement, à la reprise ni pendant une coupure', async ({ openRoom, newPlayer }) => {
  const { host } = await openRoom({ record: true });
  const page = host.page;
  // La page est servie mouvements coupés : rien ne bouge avant la fin du premier affichage.
  expect(await (await page.request.get('/')).text()).toContain('<html lang="fr" data-motion="off">');
  // Au rechargement : le plateau repris s'affiche mouvements coupés, qui reviennent ensuite.
  await page.addInitScript(() => {
    window.__boardShownWith = null;
    new MutationObserver((records, observer) => {
      if (!document.getElementById('board')) return;
      window.__boardShownWith = document.documentElement.dataset.motion;
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await captureSocket(page);
  await motionOn(page);
  expect(await page.evaluate(() => window.__boardShownWith), 'premier rendu du plateau').toBe('off');
  expect(await page.evaluate(async () => (await import('/motion.js')).canAnimate())).toBe(true);

  await page.evaluate(() => window.__socket.disconnect());
  await expect(page.locator('html')).toHaveAttribute('data-motion', 'off');
  await page.evaluate(() => window.__socket.connect());
  await motionOn(page);
  expect(ours(await read(page)), 'aucun mouvement à la reprise').toEqual([]);

  // Mouvements réduits : jamais de mouvement joué par le script.
  const calm = await newPlayer('calme', { reducedMotion: 'reduce' });
  await calm.page.goto('/');
  await motionOn(calm.page);
  expect(await calm.page.evaluate(async () => (await import('/motion.js')).canAnimate())).toBe(false);
});

test('coup adverse : lettres en cascade, score qui compte, mot ×2 éclairé ; son propre coup se pose', async ({ openRoom }, testInfo) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  for (const page of pages) await motionOn(page);
  const moverId = await myId(mover);

  // Au clavier, les lettres se posent sans voler.
  const letters = await rackLetters(mover);
  await cell(mover, 7, 7).click();
  await mover.keyboard.press(letters[0]);
  await mover.keyboard.press(letters[1]);
  await expect(mover.locator('.preview--ok')).toBeVisible();
  for (const page of pages) await read(page);

  const sampling = observer.evaluate(sampleCount);
  await mover.locator('[data-action="play"]').click();
  const sample = await sampling;
  expect(sample, 'compteur du score chez l’adversaire').not.toBeNull();
  expect(sample.player).toBe(moverId);
  expect(sample.cls).toBe(isPhone(testInfo) ? 'chip__pts' : 'carnet__pts');
  const total = Number(sample.final);
  expect(total).toBeGreaterThanOrEqual(4);
  expect(Number(sample.first.text), 'le compte part de l’ancien score').toBe(0);
  expect(Number(sample.mid.text), 'à +50 ms, entre l’ancien et le nouveau score').toBeGreaterThan(0);
  expect(Number(sample.mid.text)).toBeLessThan(total);
  // Le texte lu a déjà le total : il n'est pas lu chiffre par chiffre.
  expect(sample.first.sr).toContain(`${total} points`);
  expect(sample.mid.sr).toContain(`${total} points`);
  // 600 ms après l'état : plus rien ne bouge.
  expect(await running(observer)).toBe(0);

  const seenByObserver = await read(observer);
  const poses = waapi(seenByObserver, 'lc-pose');
  expect(poses.map((e) => e.target.cell)).toEqual(['cell-7-7', 'cell-7-8']);
  expect(poses.map((e) => e.delay)).toEqual([0, 35]);
  for (const e of poses) {
    expect(e.duration).toBe(220);
    expect(e.target.cls).toContain('tile');
    expect(e.props.filter((p) => p !== 'offset').sort()).toEqual(['opacity', 'scale', 'translate']);
  }
  const counts = waapi(seenByObserver, 'lc-count');
  expect(counts.some((e) => e.target.player === moverId && e.target.cls === (isPhone(testInfo) ? 'chip__pts' : 'carnet__pts'))).toBe(true);
  const flashes = waapi(seenByObserver, 'lc-flash');
  expect(flashes).toHaveLength(1);
  expect(flashes[0].target).toMatchObject({ cell: 'cell-7-7' });
  expect(flashes[0].target.cls).toContain('cell-flash--MD');

  // Chez celui qui a joué : ses lettres se posent ensemble, sans la cascade de l'adversaire.
  const seenByMover = await read(mover);
  const settles = waapi(seenByMover, 'lc-settle');
  expect(settles.map((e) => e.target.cell).sort()).toEqual(['cell-7-7', 'cell-7-8']);
  expect(settles.every((e) => e.delay === 0)).toBe(true);
  expect(waapi(seenByMover, 'lc-pose')).toEqual([]);
  expect(waapi(seenByMover, 'lc-flash')).toHaveLength(1);

  await observer.waitForTimeout(400);
  for (const page of pages) await expect(page.locator('.cell-flash')).toHaveCount(0);
});

test('éclair : une case mot ×3 s’éclaire en garance, une case lettre jamais', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const first = await currentPage(pages);
  const second = otherOf(pages, first);
  const { premiums } = await (await first.request.get('/api/config')).json();

  // Premier coup au centre, puis une lettre posée sur une case « lettre » contre le mot.
  await playAtCenter(first);
  await expect(second.locator('.turn--mine')).toBeVisible();
  const spot = [
    [6, 7],
    [6, 8],
    [8, 7],
    [8, 8],
  ].find(([r, c]) => premiums[r][c] === 'LD' || premiums[r][c] === 'LT');
  for (const page of pages) await read(page);
  const [letter] = await rackLetters(second);
  await cell(second, ...spot).click();
  await second.keyboard.press(letter);
  await expect(second.locator('.preview--ok')).toBeVisible();
  await second.locator('[data-action="play"]').click();
  await expect(first.locator('.turn--mine')).toBeVisible();
  const posed = await until(first, (log) => waapi(log, 'lc-pose').length === 1);
  await second.waitForTimeout(400);
  expect(waapi([...posed, ...(await read(first))], 'lc-flash'), 'case lettre : pas d’éclair').toEqual([]);
  expect(waapi(await read(second), 'lc-flash'), 'case lettre : pas d’éclair').toEqual([]);

  // Coup adverse fabriqué sur une case « mot ×3 » (vérification côté client seulement).
  const page = second;
  await captureSocket(page);
  await motionOn(page);
  await read(page);
  const triple = [];
  premiums.forEach((row, r) => row.forEach((kind, c) => kind === 'MT' && triple.push({ row: r, col: c })));
  await injectOpponentMove(page, [triple[0]]);
  const [flash] = waapi(await until(page, (log) => waapi(log, 'lc-flash').length === 1), 'lc-flash');
  expect(flash.target.cell).toBe(`cell-${triple[0].row}-${triple[0].col}`);
  expect(flash.target.cls).toContain('cell-flash--MT');
  await expect(page.locator(`#cell-${triple[0].row}-${triple[0].col} .cell-flash__label`)).toHaveText('×3');
  await expect(page.locator('.cell-flash')).toHaveCount(0, { timeout: 1_000 });
});

test('la main passe : le joueur qui doit jouer s’éclaire, pas pour une discussion, un onglet ou un rechargement', async ({ openRoom }, testInfo) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  for (const page of pages) await motionOn(page);
  const observerId = await myId(observer);
  await read(observer);

  await playAtCenter(mover);
  await expect(observer.locator('.turn--mine')).toBeVisible();
  const glows = waapi(await until(observer, (log) => waapi(log, 'lc-glow').length >= 2), 'lc-glow');
  const list = isPhone(testInfo) ? 'chips' : 'carnet';
  expect(glows.some((e) => e.target.player === observerId && e.target.list?.includes(list)), `lueur sur la ligne (${list})`).toBe(true);
  expect(glows.some((e) => e.target.parent.includes('turn__who')), 'lueur sur « À vous de jouer »').toBe(true);
  expect(glows.every((e) => e.delay === 120 && e.duration === 360)).toBe(true);

  // Les ornements ne captent aucun clic.
  const pointer = await observer.evaluate(async () => {
    const layer = (await import('/motion.js')).fx();
    return [
      ['turn-glow', document.body],
      ['cell-flash', document.body],
      ['burst', layer],
      ['tile tile--flight', layer],
    ].map(([name, host]) => {
      const el = document.createElement('span');
      el.className = name;
      host.append(el);
      const value = getComputedStyle(el).pointerEvents;
      el.remove();
      return value;
    }).concat(getComputedStyle(layer).pointerEvents);
  });
  expect(pointer).toEqual(['none', 'none', 'none', 'none', 'none']);

  // Une discussion, un onglet, un rechargement : rien ne s'éclaire.
  await mover.locator('#tab-chat').click();
  await mover.locator('#chat-input').fill('Bien joué');
  await mover.locator('#chat-input').press('Enter');
  await expect(observer.locator('#toasts')).toContainText('Bien joué');
  await observer.locator('#tab-unseen').click();
  await observer.waitForTimeout(500);
  expect(waapi(await read(observer), 'lc-glow')).toEqual([]);
  await observer.reload();
  await motionOn(observer);
  await observer.waitForTimeout(300);
  expect(waapi(await read(observer), 'lc-glow')).toEqual([]);
});

for (const reducedMotion of ['no-preference', 'reduce']) {
  test(`chronomètre : il bat chaque seconde sous 15 s, jamais avant (${reducedMotion})`, async ({ openRoom }) => {
    const { host, guest } = await openRoom({ start: false, clock: true, record: true, reducedMotion });
    await host.page.locator('#turn-seconds').selectOption('60');
    await expect(guest.page.locator('.lobby')).toContainText('Temps par tour : 1 minute');
    await host.page.locator('[data-action="start"]').click();
    await expect(guest.page.locator('#board')).toBeVisible();
    const me = await currentPage([host.page, guest.page]);
    await motionOn(me);
    await me.waitForTimeout(1_200);
    expect(waapi(await read(me), 'lc-chrono'), 'au-dessus de 15 s').toEqual([]);

    // 46 s plus tard : sous 15 s, le chronomètre bat. (Le saut d'horloge fait aussi tomber la
    // connexion, que socket.io croit morte : la reprise qui suit remet le vrai temps restant.)
    await me.clock.fastForward('00:46');
    await me.clock.runFor(100);
    await expect(me.locator('#turn-timer')).toHaveClass(/timer--low/);
    const low = await me.locator('#turn-timer').evaluate((el) => el.classList.contains('timer--low'));
    for (let i = 0; i < 4; i++) {
      await me.clock.runFor(500);
      await me.waitForTimeout(100);
    }
    const pulses = waapi(await read(me), 'lc-chrono');
    if (reducedMotion === 'reduce') {
      expect(pulses).toEqual([]);
      expect(waapi(seen, 'lc-glow')).toEqual([]);
      expect(ours(seen)).toEqual([]);
      return;
    }
    expect(low).toBe(true);
    expect(pulses.length, 'pulsation sous 15 s').toBeGreaterThanOrEqual(1);
    // Une fois par seconde au plus.
    for (let i = 1; i < pulses.length; i++) expect(pulses[i].at - pulses[i - 1].at).toBeGreaterThanOrEqual(900);
    for (const e of pulses) {
      expect(e.target.id).toBe('turn-timer');
      expect(e.duration).toBe(280);
    }
  });
}

test('sept lettres : une gerbe sur les deux écrans, sans bloquer ni capter un clic', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  for (const page of pages) await motionOn(page);
  await typeBingo(mover);
  for (const page of pages) await read(page);

  const observerBurst = observer.evaluate(
    () =>
      new Promise((resolve) => {
        const start = performance.now();
        const look = () => {
          if (document.querySelector('.fx .burst')) resolve(true);
          else if (performance.now() - start > 8_000) resolve(false);
          else requestAnimationFrame(look);
        };
        look();
      }),
  );
  const clicked = Date.now();
  await mover.locator('[data-action="play"]').click();
  // Le centre de la gerbe : on y touche une case du plateau, pas le calque des mouvements.
  const hit = await mover.evaluate(
    () =>
      new Promise((resolve) => {
        const look = () => {
          const box = document.querySelector('.fx .burst');
          if (!box) return requestAnimationFrame(look);
          const { left, top } = box.getBoundingClientRect();
          const under = document.elementFromPoint(left, top);
          resolve({ cell: under?.closest('.cell')?.id ?? null, fx: Boolean(under?.closest('.fx')) });
        };
        look();
      }),
  );
  expect(hit.cell).toMatch(/^cell-7-/);
  expect(hit.fx).toBe(false);
  // Le chevalet répond pendant la fête.
  await mover.waitForTimeout(Math.max(0, 200 - (Date.now() - clicked)));
  const tile = mover.locator('.tile--rack').first();
  await tile.click();
  await expect(tile).toHaveAttribute('aria-pressed', 'true');

  expect(await observerBurst, 'gerbe chez l’adversaire').toBe(true);
  for (const page of pages) await expect(page.locator('.fx > *')).toHaveCount(0, { timeout: 1_400 });
  for (const page of pages) {
    const log = await read(page);
    expect(waapi(log, 'lc-burst')).toHaveLength(14);
    expect(waapi(log, 'lc-burst-label')).toHaveLength(1);
    for (const e of [...waapi(log, 'lc-burst'), ...waapi(log, 'lc-burst-label')]) {
      expect(e.target.fx).toBe(true);
      expect(e.delay + e.duration).toBeLessThanOrEqual(1200);
    }
  }
});

test('sept lettres, mouvements réduits : pas de gerbe, le message et l’historique le disent', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true, reducedMotion: 'reduce' });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  for (const page of pages) await motionOn(page);
  await typeBingo(mover);
  await mover.locator('[data-action="play"]').click();
  await expect(observer.locator('#toasts')).toContainText('(7 lettres !)');
  await expect(observer.locator('.history')).toContainText('7 lettres, +50');
  await expect(mover.locator('#toasts')).toContainText('dont 50 de bonus');
  for (const page of pages) {
    await expect(page.locator('.burst')).toHaveCount(0);
    expect(ours(await read(page))).toEqual([]);
  }
});

test('gestes : choisir, poser, reprendre, Reprendre, Échap et Mélanger', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const me = await currentPage([host.page, guest.page]);
  await motionOn(me);
  await read(me);
  const pressed = (id) => me.evaluate((id) => document.querySelector(`[data-tile-id="${id}"]`)?.getAttribute('aria-pressed'), id);

  // Choisir au clic : la lettre monte de 6 px, et elle est choisie tout de suite.
  const firstId = await me.locator('.tile--rack:not(.tile--blank)').first().getAttribute('data-tile-id');
  const tile = me.locator(`[data-tile-id="${firstId}"]`);
  await tile.click();
  expect(await pressed(firstId)).toBe('true');
  let log = await read(me);
  expect(waapi(log, 'lc-select')).toHaveLength(1);
  expect(yOf(waapi(log, 'lc-select')[0].keyframes[0].translate)).toBeCloseTo(6, 0);
  expect(waapi(log, 'lc-select')[0].duration).toBe(140);
  // Rendue par el.click() (programme) : sans mouvement. On attend d'abord la fin de la montée :
  // pendant elle, la lettre est encore à sa place d'avant et rien ne bougerait de toute façon.
  await expect.poll(() => running(me)).toBe(0);
  await me.evaluate((id) => document.querySelector(`[data-tile-id="${id}"]`).click(), firstId);
  expect(await pressed(firstId)).toBe('false');
  expect(ours(await read(me))).toEqual([]);
  // Au clavier (Entrée deux fois sur une lettre) : choisie puis rendue, sans mouvement.
  await tile.focus();
  await me.keyboard.press('Enter');
  expect(await pressed(firstId)).toBe('true');
  await me.keyboard.press('Enter');
  expect(await pressed(firstId)).toBe('false');
  expect(ours(await read(me)), 'clavier : aucun mouvement').toEqual([]);

  // Poser d'un clic : la lettre vole jusqu'à sa case, puis s'y pose avec un petit rebond.
  await tile.click();
  await cell(me, 7, 7).click();
  log = await until(me, (entries) => waapi(entries, 'lc-settle').length > 0);
  const [fly] = waapi(log, 'lc-fly');
  expect(fly.target.fx).toBe(true);
  expect(fly.target.cls).toContain('tile--flight');
  expect(fly.duration).toBe(240);
  expect(waapi(log, 'lc-fly-hide')[0].target).toMatchObject({ cell: 'cell-7-7' });
  expect(waapi(log, 'lc-fly-hide')[0].target.cls).toContain('tile--pending');
  const [settle] = waapi(log, 'lc-settle');
  expect(settle.target.cell).toBe('cell-7-7');
  expect(settle.duration).toBe(140);
  expect(settle.at).toBeGreaterThan(fly.at);
  await expect(me.locator('.fx > *')).toHaveCount(0);

  // Reprise d'un clic : elle rentre au chevalet (220 ms, sans rebond).
  await cell(me, 7, 7).locator('.tile--pending').click();
  await expect(me.locator('.tile--rack')).toHaveCount(7);
  await me.waitForTimeout(300);
  log = await read(me);
  expect(waapi(log, 'lc-fly')).toHaveLength(1);
  const back = waapi(log, 'lc-fly')[0];
  expect(back.duration).toBe(220);
  expect(Math.abs(xOf(back.keyframes[0].translate)) + Math.abs(yOf(back.keyframes[0].translate))).toBeGreaterThan(10);
  expect(waapi(log, 'lc-settle')).toEqual([]);

  // On peut reprendre une lettre pendant son vol : le clic passe à travers la copie qui vole.
  await tile.click();
  await cell(me, 7, 7).click();
  await me.waitForTimeout(50);
  await cell(me, 7, 7).locator('.tile--pending').click({ timeout: 2_000 });
  await expect(me.locator('.tile--rack')).toHaveCount(7);
  await me.waitForTimeout(300);
  await read(me);

  // Au clavier : aucun vol.
  const order = await rackLabels(me);
  const letters = await rackLetters(me);
  await cell(me, 7, 7).click();
  for (const letter of letters.slice(0, 3)) await me.keyboard.press(letter);
  await expect(me.locator('#board .tile--pending')).toHaveCount(3);
  expect(waapi(await read(me), 'lc-fly'), 'lettres tapées : aucun vol').toEqual([]);

  // « Reprendre » au clic : les trois lettres rentrent, la dernière posée la première.
  await me.locator('[data-action="recall"]').click();
  expect(await rackLabels(me), 'chevalet final tout de suite').toEqual(order);
  await me.waitForTimeout(350);
  log = await read(me);
  expect(
    waapi(log, 'lc-fly')
      .map((e) => e.delay)
      .sort((a, b) => a - b),
  ).toEqual([0, 20, 40]);
  expect(waapi(log, 'lc-fly').every((e) => e.duration === 220)).toBe(true);

  // Échap : tout revient d'un coup.
  await cell(me, 7, 7).click();
  for (const letter of letters.slice(0, 2)) await me.keyboard.press(letter);
  await me.keyboard.press('Escape');
  await expect(me.locator('#board .tile--pending')).toHaveCount(0);
  expect(waapi(await read(me), 'lc-fly'), 'Échap : aucun vol').toEqual([]);

  // Mélanger : seules les lettres qui changent de place bougent, et on peut toucher tout de suite.
  const ids = () => me.locator('#rack [data-tile-id]').evaluateAll((tiles) => tiles.map((t) => t.dataset.tileId));
  const before = await ids();
  await me.locator('[data-action="shuffle"]').click();
  const after = await ids();
  const moved = after.filter((id, i) => before[i] !== id);
  log = await read(me);
  const shuffles = waapi(log, 'lc-shuffle');
  expect(shuffles.map((e) => e.target.tile).sort()).toEqual([...moved].sort());
  expect(shuffles.every((e) => e.duration === 300 && e.delay === 0)).toBe(true);
  const target = me.locator('.tile--rack').nth(3);
  await target.click({ timeout: 2_000 });
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => running(me)).toBe(0);
  await me.evaluate(() => document.querySelector('.tile--rack[aria-pressed="true"]')?.click());
  await read(me);

  // Toucher une lettre pendant le mélange (à 50 ms) : le chevalet est redessiné, mais aucune
  // lettre ne saute à sa place ; chacune y glisse depuis là où elle est. Le mélange est arrêté
  // à 50 ms le temps du toucher (rien ne dépend de la charge de la machine), et chaque lettre
  // est mesurée juste avant et juste après le clic, dans la même tâche.
  const jump = await interruptShuffle(me, 3);
  expect(jump.slid, 'des lettres glissaient au moment du toucher').toBeGreaterThan(0);
  expect(jump.pressed, 'la lettre touchée est choisie').toBe('true');
  expect(jump.max, 'aucune lettre ne saute au toucher').toBeLessThan(1);
  await expect.poll(() => running(me)).toBe(0);
  await read(me);
  await me.evaluate(() => document.querySelector('.tile--rack[aria-pressed="true"]')?.click());

  // « Reprendre », puis Mélanger pendant le retour (à 80 ms) : les lettres qui volent vers le
  // chevalet continuent depuis là où elles sont, sans disparaître ni réapparaître ailleurs.
  for (const col of [0, 1, 2]) {
    await me.locator('.tile--rack:not(.tile--blank)').first().click();
    await cell(me, 0, col).click();
    await expect(cell(me, 0, col).locator('.tile--pending')).toHaveCount(1);
  }
  await expect.poll(() => running(me)).toBe(0);
  await read(me);
  const flights = await me.evaluate(
    () =>
      new Promise((resolve) => {
        const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        const clones = () =>
          [...document.querySelectorAll('.fx .tile--flight')].map((el) => {
            const r = el.getBoundingClientRect();
            return [r.left, r.top];
          });
        click(document.querySelector('[data-action="recall"]'));
        for (const anim of document.getAnimations()) {
          if (anim.id !== 'lc-fly') continue;
          anim.pause();
          anim.currentTime = 80;
        }
        requestAnimationFrame(() => {
          const was = clones();
          click(document.querySelector('[data-action="shuffle"]'));
          const now = clones();
          const gap = was.map(([x, y]) => Math.min(...now.map(([a, b]) => Math.max(Math.abs(a - x), Math.abs(b - y)))));
          resolve({ was: was.length, now: now.length, max: Math.max(...gap) });
        });
      }),
  );
  expect(flights.was, 'trois lettres en vol').toBe(3);
  expect(flights.now, 'toujours en vol après Mélanger').toBe(3);
  expect(flights.max, 'chaque lettre repart d’où elle était').toBeLessThan(1);
  await expect(me.locator('.fx > *')).toHaveCount(0);
  expect(await rackLabels(me)).toHaveLength(7);
});

/**
 * Mélanger, arrêter le mélange à 50 ms, puis cliquer (clic de souris, detail 1) sur la lettre
 * n° `index` du chevalet. Renvoie le plus grand écart d'une lettre du chevalet entre juste
 * avant et juste après le clic, le nombre de lettres qui glissaient, et l'état de la lettre.
 */
const interruptShuffle = (page, index) =>
  page.evaluate(
    (index) =>
      new Promise((resolve) => {
        const rack = () => document.getElementById('rack');
        const rects = () =>
          Object.fromEntries([...rack().querySelectorAll('[data-tile-id]')].map((el) => [el.dataset.tileId, el.getBoundingClientRect()]));
        const click = (el) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        click(document.querySelector('[data-action="shuffle"]'));
        const slides = document.getAnimations().filter((anim) => anim.id === 'lc-shuffle');
        for (const anim of slides) {
          anim.pause();
          anim.currentTime = 50;
        }
        requestAnimationFrame(() => {
          const tile = rack().querySelectorAll('.tile--rack')[index];
          const id = tile.dataset.tileId;
          const was = rects();
          click(tile);
          const now = rects();
          const moves = Object.keys(now)
            .filter((key) => key in was)
            .map((key) => Math.max(Math.abs(now[key].left - was[key].left), Math.abs(now[key].top - was[key].top)));
          resolve({ max: Math.max(...moves), slid: slides.length, pressed: document.querySelector(`[data-tile-id="${id}"]`).getAttribute('aria-pressed') });
        });
      }),
    index,
  );

test('glisser : la lettre se soulève, plus droite au doigt', async ({ openRoom }, testInfo) => {
  const { host, guest } = await openRoom({ record: true });
  const me = await currentPage([host.page, guest.page]);
  await motionOn(me);
  await read(me);
  const tile = me.locator('.tile--rack:not(.tile--blank)').first();
  if (isPhone(testInfo)) {
    const from = await tile.boundingBox();
    const to = await cell(me, 8, 7).boundingBox();
    const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
    const finger = { x: to.x + to.width / 2, y: to.y + to.height / 2 + 56 };
    const cdp = await me.context().newCDPSession(me);
    const touch = (type, point) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [] });
    await touch('touchStart', start);
    for (let i = 1; i <= 10; i++) {
      await touch('touchMove', { x: start.x + ((finger.x - start.x) * i) / 10, y: start.y + ((finger.y - start.y) * i) / 10 });
    }
    await touch('touchEnd');
    await cdp.detach();
  } else {
    await dragTo(me, tile, cell(me, 8, 7));
  }
  await expect(cell(me, 8, 7).locator('.tile--pending')).toBeVisible();
  const log = await until(me, (entries) => waapi(entries, 'lc-settle').length > 0);
  const lifts = waapi(log, 'lc-lift');
  expect(lifts).toHaveLength(1);
  expect(lifts[0].target.cls).toContain('drag-ghost');
  expect(lifts[0].fill).toBe('forwards');
  expect(lifts[0].keyframes.at(-1)).toMatchObject(isPhone(testInfo) ? { scale: '1.04', rotate: '0deg' } : { scale: '1.06', rotate: '-2deg' });
  // Lâchée sur la case : elle part de la lettre glissée et s'y pose.
  expect(waapi(log, 'lc-fly')).toHaveLength(1);
  expect(waapi(log, 'lc-settle').map((e) => e.target.cell)).toEqual(['cell-8-7']);
});

test('mot refusé : les lettres du tour font non de la tête, pas sans réponse du serveur ni sans connexion', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const me = await currentPage([host.page, guest.page]);
  await captureSocket(me);
  await motionOn(me);
  const [letter] = await rackLetters(me);
  await cell(me, 0, 0).click();
  await me.keyboard.press(letter);
  await read(me);
  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--error')).toBeVisible();
  await me.waitForTimeout(350);
  const shakes = waapi(await read(me), 'lc-shake');
  expect(shakes).toHaveLength(1);
  expect(shakes[0].target.cell).toBe('cell-0-0');
  expect(shakes[0].target.cls).toContain('tile--pending');
  expect(shakes[0].duration).toBe(320);
  await expect(cell(me, 0, 0).locator('.tile--pending')).toHaveCount(1);

  // Connecté, mais le serveur ne répond pas à temps : le message le dit, le coup n'y est pour
  // rien. Les mouvements restent permis (pas de coupure) : seule la règle « refus du serveur
  // seulement » empêche ici les lettres de bouger.
  await expect.poll(() => running(me)).toBe(0);
  await me.evaluate(() => {
    window.__socket.timeout = () => ({ emit: (event, payload, ack) => setTimeout(() => ack(new Error('délai dépassé')), 0) });
  });
  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--error').last()).toHaveText('Le serveur ne répond pas. Réessayez.');
  await expect(me.locator('html')).toHaveAttribute('data-motion', 'on');
  await me.waitForTimeout(350);
  expect(waapi(await read(me), 'lc-shake'), 'délai dépassé : aucun mouvement').toEqual([]);
  await me.evaluate(() => delete window.__socket.timeout);

  // Connexion coupée : le message le dit, le coup n'y est pour rien.
  await me.evaluate(() => window.__socket.disconnect());
  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--error').last()).toHaveText('Connexion au serveur perdue, nouvelle tentative en cours.');
  await me.waitForTimeout(350);
  expect(waapi(await read(me), 'lc-shake')).toEqual([]);
});

test('notifications : elles entrent et sortent en douceur, sans rejouer leur arrivée dans une boîte', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const me = await currentPage([host.page, guest.page]);
  await motionOn(me);
  const letters = await rackLetters(me);
  // Le curseur au bord droit : la deuxième lettre n'a plus de place (« Plus de place dans ce sens. », 2 s).
  await cell(me, 7, 14).click();
  await read(me);
  await me.keyboard.press(letters[0]);
  await me.keyboard.press(letters[1]);
  const toast = me.locator('.toast', { hasText: 'Plus de place dans ce sens.' });
  await expect(toast).toBeVisible();
  let log = await read(me);
  expect(waapi(log, 'lc-toast-in')).toHaveLength(1);
  expect(waapi(log, 'lc-toast-in')[0].duration).toBe(180);

  // Les règles s'ouvrent et se ferment : la notification passe dans la boîte et en revient.
  await me.locator('.topbar [data-action="rules"]').click();
  await expect(me.locator('#dialog #toasts')).toHaveCount(1);
  await me.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await expect(me.locator('body > #toasts')).toHaveCount(1);
  log = await read(me);
  expect(waapi(log, 'lc-toast-in')).toEqual([]);
  expect(log.filter((e) => e.kind === 'animationstart')).toEqual([]);

  // À l'heure dite, elle s'en va, puis disparaît.
  const [out] = waapi(await until(me, (log) => waapi(log, 'lc-toast-out').length > 0, { timeout: 4_000 }), 'lc-toast-out');
  expect(out.duration).toBe(140);
  await expect(toast).toHaveCount(0, { timeout: 300 });
});

test('boîtes : elles s’ouvrent en fondu, se ferment sans bloquer le plateau', async ({ openRoom }) => {
  const { host } = await openRoom({ record: true });
  const page = host.page;
  await motionOn(page);
  await read(page);
  // Au ralenti (10 %, comme le panneau Animations de DevTools) : le fondu se voit à coup sûr,
  // et le plateau doit répondre pendant toute la sortie.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.1 });
  await page.locator('.topbar [data-action="rules"]').click();
  const fading = await page.evaluate(() =>
    document.getAnimations().some((a) => a instanceof CSSTransition && a.transitionProperty === 'opacity' && a.effect?.target?.id === 'dialog'),
  );
  expect(fading, 'fondu d’ouverture').toBe(true);
  await expect(page.locator('#dialog-title')).toBeFocused();
  await page.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await expect(page.locator('#dialog')).not.toHaveAttribute('open', '');
  await expect(page.locator('.topbar [data-action="rules"]')).toBeFocused();
  // Pendant le fondu de sortie, le plateau répond déjà.
  await cell(page, 7, 7).click({ timeout: 1_000 });
  await expect(cell(page, 7, 7)).toHaveClass(/cell--cursor/);
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await cdp.detach();
  const log = await read(page);
  expect(log.some((e) => e.kind === 'transitionrun' && e.name === 'opacity' && e.target?.id === 'dialog')).toBe(true);
});

test('boîtes, mouvements réduits : ni fondu ni transition', async ({ newPlayer }) => {
  const { page } = await newPlayer('calme', { reducedMotion: 'reduce', record: true });
  await page.goto('/');
  await motionOn(page);
  await read(page);
  await page.locator('[data-action="rules"]').click();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await expect(page.locator('#dialog')).not.toHaveAttribute('open', '');
  const log = await read(page);
  expect(log.filter((e) => e.kind === 'transitionrun' && e.target?.tag === 'dialog')).toEqual([]);
  expect(ours(log)).toEqual([]);
});

test('fin de partie : le classement se révèle du dernier au premier, une seule fois', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const page = host.page;
  await motionOn(page);
  await read(page);
  await guest.page.locator('[data-action="resign"]').click();
  await guest.page.locator('#dialog [value="ok"]').click();
  await expect(page.locator('#end-dialog')).toHaveAttribute('open', '');
  await expect(page.locator('#end-title')).toBeFocused();
  await page.waitForTimeout(450);
  const reveals = waapi(await read(page), 'lc-reveal');
  expect(reveals).toHaveLength(2);
  // Le premier (gagnant) arrive en dernier, (n − 1) × 80 ms après le dernier.
  expect(reveals.map((e) => e.delay)).toEqual([80, 0]);
  expect(reveals[0].target.cls).toContain('is-winner');
  expect(reveals[1].target.cls).toContain('is-out');
  expect(reveals.every((e) => e.duration === 240)).toBe(true);
  expect(reveals[0].props).toContain('scale');

  // « Voir le plateau » puis « Voir les résultats » : la boîte revient, sans rejouer le classement.
  await page.locator('#end-dialog [data-action="hide-end"]').click();
  await page.locator('[data-action="show-end"]').click();
  await expect(page.locator('#end-dialog')).toHaveAttribute('open', '');
  await page.waitForTimeout(300);
  expect(waapi(await read(page), 'lc-reveal')).toEqual([]);

  // Rechargée sur une partie finie : la boîte est là d'emblée, ni fondu ni classement rejoué.
  await page.reload();
  await expect(page.locator('#end-dialog')).toHaveAttribute('open', '');
  await motionOn(page);
  await page.waitForTimeout(300);
  const log = await read(page);
  expect(waapi(log, 'lc-reveal')).toEqual([]);
  expect(log.filter((e) => e.kind === 'transitionrun' && e.target?.tag === 'dialog')).toEqual([]);
  expect(await page.locator('#end-dialog .ranking li').evaluateAll((rows) => rows.map((li) => getComputedStyle(li).opacity))).toEqual(['1', '1']);
});

test('salon d’attente : chaque joueur qui arrive entre, une seule fois', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ start: false, record: true });
  const ids = (page) =>
    page.locator('.lobby__players li[data-player-id]').evaluateAll((rows) => rows.map((li) => ({ id: li.dataset.playerId, text: li.textContent })));
  const seats = await ids(host.page);
  const guestId = seats.find((seat) => seat.text.includes('Bruno')).id;
  const hostId = seats.find((seat) => seat.text.includes('Alice')).id;
  await host.page.waitForTimeout(300);
  let arrivals = waapi(await read(host.page), 'lc-arrive');
  expect(arrivals.map((e) => e.target.player)).toEqual([guestId]);
  expect(arrivals.some((e) => e.target.player === hostId)).toBe(false);
  // L'arrivant ne se voit pas arriver : sa première vue ne bouge pas.
  expect(waapi(await read(guest.page), 'lc-arrive')).toEqual([]);

  await host.page.locator('[data-action="add-bot"]').click();
  await expect(host.page.locator('.lobby__players li.is-bot')).toHaveCount(1);
  const botId = await host.page.locator('.lobby__players li.is-bot').getAttribute('data-player-id');
  await host.page.waitForTimeout(300);
  arrivals = waapi(await read(host.page), 'lc-arrive');
  expect(arrivals.map((e) => e.target.player)).toEqual([botId]);

  // Une discussion ne fait entrer personne.
  await guest.page.locator('#chat-input').fill('Salut');
  await guest.page.locator('#chat-input').press('Enter');
  await expect(host.page.locator('.chat__list')).toContainText('Salut');
  await host.page.waitForTimeout(300);
  expect(waapi(await read(host.page), 'lc-arrive')).toEqual([]);
});

test('rien ne rejoue : rechargement, discussion, onglet, son, mise en page', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  const REPLAY = new Set(['lc-pose', 'lc-glow', 'lc-count', 'lc-flash', 'lc-reveal', 'lc-settle', 'lc-burst']);
  const replayed = async (page) => ours(await read(page)).filter((e) => REPLAY.has(e.id));
  const quiet = async (page, what) => {
    await page.waitForTimeout(800);
    expect(await replayed(page), what).toEqual([]);
    // Seule une notification peut encore partir à son heure (celle de la discussion : 5 s).
    const moving = await page.evaluate(() =>
      document
        .getAnimations()
        .map((a) => a.id || a.constructor.name)
        .filter((id) => !id.startsWith('lc-toast')),
    );
    expect(moving, `${what} : plus rien ne bouge`).toEqual([]);
  };

  await playAtCenter(mover);
  await expect(observer.locator('.turn--mine')).toBeVisible();
  await observer.waitForTimeout(600);
  await read(observer);

  // Rechargement : la place reprise s'affiche telle quelle.
  await captureSocket(observer);
  await quiet(observer, 'rechargement');

  // Discussion, onglet, son, mise en page : rien ne rejoue.
  await mover.locator('#tab-chat').click();
  await mover.locator('#chat-input').fill('Oui');
  await mover.locator('#chat-input').press('Enter');
  await expect(observer.locator('#toasts')).toContainText('Oui');
  await quiet(observer, 'discussion');
  await observer.locator('#tab-history').click();
  await quiet(observer, 'onglet');
  await observer.locator('.topbar__menu').click();
  await observer.locator('#dialog [data-menu="sound"]').click();
  await observer.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await quiet(observer, 'son');
  await observer.setViewportSize({ width: 375, height: 740 });
  await observer.setViewportSize({ width: 768, height: 1000 });
  await quiet(observer, 'mise en page');
});

test('rien ne rejoue : un coup reçu pendant une coupure s’affiche d’un coup au retour', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const mover = await currentPage(pages);
  const observer = otherOf(pages, mover);
  await captureSocket(observer);
  await motionOn(observer);
  await observer.evaluate(() => window.__socket.disconnect());
  await expect(observer.locator('html')).toHaveAttribute('data-motion', 'off');
  await playAtCenter(mover);
  await read(observer);
  await observer.evaluate(() => window.__socket.connect());
  await expect(observer.locator('.turn--mine')).toBeVisible();
  await observer.waitForTimeout(800);
  expect(ours(await read(observer)).filter((e) => !e.id.startsWith('lc-toast')), 'coup reçu à la reconnexion').toEqual([]);
  expect(await observer.evaluate(() => document.getAnimations().filter((a) => !String(a.id).startsWith('lc-toast')).length)).toBe(0);
});

test('mouvements réduits : rien ne bouge, du chevalet à la fin de partie', async ({ openRoom }, testInfo) => {
  const { host, guest } = await openRoom({ record: true, reducedMotion: 'reduce' });
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);
  for (const page of pages) await motionOn(page);
  const still = async (what) => {
    for (const page of pages) {
      expect(ours(await read(page)), what).toEqual([]);
      expect(await page.evaluate(() => document.getAnimations().length), `${what} : aucune animation`).toBe(0);
    }
  };

  await me.locator('[data-action="shuffle"]').click();
  await still('Mélanger');
  // Une lettre posée au clic au centre, une autre tapée à sa droite.
  const letters = await rackLetters(me);
  await me.locator('.tile--rack:not(.tile--blank)').first().click();
  await cell(me, 7, 7).click();
  await expect(cell(me, 7, 7).locator('.tile--pending')).toHaveCount(1);
  await expect(me.locator('.fx > *')).toHaveCount(0);
  await cell(me, 7, 8).click();
  await me.keyboard.press(letters[1]);
  await expect(me.locator('#board .tile--pending')).toHaveCount(2);
  await still('poser');

  // Le score est final dès la première image (jamais compté).
  const scores = other.evaluate(
    (selector) =>
      new Promise((resolve) => {
        const values = new Set();
        const look = () => document.querySelectorAll(selector).forEach((el) => el.getClientRects().length && values.add(el.textContent));
        const observer = new MutationObserver(look);
        observer.observe(document.getElementById('app'), { subtree: true, childList: true, characterData: true });
        look();
        setTimeout(() => {
          observer.disconnect();
          resolve([...values]);
        }, 1_500);
      }),
    isPhone(testInfo) ? '.chip:not(.is-you) .chip__pts' : '.carnet li:not(:has(small)) .carnet__pts',
  );
  await expect(me.locator('.preview--ok')).toBeVisible();
  await me.locator('[data-action="play"]').click();
  const values = await scores;
  expect(values.length, `valeurs affichées : ${values.join(', ')}`).toBeLessThanOrEqual(2);
  expect(values[0]).toBe('0');
  await still('Jouer');

  // Réponse de l'adversaire.
  await expect(other.locator('.turn--mine')).toBeVisible();
  const [reply] = await rackLetters(other);
  await cell(other, 8, 8).click();
  await other.keyboard.press(reply);
  await expect(other.locator('.preview--ok')).toBeVisible();
  await other.locator('[data-action="play"]').click();
  await expect(me.locator('.turn--mine')).toBeVisible();
  await still('réponse');

  await me.locator('.topbar [data-action="rules"]').click();
  await me.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await still('règles');

  await other.locator('[data-action="resign"]').click();
  await other.locator('#dialog [value="ok"]').click();
  await expect(me.locator('#end-dialog')).toHaveAttribute('open', '');
  const opacities = await me.locator('#end-dialog .ranking li').evaluateAll((rows) => rows.map((li) => getComputedStyle(li).opacity));
  expect(opacities).toEqual(['1', '1']);
  await still('fin de partie');
});

test('budget : une partie entière, chaque mouvement sous 500 ms (1,2 s pour la fête)', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ record: true });
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);
  for (const page of pages) await motionOn(page);

  // Poser, reprendre, mélanger, un coup refusé, puis un coup joué.
  await me.locator('.tile--rack:not(.tile--blank)').first().click();
  await cell(me, 0, 0).click();
  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--error')).toBeVisible();
  await cell(me, 0, 0).locator('.tile--pending').click();
  await me.locator('[data-action="shuffle"]').click();
  await playAtCenter(me);
  // L'adversaire répond, les règles s'ouvrent, puis il abandonne.
  await expect(other.locator('.turn--mine')).toBeVisible();
  const [reply] = await rackLetters(other);
  await cell(other, 8, 7).click();
  await other.keyboard.press(reply);
  await expect(other.locator('.preview--ok')).toBeVisible();
  await other.locator('[data-action="play"]').click();
  await expect(me.locator('.turn--mine')).toBeVisible();
  await me.locator('.topbar [data-action="rules"]').click();
  await me.locator('#dialog').getByRole('button', { name: 'Fermer' }).click();
  await other.locator('[data-action="resign"]').click();
  await other.locator('#dialog [value="ok"]').click();
  await expect(me.locator('#end-dialog')).toHaveAttribute('open', '');
  await me.waitForTimeout(500);
  const log = [...(await read(me)), ...(await read(other))];
  const ids = new Set(ours(log).map((e) => e.id));
  for (const id of ['lc-select', 'lc-fly', 'lc-shake', 'lc-shuffle', 'lc-settle', 'lc-pose', 'lc-count', 'lc-glow', 'lc-flash', 'lc-reveal', 'lc-toast-in']) {
    expect(ids.has(id), `${id} joué pendant la partie`).toBe(true);
  }
  // Le contrôle du budget lui-même est fait après chaque test (afterEach).
});
