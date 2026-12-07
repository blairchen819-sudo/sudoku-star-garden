# 数字小侦探 · 双托盘闯关

工单 W2-261207-53DBF7A0。开发基线为 Sites v22 源码 `c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2`（`release/edu-egg-memory-1207`）。玩法与界面依据已确认的设计稿和可玩原型。本单只用本机合成数据，没有发布 Sites 或 Edge。

## 规则

- 普通玩法改为十关一局。每关两个同样大的托盘，各放 1–20 个几何图形，两盘数量不同。点「开始看线索」后两盘同时打开，到时间同时盖住，画面显示缩短的进度条和「还可看 X 秒」。盖住后的比较和选数不计时。
- 选出更多的一盘得 1 分。选错时两盘翻开对照，换一组数量重试本关，这次 0 分。选对后可以跳过，也可以在盖子闭合时用 1–20 数字键分别填两盘数量，两盘都对再加 1 分。每关的基本分和加分各最多一次，一局最多 20 分。
- 难度表见 `dist/number-detective.js` 的 `TRAY_LEVELS`：每盘数量从 2–6 增加到 14–20，看图时间从 6 秒缩短到 2.3 秒，两盘差距从 2–4 缩小到 1–2。左右哪盘更多随机，图形大小固定，位置随机。
- 一局结束时把已得分数一次记入共用的月度积分账本，来源为 `number-detective`。通关、中途「结束本局」、家长暂停和 24 小时到期都按已得分结算；已选对但还没决定加分的那一关保留 1 分。设备时间回拨导致的无法安全续玩不计分。观察局 0 分。
- 小猫头鹰「小羽」在看图、比较、加分、答错和通关时给出简短提示。

## 每日局数

- 普通玩法按北京时间开局日计数，每天最多 3 局。按下第一关的「开始看线索」时占用一局。十关内的重试、刷新、续玩和同一局在别的页面继续都不另扣。中途结束的局仍算已开。
- 局开始后 24 小时内可以续玩，跨午夜仍算开局那天，不占次日的 3 局。到期没结束的局在打开任何页面（大厅、数独等）时按已得分结算，不必回到数字小侦探。
- 公开站和家庭端同一浏览器另一个新版标签页里没下完的托盘局：首页显示「继续这一局」，点它接着玩，不另订新局；切回该标签页或换另一台新版家庭设备同步后也会接上。尚停留在旧版（v22）的已打开标签页或设备不会触碰在途托盘局，仍计入当天已开局数，并在写回其他游戏存档时原样保留该在途局。
- 家庭端到期结算时，导入的局和到期 8 天后才结算的局（服务器不再收这两类局的积分）按 0 分结束，避免存档被服务器反复拒收。为容纳时钟误差，客户端在 8 天差 1 小时时就按 0 分处理。
- 家长设置的每日次数和暂停照常生效，取更严的值。家庭端的设置即使高于 3，普通玩法当天也开不出第 4 局。观察局沿用原有的题目、次数和独立出题，入口改为右上角「家长观察」。观察局和普通局共用家长设的每日总次数（默认 3），所以默认设置下开满 3 局普通局后当天不能再开观察局。
- 公开站以本浏览器的存档计数。家庭账号以服务器额度为准；两台设备同时争最后一局时，只有一台能开局。更新前当天已开的旧版局照常计入。

## 旧版与存档

