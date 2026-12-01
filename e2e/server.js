// Serveur des tests navigateur : la vraie application, entièrement en mémoire.
//
// - Le dictionnaire accepte tout mot de 2 à 15 lettres : n'importe quel coup passant par le
//   centre est valide, ce qui rend les tests indépendants du tirage. La validité des mots est
//   couverte par les tests unitaires (test/move.test.js, test/dictionary.test.js).
// - L'ordinateur joue avec le vrai dictionnaire (ses coups sont donc de vrais mots), et l'onglet
//   « Dico » donne les vraies graphies accentuées (« peche » : pêche, péché…). Un mot vérifié
//   est dit accepté s'il est jouable ici, c'est-à-dire toujours.
// - Tous les navigateurs d'une exécution viennent de 127.0.0.1 : les limites anti-abus par
//   adresse (salons créés, connexions ouvertes, codes inconnus) sont relevées pour ne pas
//   refuser de salons en cours de route.
// - Aucune sauvegarde sur disque, sauf si STATE_DIR est donné : e2e/reprise.spec.js s'en sert
//   pour arrêter puis relancer le serveur au milieu d'une partie.
// - Arrêt propre (annonce « serveur:arret » aux joueurs, salons sauvegardés) sur SIGTERM ou
//   SIGINT, ou sur le message « arret » quand le serveur est lancé par fork() : sous Windows,
//   un processus ne reçoit pas SIGTERM, il est tué net.
import { createGameServer, botPlanner } from '../src/app.js';
import { loadDictionary } from '../src/dictionary.js';
import { createSolver } from '../src/game/solver.js';
import { RoomStore } from '../src/store.js';

const real = loadDictionary({ logger: { warn() {} } });
const has = (word) => typeof word === 'string' && /^[A-Z]{2,15}$/.test(word);
const dictionary = {
  has,
  size: 1,
  lookup(raw) {
    const result = real.lookup(raw);
    return { ...result, valid: has(result.word) };
  },
};

const stateDir = process.env.STATE_DIR?.trim();
const store = stateDir ? new RoomStore({ dir: stateDir }) : null;

const { httpServer, close } = createGameServer({
  dictionary,
  store,
  bot: botPlanner(createSolver(real.words())),
  maxConnectionsPerClient: 10_000,
  roomOptions: { createLimit: 10_000, openLobbyLimit: 10_000, missLimit: 10_000 },
});

const port = Number(process.env.PORT) || 3100;

httpServer.on('error', (error) => {
  console.error(`Serveur e2e : impossible d’écouter sur le port ${port} (${error.code ?? error.message})`);
  process.exit(1);
});

httpServer.listen(port, '127.0.0.1', () => {
  console.log(`Serveur e2e en écoute sur http://127.0.0.1:${port}${store ? ` (sauvegarde dans ${stateDir})` : ''}`);
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  const force = setTimeout(() => process.exit(0), 3000);
  force.unref();
  await close();
  process.exit(0);
}

for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, stop);
process.on('message', (message) => {
  if (message === 'arret') stop();
});
