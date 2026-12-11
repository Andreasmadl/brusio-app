// Service worker minimo: serve solo a rendere Brusio installabile come app.
// Niente cache: l'interfaccia arriva sempre aggiornata dal server.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