- 旧版题库（`detective-1`）开始的普通局继续用原来的题目界面，完成按旧规则记 10 分，未完成 0 分。新局一律用托盘玩法，旧规则和新规则不能互换结算：家庭端只有按旧客户端两分钟时限订的局，或服务端先前已登记为在途 `detective-1` 的导入局，本次完成时才能记 10 分；按 24 小时订的托盘局或导入的托盘局只能按托盘记录重算（导入局不计分）。旧客户端本来就自报这 10 分，这一点与 v22 相同，仍受每天 3 局限制。
- 托盘局把关卡计划存在 `round.trays`（不写 `round.plan`），新版通过 `trayPlan(round)` 同时兼容 `round.trays` 与旧测试里的 `round.plan`。这样未刷新的 v22 页面在公开本机存档与家庭 `/play/` 同步存档中都不会把在途托盘局误判为损坏的旧题库局按 0 分结束，且在旧页游玩数独等写回存档时仍原样保留 `round.trays`、`round.snapshot` 与 `round.resume_owner`。
- 历史积分、兑换记录、礼物设置和其他四款游戏不变。
- 倒计时秒数只做视觉显示，不进读屏播报，避免 VoiceOver 每秒重读提示。

## 家庭账户的服务器记账

客户端把每次比较的结果追加记录在 `round.trays.attempts`（关号、两盘数量、所选一侧、加分时填的两个数）。服务器用 `recomputeTrays` 从这些记录重算分数，不采信客户端申报的分数。记录只能追加，不能改写。暂停期间存档不能让这一局的可得分（已存记录加上待选加分那一关）超过暂停前，暂停结算以暂停前已保存的记录为上限。同一局只入账一次，重送同一操作或第二台设备重送都不会重复记分。逐次作答仍由客户端申报，服务器只核验它与关卡规则、分数和最短用时一致。最短用时按每次比较 0.5 秒计，不按完整看图时间计：看图时切走或刷新会提前盖盘，这时的作答也要能结算。到期结算允许设备时钟比服务器快 5 秒以内，与其他结算的时间容差相同。

家庭端 `account-sync.js` 在上一笔 `pending` 已在服务器提交但因刷新或网络中断丢失响应、刷新后重试收到 `{ duplicate: true }` 时，会先把本地 `revision` 推进到已确认版本并更新 `base`，再读取远端快照区分「恰好只是本笔操作已提交」（`comparable` 一致时安全将 `revision` 对齐远端并继续发送排队的 `draft` 待结算）与「期间确有其他设备或家长并发修改」（保留已确认旧 `revision` 交由服务端冲突保护处理，绝不盲目覆盖更新的远端快照，也绝不采纳低于已确认版本的旧快照）。在行为采集关闭（`collect: false`）的家庭会话中，若真实冲突回退到尚未结束的远端局，`game-link.js` 的 `attachSaved` 会向服务端复核并清除本页残留的 `ended` 标记，`lobby-host.js` 在 `family-sync` 收到可续玩局时立即接上该局。

## 发布顺序与换版保档

- 公开站：离线缓存升到 `star-garden-offline-v19-detective-trays`。
- 家庭 `/play/`：`node scripts/stage-play.mjs --write` 从根目录文件重新生成 `dist/play/`，再用 `node scripts/play-manifest.mjs --write` 重算离线清单。两条命令不带 `--write` 时只做检查。
- 正式上线顺序为 **先发 Edge，再发 Sites**（数据库迁移无变更）：
  1. 先暂存并部署 `supabase/functions/family/index.ts`（新增加载 `dist/number-detective.js` 与 `dist/library/detective-questions.js`，`scripts/edge-artifact-check.mjs` 报告模块集合增加属预期）。新 Edge 完全兼容仍在跑 v22 的旧站点（保留 `quantity_match` / `comparison` / `number_line` 事件、兼容 `remaining.play` 字段、允许两分钟时限或已登记导入的 `detective-1` 局按 10 分结算）。
  2. Edge 健康后再发布 Sites 静态站。家庭 `/play/offline-worker.js` 在新 Worker 激活后会刷新已打开页面；公开站或尚未刷新的 v22 标签页即使与新版标签页并存、来回切换或写数独存档，也不会结束新版在途托盘局，在途得分与已入账积分均无损保留。

## 本机合成验收入口

