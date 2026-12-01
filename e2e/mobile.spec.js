// Téléphone et alertes : tout le tour à l'écran, écrire en touchant, glisser au doigt, retours
// passagers, page d'invitation, son et notifications ; « Jouer » visible sur grand écran.
import { test, expect, currentPage, cell } from './helpers.js';

const isPhone = (testInfo) => testInfo.project.name === 'Pixel 7';
const phoneOnly = (testInfo) => test.skip(!isPhone(testInfo), 'téléphone (écran tactile) seulement');
const desktopOnly = (testInfo) => test.skip(isPhone(testInfo), 'ordinateur seulement');

/** Écrans de téléphone visés : iPhone SE dans Safari, iPhone SE, Android courant, iPhone 13. */
const PHONE_SIZES = [
  [375, 548],
  [375, 667],
  [360, 640],
  [390, 664],
];

const otherOf = (pages, me) => pages.find((page) => page !== me);

/** Boîtes utiles de la partie, en coordonnées de la fenêtre. */
const layout = (page) =>
  page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const { top, bottom, left, right, height } = el.getBoundingClientRect();
      return { top, bottom, left, right, height };
    };
    return {
      scrollY: window.scrollY,
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      rack: box('#rack'),
      play: box('[data-action="play"]'),
      board: box('.board-frame'),
      dock: box('.game__dock'),
    };
  });

/** Chevalet et « Jouer » entiers à l'écran sans défiler, plateau visible, pas de défilement horizontal. */
function expectTurnFits(l, label) {
  expect(l.scrollY, `${label} : page en haut`).toBe(0);
  for (const name of ['rack', 'play']) {
    expect(l[name], `${label} : ${name} présent`).not.toBeNull();
    expect(l[name].top, `${label} : haut de ${name}`).toBeGreaterThanOrEqual(0);
    expect(l[name].bottom, `${label} : bas de ${name}`).toBeLessThanOrEqual(l.innerHeight + 0.5);
  }
  expect(l.board.top, `${label} : haut du plateau`).toBeGreaterThanOrEqual(0);
  expect(l.scrollWidth, `${label} : largeur`).toBe(l.innerWidth);
}

async function setSize(pages, [width, height]) {
  for (const page of pages) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  // Une image plus tard : la mise en page a suivi la nouvelle taille.
  for (const page of pages) await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
}

const boxesIntersect = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Le joueur qui a la main pose deux lettres au centre au clavier, puis joue. */
async function playTwoLetters(page) {
  const letters = await page
    .locator('.tile--rack:not(.tile--blank) .tile__l')
    .evaluateAll((nodes) => nodes.map((n) => n.textContent));
  await cell(page, 7, 7).click();
  await page.keyboard.press(letters[0]);
  await page.keyboard.press(letters[1]);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
  return letters.slice(0, 2);
}

/** Les lettres posées ce tour, triées : ['7,6', '7,7', …]. */
const pendingCells = (page) =>
  page
    .locator('.cell:has(.tile--pending)')
    .evaluateAll((cells) => cells.map((c) => `${c.dataset.row},${c.dataset.col}`).sort());

test('téléphone : plateau, chevalet et Jouer à l’écran, bandeau de même hauteur à chaque tour', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  test.setTimeout(60_000);
  const { host, guest } = await openRoom({ start: false });
  const pages = [host.page, guest.page];
  // « Lancer la partie » est sous le pli : la partie s'ouvre quand même en haut de la page.
  await host.page.setViewportSize({ width: 375, height: 548 });
  await host.page.locator('[data-action="start"]').click();
  await expect(host.page.locator('#board')).toBeVisible();
  expect(await host.page.evaluate(() => window.scrollY)).toBe(0);
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  // Sans minuteur : à mon tour, et pendant le tour de l'adversaire.
  const reference = {};
  for (const size of PHONE_SIZES) {
    await setSize(pages, size);
    const mine = await layout(me);
    const theirs = await layout(other);
    expectTurnFits(mine, `${size.join('×')}, à mon tour`);
    expectTurnFits(theirs, `${size.join('×')}, tour adverse`);
    expect(Math.abs(mine.dock.height - theirs.dock.height), `${size.join('×')} : hauteur du bandeau`).toBeLessThanOrEqual(2);
    reference[size.join('x')] = mine.dock.height;
  }

  // Nouvelle partie avec deux minutes par tour, puis un adversaire hors ligne.
  await guest.page.locator('[data-action="resign"]').click();
  await guest.page.locator('#dialog [value="ok"]').click();
  await host.page.locator('#end-dialog [data-action="back-to-lobby"]').click();
  await expect(guest.page.locator('.lobby')).toBeVisible();
  await host.page.locator('#turn-seconds').selectOption('120');
  await expect(guest.page.locator('.lobby')).toContainText('Temps par tour : 2 minutes');
  await host.page.locator('[data-action="start"]').click();
  const me2 = await currentPage(pages);
  const other2 = otherOf(pages, me2);
  await expect(other2.locator('#turn-timer')).toHaveText(/^\d:\d\d$/);
  for (const size of PHONE_SIZES) {
    await setSize(pages, size);
    for (const [page, label] of [
      [me2, 'à mon tour, avec minuteur'],
      [other2, 'tour adverse, avec minuteur'],
    ]) {
      const l = await layout(page);
      expectTurnFits(l, `${size.join('×')}, ${label}`);
      expect(Math.abs(l.dock.height - reference[size.join('x')]), `${size.join('×')}, ${label} : hauteur du bandeau`).toBeLessThanOrEqual(2);
    }
  }

  // Le joueur qui a la main ferme sa page : l'autre peut bientôt passer son tour.
  await me2.close();
  const skip = other2.locator('[data-action="skip-absent"]');
  await expect(skip).toBeVisible();
  // Lu seul (au Tab), le bouton nomme le joueur dont il passe le tour ; le délai s'écoule.
  const absent = me2 === host.page ? 'd’Alice' : 'de Bruno';
  const skipName = new RegExp(`^Passer le tour ${absent} \\(dans \\d+ s\\)$`);
  await expect(skip).toHaveAccessibleName(skipName);
  await expect(skip).toBeDisabled();
  const when = skip.locator('.turn__skip-when');
  const firstWait = await when.textContent();
  await expect(when).not.toHaveText(firstWait, { timeout: 3000 });
  await expect(skip).toHaveAccessibleName(skipName);
  for (const size of PHONE_SIZES) {
    await setSize([other2], size);
    const l = await layout(other2);
    expectTurnFits(l, `${size.join('×')}, adversaire hors ligne`);
    expect(Math.abs(l.dock.height - reference[size.join('x')]), `${size.join('×')}, adversaire hors ligne : hauteur du bandeau`).toBeLessThanOrEqual(2);
    // Le bouton tient dans la ligne du tour, au-dessus du chevalet.
    const button = await skip.boundingBox();
    expect(button.y + button.height, `${size.join('×')} : bouton au-dessus du chevalet`).toBeLessThanOrEqual(l.rack.top);
  }
});

