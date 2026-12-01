// Accessibilité et rendu par régions : focus, plateau au clavier, annonces, boîtes de dialogue,
// classement final, petits écrans, contrastes et contraste élevé de Windows.
import { test, expect, currentPage, rackLetters, cell, captureSocket } from './helpers.js';

const isDesktop = (testInfo) => testInfo.project.name === 'Desktop Chrome';

/** Élément focalisé, décrit par son id, son action ou sa balise. */
const activeKey = (page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'BODY';
    return el.id ? `#${el.id}` : el.dataset.action ? `action:${el.dataset.action}` : el.tagName;
  });

const otherOf = (pages, me) => pages.find((page) => page !== me);

/** Arrivée au clavier sur le plateau, depuis le dernier bouton de la barre du haut. */
async function tabOntoBoard(page) {
  const lastTopbarButton = page.locator('.topbar .btn').last();
  await lastTopbarButton.focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#board')).toBeFocused();
}

/**
 * L'élément est-il lu par les lecteurs d'écran ? Arbre d'accessibilité de Chromium : tout ce
 * qui est hors d'une boîte modale ouverte y est ignoré (raison « activeModalDialog »).
 */
async function exposedToScreenReaders(page, selector) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
    const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
    if (!nodeId) return false;
    const { nodes } = await cdp.send('Accessibility.getPartialAXTree', { nodeId, fetchRelatives: false });
    return Boolean(nodes[0]) && !nodes[0].ignored;
  } finally {
    await cdp.detach();
  }
}

/** Retient, pour chaque touche, si le jeu a empêché son effet habituel (window.__prevented). */
const watchPrevented = (page) =>
  page.evaluate(() =>
    document.addEventListener('keydown', (event) => {
      window.__prevented = event.defaultPrevented;
    }),
  );
const lastKeyPrevented = (page) => page.evaluate(() => window.__prevented);

test('le focus reste en place : Mélanger, onglets, Passer, discussion reçue, Jouer', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);

  // Mélanger au clavier : le bouton garde le focus.
  await me.locator('[data-action="shuffle"]').focus();
  await me.keyboard.press('Enter');
  await expect(me.locator('[data-action="shuffle"]')).toBeFocused();

  // Onglet « Lettres » : il garde le focus ; les flèches passent à l'onglet voisin.
  await me.locator('#tab-unseen').focus();
  await me.keyboard.press('Enter');
  await expect(me.locator('#tab-unseen')).toBeFocused();
  await expect(me.locator('#tabpanel')).toHaveAttribute('aria-labelledby', 'tab-unseen');
  await me.keyboard.press('ArrowLeft');
  await expect(me.locator('#tab-chat')).toBeFocused();
  await expect(me.locator('#tab-chat')).toHaveAttribute('aria-selected', 'true');
  await expect(me.locator('#tab-chat')).toHaveAttribute('tabindex', '0');
  await expect(me.locator('#tab-unseen')).toHaveAttribute('tabindex', '-1');

  // Un message arrive pendant que l'autre joueur est sur « Règles » : son focus ne bouge pas.
  const rules = other.locator('[data-action="rules"]');
  await rules.focus();
  const rulesNode = await rules.elementHandle();
  await me.locator('#chat-input').fill('Bonjour');
  await me.locator('#chat-input').press('Enter');
  await expect(other.locator('#tab-chat .badge')).toHaveText('1');
  expect(await other.evaluate((node) => document.activeElement === node, rulesNode)).toBe(true);

  // Passer au clavier, avec la confirmation : le focus ne retombe pas sur la page.
  await me.locator('[data-action="pass"]').focus();
  await me.keyboard.press('Enter');
  await expect(me.locator('#dialog')).toHaveAttribute('open', '');
  await expect(me.locator('#dialog [value="ok"]')).toBeFocused();
  await me.keyboard.press('Enter');
  await expect(other.locator('.turn--mine')).toBeVisible();
  // « Passer » est désormais grisé : le focus va au plateau.
  await expect.poll(() => activeKey(me)).toBe('#board');

  // L'autre joueur pose un mot et le joue : le focus revient au plateau.
  const [first, second] = await rackLetters(other);
  await cell(other, 7, 7).click();
  await other.keyboard.press(first);
  await other.keyboard.press(second);
  await expect(other.locator('.preview--ok')).toBeVisible();
  await other.locator('[data-action="play"]').click();
  await expect(other.locator('.toast--success')).toBeVisible();
  await expect(other.locator('#board')).toBeFocused();
});

