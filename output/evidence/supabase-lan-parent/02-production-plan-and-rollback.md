# 02 · 真实项目变更计划和回滚

工单 W2-261205-90A1E8F3，决定 A-950d43d0a1454bd19d6351010c3fe474。以下步骤待真实项目单独授权。本轮没有执行。

## 变更前核对

1. Peter 在现有 ericmr1981 项目核对当前 Edge 版本、迁移账本、项目方案、Auth 注册开关、Data API Exposed schemas、PG 角色继承、列级授权、`public` 中的代理视图和 SECURITY DEFINER RPC、Realtime 订阅发布范围、旧函数 URL 和可能的反代。只导出无数据的配置摘要。若 `family_direct` 未部署，先在隔离环境复验 00001–00005 的完整链路。若已存在，按现有迁移账本核对 00001–00004，增量只应用 00005。
2. 核对现有家长 Auth user 与 `parent_accounts` 的家庭映射，不复制密码。独立玩法 Auth user 每档一个，由既有管理员按已授权清单绑定 `game_accounts`，默认 disabled。家长在 LAN 内明确开启才可领取票据。同账号可在多台设备登录，无设备配对。旧家长 JWT、未绑定的旧账号和旧签发游戏票据保留数据但不继续授予公网访问。不要迁旧 PIN 或采集同意。任何真实存档导入由授权家长在 LAN 选择该存档并迁入空档，重复导入返回原回执。
3. 核对不启用行为采集。正式候选固定关闭，保留对已存在流水的查询/导出/删除与撤回。同意、清理调度、备份和观察排重留存均不改动。若远端发现历史清理任务、旧策略或存量流水，登记 Eric 决策，不能借本次自动延长或清零。

## 最小切换

1. 先替换现有 `family` Edge 为游戏专用版本。新 Edge 在访问 Auth 或数据库前拒绝家长路径，也拒绝旧游戏票据。新表未迁时，游戏兑换暂不可用，公开匿名根页继续运行。
2. 应用单事务迁移 `20261206000005_lan_parent.sql`。新增玩法映射、带来源的票据映射、过滤父角色的视图和 `sudoku_family_lan` 限权角色。收窄 `sudoku_family_edge` 的授权。使用现有数据库的迁移角色；应用角色不得拥有 schema、提权、以 API 角色继承或读家长映射。检查并撤销运行环境中额外存在的列级授权、角色继承和跨 schema 代理。核对 `family_direct` 未加入 Data API Exposed schemas，家长表、视图、RPC、Realtime 都不能从公网查询。无需为了本功能关闭项目其他已有 API。
3. 为独立运行角色设置数据库 LOGIN 和 CONNECT，保留无继承、无建库、无建角色、无 BYPASSRLS。网关的 Auth 和 Postgres 仅出站，若直连的 IPv6 不能到达，在既有项目选择兼容的 Session pooler 并重新验证 TLS 主机名与共享锁。Node 命令为 `node scripts/lan-parent.mjs`，只监听已证实可信的家用私网 IPv4。未确认设备信任和出口前不启动真实环境。
4. 按 Eric 顺序先完成数独棋盘修复、星座集卡，第三阶段重放本候选。源码 `dist/` 字节保持 v12 基线。对最新公开基线运行 `node scripts/stage-supabase-direct.mjs --site <public-config.json>`，生成 `output/supabase-lan-parent/site/`。根 `index.html` 在生成层增加玩法登录链接。生成层的根 `games-common.js` 改缓存名以使已安装版本取到新根页，保留根 URL 修复。账号页的 `/play/game.js` 在生成过程适配首改事务，见 [06](06-sudoku-first-move.md)。其余根资产沿用公开基线；新增 `/play/` 游戏壳及公开登录脚本，产物不含家长页、家长脚本、DB 配置或 service_role。
5. 发布授权后，将生成树与当轮验证源码一并包装为原绑定 Sites 静态目录，不创建站点且保持权限。用双角色和已知档案 ID 验证新旧 Edge URL 的家长调用，包括 OPTIONS。再核对实际外网可游戏、LAN 可管理、外网不可访问同一 LAN 入口、匿名根页仍可离线。此处需要真实设备及家庭网络。

## 环境变量名称

| 位置 | 环境变量 |
|---|---|
| Edge | `SUDOKU_EDGE_DATABASE_URL`、`SUDOKU_DB_CA_PEM`、`SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEYS`（旧配置可用 `SUPABASE_ANON_KEY`）、`SUDOKU_SITE_ORIGIN` |
| 家庭 Node | `SUDOKU_LAN_DATABASE_URL`、`SUDOKU_LAN_DB_CA_FILE`、`SUDOKU_LAN_AUTH_URL`、`SUDOKU_LAN_AUTH_PUBLISHABLE_KEY`、`SUDOKU_LAN_HOST`、`SUDOKU_LAN_PORT`、`SUDOKU_LAN_TLS_CERT`、`SUDOKU_LAN_TLS_KEY` |
| 合成测试 | `PRIVATE_TEST_HOSTED`、`PRIVATE_TEST_PG_BIN`、`PRIVATE_TEST_PG_ADMIN_URL`、`PRIVATE_TEST_PG_CA_FILE`；本地 Supabase 旧验证入口的 `SUDOKU_SYNTHETIC_CLOCK` 只允许命中明确的内部容器配置 |

## 回滚

- 首先撤下阶段三的静态覆盖层并复验现有匿名公开包，一并让旧玩法登录在未同步设备上失效。若需要暂停家庭玩法，关闭绑定并轮换 epoch 或先替换为拒绝全部的现有 Edge 版本，再撤掉 Edge 登录权限和连接。保留独立家长服务或安全停机，视故障范围决定。旧版公网家长实现不可作为回滚源。
- 保留 `family_direct` 数据与增量表，数据库迁移保持前向兼容。验证删档仍是 404，未删除的合成档案与流水保持，关闭前的待送拒绝。不得将 SQLite 或事故前快照覆盖现库。若需要撤销新增角色，在回收所有相关 runtime 后先取消 LAN LOGIN，再单独处理 ACL。若回滚到只读状态，保留 RLS/Data API 封锁。
- 若升级错误发生在事务 COMMIT 前，数据库回滚整笔 DDL。COMMIT 后优先停止受影响组件并修正配置，保留加法 schema。任何需要改数据、复原快照或删除增量表的操作须另行授权。
