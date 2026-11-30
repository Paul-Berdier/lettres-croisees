# Lettres croisées

[![Tests](https://github.com/Paul-Berdier/lettres-croisees/actions/workflows/tests.yml/badge.svg)](https://github.com/Paul-Berdier/lettres-croisees/actions/workflows/tests.yml)

Jeu de mots croisés sur plateau, en ligne, de 2 à 4 joueurs, avec un dictionnaire français.
Chacun joue sur son propre appareil (ordinateur ou téléphone) : l'hôte crée un salon et
partage le code ou le lien d'invitation.

**Jouer : https://lettres-croisees-production.up.railway.app**

## Fonctionnalités

- Salons de 2 à 4 joueurs, rejoints par code (5 caractères) ou par lien.
- Plateau 15×15 avec cases bonus (lettre ×2, lettre ×3, mot ×2, mot ×3), 102 jetons dont 2 jokers.
- Règles arbitrées par le serveur : alignement, continuité, premier mot sur l'étoile centrale,
  mots reliés, vérification de tous les mots formés dans le dictionnaire, bonus de 50 points
  pour 7 lettres posées, échange (si le sac contient au moins 7 lettres), passe, abandon.
- Fin de partie et décompte : un joueur vide son chevalet avec le sac vide, ou chaque joueur
  passe/échange deux fois de suite.
- Aperçu des mots formés et du score avant de jouer.
- Glisser-déposer, toucher une lettre puis une case, ou saisie au clavier
  (clic sur une case, frappe du mot, `Espace` change le sens, `Entrée` joue, `Échap` reprend tout).
- Chronomètre par tour optionnel (1 à 10 minutes), passe du tour d'un joueur hors ligne.
- Reprise de la partie après rechargement de la page ou coupure réseau.
- Discussion, historique des coups, lettres restantes, revanche dans le même salon.
- Interface en français, adaptée au mobile, thème clair ou sombre selon le système.

## Dictionnaire

Le dictionnaire officiel des compétitions n'étant pas libre de droits, le jeu utilise la liste
libre [`an-array-of-french-words`](https://github.com/words/an-array-of-french-words)
(licence MIT) : environ 311 000 mots jouables une fois normalisés (majuscules, sans accents,
de 2 à 15 lettres, conjugaisons et pluriels compris).

Pour l'ajuster, modifiez puis redéployez :

- `data/ajouts.txt` : mots acceptés en plus (un par ligne) ;
- `data/retraits.txt` : mots refusés.

## Lancer en local

Node.js 20 ou plus récent.

```powershell
npm install
npm start
```

Ouvrez http://localhost:3000. Pour tester à plusieurs sur un seul ordinateur, ouvrez un onglet
par joueur : chaque onglet garde sa propre place.

```powershell
npm test
```

## Déploiement

Le service Railway est relié à ce dépôt GitHub :

1. chaque `git push` sur `main` lance les tests (GitHub Actions, Node 22 et 24) ;
2. Railway attend que les tests passent, puis déploie automatiquement la nouvelle version.

Une branche ou une pull request lance les tests sans rien déployer.

Railpack détecte Node.js, installe les dépendances et lance `npm start`. Le serveur écoute sur
le port fourni par la variable `PORT`. Pour déployer à la main le dossier local, sans passer par
GitHub :

```powershell
railway up
```

Réglages du service :

- contrôle de santé : chemin `/health` ;
- **une seule instance** (les parties sont gardées en mémoire du serveur).

Les limites anti-abus (création de salons) s'appliquent par adresse IP. Sur Railway, le serveur
lit l'en-tête `X-Real-IP`, que le proxy de Railway réécrit avec l'adresse réelle du visiteur.
Ailleurs, il utilise l'adresse de la connexion. Derrière un autre proxy qui réécrit `X-Real-IP`,
définissez `TRUST_PROXY=1`. Sans un tel proxy, n'activez pas cette option : l'en-tête serait
falsifiable.

Les parties en cours sont perdues lors d'un redéploiement ou d'un redémarrage du service.

## Organisation du code

- `src/game/` : règles du jeu (plateau, sac, validation des coups, score, déroulement).
- `src/rooms.js` : salons, joueurs, jetons de reprise, chronomètre, nettoyage des salons inactifs.
- `src/app.js` : serveur HTTP (Express) et événements temps réel (Socket.IO).
- `src/dictionary.js` : chargement et normalisation du dictionnaire.
- `public/` : interface web (HTML, CSS, JavaScript sans étape de compilation).
- `test/` : tests (`node --test`).