test('plateau au clavier : même élément, curseur annoncé, lettres posées, structure', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const board = me.locator('#board');

  // Tab jusqu'au plateau : le curseur se place sur l'étoile.
  await tabOntoBoard(me);
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-7');
  await expect(board).toHaveAttribute('aria-describedby', 'board-help');
  await expect(board).toHaveAttribute('aria-label', 'Plateau');

  // Les flèches déplacent le curseur sans recréer #board.
  const node = await board.elementHandle();
  await me.keyboard.press('ArrowRight');
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-8');
  await expect(cell(me, 7, 8)).toHaveAttribute('aria-label', /^Ligne 8, colonne 9.*curseur vers la droite$/);
  for (let i = 0; i < 4; i++) await me.keyboard.press('ArrowRight');
  expect(await me.evaluate((n) => n === document.getElementById('board') && document.activeElement === n, node)).toBe(true);
  for (let i = 0; i < 5; i++) await me.keyboard.press('ArrowLeft');
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-7');

  // Une lettre tapée est posée, et le résultat de l'aperçu est lu.
  const [first, second] = await rackLetters(me);
  await me.keyboard.press(first);
  await expect(cell(me, 7, 7).locator('.tile--pending')).toBeVisible();
  const status = me.locator('#sr-status');
  await expect(me.locator('.preview')).not.toHaveText('Calcul…');
  await expect(status).toHaveText((await me.locator('.preview').textContent()).trim(), { timeout: 1_000 });
  await me.keyboard.press(second);
  await expect(me.locator('.preview--ok')).toBeVisible();
  await expect(status).toHaveText((await me.locator('.preview--ok').textContent()).trim(), { timeout: 1_000 });
  expect(await me.evaluate((n) => n === document.getElementById('board'), node)).toBe(true);

  // Espace change de sens, et le dit.
  await me.keyboard.press(' ');
  await expect(status).toHaveText('Sens vertical');

  // Structure lue par les lecteurs d'écran.
  const snapshot = await board.ariaSnapshot();
  expect(snapshot.split('\n').filter((line) => /^\s*- row\b/.test(line))).toHaveLength(15);
  expect(snapshot.split('\n').filter((line) => /^\s*- gridcell\b/.test(line))).toHaveLength(225);
  expect(snapshot.split('\n')[0]).toBe('- grid "Plateau":');
  await expect(me.getByRole('group', { name: 'Votre chevalet' })).toBeVisible();
  await expect(me.getByRole('heading', { level: 1 })).toHaveText(/^Partie en cours, salon [A-Z0-9]{5}$/);
  await expect(me.locator('.carnet li').first()).toContainText(/points?, \d+ lettres? sur le chevalet, (en|hors) ligne/);
});

test('touches du plateau : sans effet ailleurs, et curseur retiré quand Tab ne fait que passer', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const board = me.locator('#board');
  const [letter] = await rackLetters(me);
  const pending = me.locator('.tile--pending');
  await watchPrevented(me);

  // Tab traverse le plateau : le curseur posé à l'arrivée ne reste pas, la lettre est ignorée.
  await tabOntoBoard(me);
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-7');
  await me.keyboard.press('Tab');
  await expect(board).not.toBeFocused();
  await expect(board).not.toHaveAttribute('aria-activedescendant');
  await me.keyboard.press(letter);
  await expect(pending).toHaveCount(0);

  // Retour sur le plateau, curseur déplacé : il reste quand on s'en va.
  await me.keyboard.press('Shift+Tab');
  await expect(board).toBeFocused();
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-7');
  await me.keyboard.press('ArrowRight');
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-8');

  // Sur la liste des coups : les flèches et Espace font défiler, les lettres ne posent rien.
  const panel = me.locator('#tabpanel');
  for (let i = 0; i < 40 && !(await panel.evaluate((el) => el === document.activeElement)); i++) {
    await me.keyboard.press('Tab');
  }
  await expect(panel).toBeFocused();
  for (const key of ['ArrowDown', ' ', letter]) {
    await me.keyboard.press(key);
    expect(await lastKeyPrevented(me), `touche « ${key} » sur la liste`).toBe(false);
  }
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-8');
  await expect(me.locator('#cell-7-8')).toHaveAttribute('aria-label', /curseur vers la droite$/);
  await expect(pending).toHaveCount(0);

  // Sur « Mélanger » : la flèche garde son effet ; une lettre s'écrit au curseur du plateau.
  await me.locator('[data-action="shuffle"]').focus();
  await me.keyboard.press('ArrowDown');
  expect(await lastKeyPrevented(me)).toBe(false);
  await expect(board).toHaveAttribute('aria-activedescendant', 'cell-7-8');
  await me.keyboard.press(letter);
  await expect(cell(me, 7, 8).locator('.tile--pending')).toBeVisible();
});

