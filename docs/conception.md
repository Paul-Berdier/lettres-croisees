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

- Comptes utilisateurs, classement, persistance des parties entre deux
  redémarrages du serveur (les parties vivent en mémoire).
- Adversaire contrôlé par l'ordinateur.
- Mode « contestation » : un mot hors dictionnaire est simplement refusé
  et le joueur peut corriger son coup.

## Approches envisagées

1. **Serveur Node.js + Socket.IO, interface web sans étape de build (retenue).**
   Un seul service Railway, temps réel par WebSocket, état en mémoire,
   serveur seul arbitre. Simple à déployer et à maintenir.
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
- Railway : `npm start`, contrôle de santé sur `/health`, port fourni par `PORT`.
