import { clearProfileQueues, privateApi } from './client.js';

const form = document.getElementById('game-login');
const status = document.getElementById('private-status');
const change = document.getElementById('change-game-account');
const { grantKey, clearGameGrant } = await import('./game-link.js');
const current = () => JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
const showLogin = !current();
form.hidden = !showLogin;
change.hidden = showLogin;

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
form.querySelector('button').disabled = false;
change.onclick = () => {
  const grant = current();
  if (grant) clearGameGrant(grant, { discardQueue: false });
  location.reload();
};
