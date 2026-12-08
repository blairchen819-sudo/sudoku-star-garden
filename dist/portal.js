import { clearProfileQueues, directFamily, localGrantClosed, privateApi, profilePrefix } from './client.js';
import { clearGameGrant, grantKey, pairedGrantKey } from './game-link.js';
import { categories, shanghaiDate } from './events.js';
import { V2_SAVE_KEY } from '/play/progress.js';
import { exportPlaySave, FAMILY_SAVE_KEY, GAME_NAMES, importPlaySave, readFamily } from '/play/family.js';
import { DINO_RULE_COPY } from '/play/dino.js';

const $ = id => document.getElementById(id);
const filters = $('filters');
const result = $('results');
let parent;
let profile;
let parentPlayEnabled = false;
let offset = null;
let lastQuery;
let busy = false;
let policy = directFamily() ? null : await privateApi()('/policy');
const policyNote = document.createElement('p');
function showPolicy() {
  policyNote.textContent = policy.collectionEnabled
    ? `开启后，游戏会话将记录题目、作答、时间与昆虫观察反应时。流水保留 ${policy.retentionDays} 天。撤回会停止采集，删除档案会清除现有流水。`
    : (policy.accountSync ? '采集已关闭，仍可使用普通玩法档案。' : '采集与发放会话均已关闭。') +
      (policy.retentionDays == null ? '正式留存方案尚未配置。' : `已有流水仍按批准的 ${policy.retentionDays} 天清理。`);
}
$('consent').before(policyNote);
if (policy) showPolicy();

for (const [value, label] of Object.entries(GAME_NAMES)) filters.elements.game.add(new Option(label, value));
for (const value of categories) filters.elements.category.add(new Option(value, value));
filters.elements.from.value = shanghaiDate(new Date(Date.now() - 2 * 86400000).toISOString());
filters.elements.to.value = shanghaiDate(new Date().toISOString());

function run(work) {
  return async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    $('parent').inert = true;
    $('parent').setAttribute('aria-busy', 'true');
    picker.disabled = true;
    $('status').textContent = '';
    try { await work(); }
    catch (error) { $('status').textContent = error.message === 'away_quota_reserved'
      ? '此限额低于已发出的离家额度。可撤销设备授权，再调整限额。' : error.message; }
    finally {
      busy = false;
      $('parent').inert = false;
      $('parent').removeAttribute('aria-busy');
      picker.disabled = false;
    }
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
const picker = document.createElement('select');
picker.setAttribute('aria-label', '切换家庭档案');
$('profile').before(picker);
picker.hidden = !policy?.accountSync;
let profiles = [];
const accessControls = document.createElement('section');
$('launch').after(accessControls);
const playSettings = document.createElement('section');
$('limits').after(playSettings);

function download(raw, filename) {
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function showPlaySettings({ snapshot }) {
  const heading = document.createElement('h2');
  heading.textContent = '普通玩法设置';
  const timer = document.createElement('p');
  timer.textContent = `恐龙凑十：${DINO_RULE_COPY.timer}；${DINO_RULE_COPY.questions}。固定规则，没有可调时长。`;
  async function change(body) {
    showPlaySettings(await parent(path() + '/play-settings', 'PUT', body));
    $('status').textContent = '设置已同步。';
  }
  const giftForm = gift => {
    const form = document.createElement('form');
    const name = document.createElement('input');
    const cost = document.createElement('input');
    const nameLabel = document.createElement('label');
    const costLabel = document.createElement('label');
    Object.assign(name, { required: true, maxLength: 60, value: gift?.name ?? '' });
    Object.assign(cost, { type: 'number', required: true, min: 1, value: gift?.cost ?? '' });
    nameLabel.append('礼物名称 ', name);
    costLabel.append('积分 ', cost);
    const save = document.createElement('button');
    save.textContent = gift ? '保存礼物' : '新增礼物';
    form.append(nameLabel, costLabel, save);
    if (gift) {
      const active = document.createElement('button');
      active.type = 'button';
      active.textContent = gift.active ? '下架' : '上架';
      active.onclick = run(() => change({ gift_id: gift.id, active: !gift.active }));
      form.append(active);
    }
    form.onsubmit = run(() => change({ gift_id: gift?.id ?? null, name: name.value, cost: cost.valueAsNumber }));
    return form;
  };
  const exported = document.createElement('button');
  exported.textContent = '下载普通玩法档案';
  exported.onclick = run(async () => {
    const { snapshot } = await parent(path() + '/play-state');
    // Relocate an exported snapshot only through the empty-profile import flow.
    const family = readFamily(JSON.stringify(snapshot), false);
    for (const round of family.protection.rounds) round.mode = 'practice';
    download(exportPlaySave(family), 'star-sudoku-play-save.json');
  });
  playSettings.replaceChildren(heading, timer, ...snapshot.rewards.gifts.map(giftForm), giftForm(), exported);
}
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
  if (policy.accountSync) {
    try {
      const receipt = await parent(path() + '/play-import', 'POST', JSON.parse(raw));
      $('status').textContent = receipt.duplicate ? '此存档已迁入。' : '普通玩法存档已迁入家庭档案。';
      showLimits(await parent(path() + '/limits'));
      showPlaySettings(await parent(path() + '/play-state'));
    } catch (error) {
      if (error.message === 'profile_save_exists') throw new Error('此档案已有进度，无法覆盖或合并。');
      throw error;
    }
    return;
  }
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
    $('pair').disabled = !policy.collectionEnabled || !profile.consent;
    $('launch').disabled = !policy.accountSync && $('pair').disabled;
  }
  if (directFamily() || policy.publicParent) $('pair').hidden = true;
  if (policy.publicParent) {
    $('launch').textContent = '进入家庭游戏';
    $('launch').disabled = !profile || (!directFamily() && !parentPlayEnabled);
  }
  accessControls.hidden = !profile || !policy.publicParent;
  if (policy.publicParent) {
    $('consent').hidden = !policy.collectionEnabled;
    $('revoke').hidden = !profile?.consent;
  }
  filters.hidden = $('limits').hidden = importLabel.hidden = !profile;
  playSettings.hidden = !profile || !policy.accountSync;
}
if (policy?.accountSync) $('launch').textContent = '进入家庭游戏';