test('téléphone : toucher une case puis ses lettres écrit le mot, dans les deux sens', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  await me.setViewportSize({ width: 375, height: 667 });
  const letters = me.locator('.tile--rack:not(.tile--blank)');
  const cursor = me.locator('.cell--cursor');

  // Lettre choisie puis case : posée, et aucune flèche ne reste sur le plateau.
  await letters.first().tap();
  await expect(me.locator('.preview')).toHaveText(/^Touchez une case pour poser le [A-Z]\.$/);
  await cell(me, 7, 7).tap();
  await expect(cell(me, 7, 7).locator('.tile--pending')).toBeVisible();
  await expect(cursor).toHaveCount(0);
  await me.locator('[data-action="recall"]').tap();
  await expect(me.locator('.tile--pending')).toHaveCount(0);

  // Case touchée, puis trois lettres dans l'ordre : elles s'écrivent vers la droite.
  await cell(me, 7, 6).tap();
  await expect(cell(me, 7, 6)).toHaveClass(/cell--cursor/);
  await expect(me.locator('.preview')).toHaveText(
    'Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour écrire vers le bas.',
  );
  for (let i = 0; i < 3; i++) await letters.first().tap();
  await expect.poll(() => pendingCells(me)).toEqual(['7,6', '7,7', '7,8']);
  await expect(cell(me, 7, 9)).toHaveClass(/cell--cursor/);
  await expect(me.locator('.preview--ok')).toContainText(/\d+ points?/);

  // La dernière lettre touchée revient sur le chevalet, et le curseur recule sur sa case.
  await cell(me, 7, 8).tap();
  await expect.poll(() => pendingCells(me)).toEqual(['7,6', '7,7']);
  await expect(cell(me, 7, 8)).toHaveClass(/cell--cursor/);

  // « Reprendre » : les lettres reviennent et le curseur retourne au début du mot ; la lettre
  // touchée ensuite s'écrit sur cette case, pas là où le mot s'arrêtait.
  await me.locator('[data-action="recall"]').tap();
  await expect(me.locator('.tile--pending')).toHaveCount(0);
  await expect(cursor).toHaveCount(1);
  await expect(cell(me, 7, 6)).toHaveClass(/cell--cursor/);
  await expect(cell(me, 7, 6)).toHaveClass(/cursor-h/);
  await expect(me.locator('.preview')).toHaveText(
    'Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour écrire vers le bas.',
  );
  await letters.first().tap();
  await expect.poll(() => pendingCells(me)).toEqual(['7,6']);
  await expect(cell(me, 7, 7)).toHaveClass(/cell--cursor/);

  // Case touchée ailleurs sans rien y écrire : « Reprendre » ne laisse aucun curseur, et l'on
  // peut de nouveau choisir une lettre, puis sa case.
  await cell(me, 9, 9).tap();
  await expect(cell(me, 9, 9)).toHaveClass(/cell--cursor/);
  await me.locator('[data-action="recall"]').tap();
  await expect(me.locator('.tile--pending')).toHaveCount(0);
  await expect(cursor).toHaveCount(0);
  await letters.first().tap();
  await expect(me.locator('.preview')).toHaveText(/^Touchez une case pour poser le [A-Z]\.$/);
  await cell(me, 7, 7).tap();
  await expect.poll(() => pendingCells(me)).toEqual(['7,7']);
  await expect(cursor).toHaveCount(0);

  // Deux touchers sur la même case : on écrit vers le bas (et un troisième enlèverait le
  // curseur : la consigne le dit, changement voulu).
  await me.locator('[data-action="recall"]').tap();
  await cell(me, 7, 6).tap();
  await cell(me, 7, 6).tap();
  await expect(cell(me, 7, 6)).toHaveClass(/cursor-v/);
  await expect(me.locator('.preview')).toContainText('enlever le curseur');
  await letters.first().tap();
  await letters.first().tap();
  await expect.poll(() => pendingCells(me)).toEqual(['7,6', '8,6']);
  await expect(cell(me, 9, 6)).toHaveClass(/cell--cursor/);
});

