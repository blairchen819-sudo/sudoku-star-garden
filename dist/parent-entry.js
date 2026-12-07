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

async function prepareFamilyEntry() {
  let timer;
  try {
    backupFamilyStars(localStorage);
    await Promise.race([updateFamilyShell(), new Promise(resolve => { timer = setTimeout(resolve, 5000); })]);
  } catch { /* A failed preparation must leave the normal link usable. */ }
  finally { clearTimeout(timer); }
}

const portal = import('./portal.js');
const preparation = prepareFamilyEntry();
const entry = document.getElementById('family-play-entry');
entry?.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  void preparation.then(() => location.assign(entry.href));
});
await portal;
