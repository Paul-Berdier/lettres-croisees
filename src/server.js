import { loadDictionary } from './dictionary.js';
import { createGameServer, botPlanner } from './app.js';
import { RoomStore, resolveStateDir } from './store.js';
import { installProcessHandlers } from './process.js';
import { createSolver } from './game/solver.js';

const started = Date.now();
const dictionary = loadDictionary();
console.log(`Dictionnaire chargé : ${dictionary.size.toLocaleString('fr-FR')} mots (${Date.now() - started} ms)`);

// L'ordinateur : arbre des mots construit une fois pour toutes (environ 6 Mo, moins de 100 ms).
const solverStarted = Date.now();
const solver = createSolver(dictionary.words());
console.log(`Ordinateur prêt : ${solver.nodeCount.toLocaleString('fr-FR')} nœuds (${Date.now() - solverStarted} ms)`);

// Derrière le proxy de Railway (qui réécrit X-Real-IP), on peut lire l'adresse du visiteur.
// TRUST_PROXY=1 ou 0 force le choix, par exemple derrière un autre proxy de confiance.
const trustProxy = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === '1' : Boolean(process.env.RAILWAY_ENVIRONMENT_ID);

// Connexions simultanées au plus par adresse (30 par défaut) : MAX_CONNECTIONS_PER_IP pour
// l'ajuster, par exemple pour une école ou une entreprise derrière une seule adresse.
const maxConnections = Number(process.env.MAX_CONNECTIONS_PER_IP);
const maxConnectionsPerClient = Number.isInteger(maxConnections) && maxConnections > 0 ? maxConnections : undefined;

// Sauvegarde des salons : STATE_DIR, sinon le volume Railway ($RAILWAY_VOLUME_MOUNT_PATH/salons).
const stateDir = resolveStateDir(process.env);
const store = stateDir ? new RoomStore({ dir: stateDir }) : null;
if (store) console.log(`Sauvegarde des salons dans ${stateDir}`);
else console.log('sauvegarde désactivée (STATE_DIR absent)');

const { httpServer, close } = createGameServer({
  dictionary,
  trustProxy,
  store,
  bot: botPlanner(solver),
  maxConnectionsPerClient,
});
const port = Number(process.env.PORT) || 3000;

httpServer.on('error', (error) => {
  console.error(`Impossible d’écouter sur le port ${port} : ${error.code ?? error.message}`);
  process.exit(1);
});

installProcessHandlers({ logger: console, close, onCrash: () => store?.flushSync() });

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Lettres Croisées en écoute sur le port ${port} (proxy de confiance : ${trustProxy ? 'oui' : 'non'})`);
});
