// Parcours à deux joueurs dans de vrais navigateurs (ordinateur et téléphone).
import { test, expect, currentPage, rackLabels, rackLetters, cell, dragTo } from './helpers.js';

test('au clavier : un joueur pose un mot et l’autre voit le coup et prend la main', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const other = me === host.page ? guest.page : host.page;

  const [first, second] = await rackLetters(me);
  await cell(me, 7, 7).click();
  await me.keyboard.press(first);
  await me.keyboard.press(second);

  await expect(cell(me, 7, 7).locator('.tile--pending')).toBeVisible();
  await expect(cell(me, 7, 8).locator('.tile--pending')).toBeVisible();
  await expect(me.locator('.preview--ok')).toBeVisible();

  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--success')).toBeVisible();

  await expect(cell(other, 7, 7).locator('.tile__l')).toHaveText(first);
  await expect(cell(other, 7, 8).locator('.tile__l')).toHaveText(second);
  await expect(other.locator('.turn--mine')).toBeVisible();
  await expect(me.locator('.turn--mine')).toHaveCount(0);
});

// Après un dépôt, le client ignore les clics pendant 300 ms (le clic que le navigateur émet à la
// fin d'un glisser). Un joueur ne clique jamais aussi vite : on avance l'horloge de la page.
const AFTER_DROP_MS = 500;

test('au glisser-déposer : deux lettres posées depuis le chevalet puis jouées', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ clock: true });
  const me = await currentPage([host.page, guest.page]);
  const other = me === host.page ? guest.page : host.page;

  // Les jokers ouvrent un choix de lettre : on glisse des lettres ordinaires.
  const letters = me.locator('.tile--rack:not(.tile--blank)');
  const firstLetter = await letters.first().locator('.tile__l').textContent();
  await dragTo(me, letters.first(), cell(me, 7, 7));
  await expect(cell(me, 7, 7).locator('.tile--pending')).toBeVisible();
  // Une seule lettre : l'aperçu répond que le mot est trop court. On attend sa réponse.
  await expect(me.locator('.preview')).not.toHaveText('Calcul…');

  const secondLetter = await letters.first().locator('.tile__l').textContent();
  await dragTo(me, letters.first(), cell(me, 7, 8));
  await expect(cell(me, 7, 8).locator('.tile--pending')).toBeVisible();
  await expect(me.locator('.rack__slot')).toHaveCount(2);
  await expect(me.locator('.preview--ok')).toBeVisible();

  await me.clock.fastForward(AFTER_DROP_MS);
  await me.locator('[data-action="play"]').click();
  await expect(me.locator('.toast--success')).toBeVisible();
  await expect(cell(other, 7, 7).locator('.tile__l')).toHaveText(firstLetter);
  await expect(cell(other, 7, 8).locator('.tile__l')).toHaveText(secondLetter);
  await expect(other.locator('.turn--mine')).toBeVisible();
});

test('reprise : après un rechargement ou dans un nouvel onglet, le joueur retrouve sa place', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ guestName: 'Bruno' });
  const guestRow = host.page.locator('.carnet li', { hasText: 'Bruno' });
  await expect(guestRow.locator('.dot')).toHaveClass(/dot--on/);
  await expect(guest.page.locator('.tile--rack')).toHaveCount(7);
  const rack = await rackLabels(guest.page);

  // Rechargement : la session de l'onglet suffit pour revenir dans la partie.
  await guest.page.reload();
  await expect(guest.page.locator('#board')).toBeVisible();
  await expect.poll(() => rackLabels(guest.page)).toEqual(rack);

  // L'onglet est fermé : l'hôte voit l'invité hors ligne.
  await guest.page.close();
  await expect(guestRow.locator('.dot')).not.toHaveClass(/dot--on/);

  // Nouvel onglet (session vide) : la place mémorisée sur l'appareil est proposée.
  const tab = await guest.context.newPage();
  await tab.goto('/');
  await tab.locator('[data-action="resume-place"]').click();
  await expect(tab.locator('#board')).toBeVisible();
  await expect.poll(() => rackLabels(tab)).toEqual(rack);
  await expect(guestRow.locator('.dot')).toHaveClass(/dot--on/);
});

test('un pseudo qui ressemble à du HTML s’affiche tel quel', async ({ openRoom }) => {
  const name = '<img src=x>';
  const { host, guest } = await openRoom({ guestName: name, start: false });
  for (const page of [host.page, guest.page]) {
    await expect(page.locator('.lobby__players')).toContainText(name);
    await expect(page.locator('.lobby__players img')).toHaveCount(0);
  }

  await host.page.locator('[data-action="start"]').click();
  for (const page of [host.page, guest.page]) {
    await expect(page.locator('.carnet')).toContainText(name);
    await expect(page.locator('#app img')).toHaveCount(0);
  }
});
