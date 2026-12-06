# C3 · 数独证据与主动用时

工单 W2-261205-90A1E8F3 · 从 `604b514d58a99d23a286edfc98090ac52fc4dfd9` 继续。证据使用本机隔离 PostgreSQL、合成身份、临时 HTTPS 证书和无头 Chromium/WebKit。

**技术可行性**　账号 `/play/` 可从公开 v14 `6240dd68cc98b863f01d49e1ce3e2f02c365adba` 生成，LAN 家长入口可读取新版和已有字典记录。

**风险**　无重大顾虑。

## 字典差异

| 玩法和事件 | 字段变化与取值范围 |
|---|---|
| 普通数独 `note_add`、`note_remove` | `details.digit` 记录实际候选数，`details.cell` 为格索引。同事务落库的首笔也使用相同口径。 |
| 普通数独 `undo`、`edit`、`erase`、`note_remove` | 使用 `details.revision_of` 关联被撤销、修订或去掉的动作。跨会话无原事件时，`outcome: missing`、引用省略。 |
| 数独 `feedback`、`end` | 检查显示后记 `feedback.status: shown`、`type: correctness`、`timing: after`，结果按实际显示。完成行记录 `end_reason: completed`、`details.board`、`response.values` 和可判定的 `details.independent`。普通与观察的提示状态为 `not_applicable`。 |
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

两个引擎在两个上海日各取得 140 条普通事件、77 条观察事件和 10 条普通快照。Chromium 与 WebKit 的普通凑十失焦用例分别记录 138 ms 和 138 ms 主动用时，各扣除约 3 秒失焦。两份观察流水均包含离线提交后 `active_ms: null` 的真实答题行。

| 场景 | 证据位置 |
|---|---|
| 首笔候选为 2，合成同步读取挂起时先加后删，放行后仅占用一次额度 | `c3.sudokuChanges.add`、`remove`、`atomicPlayRounds`、`queuedAddThenRemove` |
| 笔记撤销、改值与跨文档恢复后的未知引用 | `c3.sudokuChanges.undo`、`revised`、`unknownUndo` |
| 检查显示错误、修订后检查显示正确 | `c3.sudokuChanges.feedback` |
| 普通和观察数独的独立完成、完整填盘和主动用时 | `c3.sudokuCompletion`、`c3.sudokuObservationCompletion` |
| 数独离线中断和恢复 | `c3.sudokuChanges.offlinePause` 所在局的 `pause`、`resume` 行 |
| 凑十普通从首题到第十题、末题反馈与结算 | `c3.dinoCompletion` 指向十个 `answer` 和末尾 `end` |
| 普通和观察的失焦扣减、在线恢复后扣除离线等待、离线提交时主动用时留空 | `c3.playBlur`、`c3.observationBlur`、`c3.playOfflineWait`、`c3.observationOffline` |
| 五款两种模式的有效主动用时 | `c3.timedRows` 中的十个 LAN 样本 |
| 晚到幂等、跨户与删除、十条普通快照 | `replay`、`crossHousehold`、`deletion`、`totals.ordinarySnapshots` |
| 默认关闭、旧事件过滤与两条数独详证、两套构建的首改计次 | [流水专项](collection-verification.json)和[首改专项](reservation-verification.json)中的 `collectionPolicy`、`syntheticDictionary`、`reservationChecks` |
| 同一次提交中换题的转换回放、末题结算、构建匹配失败即停 | [账号产物专项](account-stage.log) |

v14 普通凑十仍由玩家点「下一题」。浏览器验证真实提交、换题及末题自动结算。答题和下题在同一保存转换内发生的情况，由账号产物专项直接喂入同次转换并验证先发旧题的 `answer`，再发新题的 `present`。

## 复用与重跑

- 复用 604b514d 的 [C3 原报告](../collection/report.md)。其两引擎各有 54 条普通事件、64 条观察事件、10 条普通快照，覆盖两上海日五款。公开家长边界、实际 LAN 网段约束和旧候选未受影响的证据沿用。
- 本轮 [npm test](npm-test.log) 通过 105 项、失败 0 项。7 项依赖 PostgreSQL 的用例按默认配置跳过，另跑的 [PostgreSQL 流水专项](postgres-c3.log)和 [PostgreSQL 首改竞态专项](postgres-race.log)均通过。受影响的首次写入、丢回执重放、主动用时和普通与观察流水均在隔离账号入口重放。专项中默认关闭、跨户、撤回、删除和两条旧数独详证一并回归。
- 仓库 `dist/` 逐字节保持 v12，`git diff --exit-code HEAD -- dist/` 通过。生成转换只进入 `/play/`，正式 v14 的原公开根游戏资产无事件生产改动。
- 复验命令如下。浏览器仅访问本机合成站点和合成家长入口。

```sh
PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_HOSTED_COLLECTION_ONLY=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres
PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_HOSTED_RACE_ONLY=1 PRIVATE_TEST_HOSTED_LOOPBACK_ONLY=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres
node scripts/stage-account-evidence-check.mjs
```

## 四栏收口

| 未完成 | 已完成 | 阻塞 | 下一行动人 |
|---|---|---|---|
| 本工单范围内无 | 实现、字典、合成双引擎证据、PostgreSQL 和生成层验证 | 无 | Peter 对照工单复核交付 |
| 真实环境变更和验证属于另外授权范围 | 修改留在当前工作树。未提交、未发布、未连真实项目或开启生产采集及留存 | 本轮授权限合成环境 | Peter 核对阶段安排 |
