import config from './family-config.js';
import { clearProfileQueues, configurePrivateApi, localGrantClosed } from './client.js';
import { grantKey, warmFamilyPlay } from './game-link.js';
import { showGuestArchive } from './guest-archive.js';

// The welcome page warms the account archive before entering /play/, so it
// must use the same direct Supabase Edge transport as the play shell.
configurePrivateApi(config);

// Old public Sites cached the garden shell at root. Drop that worker/cache so an
// online revisit always shows the unified digit login; guest localStorage stays.
async function releaseStaleRootCache() {
  try {
    if (navigator.serviceWorker) {
      for (const reg of await navigator.serviceWorker.getRegistrations()) {
        const script = reg.active?.scriptURL || reg.waiting?.scriptURL || reg.installing?.scriptURL || '';
        if (script.includes('games-common.js')) await reg.unregister();
      }
    }
    if (globalThis.caches?.keys) {
      for (const name of await caches.keys()) {
        if (name.startsWith('star-garden-offline-')) await caches.delete(name);
      }
    }
  } catch { /* Keep showing the network welcome even if cache cleanup fails. */ }
}
void releaseStaleRootCache().then(() => showGuestArchive());

const CODE_LENGTH = 6;
const get = id => document.getElementById(id);
const dialog = get('password');
const dots = get('dots');
const error = get('error');
const start = get('start');
const confirmKey = get('confirm');
const firstKey = () => dialog.querySelector('.key.digit');
// Root and /join/#sudoku (or ?next=) continue to the same lobby after the code.
const nextParam = new URLSearchParams(location.search).get('next');
const safeNext = nextParam && /^\/play\/(?:#[a-z][a-z-]{0,31})?$/.test(nextParam) ? nextParam : null;
const target = safeNext || ('/play/' + (/^#[a-z][a-z-]{0,31}$/.test(location.hash) ? location.hash : ''));
// Opaque entry id from explicit /join/?e=… only. Formal root posts {code} alone;
// Edge binds SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID — never a site-wide static default.
const publicId = (() => {
  const fromQuery = new URLSearchParams(location.search).get('e');
  return fromQuery && /^[a-f0-9]{32}$/.test(fromQuery) ? fromQuery : '';
})();
const rootEntry = location.pathname === '/' || location.pathname === '/index.html';

let value = '';
let attempt = 0;
let activeLoadController;

function currentGrant() {
  try {
    const grant = JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
    const sameEntry = publicId
      ? grant?.entry && grant.entry_public_id === publicId
      : grant?.entry && grant.entry_root === true;
    return grant?.account && sameEntry &&
      !localGrantClosed(localStorage, grant) && Date.parse(grant.expires_at) > Date.now() + 60_000 ? grant : null;
  } catch {
    return null;
  }
}

function draw() {
  dots.replaceChildren(...Array.from({ length: CODE_LENGTH }, (_, index) => {
    const dot = document.createElement('span');
    dot.className = 'dot' + (index < value.length ? ' filled' : '');
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }));
  dots.setAttribute('aria-label', `已输入 ${value.length} 位`);
}

const waiting = () => dialog.classList.contains('waiting');

function settle(message) {
  dialog.classList.remove('waiting');
  const track = get('load-track');
  if (track) track.hidden = true;
  value = '';
  draw();
  error.textContent = message;
  if (dialog.open) firstKey().focus();
}

function showArchiveProgress(percent, text) {
  const track = get('load-track');
  const bar = get('load-bar');
  const label = get('wait-label');
  if (label) label.textContent = text;
  if (!track || !bar) return;
  track.hidden = false;
  const next = Math.max(0, Math.min(100, Math.round(percent)));
  bar.style.width = next + '%';
  track.setAttribute('aria-valuenow', String(next));
}

async function loadFamilyArchive(grant, mine) {
  activeLoadController?.abort();
  const controller = new AbortController();
  activeLoadController = controller;
  let shown = 12;
  if (mine === attempt) showArchiveProgress(shown, '正在读取家庭档案');
  const creep = setInterval(() => {
    if (mine !== attempt || controller.signal.aborted || shown >= 68) return;
    shown = Math.min(shown + 4, 68);
    showArchiveProgress(shown, '正在读取家庭档案');
  }, 250);
  controller.signal.addEventListener('abort', () => clearInterval(creep), { once: true });
  try {
    await warmFamilyPlay(grant, (percent, text) => {
      if (mine !== attempt || controller.signal.aborted) return;
      shown = Math.max(shown, percent);
      showArchiveProgress(shown, text);
    }, { signal: controller.signal });
  } finally {
    clearInterval(creep);
    if (activeLoadController === controller) activeLoadController = undefined;
  }
}

function addDigit(digit) {
  if (waiting() || value.length >= CODE_LENGTH) return;
  value += digit;
  error.textContent = '';
  draw();
}

function erase(all) {
  if (waiting()) return;
  value = all ? '' : value.slice(0, -1);
  error.textContent = '';
  draw();
}

function open() {
  if (!publicId && !rootEntry) {
    error.textContent = '家庭入口暂未开放，请联系家长。';
    return;
  }
  const savedGrant = currentGrant();
  if (savedGrant) {
    activeLoadController?.abort();
    attempt++;
    const mine = attempt;
    error.textContent = '';
    dialog.classList.add('waiting');
    dialog.showModal();
    loadFamilyArchive(savedGrant, mine).then(() => {
      if (mine === attempt) location.assign(target);
    }).catch(() => {
      if (mine === attempt) settle('家庭档案没有读完，请联网后再试。');
    });
    return;
  }
  activeLoadController?.abort();
  attempt++;
  value = '';
  error.textContent = '';
  dialog.classList.remove('waiting');
  draw();
  dialog.showModal();
  firstKey().focus();
}

async function enter(code) {
  const body = publicId ? { public_id: publicId, code } : { code };
  const response = await fetch(config.url + '/functions/v1/family/family/entry', {
    method: 'POST', headers: { apikey: config.key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body), credentials: 'omit', cache: 'no-store', redirect: 'error',
    signal: AbortSignal.timeout(12_000),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw Object.assign(new Error(payload.error ?? 'http_error'), { status: response.status, retryAfter: payload.retry_after_s });
  }
  return payload;
}

function refusal(failure) {
  if (Number.isSafeInteger(failure.retryAfter)) return `试错次数太多，请 ${Math.ceil(failure.retryAfter / 60)} 分钟后再试。`;
  if (failure.message === 'entry_incorrect') return '密码不正确，请再试一次。';
  if (failure.message === 'family_entry_unavailable') return '家庭入口暂未开放，请联系家长。';
  if (['TimeoutError', 'AbortError'].includes(failure.name)) return '确认超时，请重新输入。';
  if (failure.status == null) return '网络连接不上，请联网后再试。';
  return '暂时无法确认，请稍后再试。';
}

async function confirm() {
  if (waiting()) return;
  const savedGrant = currentGrant();
  if (savedGrant && value.length === 0) {
    activeLoadController?.abort();
    const mine = ++attempt;
    dialog.classList.add('waiting');
    error.textContent = '';
    try {
      await loadFamilyArchive(savedGrant, mine);
    } catch {
      if (mine === attempt) settle('家庭档案没有读完，请联网后再试。');
      return;
    }
    if (mine !== attempt) return;
    location.assign(target);
    return;
  }
  if (value.length !== CODE_LENGTH) {
    error.textContent = `请先输入 ${CODE_LENGTH} 位数字。`;
    return;
  }
  const mine = ++attempt;
  dialog.classList.add('waiting');
  error.textContent = '';
  confirmKey.focus();
  let grant;
  try {
    grant = await enter(value);
  } catch (failure) {
    if (mine === attempt) settle(refusal(failure));
    return;
  }
  if (mine !== attempt) return;
  try {
    clearProfileQueues(localStorage, grant.profile, { epoch: grant.epoch });
    sessionStorage.setItem(grantKey, JSON.stringify({
      ...grant, entry: true, ...(publicId ? { entry_public_id: publicId } : { entry_root: true }),
    }));
  } catch {
    settle('这台设备无法保存登录，请关闭无痕浏览后再试。');
    return;
  }
  value = '';
  try {
    await loadFamilyArchive(JSON.parse(sessionStorage.getItem(grantKey)), mine);
  } catch {
    if (mine === attempt) settle('家庭档案没有读完，请联网后再试。');
    return;
  }
  if (mine !== attempt) return;
  location.assign(target);
}

dialog.querySelectorAll('.key.digit').forEach(key => key.addEventListener('click', () => addDigit(key.textContent.trim())));
dialog.addEventListener('cancel', () => {
  // A dismissed password dialog must not navigate after an in-flight request.
  attempt++;
  activeLoadController?.abort();
  dialog.classList.remove('waiting');
  const track = get('load-track');
  if (track) track.hidden = true;
});
get('clear').addEventListener('click', () => erase(true));
get('backspace').addEventListener('click', () => erase(false));
confirmKey.addEventListener('click', () => void confirm());
get('close').addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  attempt++;
  activeLoadController?.abort();
  value = '';
  draw();
  error.textContent = '';
  dialog.classList.remove('waiting');
  start.focus();
});
document.addEventListener('keydown', event => {
  if (!dialog.open) return;
  if (/^[0-9]$/.test(event.key)) {
    event.preventDefault();
    addDigit(event.key);
  } else if (event.key === 'Backspace') {
    event.preventDefault();
    erase(false);
  } else if (event.key === 'Enter' && !event.target.closest?.('#close, #clear, #backspace')) {
    event.preventDefault();
    void confirm();
  }
});
start.addEventListener('click', open);
start.disabled = false;
draw();
