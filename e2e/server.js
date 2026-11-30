// Serveur des tests navigateur : la vraie application, entièrement en mémoire.
//
// - Le dictionnaire accepte tout mot de 2 à 15 lettres : n'importe quel coup passant par le
//   centre est valide, ce qui rend les tests indépendants du tirage. La validité des mots est
//   couverte par les tests unitaires (test/move.test.js, test/dictionary.test.js).
// - Tous les navigateurs d'une exécution viennent de 127.0.0.1 : les limites anti-abus par
//   adresse sont relevées pour ne pas refuser de salons en cours de route.
// - Aucune sauvegarde sur disque : rien n'est passé comme dossier d'état.
import { createGameServer } from '../src/app.js';

const dictionary = { has: (word) => /^[A-Z]{2,15}$/.test(word), size: 1 };

const { httpServer, close } = createGameServer({
  dictionary,
  roomOptions: { createLimit: 10_000, openLobbyLimit: 10_000 },
});

const port = Number(process.env.PORT) || 3100;

httpServer.on('error', (error) => {
  console.error(`Serveur e2e : impossible d’écouter sur le port ${port} (${error.code ?? error.message})`);
  process.exit(1);
});

httpServer.listen(port, '127.0.0.1', () => {
  console.log(`Serveur e2e en écoute sur http://127.0.0.1:${port}`);
});

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => process.exit(0), 3000);
    force.unref();
    await close();
    process.exit(0);
  });
}
