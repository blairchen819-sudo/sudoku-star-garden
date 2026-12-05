import { clearProfileQueues, localGrantClosed, privateApi } from './private-client.js';
import { clearGameGrant, grantKey } from './game-link.js';
import { categories, shanghaiDate } from './events.js';
import { GAME_NAMES } from '/play/family.js';

const $ = id => document.getElementById(id);
const filters = $('filters');
const result = $('results');
let parent;
let profile;
let offset = null;
let lastQuery;
let busy = false;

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
    catch (error) { $('status').textContent = error.message; }
    finally { busy = false; }
  };
}

const currentGrant = () => JSON.parse(sessionStorage.getItem(grantKey) ?? 'null');
function clearCurrentGrant(discardQueue = true) {
  const grant = currentGrant();
  if (grant) clearGameGrant(grant, { discardQueue });
}
const path = () => '/profiles/' + profile.id;
function showProfile() {
  $('profile').textContent = profile ? '合成档案 ' + profile.id + (profile.consent ? ' · 已同意' : ' · 未同意') : '没有合成档案';
  for (const id of ['consent', 'revoke', 'launch', 'delete']) $(id).disabled = !profile;
  if (profile) {
    $('consent').disabled = Boolean(profile.consent);
    $('revoke').disabled = $('launch').disabled = !profile.consent;
  }
  filters.hidden = $('limits').hidden = !profile;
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
});
for (const [id, enabled] of [['consent', true], ['revoke', false]]) {
  $(id).onclick = run(async () => {
    const result = await parent(path() + '/consent', 'PUT', { enabled });
    if (!enabled) {
      clearProfileQueues(localStorage, profile.id, result);
      clearCurrentGrant();
    }
    profile.consent = enabled;
    showProfile();
  });
}
$('launch').onclick = run(async () => {
  if (!profile.consent) return;
  const previous = currentGrant();
  if (!previous || localGrantClosed(localStorage, previous) || Date.parse(previous.expires_at) <= Date.now()) {
    clearCurrentGrant();
    const grant = await parent(path() + '/game-session', 'POST');
    sessionStorage.setItem(grantKey, JSON.stringify({ ...grant, profile: profile.id }));
  }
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
  if (!confirm('永久删除这个合成档案及其流水？')) return;
  const deleted = await parent(path(), 'DELETE');
  clearProfileQueues(localStorage, profile.id, deleted);
  clearCurrentGrant();
  profile = null;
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