test('minuteur : le joueur qui a la main entend « Plus qu’une minute » puis « Plus que 15 secondes »', async ({ openRoom }) => {
  const { host, guest } = await openRoom({ start: false, clock: true });
  await host.page.locator('#turn-seconds').selectOption('120');
  await expect(guest.page.locator('.lobby')).toContainText('Temps par tour : 2 minutes');
  await host.page.locator('[data-action="start"]').click();
  await expect(guest.page.locator('#board')).toBeVisible();
  const me = await currentPage([host.page, guest.page]);
  const status = me.locator('#sr-status');

  await me.clock.fastForward(61_000);
  await me.clock.runFor(100);
  await expect(status).toHaveText('Plus qu’une minute');
  await me.clock.fastForward(45_000);
  await me.clock.runFor(100);
  await expect(status).toHaveText('Plus que 15 secondes');
});

test('salon : le code est lu lettre par lettre', async ({ openRoom }) => {
  const { code, host } = await openRoom({ start: false });
  const snapshot = await host.page.locator('.invite').ariaSnapshot();
  expect(snapshot).toContain(`Code du salon : ${code.split('').join(' ')}`);
  await expect(host.page.getByRole('heading', { level: 2, name: 'Discussion' })).toBeVisible();
});

test('fin de partie : boîte modale, focus, Échap, et classement avec abandon', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const leader = await currentPage(pages);
  const other = otherOf(pages, leader);

  // Le joueur qui a la main marque des points, puis abandonne alors qu'il mène.
  const [first, second] = await rackLetters(leader);
  await cell(leader, 7, 7).click();
  await leader.keyboard.press(first);
  await leader.keyboard.press(second);
  await expect(leader.locator('.preview--ok')).toBeVisible();
  await leader.locator('[data-action="play"]').click();
  await expect(other.locator('.turn--mine')).toBeVisible();

  await leader.locator('[data-action="resign"]').click();
  await expect(leader.locator('#dialog')).toHaveAttribute('open', '');
  await expect(leader.locator('#dialog-title')).toHaveText('Abandonner la partie ?');
  // Action risquée : Entrée par mégarde annule.
  await expect(leader.locator('#dialog [value="cancel"]')).toBeFocused();
  await leader.locator('#dialog [value="ok"]').click();

  // Chez l'autre joueur : la boîte s'ouvre, son titre a le focus, la fin est annoncée.
  const dialog = other.locator('#end-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(other.locator('#end-title')).toBeFocused();
  await expect(other.locator('#end-title')).toHaveText('Vous avez gagné !');
  // Pas d'annonce à part : la boîte prend le focus, et son titre et sa raison sont lus.
  await expect(other.getByRole('dialog', { name: 'Vous avez gagné !' })).toHaveAccessibleDescription(
    'Il ne reste qu’un seul joueur en lice.',
  );

  // Tab ne sort jamais de la boîte vers la page derrière.
  const buttons = await dialog.locator('button').count();
  for (let i = 0; i < buttons + 2; i++) {
    await other.keyboard.press('Tab');
    const where = await other.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'body';
      return document.getElementById('end-dialog').contains(el) ? 'dialog' : 'page';
    });
    expect(where).not.toBe('page');
  }

  // Classement : le gagnant en premier, celui qui a abandonné en dernier, sans place.
  const rows = dialog.locator('.ranking li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first().locator('.ranking__pos')).toHaveText('1');
  await expect(rows.first()).toContainText('(vous)');
  await expect(rows.last().locator('.ranking__pos')).toHaveText('—');
  await expect(rows.last()).toHaveClass(/is-out/);
  await expect(rows.last()).toContainText('a abandonné');
  await expect(rows.last()).toContainText('1 coup · ');
  await expect(dialog.locator('.highlights')).toContainText('Meilleur coup : ');
  await expect(dialog.locator('.highlights')).toContainText('Mot le plus long : ');

  // Échap ferme la boîte ; le focus va sur le bouton qui la rouvre.
  await other.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(other.locator('[data-action="show-end"]')).toBeFocused();
  await other.keyboard.press('Enter');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(other.locator('#end-title')).toBeFocused();

  // Chez celui qui a abandonné : même ordre.
  const leaderRows = leader.locator('#end-dialog .ranking li');
  await expect(leaderRows.first().locator('.ranking__pos')).toHaveText('1');
  await expect(leaderRows.last().locator('.ranking__pos')).toHaveText('—');
  await expect(leaderRows.last()).toContainText('(vous)');

  // Retour au salon : la boîte se ferme partout et le focus va au titre du salon.
  const hostPage = host.page;
  const guestPage = guest.page;
  await hostPage.locator('#end-dialog [data-action="back-to-lobby"]').click();
  for (const page of [hostPage, guestPage]) {
    await expect(page.locator('.lobby')).toBeVisible();
    await expect(page.locator('#end-dialog')).not.toHaveAttribute('open', '');
  }
  await expect(hostPage.getByRole('heading', { level: 1, name: 'Salon d’attente' })).toBeFocused();
  await expect(guestPage.getByRole('heading', { level: 1, name: 'Salon d’attente' })).toBeFocused();
});

