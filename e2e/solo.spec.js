// Contre l'ordinateur (chaque niveau), revanche en un clic, onglet « Dico » et onglets en trop
// sur une même place.
import { test, expect, currentPage, rackLetters, cell } from './helpers.js';

const LEVELS = [
  ['facile', 'Facile'],
  ['moyen', 'Moyen'],
  ['fort', 'Fort'],
];

/**
 * Le joueur qui a la main pose un coup : deux lettres au centre sur un plateau vide, sinon une
 * lettre à côté d'une lettre déjà posée (le dictionnaire des tests accepte tout mot).
 */
async function playAnyMove(page) {
  const target = await page.evaluate(() => {
    const filled = (r, c) => Boolean(document.querySelector(`#cell-${r}-${c} .tile:not(.tile--pending)`));
    if (!filled(7, 7)) return { row: 7, col: 7, count: 2 };
    for (let r = 0; r < 15; r++) {
      for (let c = 0; c < 15; c++) {
        if (filled(r, c)) continue;
        const near = [
          [r - 1, c],
          [r + 1, c],
          [r, c - 1],
          [r, c + 1],
        ].some(([a, b]) => a >= 0 && b >= 0 && a < 15 && b < 15 && filled(a, b));
        if (near) return { row: r, col: c, count: 1 };
      }
    }
    return null;
  });
  expect(target, 'une case jouable').not.toBeNull();
  const letters = await rackLetters(page);
  await cell(page, target.row, target.col).click();
  for (const letter of letters.slice(0, target.count)) await page.keyboard.press(letter);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
}

for (const [level, label] of LEVELS) {
  test(`seul contre l’ordinateur (${label.toLowerCase()}) : il répond à chaque coup`, async ({ newPlayer }) => {
    test.setTimeout(45_000);
    const { page } = await newPlayer('joueur');
    await page.goto('/');
    await page.locator('#name').fill('Alice');
    await page.locator('#solo-level').selectOption(level);
    await page.locator('[data-action="solo"]').click();
    await expect(page.locator('#board')).toBeVisible();
    const botName = `Ordinateur (${level})`;
    await expect(page.locator('.carnet')).toContainText(botName);

    const entries = page.locator('.history li');
    for (let turn = 0; turn < 2; turn++) {
      // L'ordinateur a pu commencer : la main revient dans les 2,5 s.
      await expect(page.locator('.turn--mine')).toBeVisible({ timeout: 8_000 });
      const before = await entries.count();
      await playAnyMove(page);
      // Changement voulu : la ligne du tour dit que l'ordinateur cherche (« Au tour d'… » avant).
      await expect(page.locator('.turn')).toContainText(`${botName} cherche un mot`);
      // Sa réponse : une ligne de plus dans « Coups », à son nom, puis la main revient.
      await expect(entries).toHaveCount(before + 2, { timeout: 8_000 });
      await expect(entries.first()).toContainText(botName);
      await expect(page.locator('.turn--mine')).toBeVisible();
    }
    // Le niveau choisi est retenu pour la prochaine fois.
    expect(await page.evaluate(() => localStorage.getItem('lc:niveau'))).toBe(JSON.stringify(level));
  });
}

// Changement voulu : l'étiquette de la place dit « ordinateur » (« robot » avant).
test('salon : l’hôte ajoute puis retire l’ordinateur, marqué « ordinateur »', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ start: false });
  await expect(guest.page.locator('[data-action="add-bot"]')).toHaveCount(0);
  await host.page.locator('#bot-level').selectOption('fort');
  await host.page.locator('[data-action="add-bot"]').click();
  const seat = guest.page.locator('.lobby__players li', { hasText: 'Ordinateur (fort)' });
  await expect(seat.locator('.tag--bot')).toHaveText('ordinateur');
  await expect(seat.locator('.dot')).toHaveCount(0);
  await expect(guest.page.getByRole('heading', { name: /^Joueurs/ })).toHaveText('Joueurs (3/4)');
  await host.page.locator('.lobby__players [data-action="remove-bot"]').click();
  await expect(seat).toHaveCount(0);
  await expect(guest.page.getByRole('heading', { name: /^Joueurs/ })).toHaveText('Joueurs (2/4)');
});

