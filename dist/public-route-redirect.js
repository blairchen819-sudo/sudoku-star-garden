// Shared bounce for legacy public bookmarks (/garden/, /parent/, /family/).
// Anonymous → unified root digit login. Valid play/paired grant → /play/ (+ hash).
const grantKey = 'synthetic-game-grant';
const pairedGrantKey = 'synthetic-paired-device';
const next = '/play/' + (/^#[a-z][a-z-]{0,31}$/.test(location.hash) ? location.hash : '');
let grant = null;
try {
  grant = JSON.parse(sessionStorage.getItem(grantKey) ?? localStorage.getItem(pairedGrantKey) ?? 'null');
} catch { /* treat as anonymous */ }
if (grant?.token) location.replace(next);
else location.replace('/?next=' + encodeURIComponent(next));