test('fin de partie : bandeau et notifications passent dans la boîte, visibles et lus', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const page = host.page;
  await captureSocket(page);

  // L'invité abandonne : l'hôte a gagné, et peut relancer une partie.
  await guest.page.locator('[data-action="resign"]').click();
  await guest.page.locator('#dialog [value="ok"]').click();
  const dialog = page.locator('#end-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(page.locator('#end-title')).toBeFocused();
  for (const selector of ['#banner', '#toasts', '#sr-status']) {
    await expect(dialog.locator(selector), `${selector} dans la boîte`).toHaveCount(1);
  }
  // La page derrière la boîte est bien inerte ; ce qui est passé dans la boîte ne l'est pas.
  expect(await exposedToScreenReaders(page, '.topbar [data-action="rules"]'), 'page derrière la boîte').toBe(false);
  expect(await exposedToScreenReaders(page, '#toasts'), 'notifications lues').toBe(true);
  expect(await exposedToScreenReaders(page, '#sr-status'), 'annonces lues').toBe(true);

  // Connexion coupée : le bandeau s'affiche au-dessus du voile, et il est lu.
  await page.evaluate(() => window.__socket.disconnect());
  const banner = page.locator('#banner');
  await expect(banner).toHaveText('Connexion perdue. Reconnexion en cours…');
  await expect(banner).toBeInViewport();
  expect(await exposedToScreenReaders(page, '#banner'), 'bandeau lu').toBe(true);
  const bannerOnTop = await banner.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  });
  expect(bannerOnTop, 'bandeau au-dessus du voile').toBe(true);

  // Le bouton de la boîte échoue : le message d'erreur s'affiche et il est lu.
  await dialog.locator('[data-action="back-to-lobby"]').click();
  const error = dialog.locator('.toast--error');
  await expect(error).toHaveText('Connexion au serveur perdue, nouvelle tentative en cours.');
  await expect(error).toBeInViewport();
  expect(await exposedToScreenReaders(page, '.toast--error'), 'erreur lue').toBe(true);
  await expect(dialog).toHaveAttribute('open', '');

  // Boîte fermée : tout revient dans la page.
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveAttribute('open', '');
  for (const selector of ['#banner', '#toasts', '#sr-status']) {
    await expect(page.locator(`body > ${selector}`), `${selector} revenu dans la page`).toHaveCount(1);
  }
  await expect(page.locator('#banner + #app')).toHaveCount(1);
  expect(await exposedToScreenReaders(page, '#toasts')).toBe(true);
  await expect(banner).toBeVisible();
});

test('notifications : tout est lu et rien n’est coupé, même à 320 px et masquées par la suivante', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const pages = [host.page, guest.page];
  const me = await currentPage(pages);
  const other = otherOf(pages, me);
  await other.setViewportSize({ width: 320, height: 568 });

  // L'autre prépare son coup en attendant : une lettre sur la case centrale, que le coup prend.
  await other.locator('.tile--rack:not(.tile--blank)').first().click();
  await cell(other, 7, 7).click();
  await expect(cell(other, 7, 7).locator('.tile--pending')).toBeVisible();
  const letters = await rackLetters(me);
  await cell(me, 7, 7).click();
  for (const letter of letters.slice(0, 2)) await me.keyboard.press(letter);
  await expect(me.locator('.preview--ok')).toBeVisible();
  await me.locator('[data-action="play"]').click();

  // Le coup, « À vous de jouer » et la lettre revenue : une seule notification, lue en entier.
  const toasts = other.locator('#toasts .toast');
  await expect(toasts).toHaveCount(1);
  await expect(toasts).toHaveText(
    /joue [A-Z]+ : \d+ points?\. À vous de jouer\. Une case de votre coup a été prise : la lettre est revenue sur votre chevalet\.$/,
  );
  expect(await exposedToScreenReaders(other, '#toasts .toast'), 'coup adverse lu').toBe(true);
  const fits = (locator) => locator.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
  expect(await fits(toasts.first()), 'coup adverse en entier à 320 px').toBe(true);

  // Un mot refusé juste après : son message s'affiche en entier, et le précédent reste lu.
  await cell(other, 0, 0).click();
  await other.keyboard.press((await rackLetters(other))[0]);
  await other.locator('[data-action="play"]').click();
  const error = other.locator('#toasts .toast--error');
  await expect(error).toBeVisible();
  expect(await fits(error), 'erreur en entier à 320 px').toBe(true);
  expect(await exposedToScreenReaders(other, '#toasts .toast--error'), 'erreur lue').toBe(true);
  expect(await exposedToScreenReaders(other, '#toasts .toast:first-child'), 'notification précédente toujours lue').toBe(true);
});