test('revanche : chacun vote, le compte se met à jour chez l’autre, et les deux repartent', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno' });
  await guest.page.locator('[data-action="resign"]').click();
  await guest.page.locator('#dialog [value="ok"]').click();
  for (const page of [host.page, guest.page]) await expect(page.locator('#end-dialog')).toHaveAttribute('open', '');
  await expect(host.page.locator('#rematch-hint')).toHaveText('La revanche commence quand tous les joueurs présents sont prêts.');
  // L'hôte garde « Changer les réglages » ; l'invité ne l'a pas.
  await expect(host.page.locator('#end-dialog [data-action="back-to-lobby"]')).toHaveText('Changer les réglages');
  await expect(guest.page.locator('#end-dialog [data-action="back-to-lobby"]')).toHaveCount(0);

  await guest.page.locator('#end-dialog [data-action="rematch"]').click();
  // Changement voulu : « Annuler ma revanche » (« Je ne suis plus partant·e » avant).
  await expect(guest.page.locator('#end-dialog [data-action="rematch"]')).toHaveText('Annuler ma revanche');
  await expect(host.page.locator('#rematch-hint')).toHaveText('Prêts : Bruno (1/2)');
  // Il se ravise, puis revient : le compte suit chez l'hôte.
  await guest.page.locator('#end-dialog [data-action="rematch"]').click();
  await expect(host.page.locator('#rematch-hint')).not.toContainText('Prêts');
  await guest.page.locator('#end-dialog [data-action="rematch"]').click();
  await expect(host.page.locator('#rematch-hint')).toHaveText('Prêts : Bruno (1/2)');

  await host.page.locator('#end-dialog [data-action="rematch"]').click();
  for (const page of [host.page, guest.page]) {
    await expect(page.locator('#end-dialog')).not.toHaveAttribute('open', '');
    await expect(page.locator('.turn')).toBeVisible();
    await expect(page.locator('.history li')).toHaveCount(0);
  }
  const me = await currentPage([host.page, guest.page]);
  await expect(me.locator('.tile--rack')).toHaveCount(7);
});

test('quand les deux humains abandonnent, la partie s’arrête au lieu de continuer entre ordinateurs', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno', start: false });
  for (const level of ['facile', 'moyen']) {
    await host.page.locator('#bot-level').selectOption(level);
    await host.page.locator('[data-action="add-bot"]').click();
    await expect(guest.page.locator('.lobby__players')).toContainText(`Ordinateur (${level})`);
  }
  await host.page.locator('[data-action="start"]').click();
  await expect(guest.page.locator('#board')).toBeVisible();
  for (const page of [guest.page, host.page]) {
    await page.locator('[data-action="resign"]').click();
    await page.locator('#dialog [value="ok"]').click();
  }
  for (const page of [host.page, guest.page]) {
    await expect(page.locator('#end-dialog')).toHaveAttribute('open', '');
    await expect(page.locator('#end-title')).toContainText('Ordinateur');
    await expect(page.locator('#end-dialog [data-action="rematch"]')).toBeEnabled();
  }
});

/** Secondes du compte à rebours « on l’attend encore N s. » (null s'il n'y en a pas). */
const secondsLeft = async (locator) => {
  const match = (await locator.textContent())?.match(/encore (\d+) s\.$/);
  return match ? Number(match[1]) : null;
};

test('revanche : un joueur parti sans répondre est attendu 30 s, puis elle part sans lui', async ({ openRoom }) => {
  test.setTimeout(75_000);
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno' });
  await guest.page.locator('[data-action="resign"]').click();
  await guest.page.locator('#dialog [value="ok"]').click();
  await expect(guest.page.locator('#end-dialog')).toHaveAttribute('open', '');
  await guest.page.locator('#end-dialog [data-action="rematch"]').click();
  const hint = guest.page.locator('#rematch-hint');
  await expect(hint).toHaveText('Prêts : Bruno (1/2)');

  // Alice ferme son onglet sans répondre : le compte la garde, et dit combien de temps.
  await host.page.close();
  await expect(hint).toHaveText(/^Prêts : Bruno \(1\/2\)\. Alice est hors ligne : on l’attend encore \d+ s\.$/);
  const first = await secondsLeft(hint);
  expect(first).toBeLessThanOrEqual(30);
  await expect.poll(() => secondsLeft(hint)).toBeLessThan(first);

  // Sans nouvelles d'Alice, la revanche part toute seule.
  await expect(guest.page.locator('#end-dialog')).not.toHaveAttribute('open', '', { timeout: 40_000 });
  await expect(guest.page.locator('.turn')).toBeVisible();
  await expect(guest.page.locator('.history li')).toHaveCount(0);
});

