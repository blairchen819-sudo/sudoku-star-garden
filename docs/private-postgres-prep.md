# 家庭私库 PostgreSQL 启用交接

SQLite 是默认驱动。家长端、设备配对和游戏回传继续通过家庭主机上的家长后端访问。后端从家庭主机向 PostgreSQL 发起连接。数据库地址、角色密码、CA 与迁移配置在服务端管理。家庭 LAN 入口需 HTTPS，并继续遵守原有的局域网地址限制。

## 验证范围

| 范围 | 已验证内容 |
| --- | --- |
| 本机 PostgreSQL 基线 | 已有合成测试覆盖匿名与跨家庭授权、回传幂等、撤回、删档、留存清理及并发限次。 |
| 本轮连接路径 | `npm run private:test:postgres` 创建只监听回环的一次性 TLS 集群，重跑正式模式迁移 CLI，并验证证书链、主机名、角色、Data API 的数据库侧授权、首次家长初始化和默认关闭采集。无头 Chromium 用 PostgreSQL 驱动跑家长登录、授权配对及五款游戏的断线重放。结束后删除合成集群。 |
| 托管环境 | 本轮未连接真实目标。已报告 Mac 到目标直连 IPv6 5432 的网络可达性，正式角色认证、端点证书、Data API 控制台和家庭主机实际连通性待 Peter 核验。 |

`npm test` 使用默认 SQLite 测试。PostgreSQL 独立套件需要 PATH 上有 `openssl`（支持 `-addext`）、`initdb`、`pg_ctl` 和已安装的 Playwright Chromium。可用 `PRIVATE_TEST_PG_BIN` 指定 PostgreSQL 工具目录。手动合成调试时，连接必须明确指向同一个 `127.0.0.1:<port>/sudoku_private_synthetic_…` 库。合成模式通过 `PRIVATE_STORE_PG_CA_FILE` 选择本机 TLS，省略时使用本机明文连接。合成模式启动会迁移并在空私库写入合成样本。

## Peter 在家庭主机首次启用

