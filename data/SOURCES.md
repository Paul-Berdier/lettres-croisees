# Sources du dictionnaire

Le jeu accepte un mot s'il figure dans l'une des listes ci-dessous, une fois normalisé :
majuscules, accents retirés (É → E, Œ → OE), de 2 à 15 lettres, sans tiret, apostrophe
ni chiffre. Le chargement se fait au démarrage du serveur (`src/dictionary.js`).

## 1. Liste de base (toujours présente)

- Liste « Letterpress » de Loren Brichter (github.com/lorenbrichter/Words),
  versée dans le domaine public (CC0 1.0).
- Distribuée par le paquet npm `an-array-of-french-words` (licence MIT), déclaré
  dans `package.json`.
- Environ 311 000 mots jouables, conjugaisons et pluriels compris. Le vocabulaire
  traditionnel est complet, mais beaucoup de mots récents manquent (courriel, texto,
  télécharger…).

## 2. Lexique Grammalecte (facultatif)

- « Lexique Grammalecte » 7.7, par Olivier R. (grammalecte.net), sous licence
  Mozilla Public License 2.0 (MPL-2.0).
- Il est fusionné avec la liste de base s'il est présent sous la forme
  `data/grammalecte-mots.txt.gz`. Sans ce fichier, le serveur affiche
  « grammalecte-mots.txt.gz absent : dictionnaire de base seul » et joue avec la
  liste de base.
- La MPL 2.0 s'applique fichier par fichier : elle couvre
  `data/grammalecte-mots.txt.gz` (et sa copie de licence `data/LICENCE-MPL-2.0.txt`),
  tandis que le reste du dépôt reste sous licence MIT. Les deux licences sont
  compatibles et le dépôt peut rester public. Le fichier généré garde en en-tête la
  source, la version, la licence, l'empreinte SHA-256 du lexique et la date.

### Générer ou mettre à jour le fichier

Le fichier n'est pas fabriqué au déploiement : on le génère une fois, sur son poste,
puis on le versionne. Le script n'utilise que Node.js, sans paquet supplémentaire.

1. Télécharger `lexique-grammalecte-fr-v7.7.zip` depuis https://grammalecte.net/dic/
   dans un dossier vide, hors du dépôt, puis le décompresser.
2. Lancer :

   ```powershell
   node scripts/build-dictionary.mjs chemin\vers\lexique-grammalecte-fr-v7.7.txt
   ```

   Au premier passage, le script s'arrête (code 2) et affiche l'empreinte SHA-256
   du fichier. Vérifiez la source, puis collez cette empreinte dans `PINNED.sha256`
   en haut de `scripts/build-dictionary.mjs`, et relancez. Si l'en-tête ne contient
   pas les colonnes « Flexion » et « Étiquettes », le script s'arrête (code 1) et
   liste les colonnes trouvées.
3. Comparer `EXCLUDED_TAGS` (noms propres, prénoms, patronymes, titres,
   abréviations, sigles, symboles, unités) avec le README du zip. Le rapport donne
   le nombre de lignes écartées pour chaque étiquette : un 0 signale un nom
   d'étiquette à corriger.
4. Relire à la main la liste des nouveaux mots de 2 et 3 lettres que le rapport
   affiche : ce sont eux qui décident le plus de parties. Retirer ceux qui ne
   conviennent pas avec `data/retraits.txt`.
5. Ajouter le texte officiel de la MPL 2.0 sous `data/LICENCE-MPL-2.0.txt`.
6. Versionner ensemble `data/grammalecte-mots.txt.gz`, `data/LICENCE-MPL-2.0.txt`
   et la modification de `PINNED`, puis lancer `npm test` : la partie « mots
   récents » de `test/dictionary-corpus.test.js` n'est plus ignorée.

### Ce que le script garde

Une forme du lexique est gardée si :

- elle ne contient aucune majuscule (noms propres, sigles, symboles comme « kWh ») ;
- aucune de ses étiquettes n'est dans `EXCLUDED_TAGS` ;
- elle est jouable une fois normalisée (2 à 15 lettres, sans tiret, apostrophe ni
  chiffre) ;
- elle contient une voyelle (A, E, I, O, U ou Y), sauf BRRR, PFFT et PST.

Les deux orthographes, traditionnelle et rectifiée de 1990, sont gardées : OIGNON et
OGNON sont acceptés tous les deux.

## Mots composés

Les mots composés à trait d'union restent refusés (« chef-lieu », « week-end »), car
une case ne peut pas porter de tiret. Leur graphie soudée est acceptée dès qu'une
des sources la donne : PORTEFEUILLE l'est déjà, et des graphies rectifiées comme
« portemonnaie » ou « weekend » le seront si le lexique Grammalecte les contient.

## Ajustements à la main

- `data/ajouts.txt` : mots acceptés en plus, un par ligne, accents facultatifs.
- `data/retraits.txt` : mots refusés, un par ligne. Les retraits passent en dernier :
  ils l'emportent sur les deux sources et sur les ajouts.
- Dans ces deux fichiers, « # » commence un commentaire. Redémarrez le serveur après
  une modification.
- Quelques abréviations de la liste de base sont toujours retirées par le code
  (`DEFAULT_EXCLUSIONS` dans `src/dictionary.js`), par exemple ETC, PH, MIN, KG ou CM.
  Pour en autoriser une, il faut la retirer de cette liste : un ajout dans
  `data/ajouts.txt` ne suffit pas.

Les listes `test/fixtures/mots-acceptes.txt` et `test/fixtures/mots-refuses.txt`
protègent le dictionnaire : `npm test` échoue et nomme les mots concernés si une
modification fait disparaître un mot courant ou laisse entrer un nom propre, un sigle
ou une unité.
