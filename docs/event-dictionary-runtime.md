# 私库只读查询和运行时事件字典

家长在私库首页登录后，只能查阅本家庭档案。先选上海日起止日，再按游戏、模式、题库版本、条件、难度或类别筛选，点击「查询流水」。用「下一页」继续，或「下载当前页 JSON」保存该页。全部分页应逐页保存。下载包含该页流水、当前过滤范围的分组统计及关联观察分配，重复的分组和分配无需合并计数。

## 只读 API

使用家长 Bearer 会话调用 `GET /api/profiles` 取得本家档案 ID。流水和下载分别使用 `GET /api/profiles/:id/events` 和 `GET /api/profiles/:id/export`，参数相同。示例请求路径如下。

```text
/api/profiles/<档案ID>/events?from=2026-12-05&to=2026-12-06&game=egg-delivery&mode=observation&phase=formal&category=observation&schema_version=2&limit=100
```

| 参数 | 含义 |
| --- | --- |
| `from`、`to` | 上海日期，格式 `YYYY-MM-DD`，两端均包含，最多 31 日。 |
| `game` | `sudoku`、`dino-ten`、`egg-delivery`、`insect-light`、`number-detective`。 |
| `mode` | `play`、`observation`、`teaching`，其中旧数据的 `practice` 与 `play` 按普通玩法查询和展示。 |
| `phase` | `preview`、`formal`、`lesson`、`practice`、`settlement`。 |
| `category` | `play`、`observation`、`instruction`、`reward`。 |
| `difficulty`、`bank_version`、`condition` | 精确匹配对应键值。 |
| `schema_version` | `1` 或 `2`。 |
| `limit`、`offset` | 每页 1–200 条，默认 100，偏移默认 0，用 `next_offset` 取下一页，直到返回 `null`。 |

家长页面提供常用过滤字段。API 另可直接使用 `phase`、`schema_version` 和分页参数。分页期间记录变化可能影响结果，完整导出宜在没有新写入的时间段进行。

- `events` 按发生时间排序，缺发生时间时用接收时间，再按局 ID 和序号排序。发生和接收时间均为 UTC，按上海日期筛选。缺发生时间时，`occurred_at_utc` 为 `null`，上海日期由接收时刻计算。 `gap_before` 按完整局序号计算。
- `groups` 汇总整个事件筛选集，粒度包括游戏、模式、类别、难度、题库版本、条件和字典版本。昆虫红绿灯的漏点和误点分母分别是明确有效的 go 与 no-go 作答机会。未呈现或中断的机会不计入。
- `assignments` 是观察分配索引，按**开始**上海日、游戏、难度、条件和题库版本匹配。一条分配可能继续存在到流水过期之后。该索引独立于事件分页，字典版本筛选作用于流水及其分组。证据状态为 `completed`、`interrupted`、`missing_presentation`、`missing_terminal`、`history_expired`。

## 字典索引

| 内容 | 运行时定义 |
| --- | --- |
| 必填信封、字段白名单、枚举、每款玩法的专属字段与类型 | [private/events.js](../private/events.js) 中的 `common`、`detailsByGame` 和 `eventRow`。必填信封为 `round_id`、`event_id`、`seq`、`phase`、`category`、`bank_version`、`event_type`、`schema_version`。游戏、模式和档案归属由服务端局确定。 |
| 观察题上下文 | 正式观察记录含条件、题号、呈现序号和冻结引用。数独棋盘、恐龙卡牌与签名、送蛋路线和方向、红绿灯机会及延时、数字小侦探题型及误差查 `detailsByGame`。 |
| 空值和结果 | 可选列缺失以 `null` 表示。 `outcome` 的 `missing`、`unanswered`、`interrupted`、`not_presented` 分别表示缺证据、未答、中断和未呈现。提示按 `hint.status` 区分 `shown`、`none`、`not_applicable`、`missing`。 |
| 玩法事件转换 | [private/game-link.js](../private/game-link.js) 的 `mapRendererEvent` 和事件入队逻辑。 |
| 存储列与唯一约束 | [private/schema.sql](../private/schema.sql) 的 `events`、`rounds`、`observation_assignments`、`dino_observation_seen`。 |
| 接收、排重、查询和导出 | [private/store.js](../private/store.js) 的 `submitEvent` 和 `query`，以及 [private/server.js](../private/server.js) 的路由。 |

## 账号页玩法证据

以下口径适用于生成站点的账号 `/play/` 入口。仍使用字典版本 1 和既有可选字段。旧记录继续可读，旧版笔记的 `digit: 0` 表示候选未知。旧版凑十观察的 `active_ms` 曾按出题到提交的墙钟差值记录，跨候选比较时应按部署版本区分。

| 游戏与事件 | 字段与采集口径 |
| --- | --- |
| 数独 `note_add` / `note_remove` | `details.cell` 为从零开始的格索引，`details.digit` 为本次实际增删的候选数。首笔在开局计次与存档的同一事务内写入。 |
| 数独 `undo` / `edit` / `erase` / `note_remove` | `details.revision_of` 指向撤销的动作、修订时的上一格动作或被移除候选的增加事件。批量清空及撤销按格记录。需要引用而跨会话缺历史时，`outcome: missing` 且省略引用。 |
| 数独 `feedback` | 「检查」显示结果后记录 `feedback: { status: shown, timing: after, type: correctness }`。 `outcome` 对应当前已填数字有误或全部正确，允许仍有空格。v14 开盘预览中的最后一次空盘检查可随实际开局写入，只有预览时无持久明细。数独没有主动提示，`hint.status` 为 `not_applicable`。 |
| 数独 `end` / `pause` / `resume` | 完成行含 `end_reason: completed`、`details.board` 和 `response.values`，可按题库复核整盘。普通局全程可知且未检查时 `independent: true`，已知显示过检查则为 `false`，其余省略。观察局同页从开盘到完成且没有提示或检查时为 `true`。可继续的普通局离开或掉线记 `pause` 与 `outcome: interrupted`，回到可操作状态记 `resume`。 |
| 凑十 `answer` | `response.values` 是实际选取的顺序，`details.combination` 按值排序，`signature` 是全桌卡牌的排序值。 `independent_combinations` 为本题累计找到的去序不同有效组合数，重复与错误提交均不会增加。普通局答题反馈记录实际显示，包括结算页的末题反馈。观察局只显示终局汇总时，末题的 `feedback.status` 为 `none`。 |

主动用时只反映当前页面可操作的前台在线时间。用单调时钟累计，已知的浏览器失焦、页面隐藏、掉线及可确认的暂停不计入。跨文档恢复的原题或原局、提交时无法计量、无有效呈现或中断时，可选 `active_ms` 留空，LAN 查询显示 `null`。空值与有效的零毫秒含义不同。

| 玩法 | `active_ms` 的计量范围 |
| --- | --- |
| 数独普通 | 首次实际改盘至完成，在完成行记录整盘累计值。 |
| 数独观察 | 对话框开盘至同文档完成，在完成行记录整盘累计值。 |
| 凑十普通与观察 | 每题实际显示卡牌至该次提交。同题重答保留从本题显示起累计的可用时间。 |
| 送蛋 | 当前路线可走起至每一步提交，累计路线操作时间。隐藏路线模式的预览在可走前结束。 |
| 昆虫红绿灯 | 实际信号至有效窗口结束的累计可用时间，以窗口长度为上限。单独的 `reaction_ms` 仍只用于正式观察中实际点击的有效 go 机会。 |
| 数字小侦探 | 当前题显示至提交答案的可用时间。 |
