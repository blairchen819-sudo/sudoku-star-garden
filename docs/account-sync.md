# 多设备家庭档案

公开游戏由 Sites 提供静态文件。同一网址的 `/family/` 是家长入口，`/play/` 是档案游戏。浏览器直连同一个 Supabase 项目的 Auth 和 `family` Edge Function。Supabase 内的函数完成授权、事务和校验。生产通路不需要独立 Node、家庭主机、反代或给设备安装根证书。`private/` 中的 Node HTTP 服务保留用于旧环境对照。两条通路共用事务规则、事件字典、静态游戏和浏览器队列代码。

家长密码登录使用 Supabase Auth。页面仅内存保存 access JWT，跳回家长页时重新登录。Auth 用户的 UUID 在私有 `family_direct.parent_accounts` 表映射至家庭。游戏页只接收 24 小时、绑定档案与同意版本的不透明授权，家长 JWT 不交给游戏页。权限校验和存档、额度、事件处理在数据库事务内执行。原始表位于非公开 schema，浏览器端只配置 publishable 或 anon key。

## 本机合成预览

需要 Docker、Supabase CLI 2.75.0、Node 和项目依赖。以下命令使用独立项目名、端口和 Docker 网络。首次拉镜像需要时间。静态服务只读文件。CLI 的合成 HTTPS 证书只用于预览，浏览器验收在各自上下文接受该证书，辅助读回固定本地证书。

```sh
npm install
node scripts/stage-supabase-direct.mjs
node scripts/supabase-direct-local.mjs prepare
docker network create --driver bridge --opt com.docker.network.bridge.host_binding_ipv4=127.0.0.1 sudoku-direct-loopback
supabase start --network-id sudoku-direct-loopback -x imgproxy,postgres-meta,vector,supavisor
node scripts/supabase-direct-loopback.mjs
docker ps --filter name=sudoku-direct-synthetic --format '{{.Names}} {{.Ports}}'
node scripts/supabase-direct-local.mjs provision
python3 -m http.server 54630 --bind 127.0.0.1 --directory output/supabase-direct/site
```

Docker Desktop 可能以全接口发布端口。loopback 脚本仅重新创建这个合成栈的 Kong 与数据库容器并保留卷。确认两端口都显示为 `127.0.0.1` 后等待两容器健康，再执行 provision。

另一个终端运行以下命令。测试创建独立合成邮箱、两户档案和未绑定账号。合成时钟只在特定本机栈与显式测试配置下接受。直接打开 `http://127.0.0.1:54630/` 可匿名游玩。手工家庭演练可在本机 Auth 建测试账号并按下文绑定。已经 `prepare` 时沿用其合成密钥文件。结束时可停止以上静态服务和同名本地 Supabase 栈。

```sh
npm test
npx playwright install chromium webkit
node scripts/supabase-direct-browser.mjs chromium
node scripts/supabase-direct-browser.mjs webkit
```

## 状态、离线和迁入

- 每个档案维护服务端版本。重复操作 ID 返回原确认。过期版本拒绝写入，败方设备载入服务端的获胜档案并提示本机待送改动未生效。
- 开新局和观察需要联网。断网可继续已载入且未超时的普通局。存档与流水分别待送。完成奖励先暂存，通过时限、保护状态与上海月校验后才落定。兑换需要联网获服务端确认。正式开局用服务端上海日和事务内额度。
- 采集默认关闭。批准留存并启用能力后，由家长逐档同意。撤回后既有游戏授权失效，旧玩法及流水待送丢弃，重新登录进入普通玩法。删除档案级联清除授权、玩法、额度与事件记录。
- 在原来玩游戏的设备、同一公开网址打开新版。点 **每日限额 → 导出普通玩法存档**。旧站本机键 `sudoku-star-garden-v6` 由现有兼容读取载入。进入 **家长家庭档案**，登录、选空档，再通过 **迁入普通玩法存档** 上传文件。在其他设备登录同一家庭并选此档案即可续玩。请保留下载文件，直到核对积分、兑换、图鉴、时限、额度和可续局。相同档重复上传无增量。不同文件上传至已有进度的档会提示冲突，可以选择另一个空档。旧 PIN、观察局与采集历史排除于导出和导入。同源存档只能由该浏览器读取，因此更换域名前要在旧域提供迁出入口。
- 家长页可以按上海日起止、玩法、难度、条件、题库和字典版本查询和导出当前页。[只读 SQL](account-event-read.sql) 用于授权读回。[运行时事件字典](event-dictionary-runtime.md) 解释字段、类别和条件。区分 `start_shanghai_date` 开局日、`shanghai_date` 事件日、`time_source` 时间来源以及 `seq` 单局服务端接收顺序。普通玩法进度在 `play_state`，事件流水在 `events`。

## Peter 正式交接

