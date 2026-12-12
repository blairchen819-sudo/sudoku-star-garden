# 家长加分与重置今日次数

工单 W2-261207-F2EAB61E · STAR-SUDOKU-PARENT-1207。本候选已与**实际在服 Sites v24 / Edge 源 `4e60a05d6166f9d0bfd046b9660dd67dc3da1444`** 合流（含数字小侦探托盘结算与家庭 `account-sync` 回执策略），并保留本单家长加分、按游戏重置。只用隔离合成数据，未改动生产。

## 规则

- **旧积分保留（B1）**：存档格式不变，不需要先进家长页。公开本机旧档、家庭服务器旧档刷新、书签、主屏和离线打开后，分数、月积分、兑换和流水逐项不变。
- **未刷新的旧家庭标签**：家长加分后，服务端把「仅补家长加分」的设备写入记入 `play_credit_rebases`。仍停在在服 v24 客户端逻辑（变基后不推进本地 `revision`）的标签，后续排队存档仍可按旧修订号写入并收敛；新客户端在收到 `credits` 时推进修订号。连续排队增量、家长加分、兑换各自只入账一次。
- **家长加分（B2）**：给选定的孩子加 1–10000 分整数。确认框写明孩子、加分和新余额。加分记 `source: 'parent'`，计入可兑换余额与 800 分解锁，不加游戏成绩。取消不提交；网络中断／5xx 保留同一请求号；取消后未确认前再提交同金额仍用原号。
- **重置今日次数（B3）**：按孩子、按游戏，把北京时间当天的次数恢复到已保存的每日次数。积分、流水、礼物、限额和暂停不变。只对当天生效。

| 游戏 | 代码里的限制与计数 | 重置后 |
| --- | --- | --- |
| 星星数独 | 每次开局（不含教学）计 1 次；观察另计 | 重置前的开局不再计入；已结算的盘不会再给分 |
| 恐龙凑十 | 开局计次；未满 10 题的普通局可释放；每天最多完整结算 3 局 | 开局数和完成结算数从重置时起算；公开本机当天 `usage` 清零 |
| 恐龙送蛋 | 每日挑战 1 次；一天只发奖一次（`egg.last`／`settledEggDays`）；观察另计 | **可再开一局**；重玩记 0 分并提示「今天已发过奖，不再加分」，不改已有 `egg.last` 与流水 |
| 昆虫红绿灯 | 每日挑战 1 次；同日只有第一局得分挑战计分 | 可再开；已有得分挑战时本局 0 分／服务器拒绝第二次计分 |
| 数字小侦探 | 开局计次，另受 `DETECTIVE_PLAY_LIMIT`（3）约束（在服 v24） | 完全按重置后的开局重计 |

已发给离家设备、尚未兑现的额度在重置后仍然占用。

## 家庭账户的服务器记账

- 新路由（家长角色）：`POST .../play-credit`、`POST .../limits/:game/reset`。
- 加分写 `parent_credits` 并提高存档修订号。设备写存档时补回缺失的家长加分；仅有加分缺口时不判 `save_conflict`，修订号 +2，并写入 `play_credit_rebases(revision_after, revision_before)`，响应带 `credits`。
- `onlyCreditsSince` 可沿 `parent_credits` 与 `play_credit_rebases` 回退，因此旧标签在变基后仍用旧修订号续写也不会丢排队积分。
- 重置写 `quota_resets`；跨午夜拒绝；同请求号幂等。

## 数据库迁移

只加表，不改已有表和数据：

- SQLite / 本机 Postgres：`private/schema.sql`、`private/migrations/003-parent-controls.sql`（`parent_credits`、`quota_resets`、`play_credit_rebases`）。
- Supabase：`supabase/migrations/20261208120000_parent_controls.sql`（**编号避开家庭入口在研分支的 `20261207120000_family_entry.sql`**，可顺序同库应用）。
- 权限：游戏角色读三表并可写 `play_credit_rebases`；家长角色读写 `parent_credits`／`quota_resets`。

## 公开站

- 家长 PIN 解锁后：「重置今日次数」「家长加分」；缓存 `star-garden-offline-v20-parent-controls`（在服 v19 侦探托盘之上）。
- 家庭 `/play/` 游戏内不显示这两个入口，提示到家长页。
- 送蛋确认文案：可再开；今天已发过的奖不会再发。

## 对账（合成数据）

