// Lettres croisées : service worker des notifications « À vous de jouer ».
//
// Il ne fait qu'une chose : toucher la notification ramène à la partie (l'onglet déjà ouvert,
// sinon une nouvelle page). Pas de gestionnaire « fetch » ni de cache : l'application est
// toujours servie à jour par le serveur.

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? '/', self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) return open.focus();
      return self.clients.openWindow(target.origin === self.location.origin ? target.href : '/');
    })(),
  );
});
