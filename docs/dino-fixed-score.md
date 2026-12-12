# 恐龙凑十固定 5 分验证

工单 W2-261206-60E91D41 · EDU-DINO-SCORE-1206-01。开发根为线上 Sites 第 19 版源 `4649e65d3dc1c490df079d0dbdcd658442d81d28`，合入家庭 Edge 第 9 版源 `5156a82cdf9c4910c98b78c3a84e112c8bbd9465`（合并提交 `20e6249`）和星座公网缓存 hotfix `893fad105f886722f332285d57438b41cc306447`（合并提交 `bbdb50c`）。同一个提交同时给出 Sites 制品和 Edge 制品。

## 规则

普通凑十（经典与扩展，入门、进阶两档）做满 10 题算完成一局，结算时只记 5 分，快慢都一样，不再有速度加分。每题 20 秒、每题找两组不同组合后自动进题、超时这局 0 分且不占每天三局完成名额、完成局抽一张卡，这些都不变。答错、换顺序或换同数字的牌都不算新组合，也不加分。观察玩法不计分、不抽卡。

- 客户端 `finishDino`（`dist/dino.js`）自己核对完成：10 题没有全部找齐两组时，即使按完成调用也记为提前结束，不入账、不抽卡、不占名额。同一局已有入账流水时（例如另一个标签已结算），不再入账、抽卡或计次。
- 更新前开始、仍在进行的局由新版接管，结算时按新版一次性记 5 分，局里按旧规则累积的分数不入账。
- 历史积分流水、兑换和收藏原样保留，不追溯。

## 家庭账户的服务器记账

家庭账户的积分以服务器为准：服务器独立核验金额和结算约束（固定 5 分、去重、每日完成名额、开局预约和截止时间），十题完成由客户端申报。`private/play-state.js` 对申领新增积分或抽卡的写入，在快照格式有效时要求：保护记录此前没有结束原因，`dino.last` 为 `completed`、出题 10、完成 10、非观察，并且有本局新抽的卡和唯一一条 5 分流水；抽卡也要求有同一局的流水。不满足时以 409 拒绝，修订号、积分、卡册、保护记录和开局额度都不变。旧页面按速度规则提交的完成（例如 280 分）同样被拒绝。同一 `operation_id` 且内容相同的重复请求返回 duplicate，刷新重送不会再记一次，同一局第二条流水返回 `duplicate_ledger_entry`。

结算不核验完整的答题历史：家庭存档按设计只带汇总和当前题，详细作答要在家长同意采集后才走事件队列。因此，满足上述约束的虚假完成仍可能获得 5 分。这与第 9 版恐龙凑十以及同类小游戏的信任方式相同（第 9 版接受客户端申报的速度分，上限 12,600；数独则核对终盘）。现在每局最多 5 分，每天最多 3 局。要加强核验，需要可独立校验的题目与答案；单独改为服务器出题或留存自报日志，都不足以证明真实作答。这需要另开工单。

数据库不需要迁移。

## 换版

- 公开站：缓存升到 `star-garden-offline-v16-dino-fixed-score`，同时替换线上 v14 和 hotfix 的 v15。保留 hotfix 对版权页 307 规范地址的处理和客户端探针。已装旧版的页面，在发布后第一次载入时，仍由旧 worker 提供页面；新缓存会在后台 1–2 秒内装好，旧缓存同时删除，下一次载入就是新规则。按星座单的原则，公开页不会被主动重载。
- 家庭 `/play/`：`private/offline-worker.js` 装好后立即接管（`skipWaiting`），只在替换旧外壳时把已打开的 `/play/` 页面重载一次；首次安装不重载。原因是新 Edge 会拒绝旧规则的结算，旧页面不能继续运行。所以一次刷新就进入新版，其他已打开的 `/play/` 标签也会跟着换。待送存档在本地队列里，重载后用同一 `operation_id` 重送，服务器按幂等处理。

## 制品

- Sites：直接发布 `dist/`，无需构建。`dist/play/dino.js` 由 `node scripts/stage-play-dino.mjs --write` 从根目录文件生成。`dist/play/offline-worker.js` 的清单由 `node scripts/play-manifest.mjs --write` 重算（同时同步 `private/offline-worker.js` 正文）。两条命令不带 `--write` 时只做检查。
- Edge：`node scripts/stage-supabase-direct.mjs`（不带参数）生成 `supabase/functions/_generated/`。`node scripts/edge-artifact-check.mjs` 会分别生成第 9 版和本版，对比函数实际载入的模块图：两边都是 37 个模块，集合相同，不含星座文件、`game.js` 和 `dino-view.js`。有改动的只有 `dist/dino.js`、`dist/games-common.js`（服务器用到的导出不变）和 `private/play-state.js`。该脚本还会跑 `deno check`，并确认迁移无变化。

## 发布顺序

新客户端在旧 Edge 上也能结算：它写入 5 分，满足旧 Edge 的 `points === base + bonus`。新 Edge 会拒绝旧页面按速度规则提交的结算。建议先发 Sites，紧接着在同一窗口发 Edge。

## 本机合成验收入口

`node scripts/dino-fixed-score-acceptance.mjs` 同时启动两个本机服务：

- 公开站：候选 `dist/`，地址为 `http://127.0.0.1:<端口>/#dino`。
- 家庭玩法：内存合成私库，地址为 `https://127.0.0.1:<端口>/`，使用自签证书。合成家长账号会打印在终端里。

端口可用 `PUBLIC_PORT`、`FAMILY_PORT` 指定。按 Ctrl-C 停止，不保留任何数据。

自动化入口：

| 范围 | 命令 |
| --- | --- |
| 单元与服务器 | `npm test`；`node --test tests/dino-fixed-score.test.js` |
| 公开站（含旧档、跨版本标签、307 跳转下的缓存升级） | `DINO_OLD_DIST=<v19 dist> node scripts/dino-fixed-score-browser.mjs chromium\|webkit` |
| 家庭外壳换版 | `node scripts/family-shell-upgrade-browser.mjs chromium\|webkit` |
| 托管家庭旧档（临时 Postgres TLS、Edge、Chromium 与 WebKit） | `PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_LEGACY_PARENT=1 npm run private:test:postgres` |
| 局域网双设备 | `node scripts/dino-question-timer-account.mjs`；`node scripts/dino-retry-quota-account.mjs` |
| Edge 制品 | `node scripts/edge-artifact-check.mjs` |

`<v19 dist>` 可以用 `git archive 4649e65 dist | tar -x -C /tmp/v19` 取得。证据在 `output/evidence/dino-fixed-score/`。

## 已知情况

- 公开站没有服务器记账。发布前打开、之后一直没有刷新的旧页面，如果自己完成一局，仍按旧规则记一次（实测 300 分），新标签不会补记 5 分。刷新后就进入新规则。家庭账户由服务器强制 5 分。
- `scripts/public-offline-browser.mjs` 在未改动的 v19 基线上同样超时失败（`public-offline-v19-baseline-chromium.log`），原因是脚本仍按旧缓存命名，不是本单引入的问题。公开缓存升级由星座 C7 场景和上面的 307 场景覆盖。
