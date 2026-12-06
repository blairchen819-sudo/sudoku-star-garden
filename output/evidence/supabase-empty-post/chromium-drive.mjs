import { chromium } from 'playwright';
import { createServer } from 'node:http';
const port = Number(process.argv[2]);
const page0 = createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<!doctype html><title>t</title>'); });
await new Promise(r => page0.listen(port + 1, '127.0.0.1', r));
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:' + (port + 1) + '/');
const result = await page.evaluate(async api => {
  const id = 'known-synthetic-profile';
  const parent = t => ({ Authorization: 'Bearer ' + t });
  const json = { 'Content-Type': 'application/json' };
  const grant = { 'X-Sudoku-Game-Grant': 'a'.repeat(64) };
  const cases = [
    ['旧缓存家长页：无正文签票', '/family/profiles/' + id + '/account-session', 'POST', parent('parent.one.jwt'), undefined],
    ['新家长页：JSON {} 签票', '/family/profiles/' + id + '/account-session', 'POST', { ...parent('parent.one.jwt'), ...json }, '{}'],
    ['匿名无正文签票', '/family/profiles/' + id + '/account-session', 'POST', {}, undefined],
    ['跨户无正文签票', '/family/profiles/' + id + '/account-session', 'POST', parent('parent.two.jwt'), undefined],
    ['旧缓存游戏页：无正文 check', '/family/game/check', 'POST', grant, undefined],
    ['旧缓存游戏页：无正文 attach', '/family/game/rounds/' + id + '/attach', 'POST', grant, undefined],
    ['需正文路由 parent-play 无正文', '/family/profiles/' + id + '/parent-play', 'PUT', parent('parent.one.jwt'), undefined],
    ['需正文路由 play-state 非 JSON', '/family/game/play-state', 'PUT', { ...grant, 'Content-Type': 'text/plain' }, 'x'],
  ];
  const out = [];
  for (const [name, path, method, headers, body] of cases) {
    const r = await fetch(api + path, { method, headers, body });
    out.push([name, r.status, (await r.text()).slice(0, 60)]);
  }
  out.push(['Deno 收到的 POST 形状', 0, JSON.stringify((await (await fetch(api + '/seen')).json()).filter(s => !s.contentType).slice(0, 1))]);
  return out;
}, 'http://127.0.0.1:' + port);
for (const [name, status, body] of result) console.log(String(status).padEnd(4), name, body.replace(/"token":"[a-f0-9]+"/, '"token":"<64hex>"'));
await browser.close(); page0.close();
