# 恐龙凑十每题倒计时验证

工单 W2-261206-B7BEA944 · EDU-DINO-QUESTION-TIMER-1206，基线线上第 14 版 `6240dd68cc98b863f01d49e1ce3e2f02c365adba`。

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

## 遗留事项（请 Peter 决定）

保护性开局额度（默认每天 3 次，家长可调，服务器 `daily_limit` 同样执行）统计每次开局，包括超时局。这是基线行为，用来防止反复重开。因此孩子连续超时会用掉开局次数，界面上的「今日剩余 N 次开局」会减少，但每天三局完成名额不受影响。改成超时不计开局属于产品和服务器决定，不在本单范围内。

## 验证

```sh
npm test
node scripts/dino-question-timer-browser.mjs chromium
node scripts/dino-question-timer-browser.mjs webkit
node scripts/dino-question-timer-account.mjs
npm run private:test:account
node scripts/public-offline-browser.mjs
```

浏览器脚本需要可用的 `playwright` 模块，默认无头运行。证据（截图与 `summary.json`）写入 `output/dino-question-timer/<chromium|webkit|account>/`，该目录不入库。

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
