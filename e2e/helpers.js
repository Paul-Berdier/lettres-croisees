// Outils partagés des tests navigateur.
import { test as base, expect } from '@playwright/test';

// La feuille de style des polices est servie vide : les tests ne dépendent pas d'Internet et
// un réseau lent ne retarde pas l'affichage. Le texte prend donc la police de repli du système,
// bien plus large sous Linux (DejaVu Sans, celle de la CI) que sous Windows (Segoe UI).
// E2E_FONT=Verdana remplace la police du texte (Barlow, puis Segoe UI) pour reproduire la CI
// sous Windows : Verdana a à peu près la largeur de DejaVu Sans (en gras, DejaVu est jusqu'à
// 2 % plus large) : un test qui échoue avec elle risque d'échouer aussi en CI. La police
// des titres (Barlow Condensed) prend alors Arial : la CI n'a aucune des polices étroites de la
// pile et prend Liberation Sans, de mêmes largeurs qu'Arial, plus large que l'Arial Narrow de
// Windows.
const FONT_HOSTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const forcedFont = process.env.E2E_FONT?.trim();
const faces = (family, font) => [
  `@font-face { font-family: '${family}'; font-weight: 100 500; src: local('${font}'); }`,
  `@font-face { font-family: '${family}'; font-weight: 600 900; src: local('${font} Bold'); }`,
];
const FONT_CSS = forcedFont
  ? [...faces('Barlow', forcedFont), ...faces('Segoe UI', forcedFont), ...faces('Barlow Condensed', 'Arial')].join('\n')
  : '';

/** Sert la feuille des polices (vide, ou la police imposée par E2E_FONT) sans Internet. */
export const routeFonts = (context) =>
  context.route(FONT_HOSTS, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: FONT_CSS }));

/**
 * Fixtures :
 * - `newPlayer(label, { clock, reducedMotion, record })` ouvre un joueur dans son propre
 *   contexte de navigation (stockage séparé, comme deux appareils) et renvoie
 *   { label, context, page } ; avec `clock: true`, l'horloge de la page peut être avancée
 *   (page.clock.fastForward) ; `reducedMotion: 'reduce'` émule la préférence du système ;
 *   `record: true` enregistre les mouvements dès le chargement (voir recordMotion) ;
 * - `openRoom(options)` crée un salon à deux joueurs (voir plus bas).
 * Toute erreur JavaScript ou de console dans une page fait échouer le test.
 */
export const test = base.extend({
  newPlayer: async ({ browser }, use) => {
    const contexts = [];
    const errors = [];
    const watch = (page, label) => {
      page.on('pageerror', (error) => errors.push(`[${label}] exception : ${error.message}`));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(`[${label}] console : ${message.text()}`);
      });
    };
    await use(async (label, { clock = false, reducedMotion, record = false } = {}) => {
      const context = await browser.newContext(reducedMotion ? { reducedMotion } : {});
      contexts.push(context);
      // Horloge pilotable (le temps s'écoule normalement tant qu'on ne l'avance pas).
      if (clock) await context.clock.install();
      if (record) await recordMotion(context);
      await routeFonts(context);
      context.on('page', (page) => watch(page, label));
      const page = await context.newPage();
      return { label, context, page };
    });
    for (const context of contexts) await context.close();
    expect(errors, 'erreurs dans les pages').toEqual([]);
  },

  openRoom: async ({ newPlayer }, use) => {
    await use((options) => openRoom(newPlayer, options));
  },
});

export { expect };

/**
 * L'hôte crée un salon, l'invité le rejoint par le lien d'invitation, puis l'hôte lance la
 * partie (sauf `start: false`).
 */
export async function openRoom(
  newPlayer,
  { hostName = 'Alice', guestName = 'Bruno', start = true, clock = false, reducedMotion, record = false } = {},
) {
  const host = await newPlayer('hôte', { clock, reducedMotion, record });
  await host.page.goto('/');
  await host.page.locator('#name').fill(hostName);
  await host.page.locator('[data-action="create"]').click();
  await expect(host.page).toHaveURL(/[?&]salon=[A-Z0-9]{5}/);
  const code = new URL(host.page.url()).searchParams.get('salon');

  const guest = await newPlayer('invité', { clock, reducedMotion, record });
  await guest.page.goto(`/?salon=${code}`);
  await expect(guest.page.locator('#code')).toHaveValue(code);
  await guest.page.locator('#name').fill(guestName);
  await guest.page.locator('[data-action="join"]').click();
  await expect(host.page.locator('.lobby__players')).toContainText(guestName);
  await expect(guest.page.locator('.lobby__players')).toContainText(hostName);

  if (start) {
    await host.page.locator('[data-action="start"]').click();
    await expect(host.page.locator('#board')).toBeVisible();
    await expect(guest.page.locator('#board')).toBeVisible();
  }
  return { code, host, guest };
}

/** La page du joueur qui a la main (une seule page affiche « À vous de jouer »). */
export async function currentPage(pages) {
  let current = null;
  await expect(async () => {
    const mine = [];
    for (const page of pages) {
      if (await page.locator('.turn--mine').isVisible()) mine.push(page);
    }
    expect(mine).toHaveLength(1);
    current = mine[0];
  }).toPass({ timeout: 7_000 });
  return current;
}

