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
- Reprise de la partie après rechargement de la page, coupure réseau ou redémarrage du serveur.
- Discussion, historique des coups, lettres restantes, revanche dans le même salon.
- Interface en français, adaptée au mobile, thème clair ou sombre selon le système.

## Dictionnaire

Le dictionnaire officiel des compétitions n'étant pas libre de droits, le jeu réunit des
listes libres, environ 1,3 million de mots jouables une fois normalisés (majuscules, sans
accents, de 2 à 15 lettres, conjugaisons et pluriels compris) :

| Liste | Licence |
| --- | --- |
| [`an-array-of-french-words`](https://github.com/words/an-array-of-french-words) (paquet npm, liste de base) | MIT (liste CC0) |
| `data/grammalecte-mots.txt.gz`, tiré du lexique [Grammalecte](https://grammalecte.net) 7.7 | MPL-2.0 |
| `data/morphalou-mots.txt.gz`, tiré de [Morphalou](https://www.cnrtl.fr/lexiques/morphalou/) 3.1 (ATILF) | LGPL-LR |
| `data/wiktionnaire-mots.txt.gz`, tiré du [Wiktionnaire](https://fr.wiktionary.org) via [kaikki.org](https://kaikki.org/frwiktionary/) | CC BY-SA 4.0 |

Le code du jeu reste sous licence MIT ; chaque liste de mots garde sa propre licence, dans
son propre fichier, avec son texte dans `data/licences/`. Les noms propres, prénoms, sigles,
symboles, unités, abréviations, préfixes, lettres et fautes d'orthographe sont écartés.
L'adversaire ordinateur ne doit jouer que le vocabulaire courant (liste de base et
Grammalecte, `coreWords()`).

Les trois fichiers `.txt.gz` se reconstruisent avec `scripts/build-lexiques.mjs`, à partir
des fichiers sources téléchargés à la main : voir [`data/SOURCES.md`](data/SOURCES.md)
(sources, filtres, commande, empreintes SHA-256).

Pour ajuster le dictionnaire, modifiez puis redéployez :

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

Par défaut, en local, les salons ne vivent qu'en mémoire : rien n'est écrit sur le disque. Pour
essayer la sauvegarde (reprise des parties après un redémarrage), indiquez un dossier avec
`STATE_DIR`. Choisissez-le hors du dépôt : les fichiers de salon contiennent les jetons de reprise
des joueurs, et un dossier placé dans le dépôt partirait avec `git add .` ou `railway up`.

```powershell
$env:STATE_DIR = "$env:TEMP\lettres-croisees-salons"
npm start
```

## Déploiement

Le service Railway est relié à ce dépôt GitHub :

1. chaque `git push` sur `main` lance les tests (GitHub Actions, Node 22 et 24) ;
2. Railway attend que les tests passent, puis déploie automatiquement la nouvelle version.

Une branche ou une pull request lance les tests sans rien déployer.

Railpack détecte Node.js et installe les dépendances. Le serveur écoute sur le port fourni par
la variable `PORT`. Pour déployer à la main le dossier local, sans passer par GitHub :

```powershell
railway up
```

### Réglages du service Railway

Ces réglages se font dans les paramètres du service (ou avec la CLI Railway). Le dépôt ne contient
volontairement pas de `railway.json` : la configuration sous forme de fichier n'est plus lue par
Railway à partir du 1er décembre 2026.

| Réglage | Valeur | Pourquoi |
| --- | --- | --- |
| Volume | monté sur `/data` | les salons sont sauvegardés dans `/data/salons` |
| Commande de démarrage | `node src/server.js` | le signal d'arrêt arrive directement à Node, sans passer par npm |
| Contrôle de santé | chemin `/health`, délai 60 s | le service n'est ouvert qu'une fois les salons relus |
| Politique de redémarrage | `ON_FAILURE`, 5 tentatives au plus | après un plantage, le service repart et restaure les parties |
| Variable `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `10` | temps entre la demande d'arrêt (SIGTERM) et l'arrêt forcé ; la valeur par défaut, 0, ne laisse pas le temps de sauvegarder |
| Instances (réplicas) | 1 | un seul serveur écrit les sauvegardes ; Railway interdit d'ailleurs les réplicas avec un volume |

Railway fournit lui-même la variable `RAILWAY_VOLUME_MOUNT_PATH` quand un volume est monté : il
n'y a pas besoin de définir `STATE_DIR` sur Railway. Si le journal de démarrage signale un dossier
non accessible en écriture (`EACCES`), définissez la variable `RAILWAY_RUN_UID=0`.

Le serveur s'arrête de lui-même au bout de 8 s si l'arrêt propre n'a pas abouti : gardez
`RAILWAY_DEPLOYMENT_DRAINING_SECONDS` au-dessus de cette durée.

Les limites anti-abus (création de salons) s'appliquent par adresse IP. Sur Railway, le serveur
lit l'en-tête `X-Real-IP`, que le proxy de Railway réécrit avec l'adresse réelle du visiteur.
Ailleurs, il utilise l'adresse de la connexion. Derrière un autre proxy qui réécrit `X-Real-IP`,
définissez `TRUST_PROXY=1`. Sans un tel proxy, n'activez pas cette option : l'en-tête serait
falsifiable.

### Sauvegarde des parties

Chaque salon est enregistré dans un fichier du volume Railway à chaque changement. Lors d'un
redéploiement ou d'un redémarrage, le serveur prévient les joueurs, enregistre une dernière fois
chaque salon, puis s'arrête. Le nouveau serveur relit les salons au démarrage : les joueurs se
reconnectent tout seuls et retrouvent leur partie (plateau, chevalet, scores, chronomètre).

Chaque déploiement provoque une courte coupure de quelques secondes : avec un volume, Railway
arrête l'ancien serveur avant de démarrer le nouveau. Le tour en cours n'est pas décompté pendant
la coupure, et le joueur dont c'est le tour garde au moins 30 secondes à la reprise.

Le journal de démarrage indique `N salons restaurés, M mis de côté`. Un fichier illisible ou
incohérent est déplacé dans `salons/corrompus/` au lieu de bloquer le démarrage. Sans volume ni
`STATE_DIR`, le journal indique `sauvegarde désactivée` et les parties en cours sont perdues à
chaque redémarrage, comme avant. `/health` indique l'état de la sauvegarde (`sauvegarde`) et la
version déployée (`version`).

## Organisation du code

- `src/game/` : règles du jeu (plateau, sac, validation des coups, score, déroulement).
- `src/rooms.js` : salons, joueurs, jetons de reprise, chronomètre, nettoyage des salons inactifs.
- `src/store.js` : sauvegarde des salons (un fichier JSON par salon) et restauration au démarrage.
- `src/app.js` : serveur HTTP (Express) et événements temps réel (Socket.IO).
- `src/process.js` et `src/server.js` : démarrage, arrêt propre et plantages du processus.
- `src/dictionary.js` : chargement et normalisation du dictionnaire.
- `scripts/build-lexiques.mjs` : outil de mainteneur qui fabrique les listes de mots de `data/`.
- `public/` : interface web (HTML, CSS, JavaScript sans étape de compilation).
- `test/` : tests (`node --test`).