test('téléphone : un troisième toucher sur la case enlève le curseur', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  await me.setViewportSize({ width: 375, height: 667 });
  const board = me.locator('#board');
  const preview = me.locator('.preview');

  await cell(me, 7, 6).tap();
  await expect(cell(me, 7, 6)).toHaveClass(/cursor-h/);
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-6');
  await expect(preview).toHaveText('Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour écrire vers le bas.');
  await cell(me, 7, 6).tap();
  await expect(cell(me, 7, 6)).toHaveClass(/cursor-v/);
  await expect(preview).toHaveText('Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour enlever le curseur.');
  await cell(me, 7, 6).tap();
  await expect(me.locator('.cell--cursor')).toHaveCount(0);
  await expect(board).not.toHaveAttribute('aria-activedescendant');
  await expect(board).toBeFocused();

  // Un nouveau toucher repart vers la droite, avec la consigne habituelle.
  await cell(me, 7, 6).tap();
  await expect(cell(me, 7, 6)).toHaveClass(/cursor-h/);
  await expect(preview).toHaveText('Touchez vos lettres dans l’ordre du mot. Touchez encore la case pour écrire vers le bas.');
});

test('téléphone : la lettre glissée monte au-dessus du doigt, qui vise la case au-dessus de lui', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  await me.setViewportSize({ width: 375, height: 667 });

  const tile = me.locator('.tile--rack:not(.tile--blank)').first();
  const from = await tile.boundingBox();
  const target = await cell(me, 8, 7).boundingBox();
  const start = { x: from.x + from.width / 2, y: from.y + from.height / 2 };
  // Le doigt finit 56 px sous la case visée.
  const finger = { x: target.x + target.width / 2, y: target.y + target.height / 2 + 56 };

  const cdp = await me.context().newCDPSession(me);
  const touch = (type, point) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [{ x: point.x, y: point.y, id: 1 }] : [] });
  await touch('touchStart', start);
  const steps = 12;
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', { x: start.x + ((finger.x - start.x) * i) / steps, y: start.y + ((finger.y - start.y) * i) / steps });
  }

  // Chrome remet les mouvements du doigt à la page image par image : on attend la dernière.
  const midDrag = await me.evaluate(async ({ x, y }) => {
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const rect = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const ghost = document.querySelector('.drag-ghost');
    const drop = document.querySelector('.cell--drop');
    return {
      ghost: ghost && rect(ghost),
      drop: drop && rect(drop),
      dropId: drop?.id ?? null,
      aimedId: document.elementFromPoint(x, y - 56)?.closest('.cell')?.id ?? null,
    };
  }, finger);
  expect(midDrag.ghost, 'lettre glissée affichée').not.toBeNull();
  expect(midDrag.dropId).toBe('cell-8-7');
  expect(midDrag.aimedId).toBe('cell-8-7');
  expect(boxesIntersect(midDrag.ghost, midDrag.drop), 'la lettre glissée ne cache pas la case visée').toBe(false);

  await touch('touchEnd');
  await cdp.detach();
  await expect(cell(me, 8, 7).locator('.tile--pending')).toBeVisible();
  await expect(me.locator('.drag-ghost')).toHaveCount(0);
});

test('ordinateur : à la souris, la case visée reste celle sous le pointeur', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const tile = await me.locator('.tile--rack:not(.tile--blank)').first().boundingBox();
  const target = await cell(me, 7, 7).boundingBox();
  const to = { x: target.x + target.width / 2, y: target.y + target.height / 2 };
  await me.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
  await me.mouse.down();
  await me.mouse.move(to.x, to.y, { steps: 10 });
  await expect(me.locator('.cell--drop')).toHaveAttribute('id', 'cell-7-7');
  await me.mouse.up();
  await expect(cell(me, 7, 7).locator('.tile--pending')).toBeVisible();
});

/** Boîte d'un élément dans la fenêtre ({ left, right, top, bottom }), ou null. */
const rectOf = (page, selector) =>
  page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) return null;
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return { left, right, top, bottom };
  }, selector);

/** Les notifications affichées (visibles) de la page. */
const visibleToasts = (page) =>
  page.locator('#toasts .toast').evaluateAll((toasts) =>
    toasts
      .filter((t) => t.checkVisibility())
      .map((t) => {
        const { left, right, top, bottom } = t.getBoundingClientRect();
        return { left, right, top, bottom, text: t.textContent };
      }),
  );

