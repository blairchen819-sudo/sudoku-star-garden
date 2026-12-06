# 恐龙凑十每题倒计时验证

工单 W2-261206-B7BEA944 · EDU-DINO-QUESTION-TIMER-1206。初版基于线上第 14 版 `6240dd68cc98b863f01d49e1ce3e2f02c365adba`；Peter 返修后，整合线上第 15 版星座卡源 `f2e578f3247036ff0ab99d8dc33479204049d958`（合并提交 `06ef9bf`），保留星座卡，公共离线缓存升至 `star-garden-offline-v8`（第 15 版浏览器已装 v7）。

## 规则

经典与扩展练习的入门、进阶十题局，每题出现时开始 20 秒倒计时。孩子沿用原来的选牌加确认，每题需要提交两组数值不同的凑十组合。换牌序或换一张同数字的牌不算新组合。答错或只找到一组时留在本题。第二组答对立即自动进下一题，新题重新从 20 秒开始；第 10 题第二组答对直接结算。

是否答对、是否超时都以确认时刻判定。截止前 1 毫秒确认算通过，正好在截止时或之后确认按超时处理，不会带到下一题。到 20 秒还没找齐两组，这局结束并显示「第 N 题 20 秒到了，还没找齐两组不同的组合，这局未完成」，回到可重开状态。超时不占每天三局完成名额，不发积分、不抽卡。只有完成 10 题才占一局并按原有去重发积分与卡片，局中不加分。

截止时间写在存档的当前局里。刷新、断网恢复、切走标签再回来都读回同一截止时间，不会重新给 20 秒。两个标签共用同一局，一边自动进题，另一边同步到同一题和同一截止时间。旧标签在已结算或已换题后的提交会被拒绝。上海日界、重复点击、并发标签和刷新下的结算沿用原有幂等路径。

每局时长设置不再生效，也不再显示。家长页和家庭账户门户只显示固定规则。服务器设置接口仍接受旧的 `seconds` 字段，以兼容旧客户端，但新局不读它。观察玩法不变：每局 4 题、60 秒、答一组即可下一题、不加分、不抽卡。

## 存档与迁移

新局在 `run` 上记录 `questionMs: 20000`、整局上限 `limit`（开局加 200 秒）和当前题截止时间 `deadline`。没有 `questionMs` 的局按旧局处理：

- 更新前已在进行中的局按原来的整局截止时间和「答一组、点下一题」规则走完。
- 旧局超时或中止不占完成名额；旧局完成只发一次奖励，因为 `finishDino` 是幂等的。
- 相册、积分、奖励记录与当日完成次数原样读回。压缩存档按每题所需组数重建进度占位，新旧局都能正确恢复。

## 计分变化

每组新答案仍得 10 分，速度奖励规则不变。新规则下一局完成固定是 20 组答案，基础分为 200，加速度奖励最多 100 分，例如浏览器验证中为 280 分，单元测试中为 300 分。原来每题答一组即可，基础分至少 100，多找的答案是可选加分。因此新规则下完成局的分数一般更高，但完成门槛也更高。账户服务器的单局上限 12,600 分不受影响。

## 家庭账户叠加

账户模式开局向服务器预约的时长改为 `10 × 20 秒 = 200 秒`，在服务器 600 秒上限之内。本地整局上限与服务器截止时间取较小值，当前题截止时间不超过整局上限。

自动进题时，`present` 和 `answer` 事件都照常发出。基线的 `tracePrivateDino` 在作答时发出 `answer`，不靠「下一题」按钮补发；但它要求提交后题数不变（`run.questions.length === prior.questions.length`）才补发。自动进题会在同一次写入里加一题，因此第二组答案会被漏掉。现改为判断「上一题的题号对应的题仍是同一题且已被清空选择」，自动进题也能补发。第 10 题第二组答对后会写入局记录，再结算。

账户叠加脚本在本机合成私库上验证：两台设备接力完成一局，服务器记录 1 个 `start`、10 个 `present`、20 个正确的 `answer`、1 个 `end(completed)`，预约时长 200 秒，结算一次 300 分、一张卡。另开一局只答一组后超时，服务器记录局结束原因为 `time`，事件为 `start, present, answer, end(timeout)`，积分与相册不变。

## 开局次数（返修）