`node scripts/number-detective-acceptance.mjs` 同时启动候选公开站（`http://127.0.0.1:<端口>/#number-detective`）和内存合成家庭私库（`https://127.0.0.1:<端口>/`，自签证书，合成家长账号打印在终端，登录后点「同意采集」→「进入家庭游戏」）。设 `PUBLIC_HOST=<局域网 IPv4>` 可让同一 Wi‑Fi 的 iPad 打开公开站。按 Ctrl-C 停止，不保留数据。家庭私库只监听本机回环地址。

## 验证

### 本轮补测（针对家庭端刷新在途结算 `409` 修复与 Edge 生产形态覆盖）

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 单元与服务端 | `npm test` | 221 通过，0 失败，7 个 PostgreSQL 用例按原设计跳过（含刷新前 `pending` 已提交重试返回 `duplicate: true` 时保留排队 20 分 `draft`、区分真实并发修改与拒收更旧快照确定性单测） |
| 产物一致性 | `node scripts/stage-play.mjs`、`node scripts/play-manifest.mjs`、`cmp` 核对 `account-sync.js` / `events.js` / `game-link.js` / `portal.js` | 全部一致，`differs: []` |
| 托盘玩法 + v22 换版 + 生产形态 Edge 结算 | `node scripts/number-detective-browser-check.mjs`（Chromium、WebKit） | 全 14 项通过；新增 `directFamily + publicGame + 采集关闭 + 提交后网络返回延迟` 生产形态实测：第 1 关刷新保 2 分、十关 20/20 立即刷新零 `409` 入账、结算期间离开页面重进不丢待结算、同局重放与双端重结只入账一次 |
| 续玩与私库离线 | `node scripts/new-games-resume-browser.mjs`、`node scripts/private-offline-resume-browser.mjs`（Chromium、WebKit） | 全部通过 |
| 家庭多设备同步 | `node scripts/account-sync-browser.mjs chromium` 与 `webkit` | 两台设备换机续玩、离线事件幂等、回执丢失重放只记一次、两天五款游戏流水全部通过 |
| Edge 编译检查 | `node scripts/stage-supabase-direct.mjs && deno check --node-modules-dir=none --no-lock supabase/functions/family/index.ts` | 0 错误通过 |

### 沿用 `13b3d613` 的有效检查（本次未改对应代码路径）

- 私库离线：`node scripts/private-offline-resume-browser.mjs`、`node scripts/private-away-browser.mjs`（Chromium、WebKit 通过）。
- 大厅与昆虫公开段：`node scripts/lobby-browser-check.mjs`（去掉两处恐龙送蛋旧表单步骤副本通过）、`node scripts/insect-light-browser-check.mjs` 公开段通过。

与基线 `c09cd7f3` 对照，其余失败的浏览器脚本在基线上以相同位置失败（旧版数独、送蛋、星卡界面或缺少本机依赖），与本单无关。`supabase-direct-browser` 需要本机 Supabase 合成栈和 `pg` 依赖，本机这套栈正被其他工作使用，本单未运行。

## 回退顺序与条件

如需回退，按 **先回 Sites（回到 v22 `c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2`），再回 Edge（同一提交暂存产物）** 执行：
- 先回 Sites，使新开页面回到 v22，不再产生新的 `tray_compare` / `tray_count` 事件和 24 小时托盘订局；等待在线新版页面排空（无新的托盘事件与托盘结算请求）后再回退 Edge，避免仍在玩的新版页面向旧 Edge 提交托盘事件被拒。
- 回退前已入账的托盘积分（1–20 分）在 v22 客户端与旧 Edge 的 `rewards.months` 校验中均合法，永久保留，兑换记录不受影响。
- 若回退后存档中仍留在途未结算的托盘局（`round.trays` 且无 `round.plan`），v22 客户端与旧 Edge 均原样保留该记录且不报错、不覆盖其他存档，但旧版不会继续结算该未完局；如需保留在途托盘分，应在回退 Edge 前提示完成或点「结束本局」先行结算。
