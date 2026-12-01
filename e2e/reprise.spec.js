// Reprise d'une partie : redémarrage du serveur (mise à jour), salon perdu, panne passagère.
//
// Les tests de redémarrage lancent leur propre serveur (e2e/server.js avec STATE_DIR) sur le
// port E2E_PORT + 1 + numéro du processus de test (un port chacun, pour tourner en parallèle),
// l'arrêtent proprement (message « arret » : sous Windows, SIGTERM tue net) puis le relancent. Pendant la coupure, le navigateur journalise ses tentatives de connexion
// refusées : ces erreurs réseau-là sont attendues et ignorées, toute autre erreur fait échouer.
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test as base, expect } from '@playwright/test';
import { openRoom, currentPage, rackLabels, cell } from './helpers.js';

const SERVER = fileURLToPath(new URL('./server.js', import.meta.url));
const basePort = Number(process.env.E2E_PORT) || 3100;
const portFor = (testInfo) => basePort + 1 + testInfo.parallelIndex;
const originFor = (testInfo) => `http://127.0.0.1:${portFor(testInfo)}`;
const FONT_HOSTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//;
const CONNECTION_REFUSED = /ERR_CONNECTION_REFUSED|WebSocket connection to .* failed|Failed to load resource/;

const UPDATE_BANNER = 'Mise à jour du serveur. La partie reprend dans quelques secondes…';

const test = base.extend({
  newPlayer: async ({ browser }, use) => {
    const contexts = [];
    const errors = [];
    await use(async (label) => {
      const context = await browser.newContext();
      contexts.push(context);
      await context.route(FONT_HOSTS, (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
      context.on('page', (page) => {
        page.on('pageerror', (error) => errors.push(`[${label}] exception : ${error.message}`));
        page.on('console', (message) => {
          if (message.type() === 'error' && !CONNECTION_REFUSED.test(message.text())) errors.push(`[${label}] console : ${message.text()}`);
        });
      });
      const page = await context.newPage();
      return { label, context, page };
    });
    for (const context of contexts) await context.close();
    expect(errors, 'erreurs dans les pages').toEqual([]);
  },
});

const answers = async (origin) => {
  try {
    return (await fetch(`${origin}/health`)).ok;
  } catch {
    return false;
  }
};

// Le serveur charge le vrai dictionnaire avant d'écouter : quelques secondes sur une machine
// au repos, bien plus quand les autres processus de test l'occupent. Même délai que le serveur
// principal (webServer.timeout, playwright.config.js).
const STARTUP_MS = 30_000;

/** Lance e2e/server.js avec ce dossier de sauvegarde, et attend qu'il réponde. */
async function startServer(stateDir, testInfo) {
  const port = portFor(testInfo);
  const origin = originFor(testInfo);
  if (await answers(origin)) throw new Error(`le port ${port} est déjà pris par un autre serveur`);
  const child = fork(SERVER, [], {
    env: { ...process.env, PORT: String(port), STATE_DIR: stateDir },
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk));
  child.stderr.on('data', (chunk) => (output += chunk));
  for (const deadline = Date.now() + STARTUP_MS; Date.now() < deadline; ) {
    if (child.exitCode !== null) throw new Error(`serveur arrêté au démarrage :\n${output}`);
    if (await answers(origin)) return child;
    await delay(100);
  }
  child.kill();
  throw new Error(`serveur muet sur le port ${port} :\n${output}`);
}

/** Arrêt propre, comme lors d'un déploiement : annonce aux joueurs, salons sauvegardés. */
async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.send('arret');
  await Promise.race([exited, delay(5_000).then(() => child.kill())]);
}

/** Le joueur qui a la main pose deux lettres au centre et joue ; renvoie les lettres posées. */
async function playTwoLetters(page) {
  const letters = await page.locator('.tile--rack:not(.tile--blank) .tile__l').evaluateAll((nodes) => nodes.map((n) => n.textContent));
  await cell(page, 7, 7).click();
  await page.keyboard.press(letters[0]);
  await page.keyboard.press(letters[1]);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
  return letters.slice(0, 2);
}

const storedPlace = (page, code) =>
  page.evaluate((c) => ({
    session: sessionStorage.getItem('lc:session'),
    place: Boolean(JSON.parse(localStorage.getItem('lc:places') ?? '{}')[c]),
  }), code);

test.describe('redémarrage du serveur', () => {
  test.describe.configure({ mode: 'serial' });
  test.use({ baseURL: async ({}, use, testInfo) => use(originFor(testInfo)) });

  let server = null;
  const dirs = [];
  test.beforeEach(({}, testInfo) => {
    // Le parcours est le même sur téléphone : un seul passage suffit.
    test.skip(testInfo.project.name !== 'Desktop Chrome', 'serveur dédié, lancé une seule fois');
  });
  test.afterEach(async () => {
    await stopServer(server);
    server = null;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  const newDir = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'lc-reprise-'));
    dirs.push(dir);
    return dir;
  };

  test('mise à jour du serveur : bandeau, puis la partie reprend seule, plateau et chevalets intacts', async ({ newPlayer }, testInfo) => {
    test.setTimeout(90_000); // deux démarrages du serveur (STARTUP_MS chacun au plus)
    const dir = newDir();
    server = await startServer(dir, testInfo);
    const { host, guest } = await openRoom(newPlayer);
    const pages = [host.page, guest.page];
    const me = await currentPage(pages);
    const other = pages.find((page) => page !== me);
    const [first, second] = await playTwoLetters(me);
    await expect(other.locator('.turn--mine')).toBeVisible();
    const racks = await Promise.all(pages.map(rackLabels));

    const stopped = stopServer(server);
    await Promise.all(pages.map((page) => expect(page.locator('#banner')).toHaveText(UPDATE_BANNER)));
    await stopped;
    // Pendant la coupure, la partie reste affichée.
    await expect(other.locator('#board')).toBeVisible();
    await expect(other.locator('#banner')).toHaveText(UPDATE_BANNER);

    server = await startServer(dir, testInfo);
    await Promise.all(
      pages.map(async (page) => {
        await expect(page.locator('.toast--success', { hasText: 'Partie reprise.' })).toBeVisible({ timeout: 15_000 });
        await expect(page.locator('#banner')).toBeHidden();
      }),
    );
    expect(await Promise.all(pages.map(rackLabels))).toEqual(racks);
    for (const page of pages) {
      await expect(cell(page, 7, 7).locator('.tile__l')).toHaveText(first);
      await expect(cell(page, 7, 8).locator('.tile__l')).toHaveText(second);
    }
    await expect(other.locator('.turn--mine')).toBeVisible();

    // La partie continue : l'autre joueur joue à son tour.
    await other.locator('[data-action="shuffle"]').click();
    await other.locator('.tile--rack').first().click();
    await cell(other, 8, 7).click();
    await expect(cell(other, 8, 7).locator('.tile--pending')).toBeVisible();
  });

  test('partie perdue au redémarrage : un message qui reste, et la place oubliée', async ({ newPlayer }, testInfo) => {
    test.setTimeout(90_000); // deux démarrages du serveur (STARTUP_MS chacun au plus)
    server = await startServer(newDir(), testInfo);
    const { code, host, guest } = await openRoom(newPlayer, { hostName: 'Alice' });
    const page = host.page;
    expect(await storedPlace(page, code)).toEqual({ session: expect.any(String), place: true });

    // Le serveur revient sans la sauvegarde : le salon n'existe plus.
    await stopServer(server);
    server = await startServer(newDir(), testInfo);

    const card = page.locator('.lost');
    await expect(card).toContainText(`La partie du salon ${code} n’est plus disponible`, { timeout: 15_000 });
    await expect(page.locator('#banner')).toBeHidden();
    await expect(page.locator('body')).not.toContainText('Vérifiez le code');
    expect(await storedPlace(page, code)).toEqual({ session: null, place: false });
    await expect(page).toHaveURL(`${originFor(testInfo)}/`);
    await expect(guest.page.locator('.lost')).toBeVisible({ timeout: 15_000 });

    // Le message reste, puis « Créer un salon » repart avec le même pseudo.
    await page.waitForTimeout(1_000);
    await expect(card).toBeVisible();
    await expect(page.locator('#name')).toHaveValue('Alice');
    await card.getByRole('button', { name: 'Créer un salon' }).click();
    await expect(page.locator('.lobby__players')).toContainText('Alice');
    await expect(page.locator('.lost')).toHaveCount(0);
  });
});