保护性日开局次数（默认每天 3 次，家长可调，家庭账户由服务器 `daily_limit` 执行）原来统计每次开局，连续超时三次就无法重试。返修后，普通凑十（经典与扩展、两档）只有两种局占次数：进行中的局，以及完成 10 题的局。超时或中途结束的局在结束后立即归还次数。观察凑十和其他四款游戏仍按每次开局计。

- 本地与公开入口：`dist/games-common.js` 的 `chargesStart` 判断一局是否占次数，`allowance` 只统计占次数的局。迁移来的 `legacy` 局仍计入。
- 服务器：`private/store-core.js` 的 `quota()` 对恐龙凑十扣回已结束未完成的普通局。依据是该局的 `end` 事件（结束原因不是 `completed`），或家庭账户存档里保护局的结束原因（不是 `completed` 或 `legacy`）。任一来源记为完成的局都照常计入。家庭账户的已结束局不能改回进行中，也不能再结算，所以归还次数不会多发积分或卡片。Supabase 函数共用同一 `store-core.js`，无需改表。
- 客户端：家庭账户在恐龙局未完成结束后，以及开新局前，先送出结束记录与存档，再读一次额度（`syntheticGame.refreshQuota`）。这样大厅显示和开局检查都看到归还后的次数，服务器开局时仍会再核一次。
- 家长收紧上限的预检（`setLimit`）与 `quota()` 用同一口径：已用次数减去已归还的普通凑十局。复审提示修正（`private/store-core.js`），测试 `lowering the daily limit counts released normal Dino starts as free`：一局完成、一局超时、今天有一个未核销离家槽位时，上限可以调到 2，调到 1 仍被 `away_quota_reserved` 挡住（修复前两者都被拒）。
- 并发与去重沿用原路径：进行中的局占次数，开局在写锁和服务器事务内判定；完成结算仍由 `finishDino` 幂等和服务器每天 3 局完成上限把关，每局只记一次积分和一张卡。

额度归零时，公开入口的开局按钮变为禁用；家庭账户的开局提示「今天的开局次数已用完。」，直接调用服务器开局也返回 409 `daily_limit`。家长把次数调为 2 时，次数归零会先于每天 3 局完成上限挡住开局（见单元测试）。

## 验证

```sh
npm test
node scripts/dino-retry-quota-browser.mjs chromium
node scripts/dino-retry-quota-browser.mjs webkit
node scripts/dino-retry-quota-account.mjs
node scripts/dino-question-timer-browser.mjs chromium
node scripts/dino-question-timer-browser.mjs webkit
node scripts/dino-question-timer-account.mjs
npm run private:test:account
node scripts/public-offline-browser.mjs
```

浏览器脚本需要可用的 `playwright` 模块（可用 `PLAYWRIGHT_MODULE` 指定），默认无头运行。证据（截图与 `summary.json`）写入 `output/dino-question-timer/` 与 `output/dino-retry-quota/`，该目录不入库。

返修验收（候选提交上）：

| 检查 | 结果 |
| --- | --- |
| `npm test` | 150 项：143 通过，0 失败，7 跳过（需外部 PostgreSQL） |
| `tests/dino-retry-quota.test.js` | 5/5：占次数规则；本地两局完成后 4 次超时加 1 次中途结束、中间刷新，仍剩 1 次，完成后归零、3 次结算 3 张卡，重放不变，次日恢复 3 次；家长限 2 次时归零即挡；观察与其他游戏中途结束仍计；服务器 `end` 事件 timeout/manual 归还、重复事件不重复归还、completed 计入、归零后 409 `daily_limit`、送蛋中途结束仍计、上海次日恢复 |
| `dino-retry-quota-browser.mjs`（公开入口，无头 Chromium、WebKit） | 各 6/6：两局完成剩 1 次；连续 4 次超时（第 2 次后刷新，第 3 次后开第二个标签）仍剩 1 次、可重试、积分与卡不变；第二个标签完成第三局，多一次结算一张卡，归零；归零后开局按钮禁用，刷新不变；上海次日恢复 3 次，超时仍为 3；观察中途结束仍扣 1 次 |
| `dino-retry-quota-account.mjs`（家庭账户，双设备） | 5/5：设备 A 两局完成，服务器与大厅均剩 1；4 次超时（第 2 次后刷新，第 3 次后设备 B 进入）服务器仍剩 1，四次重复同步存档版本不变；设备 B 完成第三局，多一次 300 分结算一张卡，服务器归零；设备 A 开局被拒，直接调服务器开局返回 409，刷新和重同步后存档不变；上海次日服务器与大厅恢复 3 次，超时后仍为 3 |
| 同版差分 | 把上述两个脚本放到返修前的合并提交 `06ef9bf` 上运行：公开入口在第一次超时后大厅显示「今日剩余 0 次开局」而等待 1 次超时失败；家庭账户在第一次超时后服务器剩余为 0（期望 1）断言失败。日志在 `output/dino-retry-quota/prefix-06ef9bf/` |
| 受影响的既有用例 | `dino-question-timer-browser.mjs` Chromium、WebKit 各 10/10；`dino-question-timer-account.mjs` 2/2（开局次数断言改为只扣完成局，3 → 2）；`npm run private:test:account` 通过；公共离线 Chromium 与 `--sites-307` 通过（118 个缓存资源，含 15 个星座资源，v8） |
| 星座卡（第 15 版） | `star-cards-v11-browser-check.mjs` 4/4；`star-cards-v11-regressions.mjs` 12/12（第一次全量运行 `seedAbort` 点按超时 1 次，单独在候选与第 15 版原版 `dist` 上各 3/3 通过，全量复跑 12/12） |

