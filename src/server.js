import { loadDictionary } from './dictionary.js';
import { createGameServer } from './app.js';

const started = Date.now();
const dictionary = loadDictionary();
console.log(`Dictionnaire chargé : ${dictionary.size.toLocaleString('fr-FR')} mots (${Date.now() - started} ms)`);

const { httpServer, close } = createGameServer({ dictionary });
const port = Number(process.env.PORT) || 3000;

httpServer.listen(port, '0.0.0.0', () => {
  console.log(`Lettres Croisées en écoute sur le port ${port}`);
});

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} reçu, arrêt du serveur…`);
    const force = setTimeout(() => process.exit(0), 5000);
    force.unref();
    await close();
    process.exit(0);
  });
}