test('place inconnue à la reprise : session et place oubliées, carte « Partie introuvable »', async ({ newPlayer }) => {
  const { page } = await newPlayer('joueur');
  await page.addInitScript(() => {
    if (sessionStorage.getItem('test:prepare')) return;
    sessionStorage.setItem('test:prepare', '1');
    sessionStorage.setItem('lc:session', JSON.stringify({ code: 'ZZZZZ', token: 'x', playerId: 'p', name: 'Alice' }));
    localStorage.setItem('lc:places', JSON.stringify({ ZZZZZ: { token: 'x', name: 'Alice', at: Date.now() } }));
    localStorage.setItem('lc:name', JSON.stringify('Alice'));
  });
  await page.goto('/');
  await expect(page.locator('.lost')).toContainText('La partie du salon ZZZZZ n’est plus disponible');
  await expect(page.locator('body')).not.toContainText('Vérifiez le code');
  expect(await storedPlace(page, 'ZZZZZ')).toEqual({ session: null, place: false });
  // Pas de « Reprendre ma place » pour une place qui n'existe plus.
  await expect(page.locator('[data-action="resume-place"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Fermer' }).click();
  await expect(page.locator('.lost')).toHaveCount(0);
  await expect(page.locator('#name')).toBeFocused();
});

test('panne passagère à la reprise : la place est gardée et la reprise réessaie seule', async ({ newPlayer }) => {
  const { host, guest } = await openRoom(newPlayer);
  const rack = await rackLabels(guest.page);
  const code = new URL(guest.page.url()).searchParams.get('salon');

  // La première demande de reprise reste sans réponse (comme un délai dépassé).
  await guest.context.addInitScript(() => {
    let real;
    let failures = 1;
    Object.defineProperty(window, 'io', {
      configurable: true,
      get() {
        return (
          real &&
          ((...args) => {
            const socket = real(...args);
            const emit = socket.emit.bind(socket);
            socket.emit = (event, ...rest) => {
              if (event === 'room:resume' && failures > 0) {
                failures -= 1;
                socket.flags = {};
                const ack = rest.at(-1);
                setTimeout(() => ack(new Error('operation has timed out')), 50);
                return socket;
              }
              return emit(event, ...rest);
            };
            return socket;
          })
        );
      },
      set(value) {
        real = value;
      },
    });
  });
  await guest.page.reload();
  await expect(guest.page.locator('#toasts')).toContainText('Reprise impossible pour l’instant, nouvelle tentative…');
  expect(await storedPlace(guest.page, code)).toEqual({ session: expect.any(String), place: true });
  await expect(guest.page.locator('#board')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => rackLabels(guest.page)).toEqual(rack);
  await expect(host.page.locator('.carnet li', { hasText: 'Bruno' }).locator('.dot')).toHaveClass(/dot--on/);
});
