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
  // Changement voulu : le mot le plus long est lui aussi en petits jetons (une ligne chacun).
  await expect(leader.locator('.highlights li', { hasText: 'Meilleur coup : ' }).locator('.mini-word')).toHaveCount(1);
  await expect(leader.locator('.highlights li', { hasText: 'Mot le plus long : ' }).locator('.mini-word')).toHaveCount(1);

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

/** Le joueur qui a la main tape ses sept lettres à partir d'une case, vers la droite. */
async function playSevenFrom(page, row, col) {
  const letters = await rackLetters(page);
  await cell(page, row, col).click();
  for (const letter of letters) await page.keyboard.press(letter);
  // Un joker prend la lettre tapée qui n'est plus sur le chevalet.
  for (let i = letters.length; i < 7; i++) await page.keyboard.press('E');
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
}

test('fin de partie en 320 et 375 px : un mot de quatorze lettres passe à la ligne, la boîte ne déborde pas', async ({ openRoom }) => {
  test.setTimeout(45_000);
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno' });
  const pages = [host.page, guest.page];
  // Sept lettres au centre (colonnes 4 à 10), puis sept autres de part et d'autre : de la
  // colonne 0 à la colonne 13, le mot le plus long de la partie a quatorze lettres.
  const first = await currentPage(pages);
  await playSevenFrom(first, 7, 4);
  const second = await currentPage(pages);
  await playSevenFrom(second, 7, 0);
  await expect(second.locator('.history li').first()).toBeVisible();

  // Celui qui vient de jouer l'avant-dernier coup abandonne ; l'autre regarde la fin en 320 px.
  const viewer = pages.find((page) => page !== second);
  await viewer.setViewportSize({ width: 320, height: 568 });
  await viewer.locator('[data-action="resign"]:visible').first().click();
  await viewer.locator('#dialog [value="ok"]').click();

  const dialog = viewer.locator('#end-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  const longest = viewer.locator('.highlights li', { hasText: 'Mot le plus long : ' });
  await expect(longest.locator('.mini-word .tile')).toHaveCount(14);
  for (const [width, height] of [
    [320, 568],
    [375, 667],
  ]) {
    await resize(viewer, width, height);
    const sizes = await dialog.evaluate((d) => {
      const edge = d.getBoundingClientRect().left + d.clientLeft + d.clientWidth;
      const right = (selector) => [...d.querySelectorAll(selector)].map((el) => Math.round(el.getBoundingClientRect().right));
      return {
        scroll: d.scrollWidth,
        client: d.clientWidth,
        edge: Math.round(edge),
        rights: right('.mini-word, .ranking__pts, .end__actions .btn, [data-action="rematch"]'),
      };
    });
    expect(sizes.scroll, `${width} px : la boîte ne défile pas de côté`).toBeLessThanOrEqual(sizes.client);
    // Petits jetons, scores du classement et boutons du bas : rien n'est coupé à droite.
    for (const right of sizes.rights) expect(right, `${width} px : rien ne dépasse le bord de la boîte`).toBeLessThanOrEqual(sizes.edge);
  }
});

/** Le joueur qui a la main pose une lettre : au centre d'abord, puis à côté d'une lettre posée. */
async function playOneLetter(page) {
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
  const letters = await rackLetters(page);
  await cell(page, target.row, target.col).click();
  for (const letter of letters.slice(0, target.count)) await page.keyboard.press(letter);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
}

const boxOf = (page, selector) =>
  page.evaluate((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
  }, selector);
const overlap = (a, b) => Boolean(a && b) && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

test('grand écran : la partie tient dans la fenêtre, même avec un long historique et une longue discussion', async ({ openRoom }, testInfo) => {
  test.skip(isPhone(testInfo), 'grand écran seulement');
  test.setTimeout(60_000);
  // Avec le plus long temps par tour : sa mention ne doit pas faire passer le titre des scores
  // sur deux lignes en écran peu haut.
  const { host, guest } = await openRoom({ start: false });
  await host.page.locator('#turn-seconds').selectOption('600');
  await expect(guest.page.locator('.lobby')).toContainText('Temps par tour : 10 minutes');
  await host.page.locator('[data-action="start"]').click();
  const pages = [host.page, guest.page];
  for (const page of pages) await expect(page.locator('#board')).toBeVisible();
  for (const page of pages) await page.setViewportSize({ width: 1280, height: 800 });
  for (let i = 0; i < 13; i++) await playOneLetter(await currentPage(pages));
  // Celui qui attend son tour regarde : longue discussion, puis le coup de l'autre.
  const mover = await currentPage(pages);
  const viewer = pages.find((page) => page !== mover);
  await expect(viewer.locator('.history li')).toHaveCount(13);
  // Dix messages, cinq de chaque côté (le serveur en accepte huit par joueur en dix secondes).
  for (const page of [viewer, mover]) await page.locator('#tab-chat').click();
  for (let i = 0; i < 10; i++) {
    const author = i % 2 ? mover : viewer;
    await author.locator('#chat-input').fill(`Message ${i + 1}, assez long pour tenir sur deux lignes dans la colonne de droite`);
    await author.locator('#chat-input').press('Enter');
    await expect(viewer.locator('.chat__list li')).toHaveCount(i + 1);
  }
  await mover.locator('#tab-history').click();

  // Portables courants aussi : 1366 × 768 et 1280 × 720 moins les barres du navigateur, un
  // 13 pouces (1470 × 830) et un écran à peine plus haut que la mise en page resserrée.
  for (const [width, height] of [
    [1280, 800],
    [1024, 700],
    [1366, 650],
    [1280, 720],
    [1470, 830],
    [1280, 881],
  ]) {
    await resize(viewer, width, height);
    for (const tab of ['history', 'unseen', 'dico', 'chat']) {
      await viewer.locator(`#tab-${tab}`).click();
      const size = await viewer.evaluate(() => ({ scroll: document.documentElement.scrollHeight, inner: innerHeight }));
      expect(size.scroll, `${width}×${height}, onglet ${tab} : la page ne défile pas`).toBeLessThanOrEqual(size.inner);
    }
    // Discussion ouverte : son champ et le plateau sont à l'écran.
    expect(await inViewport(viewer.locator('#chat-input')), `${width}×${height} : champ de la discussion à l’écran`).toBe(true);
    expect(await inViewport(viewer.locator('#board')), `${width}×${height} : plateau à l’écran`).toBe(true);
    // Et ses messages se lisent : la place d'au moins trois messages d'une ligne (2 px près).
    const list = await viewer.locator('.chat__list').evaluate((el) => {
      const style = getComputedStyle(el.querySelector('li'));
      return { height: el.clientHeight, three: 3 * parseFloat(style.lineHeight) + 2 * parseFloat(getComputedStyle(el).rowGap) };
    });
    expect(list.height, `${width}×${height} : hauteur de la discussion`).toBeGreaterThanOrEqual(list.three - 2);
  }

  // Le coup de l'autre, discussion ouverte : la notification ne cache pas le champ.
  await resize(viewer, 1280, 800);
  await playOneLetter(mover);
  const toast = viewer.locator('#toasts .toast', { hasText: ' joue ' }).last();
  await expect(toast).toBeVisible();
  const shown = await toast.boundingBox();
  const box = { left: shown.x, right: shown.x + shown.width, top: shown.y, bottom: shown.y + shown.height };
  for (const selector of ['#chat-form', '#board', '.game__dock']) {
    expect(overlap(box, await boxOf(viewer, selector)), `notification sur ${selector}`).toBe(false);
  }
});

test('grand écran : les notifications reçues pendant le menu « ⋯ » ne cachent pas « Jouer » une fois le menu fermé', async ({ openRoom }, testInfo) => {
  test.skip(isPhone(testInfo), 'grand écran seulement');
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  for (const page of pages) await page.setViewportSize({ width: 1366, height: 650 });
  // L'autre joue puis écrit : deux notifications chez celui qui reprend la main.
  const other = await currentPage(pages);
  const me = pages.find((page) => page !== other);
  await playOneLetter(other);
  await expect(me.locator('.turn--mine')).toBeVisible();
  await other.locator('#tab-chat').click();
  await other.locator('#chat-input').fill('Bien joué, mais je vais te rattraper au prochain tour, tu vas voir !');
  await other.locator('#chat-input').press('Enter');
  await expect(me.locator('#toasts .toast--chat')).toBeVisible();
  // Une troisième, menu ouvert : elle naît dans la boîte, puis revient sur la partie.
  await me.locator('[data-action="game-menu"]').click();
  await me.locator('#dialog [data-menu="copy"]').click();
  await expect(me.locator('#dialog #toasts .toast').last()).toContainText(/Lien copié|Copiez ce lien/);
  await me.keyboard.press('Escape');
  await expect(me.locator('#dialog')).not.toHaveAttribute('open', '');
  await expect(me.locator('body > #toasts > .toast').first()).toBeVisible();

  // Notifications à l'écran, même celles qui apparaissent encore en fondu.
  const shown = await me.evaluate(() => {
    const play = document.querySelector('[data-action="play"]').getBoundingClientRect();
    return [...document.querySelectorAll('body > #toasts > .toast')]
      .filter((el) => el.checkVisibility() && el.getBoundingClientRect().height > 2)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { text: el.textContent.trim().slice(0, 40), covers: r.left < play.right && r.right > play.left && r.top < play.bottom && r.bottom > play.top };
      });
  });
  expect(shown.length, 'au moins une notification à l’écran').toBeGreaterThan(0);
  expect(shown.filter((toast) => toast.covers), 'notifications sur « Jouer »').toEqual([]);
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

  // Scores à trois chiffres (milieu de partie), en 320 et 375 px : sa pastille garde toute sa
  // largeur, rien ne déborde sur l'autre pastille ni sur le sac. Les nombres sont écrits dans
  // les pastilles le temps de la mesure.
  for (const width of [320, 375]) {
    await resize(page, width, 640);
    const layout = await page.evaluate(() => {
      for (const [i, el] of [...document.querySelectorAll('.chip .chip__pts')].entries()) el.textContent = i === 0 ? '214' : '187';
      const box = (el) => el.getBoundingClientRect();
      const chips = [...document.querySelectorAll('.chip')].map((chip) => ({
        you: chip.classList.contains('is-you'),
        box: box(chip),
        pts: box(chip.querySelector('.chip__pts')),
        overflow: chip.scrollWidth - chip.clientWidth,
      }));
      return { chips, bag: box(document.querySelector('.chips__bag')) };
    });
    const [a, b] = layout.chips;
    const mineChip = layout.chips.find((chip) => chip.you);
    expect(mineChip.overflow, `${width} px : « vous 214 » en entier`).toBeLessThanOrEqual(0);
    for (const chip of layout.chips) {
      expect(chip.pts.right, `${width} px : points dans leur pastille`).toBeLessThanOrEqual(chip.box.right + 0.5);
      expect(chip.box.right, `${width} px : pastille avant le sac`).toBeLessThanOrEqual(layout.bag.left + 0.5);
    }
    expect(a.box.right, `${width} px : pastilles côte à côte`).toBeLessThanOrEqual(b.box.left + 0.5);
  }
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
