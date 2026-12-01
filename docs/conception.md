# Lettres Croisées — conception

## Intention

Un jeu de lettres sur plateau, complet et jouable en ligne de 2 à 4 personnes,
chacune sur son propre appareil (ordinateur ou téléphone), avec un dictionnaire
français. Hébergé sur Railway, sans compte à créer : on partage un code de salon.

Le jeu reprend les mécaniques classiques des jeux de mots croisés sur plateau,
mais avec un nom, un plateau (disposition des cases bonus), un sac de lettres
et des valeurs de lettres originaux.

## Objectifs

- Salons de 2 à 4 joueurs rejoints par code ou par lien.
- Règles complètes, arbitrées par le serveur :
  - plateau 15×15 avec cases bonus (lettre ×2, lettre ×3, mot ×2, mot ×3) ;
  - premier mot sur la case centrale ★, mots suivants reliés à l'existant ;
  - tous les mots formés (principal et transversaux) vérifiés dans le dictionnaire ;
  - jokers (valeur 0), bonus de 50 points pour 7 lettres posées d'un coup ;
  - échange de lettres (s'il en reste au moins 7 dans le sac), passe ;
  - fin de partie : un joueur vide son chevalet avec le sac vide, ou
    chaque joueur actif a passé/échangé deux fois de suite ; décompte final
    des lettres restantes.
- Aperçu des mots formés et du score avant de valider.
- Chronomètre par tour optionnel, reprise après rechargement ou coupure,
  abandon, revanche en un clic, chat, historique des coups, lettres restantes.
- Partie seul contre l'ordinateur, ou ordinateur à une place libre du salon,
  à trois niveaux.
- « Ce mot existe ? » : vérification d'un mot dans le dictionnaire du jeu, avec
  un lien vers sa définition sur le Wiktionnaire.
- Interface en français, utilisable à la souris, au clavier et au doigt.

## Non-objectifs

- Comptes utilisateurs, classement, historique des parties terminées (seul le
  décompte des victoires d'un salon est gardé, le temps que le salon existe).
- Mode « contestation » : un mot hors dictionnaire est simplement refusé
  et le joueur peut corriger son coup.

## Approches envisagées

1. **Serveur Node.js + Socket.IO, interface web sans étape de build (retenue).**
   Un seul service Railway, temps réel par WebSocket, état en mémoire
   sauvegardé sur un volume, serveur seul arbitre. Simple à déployer et à maintenir.
2. Application React/Vite + API séparée : plus lourd (build, deux services)
   sans bénéfice pour ce périmètre.
3. Jeu « tour par tour » sur un seul appareil : ne répond pas au besoin
   de jouer à distance.

## Dictionnaire

Le dictionnaire officiel des compétitions (ODS) n'est pas libre de droits. Le jeu
réunit quatre listes libres, chacune dans son propre fichier et sous sa propre licence
(sources, filtres et reconstruction : `data/SOURCES.md`) :

| Liste | Licence | Mots apportés |
| --- | --- | --- |
| `an-array-of-french-words` (paquet npm, liste de base) | CC0 (paquet MIT) | 311 509 |
| `data/grammalecte-mots.txt.gz` (Grammalecte 7.7) | MPL-2.0 | + 97 655 |
| `data/morphalou-mots.txt.gz` (Morphalou 3.1, ATILF) | LGPL-LR | + 227 524 |
| `data/wiktionnaire-mots.txt.gz` (Wiktionnaire, via kaikki.org) | CC BY-SA 4.0 | + 669 953 |

- **Forme de jeu.** Chaque graphie est normalisée : majuscules, accents retirés
  (É → E, Œ → OE), 2 à 15 lettres, sans tiret, apostrophe ni chiffre. Noms propres,
  sigles, unités, abréviations, fautes, formes du français inclusif, argot de
  L'Orange mécanique et mots formés sur des noms de logiciels et de services en ligne
  (liste fermée : Google, Facebook, TikTok, WhatsApp, Netflix… ; les mots tirés d'autres
  marques ou de noms de personnes restent, voir `data/SOURCES.md`) sont écartés à la
  fabrication des fichiers
  (`scripts/build-lexiques.mjs`, outil de mainteneur qui ne tourne pas sur Railway) ;
  `DEFAULT_EXCLUSIONS` (`src/dictionary.js`), `data/ajouts.txt` et
  `data/retraits.txt` ajustent le résultat : 1 306 614 mots.
- **Chargement fichier par fichier** (`src/dictionary.js`). Au démarrage, la liste de
  base puis chaque `.txt.gz` présent sont lus l'un après l'autre : un seul fichier
  décompressé en mémoire à la fois, parcouru ligne par ligne sans tableau des mots,
  versé dans un seul `Set`. Un fichier absent est signalé une fois et ignoré. Environ
  3,8 s, 142 Mo de tas JavaScript et 345 Mo de mémoire résidente pour le serveur complet.
- **Vocabulaire courant de l'ordinateur.** `coreWords()` ne parcourt que la liste de
  base, les ajouts et Grammalecte (409 157 mots, en tête du `Set`). L'ordinateur est
  construit sur ce seul vocabulaire (`createBot`, `src/app.js`) : il ne joue jamais une
  forme rare de Morphalou ou du Wiktionnaire (« redémasclâmes »), que l'arbitre
  (`has`) accepte pourtant quand un joueur la pose.
- **Onglet « Dico ».** L'événement `word:check` répond avec `lookup()` : la forme de
  jeu, sa validité et les graphies accentuées connues, toutes sources confondues
  (« peche » : péché, pèche, pêche, pêché), qui donnent les liens vers le
  Wiktionnaire. Seuls les mots qui ont une graphie accentuée en gardent la liste.
  L'hôte peut interdire la vérification pendant la partie ; elle est limitée à 20
  demandes par 10 s et par connexion.

## Architecture

- `src/game/` : règles pures et testées (plateau, sac, validation, score, partie).
- `src/rooms.js` : salons, joueurs, jetons de reprise, chronomètre, nettoyage.
- `src/app.js` : serveur HTTP (Express) et événements Socket.IO.
- `public/` : interface (HTML, CSS, JavaScript natif).
- `src/store.js` : sauvegarde des salons sur disque et restauration au démarrage.
- `src/process.js` : arrêt propre sur SIGTERM, sauvegarde d'urgence en cas de plantage.
- Railway : `exec node src/server.js`, contrôle de santé sur `/health`, port fourni par `PORT`,
  volume monté sur `/data`.

## Ordinateur

- **Générateur de coups** (`src/game/solver.js`, algorithme d'Appel et Jacobson) :
  arbre du vocabulaire courant construit une fois au démarrage (environ 787 000
  nœuds, 11 Mo, une centaine de millisecondes). Mesuré avec cet arbre sur douze parties
  ordinateur contre ordinateur (378 tours) : médiane sous 1 ms, au pire 20 ms environ.
  Deux jokers en milieu de partie (84 plateaux réels, 5 chevalets, 420 positions) :
  médiane 20 ms, 70 ms avec le chevalet le plus riche (??EAIRN), un cas sur vingt
  au-delà de 100 ms, et jusqu'à 200 ms environ. Le calcul se fait
  dans le minuteur du salon, jamais dans un gestionnaire de requête ; un coup
  préparé en plus de 150 ms est signalé dans le journal. Ce signalement est attendu
  de temps en temps (moins d'une position à deux jokers sur cent) : le calcul, fait
  après le délai de 1,2 à 2,5 s que l'ordinateur prend avant de jouer, l'allonge
  alors de 0,2 s au plus.
- **Niveaux** (`src/game/bot.js`) : « fort » joue le meilleur coup (un joker
  seulement s'il rapporte 15 points de plus), « moyen » un coup entre 55 % et 85 %
  du meilleur, « facile » un mot court parmi les coups moyens. Sans coup, il
  échange ou passe. `Game` reste le seul arbitre : un coup refusé passe le tour.
- **Dans le salon.** L'ordinateur est une place sans jeton de reprise, ajoutée
  par l'hôte au salon d'attente (ou d'emblée pour une partie seul). Il joue 1,2 à
  2,5 s après le début de son tour, sans chronomètre. Il est toujours « en
  ligne », mais ne compte jamais comme joueur connecté : un salon où il reste seul
  est nettoyé comme un salon vide, et il ne devient jamais l'hôte. Sauvegardé avec
  le salon (`players[].bot`), il rejoue après un redémarrage si c'était son tour.

## Revanche et hôte

- Chaque joueur dit « Revanche » (ou se ravise) ; la partie suivante commence
  quand chaque joueur humain est prêt ou n'est plus attendu, avec les mêmes
  réglages et un nouvel ordre tiré au sort. Un joueur qui n'a pas répondu est
  attendu tant qu'il est connecté, et encore 30 s après son départ : une coupure
  passagère ne le laisse pas de côté, et un départ ne bloque pas les autres. Un
  minuteur lance la revanche à la fin de ce délai (le nettoyage périodique sert de
  filet). L'ordinateur n'est jamais attendu. Le client affiche le même compte :
  « Prêts : Bruno (1/2). Alice est hors ligne : on l'attend encore 25 s. »
- Hors partie, un hôte hors ligne depuis 30 s laisse son rôle au joueur qui agit
  à sa place : au salon d'attente, les joueurs présents voient alors ses
  commandes. Après une partie, le nettoyage périodique le passe au premier joueur
  présent. Au salon d'attente, le nettoyage ne change pas l'hôte : sa place est
  libérée au bout de 3 minutes.
- Quand plus aucun humain n'est en lice (tous ont abandonné), les places de
  l'ordinateur abandonnent à leur tour, la plus faible d'abord : la partie
  s'arrête, le mieux placé l'emporte, et la revanche est possible tout de suite.
- Le résultat de chaque partie (gagnants, scores) est noté une fois ; les
  20 derniers sont gardés et sauvegardés avec le salon.

## Garde-fous

- 30 connexions simultanées au plus par adresse (`MAX_CONNECTIONS_PER_IP`),
  4 onglets au plus sur une même place (le plus ancien est fermé).
- Une action sans effet (réglage inchangé) ne diffuse rien ; la vue d'un joueur
  est calculée une fois par diffusion, quel que soit son nombre d'onglets.
- Pseudo, message et code qui ne sont pas du texte sont refusés sans calcul.
- 30 codes de salon inconnus au plus par adresse en 10 minutes, pour rejoindre
  ou regarder une invitation. La limite est vérifiée avant de chercher le salon :
  elle ne révèle pas si un code existe.
- « Ce mot existe ? » : 20 vérifications au plus par connexion en 10 s.

## Sauvegarde des salons

Les salons restent en mémoire pendant le jeu ; le disque sert à survivre aux
redéploiements, redémarrages et plantages.

- **Emplacement.** `STATE_DIR`, sinon `$RAILWAY_VOLUME_MOUNT_PATH/salons`.
  Sans l'un ni l'autre, la sauvegarde est désactivée (fonctionnement local par défaut).
- **Un fichier par salon**, `<CODE>.json`, contenant
  `{"format":1,"savedAt":…,"final":…,"room":{…}}`. Écriture atomique : fichier
  temporaire, synchronisation sur disque, puis renommage. Les modifications sont
  regroupées (200 ms) et les écritures d'un même salon restent dans l'ordre.
- **Contenu.** Joueurs et jetons de reprise (nécessaires pour reprendre sa place),
  ordinateur et son niveau, réglages, discussion, résultats des parties du salon,
  temps de tour restant, temps déjà passé sans activité ni
  joueur connecté (`idleMs`) et partie complète : plateau, sac dans son ordre,
  chevalets, scores, historique. Ni les connexions, ni l'adresse IP du créateur. Les
  jetons ne sont jamais écrits dans le journal.
- **Format versionné.** `FORMAT` et des migrations `MIGRATIONS[n]` (format n vers
  n + 1). Un champ facultatif ajouté plus tard, avec une valeur par défaut au
  chargement, ne demande pas de changement de format. Un fichier d'un format plus
  récent que le serveur est laissé en place (retour à une version précédente).
  `test/fixtures/salon-v1.json` doit toujours se charger.
- **Restauration.** Chaque fichier est vérifié (code, joueurs, réglages, plateau
  15×15, conservation exacte des 102 lettres). Un fichier invalide va dans
  `corrompus/` (les 20 plus récents sont gardés) ; un salon inactif depuis trop
  longtemps (6 h pour une partie en cours, 30 min sinon, en comptant l'inactivité
  sauvegardée et le temps d'arrêt) est supprimé. La date du fichier seule ne suffit
  pas : chaque arrêt réécrit tous les salons, même abandonnés. Rien de tout cela
  n'empêche le démarrage.
- **Règles de reprise.** Tous les joueurs sont considérés comme partis au démarrage :
  les délais de grâce (45 s avant de passer le tour d'un absent, 3 min avant de
  libérer une place d'attente) repartent de zéro. Le temps de tour restant est
  repris tel qu'il était, au moins 30 s et au plus un tour complet : la coupure
  n'est pas décomptée. L'inactivité déjà écoulée est reprise elle aussi, sans le
  temps d'arrêt : un salon abandonné est supprimé par le nettoyage après 6 h sans
  activité au total, même si le serveur redémarre plusieurs fois entre-temps.
- **Arrêt.** Le serveur annonce `serveur:arret` aux clients, attend 250 ms,
  sauvegarde chaque salon avant d'arrêter les minuteurs, ferme les connexions puis
  attend la fin des écritures. Après 8 s, l'arrêt est forcé (code 1).
  En cas d'exception non rattrapée, la pile est journalisée, les salons modifiés
  sont écrits de façon synchrone, et le processus sort avec le code 1 pour être
  redémarré.
- **Reprise d'une place.** Un salon inconnu et un jeton faux donnent la même
  erreur (`place-perdue`) : la reprise ne révèle pas si un code existe. Rejoindre
  un salon inconnu donne `salon-introuvable`.
- **Un seul écrivain.** Avec un volume, Railway n'autorise ni réplicas ni deux
  déploiements actifs en même temps. Contrepartie : une courte coupure à chaque
  déploiement.

## Mouvements

Chaque mouvement dit ce qui se passe dans la partie : une lettre prise, posée ou
rangée, le coup d'un adversaire (ses lettres l'une après l'autre, son score qui
compte), un mot refusé (les lettres du tour font non de la tête), sept lettres
d'un coup (une gerbe et « +50 »), la main qui passe, un joueur qui arrive au
salon, le classement final révélé du dernier au premier. Tout est dans
`public/motion.js` (API Web Animations, sans bibliothèque) ; les règles :

- **Budget.** Moins de 500 ms délai compris (la gerbe : 1,2 s au plus). Seuls
  `translate`, `scale`, `rotate` et `opacity` bougent. Courbes : `--ease-out`,
  `--ease-in-out` et `--ease-settle` sur `:root`, copiées dans `EASE` (l'API ne lit
  pas `var()`). `e2e/motion.spec.js` vérifie chaque mouvement joué.
- **L'état d'abord.** Le rendu écrit toujours l'état final ; un mouvement part de
  l'état d'avant et y revient. Rien n'attend la fin d'un mouvement, et un clic sur
  une lettre qui bouge fonctionne (les ornements et le calque `.fx` ne captent
  aucun clic).
- **Déclenché par un événement.** Un coup reçu (un seul coup nouveau dans
  l'historique), un score qui monte, la main qui passe, une arrivée au salon, ou un
  geste (clic, toucher, glisser : `event.detail > 0`). Jamais par une classe laissée
  dans le HTML : une région redessinée pour une autre raison (discussion, onglet,
  mise en page, son) ne rejoue rien. Le clavier ne fait voler aucune lettre.
- **Interrompu, jamais coupé.** Un geste pendant un mouvement (toucher une lettre
  pendant Mélanger, Mélanger pendant « Reprendre ») redessine le chevalet : chaque
  lettre qui glissait ou volait repart de là où elle est à l'écran, sans sauter à sa
  place (`captureArmed` mesure aussi les lettres en mouvement et les copies en vol).
- **Jamais au premier affichage.** `<html data-motion="off">` au chargement, à la
  reprise d'une place et pendant une coupure ; `on` deux images après le premier
  rendu. Les boîtes de dialogue ne s'ouvrent en fondu que si c'est `on`.
- **Calque `.fx`.** Une lettre qui vole du chevalet au plateau (deux conteneurs de
  taille, chacun son empilement) passe par une copie dans un calque fixe hors de
  `#app`, au-dessus du plateau et du bandeau, sous les notifications et les boîtes.
- **Lecteurs d'écran.** Le texte lu a toujours la valeur finale : le compteur de
  score n'anime que le nombre affiché (`aria-hidden`).
- **Mouvements réduits.** Aucun mouvement : la règle CSS coupe animations et
  transitions, et chaque mouvement du script vérifie la préférence
  (`canAnimate()`), que la règle CSS n'arrête pas. Contraste élevé de Windows :
  pas d'ornement (lueur, éclair, gerbe).
