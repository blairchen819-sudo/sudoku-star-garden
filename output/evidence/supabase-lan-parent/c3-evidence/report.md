# C3 · 数独证据与主动用时

工单 W2-261205-90A1E8F3 · 本轮从 `dcb7f7cbcbbd849eace13af7e3c94ffdb0324de2` 补齐[独审缺口](retrospective-dcb7f7c.md)。证据使用本机隔离 PostgreSQL、合成身份、临时 HTTPS 证书和无头 Chromium/WebKit。

**技术可行性**　账号 `/play/` 可从公开 v14 `6240dd68cc98b863f01d49e1ce3e2f02c365adba` 生成，LAN 家长入口可读取新版和已有字典记录。

**风险**　无重大顾虑。

## 字典差异

| 玩法和事件 | 字段变化与取值范围 |
|---|---|
| 普通数独 `note_add`、`note_remove` | `details.digit` 记录实际候选数，`details.cell` 为格索引。同事务落库的首笔也使用相同口径。 |
| 普通数独 `undo`、`edit`、`erase`、`note_remove` | 使用 `details.revision_of` 关联被撤销、修订或去掉的动作。跨会话无原事件时，`outcome: missing`、引用省略。 |
| 数独 `feedback`、`end` | 普通局检查显示后记 `feedback.status: shown`、`type: correctness`、`timing: after`，结果按实际显示。完成行记录 `end_reason: completed`、`details.board`、`response.values` 和可判定的 `details.independent`。观察对话框只显示完成状态，完成行记 `feedback.status: none`。普通与观察的提示状态为 `not_applicable`。 |
| 普通数独 `pause`、`resume` | 已知中断以 `outcome: interrupted` 和相应原因记录，随后可恢复，缺失计时不填。 |
| 凑十普通与观察 `answer` | 记录实际提交、排序后的 `details.combination` 与桌面 `signature`、即时反馈和累计不同有效组合 `independent_combinations`。普通末题在 `end` 前有独立答题行。 |
| 数独 `active_ms` | 普通从首笔实改到完成，观察从开盘到完成。在 `end` 填可计量的累计前台在线操作时间。 |
| 凑十 `active_ms` | 从当前题实际出牌累计至提交，重复提交同题沿用本题起点。 |
| 送蛋 `active_ms` | 从路线可走累计至每一步，预览隐藏条件只在可走后起算。 |
| 昆虫红绿灯 `active_ms` | 从实际信号至有效作答窗口结束，最多计有效窗口长度。 `reaction_ms` 仍限正式观察中的有效 go 点击。 |
| 数字小侦探 `active_ms` | 从当前题实际显示至作答。 |

主动用时扣除已知失焦、隐藏、暂停和离线等待。恢复原题或原局而不能复原计时、提交时失去计时依据、无有效呈现和中断均留空。未引入新字段或 schema 版本，旧流水原样可读。数独已知显示检查时 `independent: false`，整盘来源不足且无法判定时该字段省略。完整口径见[运行时事件字典](../../../../docs/event-dictionary-runtime.md)。

## 逐项证据

[Chromium LAN 回查](chromium-events.json)和[WebKit LAN 回查](webkit-events.json)含从正常账号页产生并由 LAN 家长读取的事件。以下键为两份 JSON 的可查索引。

对账以每引擎为单位。基线 `604b514` 的 54 条普通、64 条观察，在 `dcb7f7c` 增为 140 条普通、77 条观察。差额由两版 LAN JSON 按游戏和 `event_type` 计数，Chromium 与 WebKit 的结果一致。

| 模式 | 玩法 | 事件增量 |
|---|---|---|
| 普通 | 数独 | `edit` +55、`end` +1、`feedback` +2、`note_add` +1、`note_remove` +1、`pause` +4、`resume` +2、`undo` +2 |
| 普通 | 凑十 | `answer` +9、`present` +9 |
| 观察 | 数独 | `edit` +5 |
| 观察 | 凑十 | `answer` +1、`present` +1 |
| 观察 | 昆虫红绿灯 | `answer` +3、`present` +3 |

本轮相对 `dcb7f7c`，每引擎从 140 条普通、77 条观察增至 161 条普通、90 条观察，普通快照从 10 增至 11。新增的 6×6 普通盘贡献 `start` +1、`present` +1、`edit` +17、`feedback` +1、`end` +1。第二日观察盘从部分填盘改为完整填盘，净增 `edit` +13，原手动结束行变为完成行。