1. 在授权后确认现有 Sites 项目、生产公开站域名、Supabase 项目引用、组织套餐、Auth 设置和当前 Data API Exposed schemas。保持站点既有访问权限，`family_direct` 排除于 Exposed schemas 与额外搜索路径。数据库检查 `anon`、`authenticated`、`authenticator`、`service_role` 对该 schema、表、列、序列、函数均无访问权。
2. 记录旧 Sites 提交、归档与部署 ID、当前函数部署版本、Supabase 迁移版本及备份状态。通过独立管理账号按顺序执行 `supabase/migrations/` 的三个迁移。新 schema 和角色与旧 `family_private` 分开，若发现同名对象，先核清来源。迁移后给 `sudoku_family_edge` 设置仅服务器可访问的随机密码和 LOGIN，核实无继承角色、无 BYPASSRLS、无原始 Auth 表访问权、无 DDL 权限。
3. Supabase Auth 保持关闭公开注册和匿名登录。经授权为每个家长创建 Auth 邮箱账号，以 Auth 用户 UUID 写入 `family_direct.parent_accounts`，同时建立对应 `families` 和空 `profiles`。当前兼容表的 `username` 可用随机家庭 ID，`salt` 与 `password_hash` 写空字符串。通过事务执行绑定，旧 PIN 和私库密码均不上传。
4. 给 Edge Function 配置 `SUDOKU_SITE_ORIGIN` 为生产站点的精确 HTTPS origin，`SUDOKU_EDGE_DATABASE_URL` 为专用角色的 Supabase 数据库连接串。直连用户名为 `sudoku_family_edge`，Supavisor 用户名为 `sudoku_family_edge.<project-ref>`。URL 不带 SSL 查询参数。如需要 Supabase 项目 CA，可在 Edge 密钥 `SUDOKU_DB_CA_PEM` 注入 PEM 并核对主机名。函数从 Supabase 默认环境读取项目 Auth URL 和 publishable key，兼容旧 anon key。[Edge 环境变量](https://supabase.com/docs/guides/functions/secrets)保持 `SUDOKU_COLLECTION_ENABLED` 和 `SUDOKU_SYNTHETIC_CLOCK` 未设。正式不要执行本机 provision。发布前运行静态和 Edge 产物生成脚本。部署命令是 `supabase functions deploy family --project-ref <已授权项目引用> --no-verify-jwt`。函数通过 Auth 校验家长 JWT，并通过私库校验游戏请求的 `X-Sudoku-Game-Grant`。验收匿名、异户和游戏越权全部拒绝。
5. 站点发布使用同一候选源码生成的 `output/supabase-direct/site/`。执行 `node scripts/stage-supabase-direct.mjs --site <public-config.json>`，配置 JSON 仅含项目 HTTPS `url` 与 publishable 或 anon `key`。沿用 `.openai/hosting.json` 的项目 ID，在发布候选中把生成的静态树放入 Sites 绑定的静态目录，并发布同一源提交对应的静态归档。核对域名、访问权限、家长页 CSP、浏览器到 Supabase 的 TLS、同源旧存档导出、真机及两个真实设备。保留旧产物用于站点回滚。
6. 若今后批准采集，先核对明确的 8–365 天留存并写入 `retention_policy`，明确周期清理安排及责任人，再启用 `SUDOKU_COLLECTION_ENABLED=1`。家长仍需逐档同意。当前代码在签发新授权和家长查阅流水时裁剪过期事件；无交互期间的周期清理由 Peter 与平台核对。回滚时先关闭采集开关并替换为旧静态产物，必要时暂停或换回已核验的 Edge 版本。保留生产数据库及新写入，视情况撤销 Edge 专用角色连接。涉及恢复、删库或数据回写时单独评估并取得授权。

### 套餐、备份与恢复待核

- 文档列出 Free 额度为每项目 500 MB 数据库、组织合计 5 GB egress 和 50 万次 Edge 调用。Free 项目闲置一周可能暂停，日常开放前核对当前组织余量、调用量和带宽。使用默认 Supabase HTTPS 域名。此候选把在线空闲巡检限制为前台每 30 秒并保留联网及聚焦触发，活跃游玩会额外调用。首轮上线以仪表板实测为准。[套餐与定价](https://supabase.com/pricing) · [Edge 调用计费](https://supabase.com/docs/guides/functions/pricing)
- Free 不含自动每日备份与 PITR。Peter 需核实当前项目套餐、已有备份时间、访问控制和恢复权限。若授权做逻辑备份，分别确认私有 schema、Auth 用户映射、角色、密钥及应用版本的恢复步骤，在隔离目标演练，并用两户、两档、余额及事件读回验收。回滚点要覆盖站点、Edge 与数据库，备份文件本身只保存在获授权的位置。[数据库备份](https://supabase.com/docs/guides/platform/backups)
