# 家长私库本机开发说明

使用 Node.js 22.13+。本页是 SQLite 本机合成开发流程。家庭联网部署见 [Supabase 家庭账号](account-sync.md)。SQLite 由 Node 内置模块提供。以下启动命令会创建持久数据库，在空库中一次性载入合成数据，并监听回环端口 4785。

```sh
npm run private:dev
```

数据库默认位于 `~/.local/share/sudoku-private-synthetic/synthetic.sqlite`，文件权限为 `0600`。可用 `PRIVATE_STORE_DIR` 指定一个新的合成目录，或用 `PRIVATE_STORE_PORT` 变更回环端口。两个家庭各有一个随机档案号，默认关闭写入同意。每户有 32 条合成事件，主要分布于初始化前两个上海日期，跨五款游戏、两个条件和两个题库版本。家长账户见 `output/evidence/private-store/roles.md`，也可在 `private/seed.js` 找到合成凭据。种子只初始化空库，家长删除档案后重启不会恢复档案。

## API

接口以 `/api` 开头。除登录外，凭据放在 `Authorization: Bearer <token>`，JSON 请求附 `Content-Type: application/json`。游戏和家长会话在服务端分离。

| 调用 | 用途 |
|---|---|
| `POST /login` | 发送 `{username,password}`，获取 8 小时家长会话。 |
| `GET /profiles` | 读取本家档案 ID 与同意状态。 |
| `PUT /profiles/:id/consent` | 发送 `{enabled:true}` 或 `{enabled:false}`。关闭立即拒绝该档案旧游戏授权；重新开启会签发独立授权。 |
| `POST /profiles/:id/game-session` | 家长为已同意档案发放 24 小时游戏令牌及独立队列范围。 |
| `POST /game/check` | 游戏端在回放前检查授权有效性，只返回授权状态。 |
| `POST /game/rounds` | 发送 `{round_id,game,mode,duration_ms?}`。首个可操作题出现时调用。客户端在刷新、多标签恢复及重试时复用原 UUID 和参数，服务核对并返回原开始日、原截止时间及剩余次数。新标签或新游戏授权需显式登记该局；关闭同意后原局不能由新授权恢复。 |
| `POST /game/events` | 批量最多 50 条且总请求最多 64 KiB。原子写入，返回逐条 `event_id,round_id,seq,duplicate`。相同 ID 和内容可重送，同 ID 异内容或同序号异 ID 返回 409。 |
| `GET /profiles/:id/events?from=YYYY-MM-DD&to=YYYY-MM-DD` | 本家庭按上海日期查阅，含首尾至多 31 日。可叠加 `game,mode,category,bank_version,condition,schema_version`。 |
| `GET /profiles/:id/export?... ` | 同一过滤和分页合同，下载 JSON 文件。 |
| `DELETE /profiles/:id` | 删除档案、活动局、事件及游戏授权。家长会话和同户账号保留。 |

查询用 `limit`（1–200，默认 100）和 `offset`（默认 0）。按 `next_offset` 遍历，直到返回 `null`。分页面向当前数据，批量导出时应避免同时编辑该档案。每页 `groups` 都覆盖**整个过滤结果**，按游戏、模式、类别、题库版本、条件和字典版本分组。时间线用发生时刻排序，缺时才用接收时刻排序；相同时用局 ID 和局内序号排序。缺时的上海日期根据接收时刻填充，`occurred_at_utc` 保留空值。 `gap_before` 检查完整局的序号，筛选隐藏的事件不会制造间隙。

游戏键为 `sudoku`、`dino-ten`、`egg-delivery`、`insect-light`、`number-detective`。模式为 `play`、`observation`、`practice`、`teaching`。事件可独立筛选 `play`、`observation`、`instruction`、`reward`。观察正式事件携带条件、题号、呈现顺序和冻结题目或种子引用。客户端提交事件的白名单、类型和五款专属字段见 `private/events.js`，服务端列见 `private/schema.sql`。字段可省略时在读取侧以空值保留，提示有显式的 `not_applicable` 与 `missing`。红绿灯分母只从明确有效的作答机会计算，有效未点贡献漏点，明确未呈现或中断不计有效机会。

## 队列与保护性计次

同源私有入口显式引入 `/private-client.js`。用家长接口签发游戏授权后，以 `privateApi({token})` 创建游戏请求，并调用 `createGameQueue({request,storage,scope:queue_scope,expiresAt:expires_at})`。队列的 `enqueue(event, round)` 接收服务端开局回执，校验字段并存入注入的浏览器存储；`flush()` 在回执一致后移除。刷新恢复需要私有调用方重新提供原有效授权和原回合，公开入口没有挂载。存储同一条目后可多次尝试回送；不同标签并发重放由服务端去重。调用方可调用 `discard()` 主动清理。发生撤回或删除时，在客户端下一次连通验证授权后清除待送，完全断网的设备要等恢复连接或授权本地到期。客户端不在 URL 或队列中保存令牌。

保护性用量按档案、游戏、开始时的上海日期统计，普通与观察合计最多 3 局，观察最多 1 局，教学和练习免费。服务端保留已开始局，按原绝对截止时间判断事件；调用方负责在暂停、恢复、退出、超时等玩法节点发送相应事件。静态游戏中的完成门槛、积分及卡片结算由原玩法处理。

## 开发留存与验收

- 合成模式默认保留活动局和事件 14 日。正式模式留存配置见[留存与删除](retention-and-handoff.md)。清理在启动、API 调用和运行中每小时执行，删除档案时立即级联删除。数据库启用 SQLite `secure_delete`。
- 游戏队列条目最多保留至原游戏授权到期；打开队列并访问它时清理过期条目。关闭或删除后，服务端永久阻断旧授权并使回放在发送事件前发现撤回。完全断网的浏览器没有远程擦除机制。
- 本机开发服务不创建备份或快照，备份留存为零。意外丢失时以新的空合成库重建样例，旧数据文件不作为恢复输入。手工下载的导出由导出人管理。时间保留与清理方案属于合成开发环境。
- 运行 `npm test` 或 `npm run private:test`。已安装 Playwright 和 Chromium 时运行 `node scripts/private-browser-check.mjs`。验收证据在 `output/evidence/private-store/`。