初版验收（`2d93af5`/`38a1f98` 上）：

| 检查 | 结果 |
| --- | --- |
| `npm test` | 117 通过，0 失败，7 跳过（需外部环境的用例） |
| `tests/dino-question-timer.test.js` | 12 项：全部题库每题至少两组解、20 秒且忽略旧 600 秒设置、重复与同数字换牌与答错留题、自动进题重置 20 秒、确认时刻边界、超时不占名额不发奖、刷新保留截止与进度、十题结算一次且重放幂等、旧标签被拒、旧局沿用整局规则、观察不变 |
| 无头 Chromium、WebKit | 各 10/10：20 秒题钟且无整局控件和下一题按钮、单组与换序留题、15 秒刷新剩 5 秒、自动进题回到 20 秒、双标签同步、断网刷新保留截止、回到标签超时并可重开、十题结算一次、家长页固定规则、旧局沿用整局规则 |
| 账户叠加 | 2/2：双设备十题、超时局 |
| 既有账户回归 `npm run private:test:account` | 通过 |
| 公共离线缓存 `scripts/public-offline-browser.mjs` | 缓存名升至 `star-garden-offline-v7`；脚本中的恐龙完成流程改为每题两组、自动进题。Chromium 与 `--sites-307` 全部通过；WebKit（`PUBLIC_OFFLINE_BROWSER=webkit`）3 次中 2 次全过，另 1 次卡在新游戏的「已继续上一局。」提示 |

基线既有现象：Chromium 下离线缓存预取 `media/dino/*.webp` 会触发 `connect-src 'none'` 的 CSP 提示。在未改动的基线上 3 次复现 3 次，记为 `baselineNotes`，不是本次改动引入的。WebKit 截图时 Playwright 注入样式会触发 `style-src` 提示，关闭截图后为 0 条，记为 `toolNotes`。WebKit 公共离线脚本在新游戏段等待「已继续上一局。」偶发超时，未改动的基线 2 次中也有 1 次同样失败，与恐龙改动无关。

## 复盘后的修正

独立只读复盘（Claude Code，实际模型 `ccs-claude-qianwenai--deepseek-v4.1-flash-1017`，报告 `output/dino-question-timer/review-claude-code.md`）结论为通过，无阻塞发现。依据复盘建议做了以下修正：

- 上文「事件追踪」一段重写为准确机制：基线在提交作答时发 `answer`，但要求题数不变才补发，自动进题因此漏掉第二组。
- `scripts/lobby-browser-check.mjs`（WebKit）与 `scripts/dino-wide-browser-check.mjs`（Chromium，8 档观察与扩展库）改为每题两组、自动进题；观察仍为一组后点下一题。两者均已在本地重跑通过。
- 以下旧脚本仍按「答一组后点下一题」编写，本次未改、未跑，不在 `npm` 脚本中，不作为本单验证依据，后续单独处理：
  - `scripts/dino-voice-rules-browser-check.mjs`：在基线（`6240dd6`）上即已失败（竖屏 `#choose-dino` 不可见），改动前即为过时脚本。
  - `scripts/private-fix-browser.mjs`、`scripts/private-offline-resume-browser.mjs`：仍点击 `#dino-next` 作为旧流程。
  - `scripts/dino-browser-check.mjs`：`README.md` 中列出，本次改动前即已过时。
