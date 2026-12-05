import { clearProfileQueues, localGrantClosed, privateApi, profilePrefix } from './private-client.js';
import { clearGameGrant, grantKey, pairedGrantKey } from './game-link.js';
import { categories, shanghaiDate } from './events.js';
import { V2_SAVE_KEY } from '/play/progress.js';
import { FAMILY_SAVE_KEY, GAME_NAMES, importPlaySave } from '/play/family.js';

const $ = id => document.getElementById(id);
const filters = $('filters');
const result = $('results');
let parent;
let profile;
let offset = null;
let lastQuery;
let busy = false;
const policy = await privateApi()('/policy');
if (policy.production) {
  document.title = document.querySelector('h1').textContent = '家长私库';
  $('delete').textContent = '删除档案';
}
const policyNote = document.createElement('p');
policyNote.textContent = policy.collectionEnabled
  ? `开启后，游戏会话将记录题目、作答、时间与昆虫观察反应时。流水保留 ${policy.retentionDays} 天。撤回会停止采集，删除档案会清除现有流水。`
  : '采集与发放会话均已关闭。' +
    (policy.retentionDays == null ? '正式留存方案尚未配置。' : `已有流水仍按批准的 ${policy.retentionDays} 天清理。`);
$('consent').before(policyNote);

for (const [value, label] of Object.entries(GAME_NAMES)) filters.elements.game.add(new Option(label, value));
for (const value of categories) filters.elements.category.add(new Option(value, value));
filters.elements.from.value = shanghaiDate(new Date(Date.now() - 2 * 86400000).toISOString());
filters.elements.to.value = shanghaiDate(new Date().toISOString());

function run(work) {
  return async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    $('status').textContent = '';
    try { await work(); }
    catch (error) { $('status').textContent = error.message === 'away_quota_reserved'
      ? '此限额低于已发出的离家额度。可撤销设备授权，再调整限额。' : error.message; }
    finally { busy = false; }
  };
}