// Changement voulu : le message se pose désormais au-dessus du bandeau du joueur (ou dessous
// s'il reste la place), et non plus en haut de l'écran. Le texte lu ne change pas.
test('téléphone : un seul message après le coup adverse, au-dessus du bandeau, loin du chevalet', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  // Premier coup vu en 375 × 667, deuxième (joué par l'autre) vu en 320 × 568.
  for (const [player, viewer, size] of [
    [me, other, [375, 667]],
    [other, me, [320, 568]],
  ]) {
    await setSize([viewer], size);
    // Le message de son propre coup est parti : il ne reste que celui du coup adverse.
    const toasts = viewer.locator('#toasts .toast');
    await expect(toasts).toHaveCount(0);
    const [first, second] = player === me ? await playTwoLetters(player) : await playTwoLettersBelow(player);
    await expect(viewer.locator('.turn--mine')).toBeVisible();
    await expect(toasts).toHaveCount(1);
    await expect(toasts).toHaveText(new RegExp(`joue [A-Z]*${first}${second}[A-Z]* : \\d+ points?\\. À vous de jouer\\.$`));
    const shown = await visibleToasts(viewer);
    expect(shown, `${size.join('×')} : une seule notification visible`).toHaveLength(1);
    const [toastBox] = shown;
    const l = await layout(viewer);
    const label = size.join('×');
    expect(boxesIntersect(toastBox, l.rack), `${label} : message sur le chevalet`).toBe(false);
    expect(boxesIntersect(toastBox, l.play), `${label} : message sur « Jouer »`).toBe(false);
    expect(boxesIntersect(toastBox, await rectOf(viewer, '.topbar__chips')), `${label} : message sur les scores`).toBe(false);
    if (size[0] === 375) expect(boxesIntersect(toastBox, await rectOf(viewer, '#board')), `${label} : message sur le plateau`).toBe(false);
  }
});

/** Deuxième coup : deux lettres sous la case centrale (le mot passe par une lettre posée). */
async function playTwoLettersBelow(page) {
  const letters = await page
    .locator('.tile--rack:not(.tile--blank) .tile__l')
    .evaluateAll((nodes) => nodes.map((n) => n.textContent));
  await cell(page, 8, 7).click();
  await page.keyboard.press(' ');
  await page.keyboard.press(letters[0]);
  await page.keyboard.press(letters[1]);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
  return letters.slice(0, 2);
}

test('ordinateur : le message du coup adverse ne cache ni le plateau, ni le chevalet, ni les actions', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);
  await setSize([other], [1280, 800]);
  await playTwoLetters(me);
  await expect(other.locator('.turn--mine')).toBeVisible();
  const shown = await visibleToasts(other);
  expect(shown).toHaveLength(1);
  for (const selector of ['#board', '.actions', '#rack']) {
    expect(boxesIntersect(shown[0], await rectOf(other, selector)), `message sur ${selector}`).toBe(false);
  }
});

test('téléphone : un message reçu s’affiche, et le toucher ouvre la discussion', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom({ hostName: 'Alice', guestName: 'Bruno' });
  await guest.page.setViewportSize({ width: 375, height: 667 });

  await host.page.locator('#tab-chat').click();
  await host.page.locator('#chat-input').fill('On joue la revanche après ?');
  await host.page.locator('#chat-input').press('Enter');

  const page = guest.page;
  const chatToast = page.locator('.toast--chat');
  await expect(chatToast).toContainText('Alice : On joue la revanche après ?');
  await expect(chatToast).toContainText('Ouvrir la discussion');
  // Le nombre de messages non lus est aussi sur le menu « ⋯ ».
  await expect(page.locator('.topbar__menu .badge')).toHaveText('1');
  await expect(page.locator('#tab-chat .badge')).toHaveText('1');

  await chatToast.tap();
  await expect(page.locator('#tab-chat')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#tab-chat .badge')).toHaveCount(0);
  await expect(page.locator('.topbar__menu .badge')).toHaveCount(0);
  await expect(page.locator('.chat__list')).toContainText('On joue la revanche après ?');
  await expect(page.locator('.game__tabs')).toBeInViewport();
  await expect(chatToast).toHaveCount(0);
});

test('téléphone : une lettre préparée sur une case que l’adversaire prend revient, avec un message', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  // L'autre prépare son coup en attendant : une lettre sur la case centrale.
  await other.locator('.tile--rack:not(.tile--blank)').first().tap();
  await cell(other, 7, 7).tap();
  await expect(cell(other, 7, 7).locator('.tile--pending')).toBeVisible();

  await playTwoLetters(me);
  await expect(other.locator('#toasts')).toContainText('Case prise : la lettre est revenue sur votre chevalet.');
  await expect(other.locator('.tile--pending')).toHaveCount(0);
  await expect(other.locator('.tile--rack')).toHaveCount(7);
});

