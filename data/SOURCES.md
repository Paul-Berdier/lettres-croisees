# Sources du dictionnaire

Le jeu accepte un mot s'il figure dans l'une des listes ci-dessous, une fois normalisé :
majuscules, accents retirés (É → E, Œ → OE), de 2 à 15 lettres, sans tiret, apostrophe
ni chiffre. Le chargement se fait au démarrage du serveur (`src/dictionary.js`). Le
dictionnaire officiel des compétitions (ODS) n'est pas libre : il n'est pas utilisé.

| Fichier | Source | Licence | Mots ajoutés |
| --- | --- | --- | --- |
| paquet npm `an-array-of-french-words` | liste « Letterpress » de Loren Brichter | CC0 1.0 (paquet MIT) | 311 509 (base) |
| `data/grammalecte-mots.txt.gz` | Lexique Grammalecte 7.7 | MPL-2.0 | + 97 656 |
| `data/morphalou-mots.txt.gz` | Morphalou 3.1 (ATILF) | LGPL-LR | + 227 524 |
| `data/wiktionnaire-mots.txt.gz` | Wiktionnaire, extraction kaikki.org | CC BY-SA 4.0 | + 671 563 |

« Mots ajoutés » compte les mots normalisés qu'un fichier apporte en plus des lignes
précédentes, dans l'ordre de chargement. Avec `ajouts.txt` et `retraits.txt`, le
dictionnaire compte 1 308 235 mots, contre 311 532 avec la liste de base seule.

## Licences

- Le **code du jeu** reste sous licence MIT (`package.json`).
- Chaque **liste de mots garde sa propre licence**. Elles sont dans des fichiers séparés,
  jamais fusionnées sur le disque : la fusion se fait en mémoire au démarrage.
- Les textes des licences sont dans `data/licences/` :
  - `MPL-2.0.txt` pour `grammalecte-mots.txt.gz` ;
  - `LGPL-LR.txt` (copie du fichier fourni avec Morphalou) pour `morphalou-mots.txt.gz` ;
  - `CC-BY-SA-4.0.md` pour `wiktionnaire-mots.txt.gz` : attribution aux contributeurs du
    Wiktionnaire, à kaikki.org et à wiktextract, lien vers le texte juridique et liste
    des modifications.
- Chaque fichier `.txt.gz` commence par des lignes `#` : source, URL, version, empreinte
  SHA-256 du fichier d'entrée, licence, et la ligne « Modifications : extraction des
  formes simples, filtrage (…), date ». Qui redistribue un de ces fichiers doit garder
  cet en-tête et le texte de sa licence ; une version modifiée de la liste du Wiktionnaire
  doit rester sous CC BY-SA 4.0.

## Vocabulaire courant de l'adversaire ordinateur

`coreWords()` (dans `src/dictionary.js`) ne parcourt que la liste de base, `ajouts.txt`
et le lexique Grammalecte, soit 409 163 mots. L'adversaire ordinateur doit s'en servir
pour ne pas jouer des formes rares que seuls Morphalou ou le Wiktionnaire donnent
(« désébourifferai », « redémasclâmes ») ; les joueurs, eux, peuvent les poser.

## Chaque fichier absent est ignoré

Les trois lexiques sont facultatifs. S'il en manque un, le serveur affiche, une fois par
fichier, « … absent : ce lexique est ignoré (voir data/SOURCES.md) » et joue avec les
autres. Sans aucun des trois, le dictionnaire est la liste de base seule.

Au démarrage, les trois fichiers ajoutent environ 3,5 secondes de chargement et 100 Mo de
mémoire JavaScript (environ 4 s et 135 Mo au total, contre 0,4 s et 32 Mo pour la liste de
base seule, mesurés avec Node 24).

## Reconstruire les fichiers

Les fichiers ne sont pas fabriqués au déploiement : un mainteneur les génère sur son poste,
puis les versionne. Le script n'utilise que Node.js, ne télécharge rien et ne tourne
jamais sur Railway.

