// Local synthetic preview for the independent new-family digit-code entry (/join/).
// Usage: node scripts/family-entry-preview.mjs   (Ctrl-C to stop; nothing is persisted)
// Loopback only. The family code below is an offline synthetic sample — not for ORCA body.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { roles } from '../private/seed.js';
import {
  createEntryEdge, serveEntry, SYNTHETIC_FAMILY_CODE, SYNTHETIC_NEW_PUBLIC_ID,
  SYNTHETIC_PARENT_EMAIL, SYNTHETIC_PARENT_PASSWORD,
} from './family-entry-fixture.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'family-entry-preview-'));
const fixture = await createEntryEdge({ live: true });
const servers = await serveEntry(fixture, work);
servers.stage('site', root);
servers.use('site');

const site = servers.siteOrigin;
const joinUrl = `${site}/join/?e=${SYNTHETIC_NEW_PUBLIC_ID}`;
console.log(`星星数独 · 独立新家庭数字入口 合成开发预览
新家庭入口  ${joinUrl}
合成家庭密码 ${SYNTHETIC_FAMILY_CODE}               （离线合成样例，不是正式密码）
公开入口 id ${SYNTHETIC_NEW_PUBLIC_ID}
合成新家庭  ${roles[1].username} 第一个孩子：空白迁入后的预览存档（live 用 household）
旧家庭邮箱  ${roles[0].username} 仍走 /game/login，不受新家庭入口影响
家长设置    ${site}/parent/  合成家长 ${SYNTHETIC_PARENT_EMAIL} / ${SYNTHETIC_PARENT_PASSWORD}
步骤
  1. 打开新家庭入口点「开始玩」，输入 6 位密码后进 /play/。
  2. 输错 5 次后锁定；家长设置「清除家庭入口试错锁定」可恢复。
  3. 公开根 / 仍是原公开玩法；数字入口只在 /join/，不挡旧家庭邮箱登录。
Ctrl-C 停止；数据都在内存中，不会落盘。`);

const stop = async () => {
  await servers.close();
  await rm(work, { recursive: true, force: true });
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