test('case prise : la notification d’un coup aux noms longs ne cache ni le plateau, ni le chevalet, ni les actions', async ({ openRoom }) => {
  test.setTimeout(45_000);
  // Des noms longs, pour un message long : « Marie-Christine joue AB : 14 points. Case prise :
  // … ». Tablette en hauteur : une ou deux lignes, sur la ligne de l'aperçu ou sous le bandeau.
  // Téléphone de 375 px : deux lignes sur l'aperçu (police du jeu), ou trois qui passent sur
  // deux en lettres plus petites, sous le bandeau (police de repli large, celle de la CI).
  for (const [width, height] of [
    [768, 1024],
    [820, 1180],
    [375, 667],
  ]) {
    const label = `${width}×${height}`;
    const { host, guest } = await openRoom({ hostName: 'Marie-Christine', guestName: 'Jean-Christophe' });
    const pages = [host.page, guest.page];
    const me = await currentPage(pages);
    const other = otherOf(pages, me);
    await setSize([other], [width, height]);
    // L'autre prépare son coup en attendant : une lettre sur la case centrale, que le coup prend.
    await other.locator('.tile--rack:not(.tile--blank)').first().click();
    await cell(other, 7, 7).click();
    await expect(cell(other, 7, 7).locator('.tile--pending')).toBeVisible();
    await playTwoLetters(me);

    const toast = other.locator('#toasts .toast', { hasText: 'Case prise' });
    await expect(toast).toBeVisible();
    // Sa place finale, une fois son arrivée jouée.
    await expect.poll(() => toast.evaluate((el) => el.getAnimations().length)).toBe(0);
    const shown = await toast.evaluate((el) => {
      const { top, bottom, left, right } = el.getBoundingClientRect();
      return { top, bottom, left, right };
    });
    const boxes = await other.evaluate(() =>
      Object.fromEntries(
        ['#board', '#rack', '.actions'].map((selector) => {
          const { top, bottom, left, right } = document.querySelector(selector).getBoundingClientRect();
          return [selector, { top, bottom, left, right }];
        }),
      ),
    );
    for (const [selector, box] of Object.entries(boxes)) {
      expect(boxesIntersect(shown, box), `${label} : notification sur ${selector}`).toBe(false);
    }
    expect(shown.bottom, `${label} : notification à l’écran`).toBeLessThanOrEqual(height);
    for (const page of pages) await page.context().close();
  }
});

test('téléphone peu haut : « Plus… » mène à Échanger et à Passer', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  for (const page of pages) await page.setViewportSize({ width: 375, height: 667 });
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  await expect(me.locator('[data-action="exchange"]')).toBeHidden();
  await expect(me.locator('[data-action="pass"]')).toBeHidden();
  await expect(other.locator('[data-action="more"]')).toBeDisabled();

  // Échanger : le choix des lettres, puis l'échange.
  await me.locator('[data-action="more"]').tap();
  await expect(me.getByRole('dialog', { name: 'Autres actions' })).toBeVisible();
  await me.locator('#dialog [value="exchange"]').tap();
  await expect(me.locator('#dialog')).not.toHaveAttribute('open', '');
  const confirm = me.locator('[data-action="exchange-confirm"]');
  await expect(confirm).toBeVisible();
  await me.locator('.tile--rack').nth(0).tap();
  await me.locator('.tile--rack').nth(1).tap();
  await expect(confirm).toHaveText('Échanger 2 lettres');
  await confirm.tap();
  await expect(me.locator('.toast--success')).toContainText('2 lettres échangées.');
  await expect(other.locator('.turn--mine')).toBeVisible();

  // Passer : la confirmation habituelle, puis la main revient.
  await other.locator('[data-action="more"]').tap();
  await other.locator('#dialog [value="pass"]').tap();
  await expect(other.locator('#dialog-title')).toHaveText('Passer votre tour ?');
  await other.locator('#dialog [value="ok"]').tap();
  await expect(me.locator('.turn--mine')).toBeVisible();
});

test('téléphone : le menu « ⋯ » réunit le salon, le son et l’abandon', async ({ openRoom }, testInfo) => {
  phoneOnly(testInfo);
  const { code, host } = await openRoom();
  const page = host.page;
  await page.setViewportSize({ width: 375, height: 667 });
  // Sur téléphone, la plaque et « Abandonner » quittent la barre du haut.
  await expect(page.locator('.topbar .plaque')).toBeHidden();
  await expect(page.locator('.topbar__chips')).toBeVisible();

  await page.locator('[data-action="game-menu"]').tap();
  const dialog = page.getByRole('dialog', { name: 'Menu de la partie' });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.menu__facts dd').first()).toHaveText(code);
  // Interrupteur : un nom fixe et son état (changement voulu : « Son activé » et « Son coupé »
  // étaient les libellés d'avant).
  const sound = page.locator('#dialog [data-menu="sound"]');
  await expect(sound).toHaveAccessibleName('Son des alertes');
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  await sound.tap();
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  await expect(sound).toHaveAccessibleName('Son des alertes');
  expect(await page.evaluate(() => localStorage.getItem('lc:sound'))).toBe('false');
  await expect(dialog).toBeVisible();

  await page.locator('#dialog [value="resign"]').tap();
  await expect(page.locator('#dialog-title')).toHaveText('Abandonner la partie ?');
  await page.locator('#dialog [value="cancel"]').tap();
  await expect(page.locator('#dialog')).not.toHaveAttribute('open', '');
});

