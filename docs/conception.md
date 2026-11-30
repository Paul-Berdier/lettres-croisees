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
  abandon, revanche, chat, historique des coups, lettres restantes.
- Interface en français, utilisable à la souris, au clavier et au doigt.

## Non-objectifs

- Comptes utilisateurs, classement, historique des parties terminées.
- Adversaire contrôlé par l'ordinateur.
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

Le dictionnaire officiel des compétitions (ODS) n'est pas libre de droits.
On utilise la liste libre `an-array-of-french-words` (licence MIT, environ
336 000 formes, conjugaisons et pluriels compris), normalisée :
majuscules, accents retirés (É → E, Œ → OE), mots de 2 à 15 lettres,
sans tiret ni apostrophe, abréviations d'unités retirées.
`data/ajouts.txt` et `data/retraits.txt` permettent de l'ajuster.

## Architecture

- `src/game/` : règles pures et testées (plateau, sac, validation, score, partie).
- `src/rooms.js` : salons, joueurs, jetons de reprise, chronomètre, nettoyage.
- `src/app.js` : serveur HTTP (Express) et événements Socket.IO.
- `public/` : interface (HTML, CSS, JavaScript natif).
- `src/store.js` : sauvegarde des salons sur disque et restauration au démarrage.
- `src/process.js` : arrêt propre sur SIGTERM, sauvegarde d'urgence en cas de plantage.
- Railway : `node src/server.js`, contrôle de santé sur `/health`, port fourni par `PORT`,
  volume monté sur `/data`.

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
  réglages, discussion, temps de tour restant, temps déjà passé sans activité ni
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