const currentGrant = () => JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
function clearPairForProfile() {
  const paired = JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null');
  if (paired?.profile === profile.id) clearGameGrant(paired);
  localStorage.removeItem(pairedGrantKey + ':draft:' + profile.id);
}
function clearCurrentGrant(discardQueue = true) {
  const grant = currentGrant();
  if (grant) clearGameGrant(grant, { discardQueue });
}
const path = () => '/profiles/' + profile.id;
const importLabel = document.createElement('label');
importLabel.textContent = '迁入普通玩法存档（仅空档案） ';
const importFile = document.createElement('input');
Object.assign(importFile, { type: 'file', accept: 'application/json,.json' });
importLabel.append(importFile);
$('launch').after(importLabel);
importFile.onchange = run(async () => {
  const [file] = importFile.files;
  importFile.value = '';
  if (!file || !profile) return;
  if (file.size > 5_000_000) throw new Error('存档文件过大。');
  const key = profilePrefix(profile.id) + FAMILY_SAVE_KEY;
  const raw = await file.text();
  if (navigator.locks) await navigator.locks.request(V2_SAVE_KEY, () => importPlaySave(localStorage, key, raw));
  else throw new Error('当前浏览器无法安全迁入，请重新连接受信 HTTPS。');
  $('status').textContent = '普通玩法存档已迁入这台浏览器。';
});
const devices = document.createElement('section');
$('pair').after(devices);
async function showDevices() {
  devices.replaceChildren();
  if (!profile?.consent) return;
  const local = JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null');
  for (const { scope, expires_at } of await parent(path() + '/paired-device')) {
    const button = document.createElement('button');
    button.textContent = `撤回${local?.queue_scope === scope ? '本浏览器' : '设备'} ${scope.slice(-8)}（到期 ${new Date(expires_at).toLocaleString()}）`;
    button.onclick = run(async () => {
      await parent(path() + '/paired-device/' + scope, 'DELETE');
      if (local?.queue_scope === scope) clearGameGrant(local);
      await showDevices();
    });
    devices.append(button);
  }
}
function showProfile() {
  $('profile').textContent = profile ? (policy.production ? '家庭档案 ' : '合成档案 ') + profile.id + (profile.consent ? ' · 已同意' : ' · 未同意') : (policy.production ? '没有档案' : '没有合成档案');
  for (const id of ['consent', 'revoke', 'launch', 'pair', 'delete']) $(id).disabled = !profile;
  if (profile) {
    $('consent').disabled = !policy.collectionEnabled || Boolean(profile.consent);
    $('revoke').disabled = !profile.consent;
    $('pair').disabled = $('launch').disabled = !policy.collectionEnabled || !profile.consent;
  }
  filters.hidden = $('limits').hidden = importLabel.hidden = !profile;
}
$('login').onsubmit = run(async () => {
  const form = $('login');
  const input = Object.fromEntries(new FormData(form));
  form.reset();
  profile = null;
  parent = null;
  $('parent').hidden = true;
  result.textContent = '';
  $('next').disabled = true;
  const grant = await privateApi()('/login', 'POST', input);
  parent = privateApi({ token: grant.token });
  [profile] = await parent('/profiles');
  if (currentGrant()?.profile !== profile?.id) clearCurrentGrant(false);
  $('parent').hidden = false;
  showProfile();
  if (profile) showLimits(await parent(path() + '/limits'));
  await showDevices();
});
for (const [id, enabled] of [['consent', true], ['revoke', false]]) {
  $(id).onclick = run(async () => {
    const result = await parent(path() + '/consent', 'PUT', { enabled });
    if (!enabled) {
      clearProfileQueues(localStorage, profile.id, result);
      clearCurrentGrant();
      clearPairForProfile();
    }
    profile.consent = enabled;
    showProfile();
    await showDevices();
  });
}
$('launch').onclick = run(async () => {
  if (!profile.consent) return;
  const paired = JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null');
  if (paired?.profile === profile.id && !localGrantClosed(localStorage, paired) &&
      Date.parse(paired.expires_at) > Date.now()) {
    sessionStorage.removeItem(grantKey);
    location.assign('/play/');
    return;
  }
  const previous = currentGrant();
  if (!previous || localGrantClosed(localStorage, previous) || Date.parse(previous.expires_at) <= Date.now()) {
    clearCurrentGrant();
    const grant = await parent(path() + '/game-session', 'POST');
    sessionStorage.setItem(grantKey, JSON.stringify({ ...grant, profile: profile.id }));
  }
  location.assign('/play/');
});
$('pair').onclick = run(async () => {
  if (!profile.consent || !isSecureContext || !navigator.locks) throw new Error('需要支持离线存档的安全浏览器。');
  await navigator.locks.request(pairedGrantKey, async () => {
    const prior = JSON.parse(localStorage.getItem(pairedGrantKey) ?? 'null');
    if (prior && prior.profile !== profile.id && !localGrantClosed(localStorage, prior) &&
        Date.parse(prior.expires_at) > Date.now()) throw new Error('此浏览器已配对其他档案。');
    const draftKey = pairedGrantKey + ':draft:' + profile.id;
    const device_secret = prior?.profile === profile.id && !localGrantClosed(localStorage, prior) &&
      Date.parse(prior.expires_at) > Date.now() ? prior.token : localStorage.getItem(draftKey) ??
      Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(draftKey, device_secret);
    try {
      const grant = await parent(path() + '/paired-device', 'POST', { device_secret });
      if (prior && prior.queue_scope !== grant.queue_scope) clearGameGrant(prior);
      localStorage.setItem(pairedGrantKey, JSON.stringify(grant));
      localStorage.removeItem(draftKey);
      sessionStorage.removeItem(grantKey);
    } catch (error) {
      if ([403, 409].includes(error.status)) localStorage.removeItem(draftKey);
      throw error;
    }
  });
  location.assign('/play/');
});
const query = () => new URLSearchParams([...new FormData(filters)].filter(([, value]) => value));
async function read(params) {
  const data = await parent(path() + '/events?' + params);
  result.textContent = JSON.stringify(data, null, 2);
  offset = data.next_offset;
  lastQuery = params;
  $('next').disabled = offset === null;
}
filters.onsubmit = run(() => read(query()));
$('next').onclick = run(() => {
  const params = new URLSearchParams(lastQuery);
  params.set('offset', offset);
  return read(params);
});
$('export').onclick = run(async () => {
  const data = await parent(path() + '/export?' + (lastQuery ?? query()));
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'private-events.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
$('delete').onclick = run(async () => {
  if (!confirm('永久删除这个档案及其流水？')) return;
  const deleted = await parent(path(), 'DELETE');
  clearProfileQueues(localStorage, profile.id, deleted);
  clearCurrentGrant();
  clearPairForProfile();
  profile = null;
  devices.replaceChildren();
  result.textContent = '';
  showProfile();
});

function showLimits(snapshot) {
  $('limit-rows').replaceChildren(...Object.entries(snapshot.games).map(([game, state]) => {
    const form = document.createElement('form');
    form.dataset.game = game;
    const title = document.createElement('strong');
    title.textContent = GAME_NAMES[game] + ' ';
    form.append(title);
    for (const [name, label] of [['daily_limit', '每日次数'], ['observation_limit', '其中观察次数'], ['paused', '暂停']]) {
      const field = document.createElement('label');
      field.textContent = label + ' ';
      const input = document.createElement('input');
      Object.assign(input, name === 'paused' ? { name, type: 'checkbox', checked: state.paused } :
        { name, type: 'number', min: 0, max: 100, step: 1, required: true, value: state[name] });
      field.append(input);
      form.append(field);
    }
    const button = document.createElement('button');
    button.textContent = '保存';
    const balance = document.createElement('output');
    function show(value, day) {
      balance.textContent = ` ${day} 上海日 · ${value.paused ? '已暂停 · ' : ''}剩余 ${value.remaining.total} 次（观察 ${value.remaining.observation}）`;
    }
    show(state, snapshot.shanghai_date);
    form.append(button, balance);
    form.onsubmit = run(async () => {
      const { daily_limit, observation_limit, paused } = form.elements;
      const updated = await parent(path() + '/limits/' + game, 'PUT', {
        daily_limit: daily_limit.valueAsNumber, observation_limit: observation_limit.valueAsNumber, paused: paused.checked,
      });
      show(updated.games[game], updated.shanghai_date);
      $('status').textContent = '私库限额已保存。';
    });
    return form;
  }));
}