test('invitation : rejoindre depuis le lien, puis messages qui restent si la partie a commencé ou si le salon n’existe pas', async ({
  openRoom,
  newPlayer,
}, testInfo) => {
  phoneOnly(testInfo);
  const { code, host } = await openRoom({ hostName: 'Alice', guestName: 'Bruno', start: false });

  // Salon d'attente : qui attend, et « Rejoindre la partie » visible sans défiler.
  const third = await newPlayer('troisième');
  await third.page.setViewportSize({ width: 375, height: 667 });
  await third.page.goto(`/?salon=${code}`);
  await expect(third.page.getByRole('heading', { level: 1 })).toHaveText(`Invitation au salon ${code}`);
  await expect(third.page.locator('.invite-card__text')).toHaveText('Alice et Bruno vous attendent (2/4).');
  const join = third.page.getByRole('button', { name: 'Rejoindre la partie' });
  await expect(join).toBeInViewport({ ratio: 1 });
  await expect(third.page.locator('#name')).toBeFocused();
  await third.page.locator('#name').fill('Chloé');
  await join.tap();
  await expect(third.page.locator('.lobby__players')).toContainText('Alice');
  await expect(host.page.locator('.lobby__players')).toContainText('Chloé');
  // Le code du salon s'affiche sans valeur en points (5 et S, 0 et O…).
  await expect(host.page.locator('.code-tiles .tile__v')).toHaveCount(0);

  // Partie lancée : le message reste, avec de quoi créer son propre salon.
  await host.page.locator('[data-action="start"]').click();
  await expect(host.page.locator('#board')).toBeVisible();
  const late = await newPlayer('retardataire', { clock: true });
  await late.page.setViewportSize({ width: 375, height: 667 });
  await late.page.goto(`/?salon=${code}`);
  const playing = late.page.locator('.invite-card__text');
  await expect(playing).toHaveText(
    'La partie a déjà commencé dans ce salon. Vous pourrez la rejoindre quand l’hôte relancera une partie, ou créez votre salon.',
  );
  await late.page.clock.fastForward(5_000);
  await expect(playing).toBeVisible();
  await expect(late.page.getByRole('button', { name: 'Créer un salon' })).toBeVisible();

  // Code inconnu (la lettre O n'est jamais utilisée dans les codes).
  await late.page.goto('/?salon=OOOOO');
  const missing = late.page.locator('.invite-card__text');
  await expect(missing).toContainText('Ce lien ne mène plus à aucun salon : il a peut-être été fermé.');
  await late.page.clock.fastForward(5_000);
  await expect(missing).toBeVisible();
  await expect(late.page.locator('body')).not.toContainText('Vérifiez le code');

  // « Créer un salon » depuis l'invitation : un nouveau salon, au pseudo choisi.
  await late.page.locator('#name').fill('Dominique');
  await late.page.getByRole('button', { name: 'Créer un salon' }).click();
  await expect(late.page.locator('.lobby__players')).toContainText('Dominique');
});

/**
 * Remplace, avant le chargement de la page : l'audio (compte les notes jouées), Notification
 * (accord donné ou non) et le service worker (compte les notifications), et permet de cacher
 * l'onglet (window.__setHidden). `notification: false` : pas d'API Notification du tout (iOS).
 */
async function stubAlerts(context, { permission = 'granted', notification = true } = {}) {
  await context.addInitScript(
    ({ permission, notification }) => {
      window.__alerts = { notes: 0, notifications: [], asked: 0 };
      const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
      class FakeAudioContext {
        constructor() {
          this.state = 'running';
          this.currentTime = 0;
          this.destination = {};
        }
        resume() {
          return Promise.resolve();
        }
        createOscillator() {
          window.__alerts.notes += 1;
          return { type: 'sine', frequency: { value: 0 }, connect() {}, start() {}, stop() {} };
        }
        createGain() {
          return { gain: param, connect() {} };
        }
      }
      window.AudioContext = FakeAudioContext;
      window.webkitAudioContext = undefined;
      if (notification) {
        let state = permission;
        window.Notification = class {
          static get permission() {
            return state;
          }
          static requestPermission() {
            window.__alerts.asked += 1;
            state = 'granted';
            return Promise.resolve(state);
          }
        };
      } else {
        delete window.Notification;
      }
      const registration = {
        showNotification(title, options) {
          window.__alerts.notifications.push({ title, ...options });
          return Promise.resolve();
        },
      };
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: { register: () => Promise.resolve(registration), ready: Promise.resolve(registration) },
      });
      let hidden = false;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });
      window.__setHidden = (value) => {
        hidden = value;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    },
    { permission, notification },
  );
}

const alerts = (page) => page.evaluate(() => window.__alerts);

test('alertes : son, notification, titre et icône quand la main revient sur un onglet caché', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { code, host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);
  const player = other === host.page ? host : guest;

  await stubAlerts(player.context);
  await other.reload();
  await expect(other.locator('.tile--rack')).toHaveCount(7);
  // Premier geste sur la page : l'audio peut démarrer.
  await other.locator('#tab-unseen').click();
  await other.evaluate(() => window.__setHidden(true));

  await playTwoLetters(me);
  await expect(other.locator('.turn--mine')).toBeVisible();
  await expect.poll(async () => (await alerts(other)).notifications.length).toBe(1);
  const [shown] = (await alerts(other)).notifications;
  expect(shown.title).toBe('À vous de jouer');
  expect(shown.tag).toBe('lc-turn');
  expect(shown.body).toMatch(new RegExp(`joue [A-Z]+ : \\d+ points?\\. · Salon ${code}$`));
  expect((await alerts(other)).notes).toBe(2);

  // Onglet caché : le titre alterne, l'icône porte un point. Lu toutes les 100 ms : au rythme
  // par défaut (une lecture par seconde, comme le titre), chaque lecture peut tomber sur le
  // même titre pendant 3 s.
  await expect.poll(() => other.title(), { timeout: 3_000, intervals: [100] }).toBe('• À vous de jouer');
  await expect.poll(() => other.title(), { timeout: 3_000, intervals: [100] }).toBe('(À vous) Lettres croisées');
  await expect(other.locator('#favicon')).toHaveAttribute('href', '/favicon-turn.svg');

  // Retour sur l'onglet : titre et icône habituels.
  await other.evaluate(() => window.__setHidden(false));
  await expect(other.locator('#favicon')).toHaveAttribute('href', '/favicon.svg');
  await other.waitForTimeout(1_200);
  expect(await other.title()).toBe('(À vous) Lettres croisées');

  // Le coup est joué : le titre redevient celui du jeu.
  await playTwoLettersElsewhere(other);
  await expect.poll(() => other.title()).toBe('Lettres croisées');
});