1. 在已核准的目标项目打开 **Connect → Direct connection**，取复制项里的主机、端口和数据库名。数据库用户换成各自的自定义迁移、应用登录角色，密码从受控密钥存储读出，作为 URL 用户信息独立做百分号编码。使用数据库设置里下载的 CA PEM，通过 `PRIVATE_STORE_PG_CA_FILE` 指定文件。可信公共证书链可使用 Node 的默认证书信任。连接只收标准 `postgresql://<user>:<encoded-password>@<host>:<port>/<database>` 形状，可附加 `?sslmode=verify-full`。TLS 始终校验证书链与 URL 主机名，使用控制台 DNS 名保留主机名校验。先在家庭主机用相同参数按 `verify-full` 分别验证两个角色，只查询 `current_user` 和 `current_database()`。密码交互输入或由受控进程注入。 [Supabase 数据库连接](https://supabase.com/docs/guides/database/connecting-to-postgres) · [用 psql 核验 TLS](https://supabase.com/docs/guides/database/psql)
2. 优先直连。家庭主机出站只需所选数据库 DNS 目的地主机与控制台端口，直连默认 5432，走 IPv6 或项目实际可用的地址类型。若家庭网络变化且直连无法建立 IPv6 连接，使用 Free 项目控制台提供的 **Session pooler** 备选。使用控制台复制的主机、端口、数据库名以及带项目后缀的登录用户名，按控制台格式替换为应用角色名，并重新验证证书与认证。使用 Session 模式保留会话语义。家庭路由器继续禁止公网转发家长端口。 [Supabase 端点与连接池](https://supabase.com/docs/guides/database/connecting-to-postgres)
3. 由有权限的项目 DB 管理员创建两个独立登录角色并向两个角色授予目标数据库的 `CONNECT`。迁移角色拥有专用 schema 和其中的对象，首次建 schema 临时需要数据库级 `CREATE`，或者由管理员预创建 schema 并归迁移角色所有。首次迁移后可撤销临时数据库级 `CREATE`。应用角色无任何角色成员关系、数据库级 `CREATE`、`SUPERUSER`、`CREATEDB`、`CREATEROLE`、`REPLICATION` 或 `BYPASSRLS`。把角色口令分别写入服务端秘密存储。普通项目 DB 管理员凭据、迁移角色密码和 Supabase API 密钥均无需交给家长服务进程。
4. 在目标项目 Data API 设置检查 **Exposed schemas**，确保其中没有 `family_private`，也没有指向其私库表的公开视图或 RPC。启动会检查数据库内可见的 PostgREST schema 配置和 Data API 有效权限（含 PUBLIC、四类 API 角色及可切换的角色）。供应商控制台或外部 PostgREST 配置的有效值由 Peter 在控制台确认。保留其他业务 schema 和现有 Auth、Storage、Edge Function 配置。 [Supabase 自定义 schema](https://supabase.com/docs/guides/api/using-custom-schemas) · [PostgREST 配置来源](https://docs.postgrest.org/en/stable/references/configuration.html)
5. 在迁移操作环境设 `PRIVATE_STORE_MODE=production`、`PRIVATE_STORE_PG_MIGRATION_URL`、`PRIVATE_STORE_PG_APP_ROLE`（数据库角色原名）、`PRIVATE_STORE_PG_SCHEMA=family_private` 和适用的 CA 路径，执行 `npm run private:postgres:migrate`。在同一环境再执行一次，确认两次都成功、`family_private.schema_migrations` 对每个版本仅有一行。迁移在事务内记录版本，每次重跑都会收回 PUBLIC、anon、authenticated、authenticator 和 service_role 的私库权限并重申应用角色按表授权。迁移角色可读取版本记录。应用角色在私库只有 schema USAGE 和规定的表操作，启动会拒绝额外授权。
6. 在独立的家庭服务环境设 `PRIVATE_STORE_MODE=production`、`PRIVATE_STORE_DRIVER=postgres`、`PRIVATE_STORE_DATABASE_URL`（应用角色）、相同 schema 与适用的 CA 路径。先用回环验证，家庭 LAN 地址通过 `PRIVATE_STORE_HOST` 配置，同时指定 `PRIVATE_STORE_TLS_CERT` 与 `PRIVATE_STORE_TLS_KEY` 供家长 HTTPS 使用。首次启动另以服务账户权限创建普通文件（mode `0600`），JSON 字段为 `username` 与 `password`，用户名 1–80 位，以英数开头，后续可用英数及 `_.-`，大小写不敏感地禁用 `synthetic-` 前缀，密码长度 16–128。以 `PRIVATE_STORE_INIT_PARENT_FILE` 传文件路径并执行 `npm run private:dev`。空私库会在同一事务内创建一位家长及一份未同意档案。启动成功后删除文件并清除该环境变量，再重启，已存在家庭时带该变量启动会失败。
7. 从家庭家长页登录，确认只看到刚建档案且显示未同意。核对 `GET /policy` 返回 `production: true` 与 `collectionEnabled: false`，并验证匿名档案查询、同意和签发入口被拒。留空 `PRIVATE_STORE_APPROVED_RETENTION_DAYS`（从环境移除该变量），直到 Eric 批准 8–365 天中的具体天数；取得批准后再设置并重启。同意与设备授权仍由家长执行。已有批准记录可继续供清理使用，无当前配置时采集仍关闭。真实历史导入另行授权。

## Free 套餐备份与恢复核对

- 在目标项目的 **Database → Backups** 核对套餐、自动备份是否存在、恢复点和时间范围、逻辑导出范围、过期删除方式、恢复目的地及停机影响。官方 Free 指引采用逻辑导出和独立备份，PITR 有独立套餐条件。依据实际控制台和授权判断费用与能力，工单未创建备份或资源。 [Supabase 数据库备份](https://supabase.com/docs/guides/platform/backups) · [Free 备份说明](https://supabase.com/kb/faqs/platform/free-plan-backups)
- 由 Peter 审批是否需要备份、范围、加密、存放地点、访问权限和保留期限。核对删除后的记录何时退出快照，以及逻辑导出或恢复是否涵盖私库 schema、对象所有权、角色授权、迁移版本和会话数据。
- 恢复先在获准的隔离环境进行，保持家长后端未连接并禁止设备回传。按独立可信记录补做恢复点之后的删档、撤回及到期清理，废止恢复出的家长及设备会话。核验被删除的档案无法查询、旧授予失效、留存正确，再由 Peter 决定上线及设备重新授权。缺少可信的删档或撤回记录时继续隔离。