/** Libellés accessibles des lettres du chevalet, dans l'ordre affiché. */
export function rackLabels(page) {
  return page.locator('.tile--rack').evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label')));
}

/** Lettres du chevalet, sans les jokers (« A, 1 point » donne « A »). */
export async function rackLetters(page) {
  const labels = await rackLabels(page);
  return labels
    .filter((label) => label && !/^joker/i.test(label))
    .map((label) => label.match(/^([A-Z])(?![A-Za-z])/)?.[1])
    .filter(Boolean);
}

/** Case du plateau (ligne et colonne comptées à partir de 0). */
export const cell = (page, row, col) => page.locator(`.cell[data-row="${row}"][data-col="${col}"]`);

/**
 * Centre d'un élément, en coordonnées de la fenêtre. Le client redessine l'écran à chaque
 * état reçu : si l'élément est remplacé pendant la mesure, on mesure à nouveau.
 */
async function centerOf(page, locator) {
  let point = null;
  await expect(async () => {
    const box = await locator.boundingBox();
    expect(box, `${locator} sans position à l’écran`).not.toBeNull();
    point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }).toPass({ timeout: 5_000 });
  const { width, height } = page.viewportSize();
  if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) {
    throw new Error(`${locator} est hors de la fenêtre (${Math.round(point.x)}, ${Math.round(point.y)})`);
  }
  return point;
}

/** Glisse un élément sur un autre à la souris, en plusieurs pas (au-delà du seuil de 6 px). */
export async function dragTo(page, source, target) {
  const from = await centerOf(page, source);
  const to = await centerOf(page, target);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

/**
 * Garde une référence au socket du client (window.__socket) et au dernier état reçu
 * (window.__lastState), puis recharge la page : le joueur reprend sa place dans la partie.
 */
export async function captureSocket(page) {
  await page.addInitScript(() => {
    let real;
    Object.defineProperty(window, 'io', {
      configurable: true,
      get() {
        return (
          real &&
          ((...args) => {
            const socket = real(...args);
            window.__socket = socket;
            socket.on('state', (view) => {
              window.__lastState = view;
            });
            return socket;
          })
        );
      },
      set(value) {
        real = value;
      },
    });
  });
  await page.reload();
  await expect(page.locator('.tile--rack')).toHaveCount(7);
  await expect.poll(() => page.evaluate(() => Boolean(window.__lastState?.game))).toBe(true);
}

/**
 * Enregistre les mouvements d'une page (ou de toutes les pages d'un contexte) dès son
 * chargement, dans window.__lcMotion :
 * - chaque appel à el.animate() : { kind: 'waapi', id, delay, duration, fill, props (propriétés
 *   des images clés), keyframes, target, at } ;
 * - chaque animation CSS qui démarre (animationstart) et chaque transition CSS lancée
 *   (transitionrun) : { kind, name, pseudo, target, at }.
 * `target` décrit l'élément : { tag, id, cls, tile (data-tile-id), cell (id de la case), player
 * (data-player-id le plus proche), list (classes de la liste qui le contient), parent (classes
 * du parent), fx (dans le calque des mouvements) }.
 */
export async function recordMotion(pageOrContext) {
  await pageOrContext.addInitScript(() => {
    if (window.__lcMotion) return;
    window.__lcMotion = [];
    const describe = (el) => {
      if (!el || el.nodeType !== 1) return null;
      return {
        tag: el.tagName.toLowerCase(),
        id: el.id || null,
        cls: typeof el.className === 'string' ? el.className.trim().replace(/\s+/g, ' ') : '',
        tile: el.dataset?.tileId ?? null,
        cell: el.closest('.cell')?.id ?? null,
        player: el.closest('[data-player-id]')?.dataset.playerId ?? null,
        list: el.closest('ol, ul')?.className ?? null,
        parent: typeof el.parentElement?.className === 'string' ? el.parentElement.className.trim().replace(/\s+/g, ' ') : '',
        fx: Boolean(el.closest('.fx')),
      };
    };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const anim = animate.call(this, keyframes, options);
      try {
        const frames = Array.isArray(keyframes) ? keyframes.map((frame) => ({ ...frame })) : [];
        const timing = typeof options === 'number' ? { duration: options } : (options ?? {});
        window.__lcMotion.push({
          kind: 'waapi',
          id: timing.id ?? '',
          delay: timing.delay ?? 0,
          duration: timing.duration ?? 0,
          fill: timing.fill ?? 'auto',
          props: [...new Set(frames.flatMap((frame) => Object.keys(frame)))],
          keyframes: frames,
          target: describe(this),
          at: performance.now(),
        });
      } catch {
        /* le journal ne doit jamais casser la page */
      }
      return anim;
    };
    for (const type of ['animationstart', 'transitionrun']) {
      window.addEventListener(
        type,
        (event) => {
          window.__lcMotion.push({
            kind: type,
            name: event.animationName ?? event.propertyName ?? '',
            pseudo: event.pseudoElement || '',
            target: describe(event.target),
            at: performance.now(),
          });
        },
        true,
      );
    }
  });
}

/** Lit et vide le journal des mouvements de la page (voir recordMotion). */
export function motionLog(page) {
  return page.evaluate(() => {
    const log = window.__lcMotion ?? [];
    window.__lcMotion = [];
    return log;
  });
}
