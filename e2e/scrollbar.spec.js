// Barre de défilement classique (Windows, Linux) sur un écran de 320 px : la page n'a plus
// qu'environ 305 px de large. Rien ne doit déborder : accueil, salon, partie, menu « ⋯ ».
// Chromium est lancé sans --hide-scrollbars, l'option que Playwright ajoute d'habitude.
import { test, expect } from './helpers.js';

test.use({
  viewport: { width: 320, height: 568 },
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
});

/** Débordement horizontal de la page : 0 attendu. */
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('320 px avec barre de défilement : ni l’accueil, ni le salon, ni la partie, ni le menu ne débordent', async ({ newPlayer }, testInfo) => {
  test.skip(testInfo.project.name !== 'Desktop Chrome', 'barres de défilement classiques : ordinateur seulement');
  const { page } = await newPlayer('hôte');

  // La barre de défilement prend bien de la place : la page est plus étroite que la fenêtre.
  await page.goto('/');
  await expect(page.locator('#home-form')).toBeVisible();
  const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
  expect(clientWidth).toBeLessThan(320);
  expect(await overflow(page), 'accueil').toBe(0);

  // Salon de l'hôte, avec l'ordinateur pour pouvoir lancer la partie.
  await page.locator('#name').fill('Alice');
  await page.locator('[data-action="create"]').click();
  await expect(page.locator('.lobby')).toBeVisible();
  await page.locator('[data-action="add-bot"]').click();
  await expect(page.locator('.lobby__players .is-bot')).toHaveCount(1);
  expect(await overflow(page), 'salon').toBe(0);

  await page.locator('[data-action="start"]').click();
  await expect(page.locator('#board')).toBeVisible();
  expect(await overflow(page), 'partie').toBe(0);

  await page.locator('[data-action="game-menu"]').click();
  const dialog = page.locator('#dialog');
  await expect(dialog).toHaveAttribute('open', '');
  expect(await overflow(page), 'menu « ⋯ »').toBe(0);
  expect(await dialog.evaluate((d) => d.scrollWidth - d.clientWidth), 'contenu du menu').toBe(0);
});
