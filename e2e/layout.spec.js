// Mise en page : accueil, salon d'attente, fin de partie et scores en une ligne. Ce qui compte
// est à l'écran sans défiler, sur téléphone comme sur grand écran.
import { test, expect, currentPage, rackLetters, cell } from './helpers.js';

const isPhone = (testInfo) => testInfo.project.name === 'Pixel 7';

/** L'élément est-il entièrement dans la fenêtre ? */
const inViewport = (locator) =>
  locator.evaluate((el) => {
    const { top, bottom, left, right } = el.getBoundingClientRect();
    return top >= 0 && left >= 0 && bottom <= innerHeight + 0.5 && right <= innerWidth + 0.5;
  });

async function resize(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
}

test('accueil : « Jouer maintenant » d’abord, une seule action principale, les règles à l’écran', async ({ newPlayer }) => {
  const { page } = await newPlayer('joueur');
  await page.goto('/');
  const form = page.locator('#home-form');
  await expect(form).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveAccessibleName('Lettres croisées');
  await expect(page.locator('.hero-tiles')).toHaveAttribute('aria-hidden', 'true');
  await expect(page.locator('.hero-tiles .tile')).toHaveCount(5);

  // Une seule action principale : jouer contre l'ordinateur, tout de suite.
  await expect(form.locator('.btn--primary')).toHaveCount(1);
  await expect(form.locator('.btn--primary')).toHaveAttribute('data-action', 'solo');
  // Les repères des tests et des joueurs ne bougent pas.
  for (const selector of ['#name', '#code', '#solo-level', '[data-action="create"]', '[data-action="join"]', '[data-action="solo"]']) {
    await expect(form.locator(selector)).toHaveCount(1);
  }
  await expect(page.getByRole('button', { name: 'Créer un salon' })).toBeVisible();

  await resize(page, 375, 667);
  await page.locator('#name').fill('Alice');
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await inViewport(page.locator('[data-action="solo"]')), '375 × 667 : « Lancer la partie » à l’écran').toBe(true);

  await resize(page, 1280, 800);
  expect(await inViewport(page.getByRole('button', { name: 'Règles du jeu' })), '1280 × 800 : « Règles du jeu » à l’écran').toBe(true);

  await resize(page, 320, 568);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});

test('salon : « Lancer la partie » à l’écran, places en jetons, plaque sur une ligne', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ start: false, hostName: 'Alice', guestName: 'Bruno' });
  const page = host.page;
  await page.locator('#bot-level').selectOption('moyen');
  await page.locator('[data-action="add-bot"]').click();
  await expect(page.locator('.lobby__players .is-bot')).toHaveCount(1);

  // Chaque place a son identifiant de joueur, et son jeton (initiale, robot ou pointillés).
  const seats = page.locator('.lobby__players li[data-player-id]');
  await expect(seats).toHaveCount(3);
  await expect(page.locator('.lobby__players .seat__tile')).toHaveCount(4);
  await expect(page.locator('.lobby__players .empty-seat .seat__tile--empty')).toHaveCount(1);
  await expect(page.locator('.lobby__players li', { hasText: 'Alice' }).locator('.seat__tile .tile__l')).toHaveText('A');
  await expect(guest.page.locator('.lobby__players li', { hasText: 'Alice' })).toContainText('en ligne');

  for (const [width, height] of [
    [1280, 800],
    [375, 667],
  ]) {
    await resize(page, width, height);
    expect(await inViewport(page.locator('[data-action="start"]')), `${width}×${height} : « Lancer la partie » à l’écran`).toBe(true);
  }

  // La petite plaque tient sur une ligne, et « Quitter le salon » garde son nom.
  for (const width of [375, 360, 320]) {
    await resize(page, width, 640);
    const name = page.locator('.topbar .plaque__name');
    const lines = await name.evaluate((el) => Math.round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)));
    expect(lines, `plaque sur une ligne à ${width} px`).toBe(1);
    await expect(page.locator('.topbar [data-action="leave"]')).toHaveAccessibleName('Quitter le salon');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `largeur à ${width} px`).toBe(0);
  }
});

