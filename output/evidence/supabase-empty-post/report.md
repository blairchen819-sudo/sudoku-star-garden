# 空正文 POST 415 修正

工单 W2-261205-90A1E8F3 · EDU-GAMES-1205-02。只用合成资料，无迁移，未触碰生产。

## 原因

托管 Deno 对浏览器发出的无正文 POST 仍给出非空 `request.body`（零长流，`Content-Length: 0`，无 `Content-Type`）。Edge 的 `readBody` 先要求 `application/json`、后判空，于是返回 `415 expected_json`。本机 Node 服务的 `readBody` 先判空，所以本地链路没有暴露此问题。

同样受影响的还有游戏页的无正文 POST：`/game/check` 与 `/game/rounds/:id/attach`。

## 改动

| 文件 | 改动 |
|---|---|
| `private/public-game.js` | 仅对 `/profiles/:id/account-session`、`/game/check`、`/game/rounds/:id/attach` 放行零长正文；非空正文仍须 JSON。其余路由先验 JSON（415）、大小上限、鉴权顺序不变。 |
| `private/portal.js` | 签票与旧票检查显式发送 JSON `{}`；签票期间显示“正在进入家庭游戏…”，失败立即被错误文案替换，不延迟恢复。 |
| `private/client.js`、`private/game-link.js` | check 与 attach 显式发送 JSON `{}`。 |
| `tests/public-game.test.js` | 新增零长流/无 Content-Type、JSON 客户端、匿名、跨户和严格路由用例。 |

前后端各自独立生效：新 Edge 兼容旧缓存页面；新页面对当前线上 Edge v7 也能工作，因此两者发布顺序不限。

## 制品变化

见 [artifact-diff.log](artifact-diff.log)。站点为 `portal.js`、`client.js`、`game-link.js` 和 `play/offline-worker.js`（清单版本号随之变化，促使已缓存的游戏页更新）。Edge 生成层只有 `_generated/private/public-game.js`。`dist/` 未变。

## 证据

- [真实 Deno 2.9.2 + 无头 Chromium，修复前后对照](deno-chromium.log)：修复前签票、check、attach 均 415，并记录到 Deno 收到 `bodyStream: true, contentType: null, contentLength: "0"`；修复后均 200，匿名 401，跨户 404，`parent-play` 无正文与 `play-state` 非 JSON 仍 415。
- [npm test](npm-test.log)：119 项，112 通过，7 项按环境跳过，0 失败。新用例在 HEAD 版 Edge 上失败（期望 200，实际 415）。
- [Deno 类型检查](deno-check.log)：`deno check --no-lock --node-modules-dir=none supabase/functions/family/index.ts`，退出码 0。
- [dist 基线](source-check.log)。
- 其余 PASS（迁移、权限、采集闸门、续玩）沿用 5095c34 证据，本次未改动相关代码。
