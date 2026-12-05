# 家庭私库 PostgreSQL 本机准备

SQLite 仍是默认驱动。PostgreSQL 复用家长后端的现有路由、会话、同意、限次、观察与配对规则。家长后端是家庭数据的唯一入口，保留原有回环或家庭 LAN 绑定及正式 LAN 的 HTTPS 要求。公开静态站独立运行，浏览器使用家长后端发出的会话，数据库凭据、家庭 ID 和数据库连接地址留在服务端。

`family_private` 是默认 PostgreSQL schema。迁移角色建表，后端使用独立的受限 PostgreSQL 登录角色，按表只授予现有业务需要的操作，并撤去公开 API 角色在该 schema 上的权限。将来使用 Supabase 时，保持该 schema 在 Data API 的 Exposed schemas 列表之外。应用仍使用服务端专用的受限数据库连接，迁移所有者凭据及 API 的 `service_role` 密钥均留在服务端的授权操作环境。 [Supabase 自定义 schema](https://supabase.com/docs/guides/api/using-custom-schemas)

## 复验与本机启动

- `npm test` 执行默认 SQLite 测试。 `npm run private:test:postgres` 使用 PATH 上的 `initdb` 和 `pg_ctl` 启动一次性本机 PostgreSQL，运行私库契约、专用 PostgreSQL 测试和 Chromium 无头回传，退出时销毁合成库及其 schema。可用 `PRIVATE_TEST_PG_BIN` 指定 PostgreSQL 工具目录。
- 本机手动运行时，使用名以 `sudoku_private_synthetic_` 开头的专用数据库以及两个独立账号。设置 `PRIVATE_STORE_DRIVER=postgres` 和服务端的 `PRIVATE_STORE_DATABASE_URL`（应用角色），合成模式另设 `PRIVATE_STORE_PG_MIGRATION_URL`（迁移角色），然后运行 `npm run private:dev`。两个地址都必须显式指向同一个 `127.0.0.1:<port>` 数据库。可用 `PRIVATE_STORE_PG_SCHEMA` 指定专用 schema。合成启动只在空私库中写入新生成的合成样本。
- 独立重跑 DDL 时，在本机设置 `PRIVATE_STORE_PG_MIGRATION_URL`、`PRIVATE_STORE_PG_APP_ROLE` 和可选 schema 后运行 `npm run private:postgres:migrate`。该脚本幂等建表及应用授权。写入来自既有数据库的历史、修改真实项目及远端清理由 Peter 另行核准。
- 对合成库模拟正式标志时，先独立迁移，再用 `PRIVATE_STORE_MODE=production` 和应用角色运行。这个模式跳过合成 seed 与家长初始化。缺少 `PRIVATE_STORE_APPROVED_RETENTION_DAYS` 时停止采集，仍按最后已批准并持久化的天数清理流水。观察排重标记到删除档案时随档案清除。

## Supabase 备份和恢复

本机零备份只覆盖此前定义的本机试运行。托管数据库的备份、WAL 恢复点及独立导出应分别核对。应用中的删档会清理活动库数据与授权。较早的托管备份仍可能包含已删档案、旧授权、旧同意状态和清理前流水。在目标项目内恢复还可能覆盖恢复点之后的修改并产生停机。 [Supabase 数据库备份](https://supabase.com/docs/guides/platform/backups)

需要恢复时，由 Peter 先审批恢复目的、时间点及隔离环境。隔离副本保持家长后端未连接、禁止设备回传及对外服务。对照由独立可信来源维护的恢复点之后的删档、撤回和留存变更记录，补做这些操作和到期清理，废止恢复出来的家长及设备会话，按最新批准状态复核同意和留存。逐项验证旧授权失效、已删档案不可查询、留存清理已完成，再由 Peter 核准上线及设备重新授权。若缺少可靠的删档或撤回记录，保留副本隔离，交由 Peter 决定如何核对，避免误恢复到试运行。

## Peter 核对清单

1. 确认目标项目可达、项目归属与允许的服务端连接路径。优先评估既有家长后端从家庭主机发起的 TLS 数据库连接。公网 API 或扩大家庭入口会改变暴露范围。新的私网连接、付费或新增资源需单独决策。本制品的 PostgreSQL 入口与迁移命令只接收本机合成库地址。
2. 只读列出旧 schema、表、视图、函数、依赖与当前授权，确认哪些是现用对象。把核准迁移和清理对象精确到名称、范围及批准记录。实际迁移与清理在核准后执行。
3. 对照目标项目控制台核对套餐、备份类型、覆盖范围、可见恢复点、保留期限与过期删除方式，以及 PITR、额外导出和恢复的停机或资源影响。以目标项目的实际控制台和批准记录为准。 [Supabase 数据库备份](https://supabase.com/docs/guides/platform/backups)