test('fin de partie : bandeau du résultat, « Revanche » à l’écran, et le bandeau du joueur qui a abandonné', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno' });
  const pages = [host.page, guest.page];
  const leader = await currentPage(pages);
  const other = pages.find((page) => page !== leader);
  // Un coup joué : la fin montre le meilleur coup en petits jetons.
  const [first, second] = await rackLetters(leader);
  await cell(leader, 7, 7).click();
  await leader.keyboard.press(first);
  await leader.keyboard.press(second);
  await expect(leader.locator('.preview--ok')).toBeVisible();
  await leader.locator('[data-action="play"]').click();
  await expect(other.locator('.turn--mine')).toBeVisible();

  await other.setViewportSize({ width: 375, height: 667 });
  await other.locator('[data-action="resign"]:visible').first().click();
  await other.locator('#dialog [value="ok"]').click();

  const dialog = leader.locator('#end-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(leader.locator('#end-title')).toBeFocused();
  await expect(leader.locator('#end-title')).toHaveText('Vous avez gagné !');
  await expect(leader.locator('.end')).toHaveClass(/end--won/);
  await expect(leader.locator('.highlights .mini-word')).toHaveCount(1);
  await expect(leader.locator('.highlights')).toContainText(`Meilleur coup : `);

  // Chez celui qui a abandonné, en 375 × 667 : « Revanche » à l'écran sans faire défiler la boîte.
  const otherDialog = other.locator('#end-dialog');
  await expect(otherDialog).toHaveAttribute('open', '');
  expect(await otherDialog.evaluate((d) => d.scrollTop)).toBe(0);
  expect(await inViewport(other.locator('[data-action="rematch"]')), '« Revanche » à l’écran').toBe(true);
  expect(await other.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  // Le classement garde sa forme : le gagnant d'abord, avec sa place sur un jeton.
  await expect(otherDialog.locator('ol.ranking > li').first()).toHaveClass(/is-winner/);
  await expect(otherDialog.locator('ol.ranking > li').first().locator('.ranking__pos')).toHaveText('1');

  // « Voir le plateau » : le bandeau dit la fin, et « Voir les résultats » rouvre la boîte.
  await other.locator('#end-dialog [data-action="hide-end"]').click();
  await expect(otherDialog).not.toHaveAttribute('open', '');
  await expect(other.locator('.game__dock .notice')).toContainText('Partie terminée. Vous aviez abandonné.');
  await expect(other.locator('[data-action="show-end"]')).toBeFocused();
});

test('téléphone : scores en une ligne, « vous » à la place de son nom, « Ordi · niveau » pour l’ordinateur', async ({ newPlayer }, testInfo) => {
  test.skip(!isPhone(testInfo), 'pastilles des scores : téléphone seulement');
  const { page } = await newPlayer('joueur');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/');
  await page.locator('#name').fill('Alice');
  await page.locator('#solo-level').selectOption('moyen');
  await page.locator('[data-action="solo"]').click();
  await expect(page.locator('#board')).toBeVisible();

  const mine = page.locator('.chip.is-you');
  await expect(mine.locator('.chip__you')).toHaveText('vous');
  await expect(mine.locator('.chip__you')).toBeVisible();
  await expect(mine.locator('.chip__name')).toBeHidden();
  await expect(mine.locator('.sr-only')).toContainText(/^Alice \(vous\) : \d+ points?, \d+ lettres? sur le chevalet/);

  const bot = page.locator('.chip:not(.is-you)');
  await expect(bot.locator('.chip__name')).toHaveText('Ordi · moyen');
  await expect(bot.locator('.bot-mark')).toHaveCount(1);
  await expect(bot.locator('.sr-only')).toContainText('Ordinateur (moyen) : ');
  await expect(page.locator('.carnet')).toContainText('Ordinateur (moyen)');
  for (const chip of await page.locator('.chip').all()) await expect(chip).toHaveAttribute('data-player-id', /.+/);
  for (const row of await page.locator('.carnet li').all()) await expect(row).toHaveAttribute('data-player-id', /.+/);
});

test('téléphone : à quatre, aucun nom réduit à une lettre en 320 et 375 px', async ({ openRoom }, testInfo) => {
  test.skip(!isPhone(testInfo), 'pastilles des scores : téléphone seulement');
  const { host, guest } = await openRoom({ start: false, hostName: 'Alice', guestName: 'Bruno' });
  for (const level of ['facile', 'fort']) {
    await host.page.locator('#bot-level').selectOption(level);
    await host.page.locator('[data-action="add-bot"]').click();
    await expect(guest.page.locator('.lobby__players')).toContainText(`Ordinateur (${level})`);
  }
  await host.page.locator('[data-action="start"]').click();
  const page = guest.page;
  await expect(page.locator('#board')).toBeVisible();
  for (const width of [375, 320]) {
    await resize(page, width, 640);
    await expect(page.locator('.chip')).toHaveCount(4);
    await expect(page.locator('.chip.is-you .chip__you')).toBeVisible();
    const names = await page.locator('.chip__name').evaluateAll((list) =>
      list.filter((el) => el.checkVisibility()).map((el) => ({ text: el.textContent, width: el.clientWidth })),
    );
    expect(names).toHaveLength(3);
    for (const { text, width: shown } of names) {
      // Au moins deux lettres et les points de suspension : le nom se devine.
      expect(shown, `« ${text} » à ${width} px`).toBeGreaterThanOrEqual(22);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
});