test('salon d’attente : l’hôte parti depuis 30 s laisse ses commandes au joueur présent', async ({ openRoom }) => {
  test.setTimeout(75_000);
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno', start: false });
  await expect(guest.page.locator('[data-action="start"]')).toHaveCount(0);
  await host.page.close();

  const takeover = guest.page.locator('.lobby__takeover');
  await expect(takeover).toHaveText(
    'Alice, l’hôte, est hors ligne : vous pouvez lancer la partie ou changer les réglages à sa place.',
    { timeout: 40_000 },
  );
  // Un premier réglage fait de Bruno l'hôte, pour de bon.
  await guest.page.locator('#turn-seconds').selectOption('60');
  await expect(guest.page.locator('.lobby__players li', { hasText: 'Bruno' }).locator('.tag')).toHaveText('hôte');
  await expect(takeover).toHaveCount(0);
  await guest.page.locator('[data-action="start"]').click();
  await expect(guest.page.locator('#board')).toBeVisible();
});

test('Dico : un mot joué ouvre l’onglet, et « peche » donne ses quatre graphies', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const other = me === host.page ? guest.page : host.page;
  await playAnyMove(me);

  const word = other.locator('.history__word').first();
  await expect(word).toBeVisible();
  const played = await word.textContent();
  await word.click();
  await expect(other.locator('#tab-dico')).toHaveAttribute('aria-selected', 'true');
  await expect(other.locator('#dico-input')).toHaveValue(played);
  await expect(other.locator('.dico__answer')).toHaveText(`${played} : accepté`);

  await other.locator('#dico-input').fill('peche');
  await other.locator('#dico-form button[type="submit"]').click();
  await expect(other.locator('.dico__answer')).toHaveText('PECHE : accepté');
  const links = other.locator('.dico__links a');
  await expect(links).toHaveCount(4);
  expect(await links.evaluateAll((as) => as.map((a) => a.getAttribute('href')))).toEqual(
    ['péché', 'pèche', 'pêche', 'pêché'].map((form) => `https://fr.wiktionary.org/wiki/${encodeURIComponent(form)}`),
  );
  for (const attribute of [
    ['target', '_blank'],
    ['rel', 'noopener noreferrer'],
  ]) {
    await expect(links.first()).toHaveAttribute(...attribute);
  }
  await expect(links.first()).toContainText('Définition de « péché »');

  // Un mot qui n'est pas jouable : la réponse dit quoi taper.
  await other.locator('#dico-input').fill('pomme de terre');
  await other.locator('#dico-form button[type="submit"]').click();
  await expect(other.locator('.dico__answer')).toContainText('Tapez un seul mot de 2 à 15 lettres');
});

test('une place ouverte dans un cinquième onglet ferme le plus ancien, qui le dit', async ({ newPlayer }) => {
  const { context, page: first } = await newPlayer('joueur');
  await first.goto('/');
  await first.locator('#name').fill('Alice');
  await first.locator('[data-action="create"]').click();
  await expect(first.locator('.lobby')).toBeVisible();

  const tabs = [];
  for (let i = 0; i < 4; i++) {
    const tab = await context.newPage();
    await tab.goto('/');
    await tab.locator('[data-action="resume-place"]').first().click();
    await expect(tab.locator('.lobby')).toBeVisible();
    tabs.push(tab);
  }
  const banner = first.locator('#banner');
  await expect(banner).toHaveText('Cette partie est ouverte dans un autre onglet. Rechargez la page pour la reprendre ici.');
  for (const tab of tabs) await expect(tab.locator('#banner')).toBeHidden();
  // Une action depuis l'onglet fermé explique quoi faire, sans attendre de reconnexion.
  await first.locator('#chat-input').fill('Bonjour');
  await first.locator('#chat-input').press('Enter');
  await expect(first.locator('.toast--error')).toContainText('ouverte dans un autre onglet');
});
