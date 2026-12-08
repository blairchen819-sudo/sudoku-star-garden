# 独立新家庭数字入口 · `/join/`

工单 W2-261207-0EA41762（独立新家庭）。开发基线为 Sites v26 源码 `ed4d0b9`（含家长加分／重置）。本单只用本机合成数据；**不改公开根** `dist/index.html`，**不撤掉** v26 家长加分路由。

## 规则

- **独立入口**：仅配置了 `family_code_entries` 行的档案走 `/join/?e=<public_id>` 数字密码；未配置的家庭继续邮箱玩法登录（`POST /game/login`）。**没有全局邮箱门禁**——启用某条入口不会关掉其他家庭的邮箱玩法。
- 欢迎页在 `dist/join/` + `dist/welcome.js`。请求体为 `{ public_id, code }`；`public_id` **只**来自明确的 `?e=`，不是密码，也**不**进公共 `family-config.js`。
- 共享家长页不挂无条件 `/join/`；获准家长登录后由 `GET /family/entry` 只返回本户 `public_id`，再显示「本家庭数字入口」`/join/?e=…` 与试错解锁。运维仍可用 `--unlock/--disable --public-id`。
- 密码为 **6 位数字**；服务器只存 `scrypt(HMAC-SHA-256(SUDOKU_FAMILY_ENTRY_KEY, 密码), 盐)`。锁定判定在哈希之前。哈希实现显式 `import { Buffer } from 'node:buffer'`（Supabase Edge / Deno 无 Node 全局 `Buffer`）。
- **v26 家长加分／重置路由保留**；本单不改 `private/routes.js` 里的 parent credit 路径，也不改 `private/play-state.js` / `private/store-core.js`。

## 运维配置

1. 迁移 `supabase/migrations/20261208130000_family_code_entry.sql`（`family_code_entries` / `family_code_sessions`）。
2. `node scripts/family-entry-code.mjs --new-key` → Edge 密钥 `SUDOKU_FAMILY_ENTRY_KEY`。
3. `SUDOKU_FAMILY_ENTRY_KEY=<密钥> node scripts/family-entry-code.mjs --profile <档案 id>`：不回显输入两次密码，只打印写入哈希的 SQL（含首次 `public_id`）；换码代次 +1，旧票失效，**保留**已有 `public_id`。
4. 关闭某条入口：`node scripts/family-entry-code.mjs --disable --public-id <id>`；解锁：`--unlock --public-id <id>`。
5. 正式 `stage-supabase-direct.mjs --site`：**不要**把家庭 `public_id` 写进静态配置；把独立链接 `/join/?e=<public_id>` 交给该新家庭。Edge 部署带同一密钥。

密码不要写进工单、消息、链接参数以外的配置或日志。

## 回退

对目标行执行 `--disable` SQL：该 `public_id` 入口关闭、代次加一、已发密码票失效；其他家庭邮箱玩法与家长页不受影响。公开根与 v26 家长加分保持原样。

## 精确版本与安全开通

| 项 | 值 |
|---|---|
| Sites 基线 | v26 · `ed4d0b93d0f65e8bc5490d1713fe3242620c5df9` |
| Sites 项目 | `.openai/hosting.json` → `appgprj_6b1359f6f3688191a31ed013866a827e` |
| 正式网址 | https://sudoku-star-garden.mirroredpumpkin8.chatgpt.site |
| Edge | 在服家庭 Edge **v14** 源上叠加本单 `family` 函数（`SUDOKU_FAMILY_ENTRY_KEY`） |
| 迁移 | `supabase/migrations/20261208130000_family_code_entry.sql` |

安全开通（生产由 Peter 写）：先跑迁移 → Edge 设密钥 → 对**新**档案执行 `--profile` SQL 并记下 `public_id` → 正式 stage/Sites **不含**默认家庭 ID → 只把 `/join/?e=<public_id>` 交给该家庭 → 抽检新入口、旧家长页无他户链接、旧 `/play/` 邮箱登录。回退：对该 `public_id` 跑 `--disable`。

## 本机合成预览

```sh
node scripts/family-entry-preview.mjs
node --test tests/family-entry.test.js
node scripts/family-entry-browser-check.mjs chromium
node scripts/family-entry-browser-check.mjs webkit
```

预览打印 `/join/?e=…` 与**仅离线样例**密码；勿把该输出当生产日志归档。
