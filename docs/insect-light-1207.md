# 昆虫红绿灯改版

工单 W2-261206-6BCAFE12 · EDU-INSECT-LIGHT-1207-01。开发根为 `28c1b5b575f2dac72b63bb46fb7cde520e1b2934`，保留星座卡与恐龙固定 5 分两项修复。同一个提交同时给出 Sites 制品和 Edge 制品。

## 规则

- 先教学，再挑战。每个上海日只有一次今日挑战；教学不占名额、不计分。
- 第 1 关 9 绿 3 红，至少点中 8 个绿灯且红灯 0 次误点才过关。之后每关按固定节奏加长（`insectLevelRules`），过关门槛按绿灯数同比例取整。每关序列都是未见过的随机序列（每关 64 条以上，用尽后按种子确定性补充）。
- 第一次没过关即结算：每过一关 1 分，快慢不加分。第 1 关没过记 0 分，第 6 关没过记 5 分。
- 绿灯带绿色三角和「点」，红灯带红手和「等」，颜色以外也能区分。提示真正画出、并且点按已生效时才开始计时；动画和点按都不会缩短刺激时长。
- 固定观察每轮 24 次（18 绿 6 红），只记录：红灯误点率 = 误点 / 有效红灯机会，绿灯漏点率 = 漏点 / 有效绿灯机会。系统中断、切后台、掉帧等显示问题不算孩子的错，对应次数不进分母，并在原位重放。观察不计分。128 条观察序列用尽后，按种子继续生成未见过的序列。
- 跨午夜：挑战截止时间是开局所在上海日的结束时刻（由服务器按服务器开局时间设定，不取客户端时长）。超时结算的流水时间落在开局当天。
- 更新前开始、仍在进行的旧版局（`insect-1` 题库）照常续玩到结束，不再按新规则计分，记 0 分；它占用当天的挑战。历史流水、兑换和其他四款游戏不受影响。

## 家庭账户的服务器记账

`private/play-state.js` 对昆虫红绿灯的积分结算，不再采信客户端申报的 `plan.passed`、`item_ids` 和 `summary`，而是用 `recomputeInsectLevels` 从本局逐关作答记录（`plan.levels`：关号、题目、序列签名、每次 T/N 作答）重算，要求：

- 每关序列签名合法、题目编号与签名和关号一致、同关不重复、红绿数量与该关规则一致，失败之后不能再有关卡，`item_ids` 与关卡一一对应；
- 重算出的过关数 ≥ 1，并且与 `plan.passed`、`summary.points`、流水分数三者相等；
- 服务器收到结算的时间不早于服务器开局时间加上这些关卡的最短刺激总时长；
- 同一局此前没有结束原因，同一上海日没有其他得分挑战。家长暂停时，以暂停前服务器已存的逐关记录为上限。

不满足时以 409 `invalid_settlement`（或 `game_paused`）拒绝，修订号、积分和保护记录都不变。分数没有上限，与客户端一致。同一 `operation_id` 重送返回 duplicate，第二台设备重送同一局也不会再记。

信任边界与恐龙凑十相同：逐关作答由客户端申报，服务器核验它与题目、规则、分数和时长的一致性，但不能证明作答真实发生。要加强核验，需要服务器逐次下发和计时，这需要另开工单。观察事件在服务器按冻结序列逐窗核对（第 n 个有效作答的目标必须与序列第 n 位一致，最多 24 次），分母因此与序列一致。

数据库不需要迁移。

## 换版

- 公开站：缓存升到 `star-garden-offline-v17-insect-light`，新增三只昆虫的 SVG。
- 家庭 `/play/`：`dist/play/offline-worker.js` 清单由 `node scripts/play-manifest.mjs --write` 重算，沿用替换旧外壳时重载一次的机制。

## 制品

- Sites：直接发布 `dist/`。`dist/play/lobby-host.js` 由 `scripts/stage-sudoku-account.mjs` 的 `stageAccountPlay` 从根目录文件生成；`insect-light.js`、`insect-light-view.js`、`games-common.js`、`library/insect-sequences.js` 与根目录相同。
- Edge：`node scripts/stage-supabase-direct.mjs` 生成 `supabase/functions/_generated/`。`node scripts/edge-artifact-check.mjs 28c1b5b575f2dac72b63bb46fb7cde520e1b2934` 对比函数模块图：两边都是 37 个模块，集合相同；`deno check` 通过，迁移无变化。

## 发布顺序

新客户端结算 1..N 分，旧 Edge 只接受 10 分，会以 409 拒绝；旧页面的 10 分结算也会被新 Edge 拒绝（没有逐关记录）。Sites 与 Edge 需在同一窗口发布，发布后家庭 `/play/` 刷新一次即进入新版，待送存档按同一 `operation_id` 重送。

## 本机合成验收入口

`node scripts/insect-light-acceptance.mjs` 同时启动候选公开站（`http://127.0.0.1:<端口>/#insect-light`）和内存合成家庭私库（`https://127.0.0.1:<端口>/`，自签证书，合成家长账号打印在终端）。按 Ctrl-C 停止，不保留数据。

| 范围 | 命令 |
| --- | --- |
| 单元与服务器 | `npm test`；`node --test tests/insect-light.test.js tests/insect-light-store.test.js` |
| iPad 三尺寸、门槛、5 分、旧档、家庭双设备、观察 | `node scripts/insect-light-browser-check.mjs all` |
| 托管家庭（临时 Postgres TLS、Edge、Chromium 与 WebKit） | `PRIVATE_TEST_HOSTED=1 npm run private:test:postgres` |
| Edge 制品 | `node scripts/edge-artifact-check.mjs 28c1b5b575f2dac72b63bb46fb7cde520e1b2934` |

## 已知情况

- 公开站没有服务器记账，分数以本机为准。
- `scripts/supabase-direct-browser.mjs` 需要本机 Supabase 环境，未在本单运行；托管家庭路径由上面的 Postgres TLS 场景覆盖。