凑十失焦用例通过合成 `dispatchEvent` 触发 `blur` 和 `focus`，检查约 3 秒失焦等待从主动用时中扣除。真实浏览器窗口失焦属现场验证范围。两份观察流水均包含离线提交后 `active_ms: null` 的答题行。

| 场景 | 证据位置 |
|---|---|
| 首笔候选为 2，合成同步读取挂起时先加后删，放行后仅占用一次额度 | `c3.sudokuChanges.add`、`remove`、`atomicPlayRounds`、`queuedAddThenRemove` |
| 笔记撤销、改值与跨文档恢复后的未知引用 | `c3.sudokuChanges.undo`、`revised`、`unknownUndo` |
| 检查显示错误、修订后检查显示正确 | `c3.sudokuChanges.feedback` |
| 普通数独检查后完成，完成行 `independent: false`，同局在先的 `feedback` 行为 `shown` | `c3.sudokuCheckedCompletion` |
| 普通数独未检查完成，完成行 `independent: true`，同局无检查反馈行 | `c3.sudokuCompletion` |
| 两上海日分别完成观察数独，界面无「检查」按钮，完成行 `independent: true`、`feedback.status: none` | `c3.sudokuObservationCompletions` |
| 数独离线中断和恢复 | `c3.sudokuChanges.offlinePause` 所在局的 `pause`、`resume` 行 |
| 凑十普通从首题到第十题、末题反馈与结算 | `c3.dinoCompletion` 指向十个 `answer` 和末尾 `end` |
| 普通和观察的失焦扣减、在线恢复后扣除离线等待、离线提交时主动用时留空 | `c3.playBlur`、`c3.observationBlur`、`c3.playOfflineWait`、`c3.observationOffline` |
| 五款两种模式的有效主动用时 | `c3.timedRows` 中的十个 LAN 样本 |
| 晚到幂等、跨户与删除、十一条普通快照 | `replay`、`crossHousehold`、`deletion`、`totals.ordinarySnapshots` |
| 默认关闭、旧事件过滤与两条数独详证、两套构建的首改计次 | [流水专项](collection-verification.json)和[首改专项](reservation-verification.json)中的 `collectionPolicy`、`syntheticDictionary`、`reservationChecks` |
| 同一次提交中换题的转换回放、末题结算、构建匹配失败即停 | [账号产物专项](account-stage.log) |

v14 普通凑十仍由玩家点「下一题」。浏览器验证真实提交、换题及末题自动结算。答题和下题在同一保存转换内发生的情况，由账号产物专项直接喂入同次转换并验证先发旧题的 `answer`，再发新题的 `present`。

## 复用与重跑

- 复用 604b514d 的 [C3 原报告](../collection/report.md)。其两引擎各有 54 条普通事件、64 条观察事件、10 条普通快照，覆盖两上海日五款。公开家长边界、实际 LAN 网段约束和旧候选未受影响的证据沿用。
- 本轮 [npm test](npm-test.log) 通过 111 项、失败 0 项，7 项依赖 PostgreSQL 的用例按默认配置跳过。新增 6 项单测覆盖普通数独完成时的三种独立性、跨会话 `note_remove` 和 `edit` 的缺失引用，以及观察数独 `feedback.status: none`。本轮通过 [PostgreSQL 流水专项](postgres-c3.log)和[账号产物专项](account-stage.log)。代码变更限于账号事件生成和浏览器用例，PostgreSQL 全量复跑条件未触发。[PostgreSQL 首改竞态专项](postgres-race.log)沿用上一候选证据。
- 仓库 `dist/` 逐字节保持 v12，`git diff --exit-code HEAD -- dist/` 通过。生成转换只进入 `/play/`，正式 v14 的原公开根游戏资产无事件生产改动。
- 复验命令如下。浏览器仅访问本机合成站点和合成家长入口。

```sh
PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_HOSTED_COLLECTION_ONLY=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres
node scripts/stage-account-evidence-check.mjs
```

## 四栏收口

| 未完成 | 已完成 | 阻塞 | 下一行动人 |
|---|---|---|---|
| 本轮范围内无 | 检查后完成的双引擎 LAN 证据、观察数独完成反馈、6 项单测、流水和生成层验证 | 无 | Peter 对照独审缺口复核 |
| 真实浏览器窗口失焦、实体设备和真实环境的阶段验收 | 隔离环境证据保存在当前工作树 | 本轮授权限合成环境 | Peter 按现场清单核查 |