/** Deuxième coup de la partie : deux lettres sous le centre, accrochées au premier mot. */
async function playTwoLettersElsewhere(page) {
  const letters = await page
    .locator('.tile--rack:not(.tile--blank) .tile__l')
    .evaluateAll((nodes) => nodes.map((n) => n.textContent));
  await cell(page, 8, 7).click();
  await page.keyboard.press(' ');
  await page.keyboard.press(letters[0]);
  await page.keyboard.press(letters[1]);
  await expect(page.locator('.preview--ok')).toBeVisible();
  await page.locator('[data-action="play"]').click();
  await expect(page.locator('.turn--mine')).toHaveCount(0);
}

test('alertes : son coupé, aucune note ; sans API Notification, aucune erreur ni bouton', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { host, guest } = await openRoom({ start: false });

  // L'invité a coupé le son ; son navigateur n'a pas de notifications (comme Safari sur iPhone).
  await stubAlerts(guest.context, { notification: false });
  await guest.page.evaluate(() => localStorage.setItem('lc:sound', 'false'));
  await guest.page.reload();
  await expect(guest.page.locator('.lobby')).toBeVisible();
  // Changement voulu : l'interrupteur dit son état par aria-pressed, plus par son libellé.
  const sound = guest.page.locator('[data-action="sound"]');
  await expect(sound).toHaveAccessibleName('Son des alertes');
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  await expect(guest.page.locator('[data-action="notify"]')).toHaveCount(0);
  await expect(guest.page.locator('.alerts')).toContainText('Le son est coupé.');
  await guest.page.locator('.lobby h1').click();

  await host.page.locator('[data-action="start"]').click();
  await expect(guest.page.locator('#board')).toBeVisible();
  const me = await currentPage([host.page, guest.page]);
  if (me === host.page) {
    await playTwoLetters(host.page);
    await expect(guest.page.locator('.turn--mine')).toBeVisible();
  }
  await guest.page.waitForTimeout(300);
  expect((await alerts(guest.page)).notes).toBe(0);
  expect((await alerts(guest.page)).notifications).toEqual([]);
});

test('alertes : l’accord pour les notifications se demande d’un bouton du salon, jamais seul', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { guest } = await openRoom({ start: false });
  await stubAlerts(guest.context, { permission: 'default' });
  await guest.page.reload();
  await expect(guest.page.locator('.lobby')).toBeVisible();
  expect((await alerts(guest.page)).asked).toBe(0);

  const ask = guest.page.getByRole('button', { name: 'Me prévenir quand c’est mon tour' });
  await ask.click();
  await expect(guest.page.locator('.toast--success')).toContainText('une notification vous préviendra');
  await expect(ask).toHaveCount(0);
  expect((await alerts(guest.page)).asked).toBe(1);
  await expect(guest.page.locator('.alerts')).toContainText('Une notification s’affiche aussi');
});

test('salon : l’interrupteur « Son des alertes » dit son état et garde le focus', async ({ openRoom }) => {
  const { host } = await openRoom({ start: false });
  const page = host.page;
  const sound = page.locator('[data-action="sound"]');
  await expect(sound).toHaveAccessibleName('Son des alertes');
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  await expect(sound).toHaveAccessibleName('Son des alertes');
  await expect(sound).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('lc:sound'))).toBe('false');
  await sound.click();
  await expect(sound).toHaveAttribute('aria-pressed', 'true');
});

/** Mesures de la partie sur grand écran : plateau, cases, codes des cases, aperçu, actions. */
const desktopLayout = (page) =>
  page.evaluate(() => {
    const box = (selector) => {
      const el = document.querySelector(selector);
      if (!el) return null;
      const { top, bottom, left, right, width, height } = el.getBoundingClientRect();
      return { top, bottom, left, right, width, height };
    };
    const play = document.querySelector('[data-action="play"]');
    return {
      innerHeight,
      innerWidth,
      scrollY,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      frame: box('.board-frame'),
      cell: box('#cell-0-0'),
      labelBefore: getComputedStyle(document.querySelector('.cell__label'), '::before').content,
      rack: box('#rack'),
      preview: box('.dock__preview'),
      play: box('[data-action="play"]'),
      playEnabled: Boolean(play && !play.disabled),
      clipped: [...document.querySelectorAll('.actions .btn')]
        .filter((btn) => btn.checkVisibility() && btn.scrollWidth > btn.clientWidth)
        .map((btn) => btn.textContent.trim()),
    };
  });