| 步骤 | 分数 | 本月累计 | 可兑换 | 兑换 | 家长加分 |
| --- | --- | --- | --- | --- | --- |
| 公开：在服 4e60a05 写入的旧档 | 63 | 900 | 800 | 1 | — |
| 公开：刷新进候选（缓存 v19 → v20） | 63 | 900 | 800 | 1 | — |
| 公开：书签／主屏／离线 | 63 | 900 | 800 | 1 | — |
| 公开：家长加 5 分 | 63 | 905 | 805 | 1 | 5 |
| 家庭：迁入后两设备 | 63 | 900 | 800 | 1 | — |
| 家庭：家长 +5（回执丢失后重试） | 63 | 905 | 805 | 1 | 5 |
| 家庭：B 回连同步 | 63 | 905 | 805 | 1 | 5 |
| 家庭：重置小侦探 0→3 后开局→2 | 63 | 905 | 805 | 1 | 5 |
| 单元：旧标签陈旧 revision 下离线积分+加分连续入账 | 见 `tests/parent-controls.test.js` | | | | |

## 发布与回退

发布顺序（Peter 授权后执行；本单未执行）：

1. 数据库：应用 `20261208120000_parent_controls.sql`（只加表）。若同库还将应用家庭入口 `20261207120000_family_entry.sql`，按时间戳顺序即可。
2. Edge：`node scripts/stage-supabase-direct.mjs` 后部署 `family`（相对在服 v13／源 4e60a05）。
3. Sites：发布 `dist/`（相对在服 v24）。

必须先库、后 Edge、再 Sites。

回退：Sites 回到 v24（`4e60a05`），Edge 回到同一源的 v13 产物；新表保留。已到账加分在旧版仍可兑换；重置不再生效；送蛋重开入口随 Sites 回退消失。

## 本机合成试玩

`node scripts/parent-controls-acceptance.mjs`：候选公开站 + 内存家庭私库（合成家长账号打印在终端）。Ctrl-C 停止。

| 范围 | 命令 |
| --- | --- |
| 单元 | `npm test`；`node --test tests/parent-controls.test.js` |
| iPad 触控（相对在服 v24） | `node scripts/parent-controls-browser.mjs webkit`／`chromium` |
| 家庭外壳升级 | `node scripts/family-shell-upgrade-browser.mjs webkit 4e60a05d6166f9d0bfd046b9660dd67dc3da1444 "lobby-host.js:家庭账号请在家长页给孩子加积分"` |
| 回退 | `node scripts/parent-controls-rollback-check.mjs 4e60a05d6166f9d0bfd046b9660dd67dc3da1444` |
| Postgres | `PRIVATE_TEST_PG_BIN=… npm run private:test:postgres`（可加 `PRIVATE_TEST_HOSTED=1`／`PRIVATE_TEST_ACCOUNT=only`） |
| Edge 制品 | `node scripts/edge-artifact-check.mjs 4e60a05d6166f9d0bfd046b9660dd67dc3da1444` |

## 已知情况

- 家长加分计入当月 800 分解锁（按「可用积分」理解）。
- 真机 iPad Safari 未测；证据为 WebKit／Chromium iPad Pro 11 触控视口。
- WebKit 下基线离线缓存偶发 installing 卡住：脚本换全新上下文重装并记 `NOTE`。
- 未改生产、未推送；其它工单（含家庭入口）代码未并入，仅避开迁移编号冲突。

## 工程复盘（续修）

- 合流在服 v24：保留侦探托盘与「仅 +1 回执才推进 revision」策略，并叠加 `credits`／`play_credit_rebases`。
- 送蛋：配额与公开 `allowance` 在重置后可再开；结算重玩 0 分、保留首奖。
- 迁移改为 `20261208120000`，与 `20261207120000_family_entry` 可同库顺序应用。


## 续修：双端保档与送蛋重玩（相对 6b7474d）

- 纯家长加分间隙才整档替换；设备变基后走 `mergeOfflineOntoPrior`，保住双方积分/开局/结算。
- 送蛋重置后 `currentDailyView` 在仍有次数时不再锁死；重玩结算清空 `daily`，v24 可回读。
- 已合流保存版家庭入口 e4adaf6（公开离线退役 + guest archive）；迁移 `20261207120000_family_entry` 与 `20261208120000_parent_controls` 共存。


## 独立发布边界（相对 c282d25）

本候选在服基线仍为 v24 原入口：保留公开试玩与 `v20-parent-controls` 离线壳，不含家庭密码入口迁移/欢迎页。
`c282d25029e8d50470856cf0cf34c62de002eed7` 留作后续与 e4adaf6 合流参照。双端离线：A 送蛋+3 与 B 红绿灯+3 在家长+5 后均可入账至 11。
