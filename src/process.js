/**
 * Arrêt propre et plantages du processus.
 *
 * - SIGTERM / SIGINT : arrêt propre (sauvegarde finale des salons), code de sortie 0. Si l'arrêt
 *   dépasse `forceMs`, sortie forcée avec le code 1, pour qu'un arrêt bloqué ne passe pas pour
 *   un succès. Sur Railway, garder `forceMs` sous RAILWAY_DEPLOYMENT_DRAINING_SECONDS.
 * - Exception ou promesse rejetée non gérée : journalisation de la pile, sauvegarde d'urgence
 *   (`onCrash`), puis sortie avec le code 1. Le service redémarre et restaure les salons.
 *   On ne continue jamais après une telle erreur : l'état en mémoire n'est plus fiable.
 */
export function installProcessHandlers({
  logger = console,
  close,
  onCrash,
  forceMs = 8000,
  exit = (code) => process.exit(code),
  target = process,
} = {}) {
  let stopping = false;
  let crashing = false;

  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    const started = Date.now();
    logger.info?.(`${signal} reçu, arrêt du serveur…`);
    const force = setTimeout(() => {
      logger.error?.(`arrêt forcé après ${forceMs % 1000 === 0 ? `${forceMs / 1000} s` : `${forceMs} ms`}`);
      exit(1);
    }, forceMs);
    force.unref?.();
    try {
      await close?.();
      clearTimeout(force);
      logger.info?.(`Arrêt terminé en ${Date.now() - started} ms`);
      exit(0);
    } catch (error) {
      clearTimeout(force);
      logger.error?.(`Arrêt incomplet : ${error?.stack ?? error}`);
      exit(1);
    }
  };

  const crash = (kind) => (error) => {
    if (crashing) return;
    crashing = true;
    logger.error?.(`${kind} : ${error?.stack ?? String(error)}`);
    try {
      onCrash?.();
    } catch (saveError) {
      logger.error?.(`Sauvegarde d’urgence impossible : ${saveError?.message ?? saveError}`);
    }
    exit(1);
  };

  const handlers = {
    SIGTERM: () => stop('SIGTERM'),
    SIGINT: () => stop('SIGINT'),
    uncaughtException: crash('Erreur non rattrapée'),
    unhandledRejection: crash('Promesse rejetée sans gestionnaire'),
  };
  for (const [event, handler] of Object.entries(handlers)) target.on(event, handler);

  return {
    uninstall() {
      for (const [event, handler] of Object.entries(handlers)) target.off(event, handler);
    },
  };
}
