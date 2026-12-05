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