1. Télécharger, dans un dossier vide hors du dépôt :
   - `lexique-grammalecte-fr-v7.7.zip` (https://grammalecte.net/dic/), à décompresser ;
   - `Morphalou3.1_formatCSV_toutEnUn.zip` (lien depuis
     https://www.cnrtl.fr/lexiques/morphalou/), à décompresser ;
   - `kaikki.org-dictionary-Francais.jsonl.gz` (https://kaikki.org/frwiktionary/,
     rubrique « Français »), à garder compressé.
2. Lancer :

   ```powershell
   node scripts/build-lexiques.mjs `
     --grammalecte chemin\lexique-grammalecte-fr-v7.7.txt `
     --morphalou chemin\Morphalou3.1_CSV.csv `
     --wiktionnaire chemin\kaikki.org-dictionary-Francais.jsonl.gz `
     --date 2026-12-01
   ```

   Options : `--sortie dossier` (par défaut `data/`), `--date AAAA-MM-JJ` (date écrite dans
   l'en-tête ; par défaut, celle du jour). Compter une à deux minutes.
3. Le script vérifie d'abord l'empreinte SHA-256 de chaque entrée, épinglée dans `SOURCES`
   en haut de `scripts/build-lexiques.mjs`. Si une empreinte diffère (nouvelle version),
   il s'arrête (code 2) sans rien écrire et affiche les deux empreintes : vérifier la
   source, coller la nouvelle empreinte et relancer. Un fichier ou une colonne introuvable
   donne le code 1. Avec les mêmes entrées et la même `--date`, les fichiers produits sont
   identiques octet pour octet.
4. Relire le rapport affiché : lignes lues, formes gardées, formes écartées par motif,
   nouveaux mots de 2 et 3 lettres, mots courts et homographes de noms propres écartés, et
   nombre de mots apportés par chaque fichier. Retirer un mot isolé qui ne convient pas
   avec `data/retraits.txt` ; une erreur répétée appelle plutôt une règle du script.
5. Lancer `npm test`, puis versionner ensemble les trois `.txt.gz`, `data/licences/` et le
   script.

## Ce que le script garde

Pour les trois sources, une graphie est gardée si elle ne contient aucune majuscule
(noms propres, sigles, symboles comme « kWh »), si elle est jouable une fois normalisée,
écrite en lettres françaises (ñ des emprunts compris, pas de translittération comme
« bō »), et si elle contient une voyelle (A, E, I, O, U ou Y), sauf BRRR, PFFT et PST.
Une graphie présente sur plusieurs lignes est gardée si l'une d'elles passe les filtres.
Les orthographes traditionnelle et rectifiée de 1990 sont gardées toutes les deux
(OIGNON et OGNON).

### Grammalecte

Écarte les lignes étiquetées nom propre (`npr`), prénom (`prn`), patronyme (`patr`,
`nompr`), chiffre romain (`nbro`), préfixe et suffixe (`pfx`, `sfx`), ponctuation et signe
(`ponc`, `sign`), graphie erronée (`err`), divers (`div` : cf), fragment de locution
(`loc.*` : « fortiori », « vitro ») ; les notes abréviation typographique (`abty` : etc,
Mme), sigle (`sig`), symbole (`symb` : km, kg, h) et formule chimique ; les formes qui
n'existent que suivies de « -je » (`1isg` : « aimè-je », « dussé-je ») et le
sous-dictionnaire `X` (formes non validées). La note `abr` n'est pas un motif de refus :
elle marque aussi de vrais mots (radio, auto, pro). Un mot que Grammalecte refuse ainsi
est aussi refusé dans Morphalou et le Wiktionnaire.

### Morphalou

Écarte les locutions, les sous-catégories abréviation (ARN, KO) et gentilé, les formes
attestées par le seul Lefff ou sans origine (abréviations de SMS comme « kdo », fautes
comme « exarcerber »), les formes connues seulement avec une majuscule ailleurs, et les
flexions d'un lemme que Grammalecte connaît mais ne donne pas (formes fabriquées).

### Wiktionnaire

Garde les entrées françaises en minuscules et les formes de leurs tableaux de flexion.
Écarte les natures nom propre, prénom, nom de famille, symbole, lettre, préfixe,
suffixe, locution-phrase et proverbe ; les entrées classées abréviation, sigle, acronyme,
lettre supérieure, langage SMS, faute d'orthographe (« guetto »), faute volontaire
(« mourirai »), terme non standard (« disgression ») ou français inclusif (« lecteurice »,
« toustes » ; « iel » est accepté parce que Grammalecte le donne) ; les sens d'argot
Internet, hapax, termes extrêmement rares, graphies d'avant 1835 (« giraffe »),
contractions de l'oral (« chépa »), noms de lettres (« bé » comme nom de la lettre B),
gentilés de communes (« crozetier ») ; les graphies qui ne sont que des variantes
(« connection »), et les conjugaisons non standard des verbes en -uire (« traduîmes »).
Une abréviation qui est aussi une apocope prononcée (« coloc », « palu ») reste.

Les fautes sont reconnues à leur glose, même quand le Wiktionnaire ne les range pas parmi
les fautes : « Orthographe non conventionnelle de rattraper » (rattrapper), « Graphie
alternative à dimension, non-approuvée… » (dimention), « Faute de prononciation et
d’orthographe de spectacle » (pestacle), « … jugée comme une faute » (aréoport),
« Orthographe parfois rencontrée pour relégable » (reléguable, kirielle).

**Graphies : variantes seulement.** Une graphie dont tous les sens ne font que renvoyer à
une autre graphie est écartée, avec ses formes : étiquette `alt-of`, ou glose qui commence
par « Variante », « Autre orthographe », « Autre forme », « Graphie » ou « Orthographe »
et dont la première préposition (de, d’, pour, à ; « du » seulement devant verbe, nom,
mot…) introduit un seul mot : « Variante du verbe assujettir » (assujétir), « Variante
orthographique du nom autochtone » (autocthone), « Autre orthographe moins fréquente de
pathogénicité », « Orthographe autrefois utilisée de redéclencher » (redéclancher),
« Graphie alternative de trois » (troix), « Autre orthographe parfois utilisée autrefois
pour camembert » (camenbert). Restent des sens propres :
- les variantes d'un plat, d'un jeu ou d'un sport, dont la référence tient en plusieurs
  mots : « Variante de la tartiflette », « Variante du basket-ball », « Variante des
  croquettes », « Variante du jeu de dames jouée sur 64 cases » ;
- les variantes de registre, qui sont des mots à part : « Variante expressive du verbe
  piquer » (piquailler), « Variante familière de scooter » (scoot), « Variante courante
  de quésaco » (késako) ;
- les graphies des rectifications de 1990 et les graphies traditionnelles qui leur
  répondent, marquées dans la glose, sur le sens, ou dans le tableau de la graphie de
  référence (« interpeler » et « ils interpèlent », que le tableau d'« interpeller » donne
  comme « orthographe rectifiée de 1990 ») : 277 variantes sont gardées ainsi ; de même
  « Orthographe moderne de entre-tisser » (entretisser).

Ces tournures (décembre 2026) écartent environ 160 lemmes de plus que la version
précédente du script, soit 1 400 mots de jeu que seul le Wiktionnaire donnait. Parmi eux,
des fautes (rattrapper, dimention, troix, pestacle) et des graphies vieillies, mais aussi
des variantes rares que l'on peut juger correctes : TCHATER (CHATER et TCHATTER restent),
NIAULE (GNOLE reste), ESPERLUÈTE (ESPERLUETTE reste), ESPORT, SOUSESTIMER, ÉTATSUNIEN.
Pour en accepter une, l'ajouter à `data/ajouts.txt`.

### Règles entre sources

- **Homographes de noms propres** : une graphie que seul le Wiktionnaire donne, et dont la
  forme de jeu est celle d'un nom propre, d'un prénom, d'un nom de famille, d'un sigle ou
  d'une marque (Grammalecte ou Wiktionnaire), est écartée : « paul » (monnaie), « tokyo »
  (chrysanthème), « staline » (verre de vin), « crick » (perroquet ; villages de Crick).
  Elle reste si la liste de base, Grammalecte ou Morphalou la donnent aussi : PIERRE, JEAN,
  MARIE (noms communs), RIO, BALI, CHOPIN (Morphalou). Trois précisions :
  - les flexions d'un nom ou d'un adjectif écarté partent avec lui (« pauls », « tokyos ») ;
  - un infinitif n'est écarté que par un lieu, une marque ou un nom de personne de
    Grammalecte (étiquettes `npr`, `prn`) : TWITTER part, mais FARMER, MOLLER, KIEFFER
    (noms de famille), MAXER, ANGER (lieux du seul Wiktionnaire), NECKER et POPPER
    (patronymes `patr` de Grammalecte) restent ;
  - une conjugaison ou un participe n'est écarté que si sa propre forme de jeu est un nom
    propre (« googlé », GOOGLE ; « wikipédia », de wikipédier ; « bouteflika », de
    boutefliker) : les conjugaisons d'un verbe écarté restent (TWITTAIT, MOLLAIT, FARMONS).

  Une courte liste de noms communs, `PROPER_NOUN_HOMOGRAPH_ALLOWED`, échappe à la règle :
  RIAD, CLARET, SANGO, CHAMORRO, PURIM, TRÂLÉE, WALHALLA, SART, STRÉLITZ, PÉRIÉGÈSE, FÈVRE,
  CHAOUCHE, KIKOU. La règle écarte 4 793 graphies (3 125 homographes et 1 668 flexions),
  contre 6 409 avant ces précisions : les conjugaisons perdues avec leur infinitif
  (3 210 formes de 1 534 lemmes : hayer, holder, farmer, moller…) et ces noms communs
  reviennent, soit environ 1 500 mots de jeu. D'autres vrais mots rares du seul
  Wiktionnaire partent encore (« gasconade », « chippendale », « crick ») : c'est le prix
  d'un jeu sans noms propres.
- **Mots de 2 et 3 lettres** : un mot court absent de la liste de base n'est gardé que si
  deux sources au moins le donnent. Ce sont eux qui décident le plus de parties, et ceux
  d'une seule source sont surtout des noms de lettres, des syllabes ou des abréviations
  (« ej », « ik », « adj », « faq »).

Mots de 2 lettres acceptés (80) : AA AH AI AN AS AU AY BE BI BU CA CE CI DA DE DO DU EH EN
ES ET EU EX FA FI GO HA HE HI HO IF IL IN JE KA LA LE LI LU MA ME MI MU NA NE NI NO NU OC
OH OK OM ON OR OS OU PI PU QI RA RE RI RU SA SE SI SU TA TE TU UD UN US UT VA VE VU WU XI
YO. Mots de 3 lettres : 594.

## Mots composés

Les mots composés à trait d'union restent refusés (« chef-lieu », « week-end »), car
une case ne peut pas porter de tiret. Leur graphie soudée est acceptée dès qu'une
des sources la donne : PORTEFEUILLE, et des graphies rectifiées comme « portemonnaie »
ou « weekend ».

## Ajustements à la main

- `data/ajouts.txt` : mots acceptés en plus, un par ligne, accents facultatifs.
- `data/retraits.txt` : mots refusés, un par ligne. Les retraits passent en dernier :
  ils l'emportent sur toutes les sources et sur les ajouts.
- Dans ces deux fichiers, « # » commence un commentaire. Redémarrez le serveur après
  une modification.
- Quelques abréviations de la liste de base sont toujours retirées par le code
  (`DEFAULT_EXCLUSIONS` dans `src/dictionary.js`), par exemple ETC, PH, MIN, KG ou CM.
  Pour en autoriser une, il faut la retirer de cette liste : un ajout dans
  `data/ajouts.txt` ne suffit pas.

Les listes `test/fixtures/mots-acceptes.txt`, `mots-modernes.txt` et `mots-refuses.txt`
protègent le dictionnaire : `npm test` échoue et nomme les mots concernés si une
modification fait disparaître un mot courant ou laisse entrer un nom propre, un sigle
ou une unité.
