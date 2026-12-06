# Supabase 公网家长入口 · 隔离交付

工单 W2-261205-90A1E8F3。工作基线 `0c171d7b748ccd8b911bcf9586787d12c9ccb7a3`，公开站生成基线 `6240dd68cc98b863f01d49e1ce3e2f02c365adba`（v14）。

**技术可行性**　现有 Sites 提供家长与家庭玩法页面，现有 Supabase 提供 Auth 和同一个 `family` Edge。游戏与家长使用隔离的 PostgreSQL 登录角色，共用事务锁和采集策略。

**风险**　已知线上 `family` Edge v4 仍含家长处理器。故障回退应使用下列纯游戏版本，避免重新启用旧家长处理器。

## 正常入口

- 家长访问 `https://sudoku-star-garden.mirroredpumpkin8.chatgpt.site/parent/`，使用已有 Auth 家长邮箱和密码。选档后可改限额、恐龙计时、礼物与玩法账号同步，逐档同意或撤回，查询、导出和删除。链接在公开大厅与家庭玩法的家长设置中。
- 家庭玩法访问同站 `/play/`，使用已有独立玩法账号。公开游戏继续使用 `/`。导出旧浏览器存档并从家长页导入空档，保留进度、积分、兑换、图鉴与设置，去除旧 PIN。
- Eric 的只读路径为 Supabase Dashboard → ericmr1981 → SQL Editor → New Query → 粘贴 [account-event-read.sql](../../../docs/account-event-read.sql) → 填授权档案和上海日期 → Run。分别用 `observation` 和 `play` 查观察和普通明细，按需填写游戏、版本和条件。Dashboard 使用现有管理凭据。[Supabase 数据库文档](https://supabase.com/docs/guides/database/overview)

以上站点路径为待发布候选路径。

## 最小改动

| 文件 | 理由 |
|---|---|
| `private/public-game.js`、`private/parent-access.js`、`supabase/functions/family/index.ts` | 在原 Edge 上增加需家长 Auth JWT 的档案管理路由。独立连接池使用家长角色，复用原查询、限额、同意、导入、导出和删除实现。 |
| `private/edge-postgres.js`、`private/hosted-store.js`、`private/store-core.js` | 复用共享事务锁和策略，保留普通开局摘要与详细观察分离。 |
| `supabase/migrations/20261206070000_public_parent.sql` | 只新增角色、过滤双重绑定的家长视图与最小权限。保留 00005 的历史迁移及原数据。 |
| `private/portal.js`、`scripts/stage-supabase-direct.mjs` | 静态生成 `/parent/`，登录后读取策略，继承原家长查询 UI。家长页不进入玩法离线清单。公开配置仅含 Auth/API URL 和 publishable 或 anon key。原 `dist/` 保持 v12 字节，v14 可从独立 Git 归档生成。 |
| `private/server.js`、删 `private/lan-parent.js`、`scripts/lan-parent.mjs`、`scripts/private-lan-check.mjs` | 移除专用家庭服务器、接口网段检查和私网验收。SQLite 本机开发服务保留回环保护。 |
| `scripts/private-postgres-check.mjs`、`scripts/supabase-public-parent-check.mjs`、`scripts/supabase-direct-local.mjs` | 用定向 HTTPS 验收替换 LAN 专项，保持独立本机预览可配置新角色。原五款全量 LAN 专项存于 Git 基线。 |
| `docs/account-sync.md`、`docs/account-event-read.sql`、旧 LAN 文档和证据索引 | 更新入口，增加只读模式筛选，标明旧部署已作废。 |

## 权限矩阵

| 身份或角色 | 权限 |
|---|---|
| 匿名或只带公开 API key | 可加载静态资源。家长数据请求 401。预检只有空响应和 CORS 元数据。 |
| 玩法 Auth JWT / 已签发游戏票据 | JWT 只能领取已启用绑定的玩法票据。家长 API 对玩法 JWT 返回 403，只带票据返回 401。可通过游戏 API 操作自己的进度和获准事件，不能用存档写入篡改家长设置。 |
| 家长 Auth JWT | 经 Auth 验签和身份核验，经 `public_parent_accounts` 从 `parent_accounts` 映射至家庭，可访问本家庭档案。父子双角色绑定即使游戏绑定为禁用，仍拒绝双方兑换与管理。 |
| 第二家庭家长 | 仅列出第二家庭档案，对第一家庭的已知 ID 请求返回 404。 |
| `sudoku_family_edge` | 沿用 00005 的玩法 ACL。可读过滤后的玩法绑定、必要的档案及策略，可写玩法、授予游戏票据和写入获准事件。无家长映射读取、同意、设置或档案删除权。 |
| `sudoku_family_parent_edge` | 专用连接池。读取家长过滤视图、档案、查询和限额数据，只能更新档案 `consent`、`epoch`、玩法账号 `enabled`，维护普通存档和限额、删除档案。可读事件，不能新增事件、签发游戏会话、访问 Auth 原表、修改留存或执行清理。 |
| `sudoku_family_lan` / Data API 角色 | 00005 的 LAN 角色原样保留以便增量切换，候选无任何运行连接使用它。切换后禁用其登录并回收凭据。Data API 角色仍无私有 schema 访问权。 |

## 验证证据

- [npm test](npm-test.log) 为 111 通过、0 失败、7 个依赖 PostgreSQL 的条件跳过。
- [隔离 PostgreSQL TLS、Chromium 和 WebKit](postgres-browser.log)。HTTPS 站点和 API 以不同主机名在本机回环提供，模拟普通跨站 HTTPS 请求。使用签名合成 Auth 和真实 PostgreSQL TLS，不使用真实 GoTrue、Sites 或家庭资料。
- [Deno 类型检查](deno-check.log)。先运行 `node scripts/stage-supabase-direct.mjs`，再运行 `deno check --no-lock --node-modules-dir=none supabase/functions/family/index.ts`。
- 重跑范围为家长登录、异户和匿名拒绝、游戏 JWT / 票据和双角色误配、空预检、设置、导出、删除、旧档导入、两上下文普通进度、家长锁入口、关闭采集、批准值和激活组合、逐档同意及撤回后待送隔离。观察样本跨两个上海日，验证日期、游戏、题库/字典版本、条件与模式。只读 SQL 在同一合成库返回两条观察明细。增量角色和视图通过提交前回滚演练。
- 复用 `0c171d7` 的[五款双日玩法及独立证据](../supabase-lan-parent/c3-evidence/report.md)、[采集与重放](../supabase-lan-parent/collection/report.md)及[数独首改竞态](../supabase-lan-parent/06-sudoku-first-move.md)。本轮无需重跑其他四款玩法分支或旧私网现场验收。

## 生产切换计划（未执行）

1. 从现有项目只读核对线上 v4 对应源码、部署版本、当前迁移账本、旧/别名 Edge URL、Auth 注册与匿名配置、家长与玩法绑定、已有数据以及精确 Sites origin。核对 `family_direct` 未暴露于 Data API、RPC 和 Realtime。记录现有 Sites 归档和版本，备好从 `0c171d7` 源码生成的纯游戏 Edge 回退包。保持原 Sites 项目、站点访问权限和域名。
2. 核对 00005 和 `20261206063448` 已应用。若生产仍在早期 v4 schema，先让旧家长端点失效，按账本在维护窗口应用缺失前置迁移，再验证纯游戏 Edge。00005 收紧旧 Edge ACL 并加入游戏票据绑定，激活迁移会撤销旧采集同意。原玩法档案与已存流水保留。不得将旧 v4 与恢复旧宽权限当回退。在已有 00005 和激活迁移的库上，只应用 `20261206070000_public_parent.sql`。
3. 为 `sudoku_family_parent_edge` 配置专用 LOGIN、随机凭据和 CONNECT，核对无成员继承、无 RLS bypass，角色与玩法登录分离。保留现有 `SUDOKU_EDGE_DATABASE_URL`，注入独立 `SUDOKU_PARENT_DATABASE_URL`，必要时沿用 `SUDOKU_DB_CA_PEM`。Supavisor 用户名需带项目引用后缀，按 TLS 主机名验证连接，URL 无 SSL 覆盖参数。保留精确 `SUDOKU_SITE_ORIGIN`。正式 `SUDOKU_COLLECTION_ACTIVATION` 保持未设置。本次切换不写保留期、激活值或家庭同意。
4. 从生产公开 v14 归档生成候选，先生成 Edge 依赖并跑类型检查。替换现有 `family` Edge，保留已授权游戏和家长入口所需的自有鉴权。发布命令为 `supabase functions deploy family --project-ref <现有项目引用> --no-verify-jwt`，因游戏请求使用不透明票据，函数负责完成 Auth 和票据校验。从实际公网确认家长、游戏、匿名、异户与 OPTIONS 矩阵，再替换同一 Sites 项目的静态归档。以 `.openai/hosting.json` 项目 ID 为准，源码提交与部署归档必须对应。确认部署状态后访问原网址的 `/`、`/play/`、`/parent/`，使用经授权测试档案验证读写。
5. 确认新入口后回收旧 LAN 凭据。若旧角色曾获登录授权，在确认运行实例已退役后设 `NOLOGIN` 并注销其活动连接。保留历史角色和迁移账本。所有生产写操作均留待正式发布授权。

## 安全回滚计划（未执行）

1. 家长端故障，先撤除 `SUDOKU_PARENT_DATABASE_URL` 并重新部署候选，或直接以 `0c171d7` 的纯游戏 `family` Edge 替换当前函数并验收。预期所有家长 API 含 OPTIONS 返回 404，玩法票据与进度继续按 00005 权限工作。不要回到仍有家长处理器的线上 v4。恢复上一版已审核 Sites 归档。若旧归档含家长入口，改用公开 v14 归档。Eric 仍可使用已有 Dashboard 权限只读查询。
2. 回收新角色 LOGIN/凭据并关闭残余连接。增量视图和 ACL 可先保留。若确需移除，在没有活动连接和依赖后，由原迁移管理身份先移除该角色仅在目标数据库中的授权，再移除 `public_parent_accounts` 视图和该角色。仅撤销本轮增量，维持 00005 和激活迁移。保留当前生产数据，包括测试授权之外从未读取的记录及已删除状态。
3. 确认正式采集仍关闭，删除过的档案仍无法读取，玩法同步和匿名根页正常。无须恢复快照、恢复旧家长授权或提高游戏角色权限。

## 四栏交接

| 未完成 | 已完成 | 阻塞 | 下一行动人 |
|---|---|---|---|
| 生产切换与真实 Auth、Sites、公网验收 | 实现、权限、增量迁移、隔离测试、只读 SQL 和回滚计划 | 本任务明确限隔离，本轮未访问真实项目 | Peter 按单独授权安排切换，Eric 用已有账号验收 |
| 正式采集与留存决策 | 三条件合成验证，候选默认关闭 | 本轮明确不批准或写入正式留存 | Eric 决定后续范围 |