async function showGameAccess() {
  accessControls.replaceChildren();
  parentPlayEnabled = false;
  if (!profile) return;
  const parentPlay = await parent(path() + '/parent-play');
  parentPlayEnabled = parentPlay.enabled;
  $('launch').disabled = !directFamily() && !parentPlayEnabled;
  const parentToggle = document.createElement('button');
  parentToggle.textContent = parentPlayEnabled ? '关闭家长账号续玩' : '开启家长账号续玩';
  parentToggle.onclick = run(async () => {
    const updated = await parent(path() + '/parent-play', 'PUT', { enabled: !parentPlayEnabled });
    clearProfileQueues(localStorage, profile.id, updated);
    await showGameAccess();
  });
  accessControls.append(parentToggle);
  const unlockEntry = document.createElement('button');
  unlockEntry.textContent = '清除家庭入口试错锁定';
  unlockEntry.onclick = run(async () => {
    await parent('/family/entry/unlock', 'POST', {});
    $('status').textContent = '家庭入口试错锁定已清除，可重新输入家庭密码。';
  });
  accessControls.append(unlockEntry);
  const state = await parent(path() + '/game-access');
  const label = document.createElement('p');
  label.textContent = state.assigned ? (state.enabled ? '家庭玩法账号同步已开启' : '家庭玩法账号同步已关闭') : '此档案尚未绑定玩法账号';
  accessControls.append(label);
  if (state.assigned) {
    const toggle = document.createElement('button');
    toggle.textContent = state.enabled ? '关闭账号同步' : '授权此玩法账号同步';
    toggle.onclick = run(async () => {
      await parent(path() + '/game-access', 'PUT', { enabled: !state.enabled });
      await showGameAccess();
    });
    accessControls.append(toggle);
  }
}

async function selectProfile(id) {
  profile = profiles.find(profile => profile.id === id);
  parentPlayEnabled = false;
  picker.value = profile?.id ?? '';
  if (currentGrant()?.profile !== profile?.id) clearCurrentGrant(false);
  result.textContent = '';
  lastQuery = undefined;
  $('next').disabled = true;
  showProfile();
  if (profile) {
    showLimits(await parent(path() + '/limits'));
    if (policy.accountSync) showPlaySettings(await parent(path() + '/play-state'));
  }
  if (policy.publicParent) await showGameAccess();
  else if (!directFamily()) await showDevices();
}
picker.onchange = run(() => selectProfile(picker.value));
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
  if (directFamily()) {
    policy = await parent('/policy');
    picker.hidden = !policy.accountSync;
    showPolicy();
  }
  profiles = await parent('/profiles');
  picker.replaceChildren(...profiles.map(({ id }, index) => new Option(`档案 ${index + 1} · ${id.slice(-8)}`, id)));
  await selectProfile(profiles.find(profile => currentGrant()?.profile === profile.id)?.id ?? profiles[0]?.id);
  $('parent').hidden = false;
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
    if (policy.publicParent) await showGameAccess();
    else if (!directFamily()) await showDevices();
  });
}
$('launch').onclick = run(async () => {
  // Hosted play opens only through the family code on the welcome page.
  if (directFamily()) {
    location.assign('/');
    return;
  }
  if (policy.accountSync) {
    const previous = currentGrant();
    if (!policy.publicParent && previous?.account && previous.profile === profile.id && !localGrantClosed(localStorage, previous) &&
      Date.parse(previous.expires_at) > Date.now()) {
      try {
        await privateApi({ token: previous.token })('/game/check', 'POST', {});
        location.assign('/play/');
        return;
      } catch (error) {
        if (![401, 403].includes(error.status)) throw error;
      }
    }
    clearCurrentGrant(!policy.publicParent);
    $('status').textContent = '正在进入家庭游戏…';
    const grant = await parent(path() + '/account-session', 'POST', {});
    if (policy.publicParent) clearProfileQueues(localStorage, grant.profile, grant);
    sessionStorage.setItem(grantKey, JSON.stringify(grant));
    location.assign('/play/');
    return;
  }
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
  download(JSON.stringify(data, null, 2), 'private-events.json');
});
$('delete').onclick = run(async () => {
  if (!confirm(`永久删除这个${policy.production ? '' : '合成'}档案及其流水？`)) return;
  const deleted = await parent(path(), 'DELETE');
  clearProfileQueues(localStorage, profile.id, deleted);
  clearCurrentGrant();
  clearPairForProfile();
  if (policy.accountSync) {
    profiles = profiles.filter(entry => entry.id !== profile.id);
    picker.querySelector('option:checked')?.remove();
    await selectProfile(profiles[0]?.id);
    return;
  }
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
      balance.textContent = ` ${day} 上海日 · ${value.paused ? '已暂停 · ' : ''}剩余 ${value.remaining.total} 次（${game === 'insect-light' || game === 'number-detective' ? `挑战 ${value.remaining.play ?? value.remaining.total} · ` : ''}观察 ${value.remaining.observation}）`;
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

$('login').querySelector('button').disabled = false;
