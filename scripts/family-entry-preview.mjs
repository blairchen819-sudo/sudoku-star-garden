// Local synthetic dev preview for W2-261207-0EA41762 (family code entry on the welcome page).
// Usage: node scripts/family-entry-preview.mjs   (Ctrl-C to stop; nothing is persisted)
// Loopback only, self-signed TLS. The family code below is an offline synthetic sample.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILY_SAVE_KEY, serializeFamily } from '../dist/family.js';
import { roles } from '../private/seed.js';
import {
  createEntryEdge, guestSave, serveEntry, SYNTHETIC_FAMILY_CODE,
  SYNTHETIC_PARENT_EMAIL, SYNTHETIC_PARENT_PASSWORD,
} from './family-entry-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'family-entry-preview-'));
const fixture = await createEntryEdge({ live: true });
const servers = await serveEntry(fixture, work);
servers.stage('site', root);
servers.use('site');
// Preview-only helper page: puts a synthetic guest save in this browser's local storage.
await writeFile(join(work, 'site', 'synthetic-guest.html'),
  '<!doctype html><meta charset="utf-8"><title>合成游客存档</title><p>正在写入合成游客存档…</p><script type="module" src="/synthetic-guest.js"></script>\n');
await writeFile(join(work, 'site', 'synthetic-guest.js'),
  `localStorage.setItem(${JSON.stringify(FAMILY_SAVE_KEY)}, ${JSON.stringify(serializeFamily(guestSave(Date.now())))});\n` +
  "document.querySelector('p').textContent = '已写入合成游客存档（820 分、1 条兑换）。'; setTimeout(() => location.assign('/'), 800);\n");

const site = servers.siteOrigin;
console.log(`星星数独 · 统一家庭入口 合成开发预览（W2-261207-0EA41762）
欢迎页      ${site}/            （自签证书，浏览器提示时选择继续访问）
合成家庭密码 ${SYNTHETIC_FAMILY_CODE}               （离线合成样例，不是正式密码）
合成家庭    ${roles[0].username} 的第一个孩子档案：积分 1020（上月 120 + 本月 900），兑换「合成贴纸」1 条，
            礼物「合成绘本」已下架，4×4 热身局有一格在途，家长限额：恐龙 10 秒每日 2 次、昆虫灯暂停。
步骤
  1. 打开欢迎页点「开始玩」，弹出数字键盘；输入 6 位密码后点「确认」，直达家庭大厅。
  2. 输错显示「密码不正确，请再试一次。」；连续输错 5 次后需等待，提示剩余分钟；锁定期间服务端在哈希前拒绝，正确密码也不受理。恢复：等待锁定结束，或家长设置「清除家庭入口试错锁定」。
  3. 旧入口：${site}/#sudoku、${site}/play/、${site}/play/#dino 未输入密码都只停在欢迎页；输入后 #sudoku 直接进数独。
  4. 大厅顶部「退出家庭」回到欢迎页并需要重新输入。「家长设置」${site}/parent/ 可用合成家长 ${SYNTHETIC_PARENT_EMAIL} / ${SYNTHETIC_PARENT_PASSWORD} 登录，点「清除家庭入口试错锁定」。
  5. 本机游客存档：先打开 ${site}/synthetic-guest.html 写入合成游客存档，再登录，大厅出现「本机旧存档」与下载按钮。
Ctrl-C 停止；数据都在内存中，不会落盘。`);

const stop = async () => {
  await servers.close();
  await rm(work, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