/** Entièrement dans la fenêtre (page en haut). */
function expectInView(l, name, label) {
  expect(l[name], `${label} : ${name} présent`).not.toBeNull();
  expect(l[name].top, `${label} : haut de ${name}`).toBeGreaterThanOrEqual(0);
  expect(l[name].bottom, `${label} : bas de ${name}`).toBeLessThanOrEqual(l.innerHeight + 0.5);
}

test('ordinateur : « Jouer » visible sans défiler en 1280 × 800 et 1024 × 700', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);

  // Deux lettres posées : le plateau, le chevalet, l'aperçu et « Jouer » actif.
  const [first, second] = await me
    .locator('.tile--rack:not(.tile--blank) .tile__l')
    .evaluateAll((nodes) => nodes.map((n) => n.textContent));
  await cell(me, 7, 7).click();
  await me.keyboard.press(first);
  await me.keyboard.press(second);
  await expect(me.locator('.preview--ok')).toBeVisible();

  for (const [width, height] of [
    [1280, 800],
    [1024, 700],
  ]) {
    const label = `${width}×${height}`;
    await setSize([me], [width, height]);
    const l = await desktopLayout(me);
    expect(l.scrollY).toBe(0);
    for (const name of ['rack', 'preview', 'play']) expectInView(l, name, label);
    expect(l.playEnabled, `${label} : « Jouer » actif`).toBe(true);
    expect(l.frame.top).toBeGreaterThanOrEqual(0);
    expect(l.frame.bottom, `${label} : bas du plateau`).toBeLessThanOrEqual(l.innerHeight - 8 + 0.5);
    expect(l.scrollWidth, `${label} : largeur`).toBe(l.clientWidth);
    expect(l.clipped, `${label} : libellés coupés`).toEqual([]);
    if (width === 1280) {
      // Le plateau est la pièce maîtresse : grand, avec les codes longs (« lettre ×2 »).
      expect(l.frame.width).toBeGreaterThanOrEqual(680);
      expect(l.cell.width).toBeGreaterThanOrEqual(44);
      expect(l.labelBefore).toBe('none');
    }
  }

  // Juste au-dessus du passage à une colonne : rien ne déborde, aucun libellé n'est coupé.
  await setSize([me], [901, 700]);
  const narrow = await desktopLayout(me);
  expect(narrow.scrollWidth).toBe(narrow.clientWidth);
  expect(narrow.clipped).toEqual([]);
});

test('ordinateur : à quatre (deux ordinateurs), « Jouer » reste visible en 1024 × 700', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  test.setTimeout(45_000);
  const { host, guest } = await openRoom({ start: false });
  for (const level of ['facile', 'moyen']) {
    await host.page.locator('#bot-level').selectOption(level);
    await host.page.locator('[data-action="add-bot"]').click();
    await expect(guest.page.locator('.lobby__players')).toContainText(`Ordinateur (${level})`);
  }
  await host.page.locator('[data-action="start"]').click();
  await expect(host.page.locator('#board')).toBeVisible();
  await setSize([host.page], [1024, 700]);
  const l = await desktopLayout(host.page);
  expect(l.scrollY).toBe(0);
  expectInView(l, 'play', '1024×700, quatre joueurs');
  expectInView(l, 'rack', '1024×700, quatre joueurs');
  expect(l.scrollWidth).toBe(l.clientWidth);
  await expect(host.page.locator('.carnet li')).toHaveCount(4);
});

test('tablette en hauteur : plateau, chevalet et Jouer à l’écran, bandeau de même hauteur', async ({ openRoom }, testInfo) => {
  desktopOnly(testInfo);
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  for (const size of [
    [768, 1024],
    [820, 1180],
  ]) {
    const label = size.join('×');
    await setSize(pages, size);
    const mine = await layout(me);
    const theirs = await layout(other);
    for (const [l, who] of [
      [mine, 'à mon tour'],
      [theirs, 'tour adverse'],
    ]) {
      expectTurnFits(l, `${label}, ${who}`);
      expect(l.board.right - l.board.left, `${label}, ${who} : largeur du plateau`).toBeGreaterThanOrEqual(640);
      expect(l.dock.top, `${label}, ${who} : bandeau sous le plateau`).toBeGreaterThanOrEqual(l.board.bottom - 1);
    }
    expect(Math.abs(mine.dock.height - theirs.dock.height), `${label} : hauteur du bandeau`).toBeLessThanOrEqual(2);

    // Mode échange : même hauteur de bandeau.
    await me.locator('[data-action="exchange"]').click();
    await expect(me.locator('[data-action="exchange-confirm"]')).toBeVisible();
    const exchange = await layout(me);
    expect(Math.abs(exchange.dock.height - mine.dock.height), `${label} : hauteur du bandeau en échange`).toBeLessThanOrEqual(2);
    expect(exchange.dock.top).toBeGreaterThanOrEqual(exchange.board.bottom - 1);
    await me.locator('[data-action="exchange-cancel"]').click();
    await expect(me.locator('[data-action="exchange-confirm"]')).toHaveCount(0);
  }
});
