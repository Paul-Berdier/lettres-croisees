import { loadDictionary } from './dictionary.js';
import { createGameServer } from './app.js';
import { RoomStore, resolveStateDir } from './store.js';
import { installProcessHandlers } from './process.js';

const started = Date.now();
const dictionary = loadDictionary();
console.log(`Dictionnaire chargé : ${dictionary.size.toLocaleString('fr-FR')} mots (${Date.now() - started} ms)`);

// Derrière le proxy de Railway (qui réécrit X-Real-IP), on peut lire l'adresse du visiteur.
// TRUST_PROXY=1 ou 0 force le choix, par exemple derrière un autre proxy de confiance.
const trustProxy = process.env.TRUST_PROXY ? process.env.TRUST_PROXY === '1' : Boolean(process.env.RAILWAY_ENVIRONMENT_ID);

// Sauvegarde des salons : STATE_DIR, sinon le volume Railway ($RAILWAY_VOLUME_MOUNT_PATH/salons).
const stateDir = resolveStateDir(process.env);
const store = stateDir ? new RoomStore({ dir: stateDir }) : null;
if (store) console.log(`Sauvegarde des salons dans ${stateDir}`);
else console.log('sauvegarde désactivée (STATE_DIR absent)');

const { httpServer, close } = createGameServer({ dictionary, trustProxy, store });
const port = Number(process.env.PORT) || 3000;

httpServer.on('error', (error) => {
  console.error(`Impossible d’écouter sur le port ${port} : ${error.code ?? error.message}`);
  process.exit(1);
});

installProcessHandlers({ logger: console, close, onCrash: () => store?.flushSync() });

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Lettres Croisées en écoute sur le port ${port} (proxy de confiance : ${trustProxy ? 'oui' : 'non'})`);
});
