import config from './family-config.js';
import { backupFamilyStars, configurePrivateApi } from './client.js';
configurePrivateApi(config);

async function updateFamilyShell() {
  const scope = new URL('/play/', location.href).href;
  const registration = await navigator.serviceWorker?.getRegistration(scope);
  if (registration?.scope !== scope) return;
  await registration.update();
  const worker = registration.installing ?? registration.waiting;
  if (!worker) return;
  await new Promise(resolve => {
    function observed() {
      if (!['activated', 'redundant'].includes(worker.state)) return;
      worker.removeEventListener('statechange', observed);
      resolve();
    }
    worker.addEventListener('statechange', observed);
    observed();
  });
}

let timer;
try {
  backupFamilyStars(localStorage);
  await Promise.race([updateFamilyShell(), new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
} catch { /* Retain the portal when the browser cannot prepare the family cache. */ }
finally {
  clearTimeout(timer);
  const entry = document.getElementById('family-play-entry');
  if (entry) entry.hidden = false;
}
await import('./portal.js');