test('règles : la boîte s’ouvre en haut, avec « Fermer » visible', async ({ openRoom }, testInfo) => {
  const { host } = await openRoom();
  const page = host.page;
  await page.setViewportSize({ width: 375, height: 740 });
  await page.locator('.topbar [data-action="rules"]').click();
  const dialog = page.locator('#dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await expect(page.getByRole('dialog', { name: 'Règles du jeu' })).toBeVisible();
  await expect(page.locator('#dialog-title')).toBeFocused();
  expect(await dialog.evaluate((d) => d.scrollTop)).toBe(0);
  await expect(page.locator('#dialog-title')).toBeInViewport();
  const close = dialog.getByRole('button', { name: 'Fermer' });
  await expect(close).toBeInViewport();
  // Les raccourcis clavier ne s'affichent pas sur un écran tactile.
  await expect(dialog.locator('.kbd-hint')).toBeVisible({ visible: isDesktop(testInfo) });
  // Les notifications et les annonces (minuteur, coup adverse) restent lues pendant la lecture.
  await expect(dialog.locator('#toasts')).toHaveCount(1);
  expect(await exposedToScreenReaders(page, '#sr-status')).toBe(true);
  await close.click();
  await expect(dialog).not.toHaveAttribute('open', '');
  await expect(page.locator('.topbar [data-action="rules"]')).toBeFocused();
  await expect(page.locator('body > #toasts')).toHaveCount(1);
});

test('petits écrans : codes des cases lisibles et aucun défilement horizontal', async ({ openRoom }) => {
  const { host } = await openRoom();
  const page = host.page;
  const measure = () =>
    page.evaluate(() => {
      const labels = [...document.querySelectorAll('.cell__label')];
      const outside = labels.filter((label) => {
        const box = label.getBoundingClientRect();
        const cellBox = label.parentElement.getBoundingClientRect();
        return box.left < cellBox.left - 0.5 || box.right > cellBox.right + 0.5 || box.top < cellBox.top - 0.5 || box.bottom > cellBox.bottom + 0.5;
      });
      return {
        smallest: Math.min(...labels.map((label) => parseFloat(getComputedStyle(label).fontSize))),
        shown: getComputedStyle(labels[0], '::before').content,
        outside: outside.length,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

  for (const width of [375, 360]) {
    await page.setViewportSize({ width, height: 740 });
    await expect.poll(async () => (await measure()).clientWidth).toBe(width);
    const result = await measure();
    expect(result.smallest, `taille des codes à ${width} px`).toBeGreaterThanOrEqual(9.5);
    expect(result.shown).toMatch(/^"[LM]"$/);
    expect(result.outside, `codes qui débordent de leur case à ${width} px`).toBe(0);
  }

  await page.setViewportSize({ width: 320, height: 640 });
  await expect.poll(async () => (await measure()).clientWidth).toBe(320);
  const narrow = await measure();
  expect(narrow.scrollWidth).toBe(narrow.clientWidth);
});

test('chevalet : il tient dans le bandeau, même quand une barre de défilement prend de la place', async ({ openRoom }) => {
  const { host } = await openRoom();
  const page = host.page;
  // Les navigateurs de test masquent les barres de défilement. Une marge de 15 px à droite de
  // la page en tient lieu : la place disponible est plus étroite que 100vw, comme sous Windows.
  await page.evaluate(() => {
    document.body.style.marginRight = '15px';
  });
  for (const width of [375, 360, 320]) {
    await page.setViewportSize({ width, height: 700 });
    await expect.poll(() => page.evaluate(() => document.documentElement.clientWidth)).toBe(width);
    const overflow = await page.evaluate(() => {
      const edge = document.querySelector('.game__dock').getBoundingClientRect().right + 0.5;
      return [...document.querySelectorAll('.dock > *, .tile--rack')]
        .filter((el) => el.getBoundingClientRect().right > edge)
        .map((el) => el.getAttribute('aria-label') ?? el.className);
    });
    expect(overflow, `éléments qui dépassent du bandeau à ${width} px`).toEqual([]);
  }
});

test('rendu par régions : toucher une lettre du chevalet ne remplace que le chevalet', async ({ openRoom }, testInfo) => {
  test.skip(!isDesktop(testInfo), 'mesure faite une fois, sur ordinateur');
  const { host } = await openRoom();
  const page = host.page;
  // Référence au socket du client, pour lui envoyer un état de fin de partie chargée.
  await captureSocket(page);

  // Fin de partie chargée : 100 lettres posées, 200 coups, 50 messages.
  await page.evaluate(() => {
    const view = structuredClone(window.__lastState);
    const g = view.game;
    let placed = 0;
    for (let r = 0; r < 15 && placed < 100; r++) {
      for (let c = 0; c < 15 && placed < 100; c++) {
        g.board[r][c] = { letter: 'E', blank: false, turn: 1 };
        placed += 1;
      }
    }
    g.history = Array.from({ length: 200 }, (_, i) => ({
      n: i + 1,
      turn: i + 1,
      type: 'play',
      playerId: view.you,
      words: [
        { word: 'MAISON', score: 12 },
        { word: 'MA', score: 4 },
      ],
      score: 16,
      bingo: i % 20 === 0,
    }));
    view.chat = Array.from({ length: 50 }, (_, i) => ({ id: `m${i}`, playerId: view.you, name: 'Alice', text: `Message ${i}`, at: Date.now() }));
    for (const listener of window.__socket.listeners('state')) listener(view);
  });
  await expect(page.locator('.history li')).toHaveCount(200);

  const result = await page.evaluate(async () => {
    const app = document.getElementById('app');
    const dock = app.querySelector('[data-region="dock"]');
    const observer = new MutationObserver(() => {});
    observer.observe(app, { childList: true, subtree: true, attributes: true, characterData: true });
    document.querySelector('.tile--rack').click();
    const records = observer.takeRecords();
    observer.disconnect();
    let added = 0;
    for (const record of records) {
      for (const node of record.addedNodes) if (node.nodeType === 1) added += 1 + node.querySelectorAll('*').length;
    }
    const outsideDock = records.filter((record) => !dock.contains(record.target)).length;

    const times = [];
    for (let i = 0; i < 21; i++) {
      const start = performance.now();
      document.querySelector('.tile--rack').click();
      void document.body.offsetHeight; // mise en page forcée, comme à l'affichage
      times.push(performance.now() - start);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
    }
    times.sort((a, b) => a - b);
    return { added, outsideDock, median: times[10] };
  });
  testInfo.annotations.push({ type: 'mesure', description: `toucher une lettre : ${result.median.toFixed(1)} ms (médiane), ${result.added} éléments ajoutés` });
  expect(result.outsideDock, 'mutations hors du bandeau du joueur').toBe(0);
  expect(result.added).toBeLessThanOrEqual(30);
  expect(result.median).toBeLessThan(20);
});

test('curseur posé : les lettres du chevalet ne sont pas des boutons à bascule, et s’écrivent au curseur', async ({ openRoom }) => {
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const tiles = me.locator('.tile--rack');
  await expect(tiles.first()).toHaveAttribute('aria-pressed', 'false');

  await cell(me, 7, 6).click();
  await expect(cell(me, 7, 6)).toHaveClass(/cell--cursor/);
  // Toucher une lettre l'écrit : ni « choisie » ni « pas choisie », la consigne la décrit.
  const pressed = await tiles.evaluateAll((list) => list.filter((t) => t.hasAttribute('aria-pressed')).length);
  expect(pressed).toBe(0);
  await expect(tiles.first()).toHaveAttribute('aria-describedby', 'dock-hint');
  await expect(me.locator('#dock-hint')).toHaveClass(/dock__preview/);

  // Une lettre ordinaire (un joker ouvrirait le choix de sa lettre).
  const letter = me.locator('.tile--rack:not(.tile--blank)').first();
  const label = await letter.getAttribute('aria-label');
  await letter.click();
  await expect(cell(me, 7, 6).locator('.tile--pending .tile__l')).toHaveText(label.slice(0, 1));
  await expect(cell(me, 7, 7)).toHaveClass(/cell--cursor/);
});

test('échange : le plateau s’efface, et le focus perdu va à « Annuler », pas au plateau', async ({ openRoom }, testInfo) => {
  test.skip(!isDesktop(testInfo), 'Échanger est dans « Plus… » sur téléphone');
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  const filter = () => me.locator('#board').evaluate((board) => getComputedStyle(board).filter);

  for (const scheme of ['light', 'dark']) {
    await me.emulateMedia({ colorScheme: scheme });
    expect(await filter(), `plateau normal (${scheme})`).toBe('none');
    await me.locator('[data-action="exchange"]').click();
    const confirm = me.locator('[data-action="exchange-confirm"]');
    await expect(confirm).toBeVisible();
    expect(await filter(), `plateau effacé en échange (${scheme})`).not.toBe('none');
    await me.locator('[data-action="exchange-cancel"]').click();
    await expect(confirm).toHaveCount(0);
    expect(await filter(), `plateau revenu après Annuler (${scheme})`).toBe('none');
  }

  // Une lettre choisie, le focus sur « Échanger 1 lettre », puis la lettre reprise sans
  // déplacer le focus : le bouton se grise et le focus passe à « Annuler ».
  await me.locator('[data-action="exchange"]').click();
  const tile = me.locator('.tile--rack').first();
  await tile.click();
  const confirm = me.locator('[data-action="exchange-confirm"]');
  await expect(confirm).toBeEnabled();
  await confirm.focus();
  await tile.evaluate((el) => el.click());
  await expect(confirm).toBeDisabled();
  await expect(me.locator('[data-action="exchange-cancel"]')).toBeFocused();
  expect(await activeKey(me)).not.toBe('#board');

  // L'échange fait, le plateau revient.
  await tile.click();
  await me.locator('[data-action="exchange-confirm"]').click();
  await expect(me.locator('.toast--success')).toContainText('1 lettre échangée.');
  expect(await filter()).toBe('none');
});

test('joker : une étoile sur le chevalet, nommée « Joker », sans texte', async ({ openRoom }) => {
  const { host } = await openRoom();
  const page = host.page;
  await captureSocket(page);
  // Un seul joker sur le chevalet : la première lettre.
  await page.evaluate(() => {
    const view = structuredClone(window.__lastState);
    view.game.rack = view.game.rack.map((tile, i) => ({ ...tile, letter: i === 0 ? '?' : tile.letter === '?' ? 'E' : tile.letter }));
    for (const listener of window.__socket.listeners('state')) listener(view);
  });
  const joker = page.locator('.tile--rack').filter({ has: page.locator('.tile__joker') });
  await expect(joker).toHaveCount(1);
  await expect(joker).toHaveAccessibleName('Joker');
  await expect(joker).toHaveAttribute('aria-label', 'Joker');
  expect(await joker.evaluate((el) => el.textContent)).toBe('');
  // L'étoile est dessinée (texte de remplacement vide) : rien n'est lu en plus du nom.
  expect(await joker.locator('.tile__joker').evaluate((el) => getComputedStyle(el, '::before').content)).toContain('✱');
  // Onglet « Lettres » : « ×2 » aligné sur les autres, « joker » lu.
  await page.locator('#tab-unseen').click();
  const item = page.locator('.unseen__item').filter({ has: page.locator('.tile__joker') });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText(/^joker ×\d+$/);
});

// Rapport de contraste WCAG entre deux couleurs « rgb(r, g, b) ».
function contrast(a, b) {
  const luminance = (color) => {
    const [r, g, b] = color.match(/[\d.]+/g).slice(0, 3).map(Number).map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('contrastes : textes à 4,5:1 et repères à 3:1, en thème clair et sombre', async ({ openRoom }, testInfo) => {
  test.skip(!isDesktop(testInfo), 'feuille de style identique sur téléphone');
  const { host } = await openRoom();
  const page = host.page;
  for (const scheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme: scheme });
    const colors = await page.evaluate(() => {
      const probe = document.createElement('i');
      document.body.append(probe);
      const token = (value) => {
        probe.style.color = value;
        return getComputedStyle(probe).color;
      };
      const labelOf = (kind) => getComputedStyle(document.querySelector(`.cell--${kind} .cell__label`)).color;
      const bgOf = (kind) => getComputedStyle(document.querySelector(`.cell--${kind}`)).backgroundColor;
      const result = {
        labels: Object.fromEntries(['LD', 'LT', 'MD', 'MT'].map((kind) => [kind, [labelOf(kind), bgOf(kind)]])),
        cells: Object.fromEntries(['LD', 'LT', 'MD', 'MT'].map((kind) => [kind, bgOf(kind)])),
        plain: getComputedStyle(document.querySelector('.cell:not([class*="cell--"])')).backgroundColor,
      };
      for (const name of [
        'focus', 'paper', 'panel', 'panel-soft', 'ocre', 'cadre', 'enamel', 'buis', 'blank-ink', 'toast-success',
        'toast-danger', 'success', 'tab-line', 'cursor-dark', 'chalk', 'field-line', 'enamel-cell', 'enamel-deep',
        'garance', 'muted', 'pip-edge',
      ]) {
        result[name] = token(`var(--${name})`);
      }
      result.white = token('#fff');
      result.pending = token('#f0d9a8');
      result.wood = getComputedStyle(document.querySelector('.rack')).backgroundColor;
      probe.remove();
      return result;
    });
    // Ligne du joueur qui a la main : 16 % d'ocre sur la carte (color-mix, recalculé ici).
    const rgb = (color) => color.match(/[\d.]+/g).slice(0, 3).map(Number);
    const over = (fg, bg, t) => `rgb(${rgb(fg).map((v, i) => Math.round(v * t + rgb(bg)[i] * (1 - t))).join(', ')})`;
    const currentRow = over(colors.ocre, colors.panel, 0.16);
    const text = {
      'lettre ×2': colors.labels.LD,
      'lettre ×3': colors.labels.LT,
      'mot ×2': colors.labels.MD,
      'mot ×3': colors.labels.MT,
      'joker sur buis': [colors['blank-ink'], colors.buis],
      'joker posé ce tour': [colors['blank-ink'], colors.pending],
      'notification réussie': [colors.white, colors['toast-success']],
      'notification d’erreur': [colors.white, colors['toast-danger']],
      'notification de coup': [colors.chalk, colors.enamel],
      '7 lettres dans les coups': [colors.success, colors.panel],
      'total de l’aperçu': [colors.white, colors['toast-success']],
      'lettres restantes (nombre)': [colors.muted, colors.panel],
      'lettres restantes, joueur qui a la main': [colors.muted, currentRow],
    };
    const indicators = {
      'focus sur la page': [colors.focus, colors.paper],
      'focus sur une carte': [colors.focus, colors.panel],
      'focus sur fond doux': [colors.focus, colors['panel-soft']],
      'focus du plateau': [colors.ocre, colors.cadre],
      'focus du chevalet': [colors.ocre, colors.wood],
      'lettre posée ce tour': [colors.enamel, colors.pending],
      // La pastille du dernier coup passe de l'émail à la garance (changement voulu).
      'point du dernier coup': [colors.garance, colors.buis],
      'anneau ocre sur case vide': [colors.ocre, colors['enamel-cell']],
      'anneau ocre sur le fond du plateau': [colors.ocre, colors['enamel-deep']],
      'onglet choisi': [colors['tab-line'], colors.panel],
      'bord des champs sur carte': [colors['field-line'], colors.panel],
      'bord des champs sur fond doux': [colors['field-line'], colors['panel-soft']],
      'bord des champs sur fond de page': [colors['field-line'], colors.paper],
      'réglette des lettres restantes': [colors['pip-edge'], colors.panel],
      'réglette, joueur qui a la main': [colors['pip-edge'], currentRow],
    };
    for (const [name, [fg, bg]] of Object.entries(text)) {
      expect(contrast(fg, bg), `${name} (${scheme})`).toBeGreaterThanOrEqual(4.5);
    }
    for (const [name, [fg, bg]] of Object.entries(indicators)) {
      expect(contrast(fg, bg), `${name} (${scheme})`).toBeGreaterThanOrEqual(3);
    }
    // Curseur à deux anneaux : l'un des deux ressort sur chaque type de case.
    for (const [kind, bg] of Object.entries({ ...colors.cells, vide: colors.plain })) {
      const best = Math.max(contrast(colors['cursor-dark'], bg), contrast(colors.chalk, bg));
      expect(best, `curseur sur ${kind} (${scheme})`).toBeGreaterThanOrEqual(3);
    }
  }
});

test('contraste élevé de Windows : cases délimitées et curseur visible', async ({ openRoom }, testInfo) => {
  test.skip(!isDesktop(testInfo), 'feuille de style identique sur téléphone');
  const { host, guest } = await openRoom();
  const me = await currentPage([host.page, guest.page]);
  await me.emulateMedia({ forcedColors: 'active' });
  await cell(me, 7, 7).click();
  const styles = await me.evaluate(() => {
    const cursor = getComputedStyle(document.querySelector('.cell--cursor'));
    const plain = getComputedStyle(document.querySelector('#cell-0-1'));
    return {
      outline: [cursor.outlineStyle, cursor.outlineWidth],
      border: [plain.borderTopStyle, plain.borderTopWidth],
      forced: matchMedia('(forced-colors: active)').matches,
    };
  });
  expect(styles.forced).toBe(true);
  expect(styles.outline).toEqual(['solid', '3px']);
  expect(styles.border).toEqual(['solid', '1px']);
});
