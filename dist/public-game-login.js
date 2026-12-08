// The family code on the welcome page (/) is the only way in; game-link sends
// visits without an open family grant back there.
const change = document.getElementById('change-game-account');
const { grantKey, clearGameGrant } = await import('./game-link.js');
const current = () => JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
change.hidden = !current();
change.onclick = () => {
  const grant = current();
  if (grant) clearGameGrant(grant, { discardQueue: false });
  location.assign('/');
};
if (current()) import('./guest-archive.js').then(({ showGuestArchive }) => showGuestArchive()).catch(() => {});
