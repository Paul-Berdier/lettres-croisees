# Licence de `data/wiktionnaire-mots.txt.gz` : CC BY-SA 4.0

Le fichier `data/wiktionnaire-mots.txt.gz` est une liste de mots dérivée du
**Wiktionnaire** en français. Il est mis à disposition sous la licence
**Creative Commons Attribution - Partage dans les mêmes conditions 4.0 International**
(CC BY-SA 4.0).

- Texte juridique : https://creativecommons.org/licenses/by-sa/4.0/legalcode.fr
- Résumé : https://creativecommons.org/licenses/by-sa/4.0/deed.fr

Cette licence ne couvre que ce fichier. Le code du jeu reste sous licence MIT (voir
`package.json`), et les autres listes de mots gardent la leur (voir `data/SOURCES.md`).

## Attribution

- **Œuvre d'origine** : le Wiktionnaire en français, https://fr.wiktionary.org, œuvre
  collective de ses contributeurs. La liste des auteurs de chaque page figure dans son
  historique, sur le site.
- **Extraction utilisée** : fichier `kaikki.org-dictionary-Francais.jsonl.gz` publié par
  kaikki.org (https://kaikki.org/frwiktionary/), produit avec l'outil wiktextract de
  Tatu Ylonen (https://github.com/tatuylonen/wiktextract) à partir du vidage du
  Wiktionnaire en français du 2026-10-01. Empreinte SHA-256 du fichier utilisé :
  `a7ad9e7e8d8104f20b47d34076953e5032932dd68e5fead00b118ffcb8b8f99a`.
- Ni les contributeurs du Wiktionnaire, ni kaikki.org, ni l'auteur de wiktextract
  n'approuvent ce jeu ni la façon dont la liste y est utilisée.

## Modifications

Le fichier n'est pas une copie du Wiktionnaire : `scripts/build-lexiques.mjs` en extrait
les seules graphies d'un mot (titres d'entrée et formes des tableaux de flexion), puis :

- ne garde que les entrées en français, en minuscules, de 2 à 15 lettres, sans tiret,
  apostrophe, espace ni chiffre ;
- écarte les noms propres, symboles, lettres, préfixes et suffixes, locutions,
  abréviations, sigles, langage SMS et argot Internet, fautes d'orthographe, termes non
  standards, formes du français inclusif (catégories du Wiktionnaire, ou définition d'une
  forme neutre), graphies anciennes (avant 1835), noms de lettres, gentilés de localités,
  variantes orthographiques, vocabulaire nadsat de L'Orange mécanique, mots formés sur des
  noms de logiciels et de services en ligne (Google, Facebook, TikTok…), mots au préfixe
  re- répété trois fois, et formes des lemmes écartés ;
- écarte les mots que le lexique Grammalecte refuse (nom propre, sigle, symbole…) et leurs
  flexions, les homographes de noms propres qu'aucune autre source ne donne, et les mots de
  2 ou 3 lettres qu'aucune autre source ne donne ;
- trie la liste (ordre alphabétique français), retire les doublons et ajoute un en-tête
  qui rappelle la source, la licence, l'empreinte de l'entrée et la date de génération.

Les définitions, exemples, étymologies et prononciations du Wiktionnaire ne sont pas
repris.

## Partage dans les mêmes conditions

Si vous modifiez ce fichier et le diffusez, faites-le sous la licence CC BY-SA 4.0 (ou
une licence compatible), en gardant cette attribution et en indiquant vos modifications.
L'œuvre est fournie « en l'état », sans garantie (article 5 de la licence).
