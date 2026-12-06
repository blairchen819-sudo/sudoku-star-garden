# Supabase 家庭账号

候选以现有 ericmr1981 Supabase 为家庭档案的同步源。发布后从现有站点进入：

- **家长私库** `/parent/`，使用已有 Supabase Auth 家长邮箱和密码。选择自己家庭的档案，可修改限额、恐龙计时、礼物与游戏账号同步权限，可逐档同意或撤回详细采集、查看、导出和删除。关闭或刷新页面后需重新登录。
- **家庭玩法** `/play/`，使用绑定至档案且已由家长授权的玩法邮箱。同一账号可在多台设备同步进度、积分、图鉴、礼物、兑换和设置。新局与结算需要联网，已有离线续玩规则继续适用。
- **公开游戏** `/`，继续在浏览器本机游玩，无需账号。已知档案 ID、匿名访问和游戏票据无法管理家长资料。

检测到家长与玩法账号重叠时，两个入口都拒绝。登录 JWT 只用于身份核验，游戏请求携带独立的短期票据。关闭同步、撤回同意或删档会使对应旧票据失效。家长 Auth 和档案作用域在服务器校验。

## 查询和导入

- 家长查询按上海日期、游戏、模式、题库版本、事件字典版本和条件过滤，可下载当前页 JSON。普通开局摘要与详细观察分别查看。详细流水还可按类别、难度查询。未采集明细的普通局仅有开局摘要。
- 明细采集默认关闭。批准留存、运营激活和家长逐档同意同时有效后才写入新明细，撤回后停止。普通档案同步和限额可在关闭采集时使用。
- 在原浏览器打开旧游戏，使用 **每日限额 → 导出普通玩法存档**。登录家长私库，将文件上传至空档案。相同文件可安全重试，已有进度拒绝被其他文件覆盖。旧 PIN 和采集流水不迁入。随后使用该档案已授权的玩法账号在其他设备登录。

## Eric 的最短只读路径

打开 Supabase Dashboard → ericmr1981 → SQL Editor → New Query → 粘贴 [account-state-read.sql](account-state-read.sql) → 填入授权档案 ID 和上海起止日期 → Run。采集关闭时，用 `play_rounds` 看普通开局，用 `play_state` 看当前同步档案摘要。日期及可选游戏筛选只用于开局。若界面只显示一组结果，可将要看的查询单独放在 `BEGIN READ ONLY` 和 `ROLLBACK` 之间运行。

采集开启后，另用 [account-event-read.sql](account-event-read.sql) 查 `events`，以 `observation` 和 `play` 分别查看观察与普通明细。Dashboard 使用项目管理身份，读取由 `BEGIN READ ONLY` 和查询语句约束。项目的 `family_direct` 未暴露于 Data API，Table Editor 的 schema 选择器是否列出它尚未核实。使用 SQL Editor 即可查询。[Supabase 数据库文档](https://supabase.com/docs/guides/database/overview)

## 隔离验证与发布

运行 `npm test` 以及 `PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres`。后者使用一次性 PostgreSQL TLS、合成 Auth 和 Chromium/WebKit 无头浏览器。

生产切换、增量权限和安全回滚见[公网家长入口报告](../output/evidence/supabase-public-parent/report.md)。当前候选仅在隔离环境验证。
