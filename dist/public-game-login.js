import { clearProfileQueues, privateApi } from './client.js';

const form = document.getElementById('game-login');
const status = document.getElementById('private-status');
const change = document.getElementById('change-game-account');
const { grantKey, clearGameGrant } = await import('./game-link.js');
const current = () => JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
// Formal public entry is the root digit welcome. Never surface the legacy email
// play form on /play/ first paint; bounce anonymous visitors back to /?next=.
if (form) form.hidden = true;
const sessionBar = document.getElementById('session-bar');
const grantNow = current();
if (!grantNow) {
  const next = '/play/' + (/^#[a-z][a-z-]{0,31}$/.test(location.hash) ? location.hash : '');
  if (status) status.textContent = '请先在家庭登录页输入家庭密码。';
  location.replace('/?next=' + encodeURIComponent(next));
} else if (grantNow.entry) {
  if (sessionBar) sessionBar.hidden = true;
  if (change) change.hidden = true;
} else if (change) {
  if (sessionBar) sessionBar.hidden = false;
  change.hidden = false;
}

if (form) {
  form.onsubmit = async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const input = Object.fromEntries(new FormData(form));
    try {
      const { token } = await privateApi({ timeout: 8000 })('/login', 'POST', input);
      const grant = await privateApi({ token, timeout: 8000 })('/game/login', 'POST');
      clearProfileQueues(localStorage, grant.profile, { epoch: grant.epoch });
      sessionStorage.setItem(grantKey, JSON.stringify(grant));
      location.reload();
    } catch (error) {
      status.textContent = error.status === 403 ? '此玩法账号尚未获家长授权。'
        : '登录失败，请检查账号、密码和网络连接。';
    } finally {
      form.elements.password.value = '';
      button.disabled = false;
    }
  };
  const button = form.querySelector('button');
  if (button) button.disabled = false;
}
if (change) {
  change.onclick = () => {
    const grant = current();
    if (grant) clearGameGrant(grant, { discardQueue: false });
    location.reload();
  };
}
