# 统一家庭入口 · 欢迎页与家庭数字密码

工单 W2-261207-0EA41762。开发基线为 Sites v24 源码 `4e60a05`。界面依据 Eric 已确认的《家庭欢迎页 设计稿 v1.0》与同版规格（手机、iPad 竖屏与横屏）。本单只用本机合成数据，没有发布 Sites 或 Edge，也没有配置正式家庭密码。

## 规则

- 网址根 `/` 改为欢迎页。点「开始玩」弹出数字键盘（0–9、清空、退格、确认），输入家庭密码后点「确认」，验证通过即进入原家庭大厅 `/play/`。所有玩法都要先过这一步，公开免登录玩法下线。
- 家庭密码为 **6 位数字**。设计稿里的 4 个圆点是离线演示，正式长度由工程定为 6 位：比 4 位多两个数量级的组合，孩子仍好记好按。配置脚本拒绝顺/倒序（`123456`、`987654`）、少于 3 种数字（`111111`、`121212`）和重复块（`123123`）。
- 密码只在本次输入时显示为圆点，不写入网址、存储、日志或页面；请求体只发到家庭 Edge 的 `POST /family/entry`。服务器只保存 `scrypt(HMAC-SHA-256(SUDOKU_FAMILY_ENTRY_KEY, 密码), 随机盐)`，比较用常量时间。
- 输错显示「密码不正确，请再试一次。」并清空圆点。全家共用一个错误计数（不记 IP，不扩大采集范围）：连续 5 次错误后锁 30 秒，之后每多错一次锁定时间翻倍，最长 15 分钟；任意 1 小时内累计 30 次错误则锁到该小时结束。**锁定判定在密码哈希之前**：超限匿名请求直接 429，不跑 scrypt，正确密码也不例外。页面显示「试错次数太多，请 N 分钟后再试。」。锁定自然结束后，连续错误计数清零（小时累计保留）。
- **有授权恢复**：家长用原家长邮箱登录「家长设置」后点「清除家庭入口试错锁定」（`POST /family/entry/unlock`）。服务端先按与家长设置相同的 `public_parent_accounts` 身份核验（排除同时登记为玩法账号的身份），再清零防猜计数；不比较家庭密码，不扩大可解锁身份。运维仍可用 `--unlock` SQL。已登录设备在票据有效期内不受入口锁定影响。
- 入口未配置、已关闭或 Edge 缺少密钥时显示「家庭入口暂未开放，请联系家长。」；断网、超时分别提示后可重试。
- 旧书签与游戏深链（`/#sudoku`、`/index.html#dino`、`/play/`、`/play/#number-detective` 等）在没有通过密码的标签页里都只停在欢迎页；输入密码后带着原来的 `#游戏` 直达该游戏。同一标签页刷新保持登录；大厅顶部「退出家庭」回到欢迎页并需要重新输入。
- **家庭入口启用期间，服务端只接受家庭密码签发的玩法票据。** `/game/login` 邮箱玩法登录返回 `family_entry_required`；已签发的邮箱玩法会话与家长账号续玩票据都不能通过 `/game/*`。家长管理（`/parent/` 的档案、设置、导入）不受影响。关闭入口（`--disable`）后邮箱玩法与家长续玩按原规则恢复，作为可回退路径。
- 换密码或关闭入口后，持旧家庭密码票据的标签页回到欢迎页重新输入；这些设备上尚未送达的改动按原有撤回规则丢弃。
- 「家长设置」（`/parent/`）仍用原家长邮箱登录，入口在家庭大厅顶部和游戏列表下方。欢迎页按设计稿不放入口，家长也可直接打开 `/parent/`。家长设置里的「进入家庭游戏」改为回到欢迎页输入家庭密码（不再受「家长账号续玩」开关限制），家长页顶部链接改为「家庭欢迎页」。
- 键盘可点按，也可用实体键盘输入数字、退格和回车确认。

## 数据保留

- 家庭档案原样沿用：积分、兑换、礼物设置、续局、家长限额和暂停都在原 Supabase 家庭档案里。输入密码只签发与原玩法账号同类的短期家庭票据，**不写存档**；换设备输入同一密码读到同一份档案，不重复记账。
- 本机游客存档（`sudoku-star-garden-v6` 及更早的 v5–v1 键）原样留在这台设备的浏览器里，不清除、不合并、不上传。登录后大厅底部「这台设备上的旧游客存档」显示总积分、本月可用和兑换条数，可「下载本机旧存档」（`star-sudoku-play-save-v1` 格式；读不出的旧档按原文下载）。家长可在「家长设置」把文件导入空白档案。
- 旧的公开离线缓存（`star-garden-offline-*`）由新的根 Service Worker 删除并注销，已安装的旧页面在下次联网打开时自动换到欢迎页。一直离线的设备在重新联网前仍可能显示旧公开页面。`/play/` 离线外壳按清单版本更新。

## 配置与发布顺序（由 Peter 按原单执行）

1. 数据库迁移 `supabase/migrations/20261207120000_family_entry.sql`：新增 `family_entry`（单行：档案、盐、哈希、代次、开关、防猜计数）与 `family_entry_sessions`。Edge 角色只能读入口、改防猜计数、登记票据；家长 Edge 与匿名角色无权访问。
2. `node scripts/family-entry-code.mjs --new-key` 生成 64 位十六进制密钥，按获准方式设为 Edge 密钥 `SUDOKU_FAMILY_ENTRY_KEY`。更换密钥会使已存密码失效。
3. `SUDOKU_FAMILY_ENTRY_KEY=<密钥> node scripts/family-entry-code.mjs --profile <家庭档案 id>`：终端里不回显地输入两次密码，脚本只打印写入哈希的 SQL，在运维 SQL 会话里执行。换密码重复此步，代次加一，旧密码签发的票据全部失效。关闭入口用 `--disable` 打印的 SQL；有人乱试导致全家被锁时，用 `--unlock` 打印的 SQL 解锁（密码和已发票据不变）。密码不要写进工单、消息或日志。
4. 暂存并部署 Edge：`node scripts/stage-supabase-direct.mjs` 后部署 `supabase/functions/family`。模块集合比 v24 多 `private/family-entry.js`，`dist/games-common.js` 与 `private/public-game.js` 有改动。**`family_entry` 已启用后，旧玩法邮箱登录与既有邮箱玩法票据在服务端即被拒绝**；家长管理接口仍可用。
5. 发布 Sites（`dist/` 静态文件）。新欢迎页与 `/play/` 外壳上线。

切换完成以服务端为准：入口启用 = 家庭玩法只能走家庭密码。无需再单独改 `game_accounts` 才能挡住邮箱玩法；`--disable` 即回退到邮箱玩法与家长续玩。

## 回退

- 执行 `--disable` 的 SQL：家庭密码入口关闭，已签发的密码票据失效，邮箱玩法登录与家长续玩按原规则恢复。可先只回退 Edge 行为，Sites 仍显示欢迎页时入口会提示「暂未开放」。
- 再回退 Sites 到 v24 即恢复公开首页与玩法邮箱页面。v24 根 Service Worker 已被注销，回退后首次打开会重新安装。

## 本机合成预览

```sh
node scripts/family-entry-preview.mjs
```

在本机回环地址起 HTTPS 站点与 Edge（自签证书，内存 SQLite，Ctrl-C 结束不落盘）。合成家庭密码 `274915` 仅用于离线预览。合成家庭有上月 120 + 本月 900 积分、1 条兑换、1 件已下架礼物、一盘有手填数字的 4×4 续局，以及「恐龙凑十每日 2 次」「昆虫红绿灯暂停」两条家长限额。先打开 `/synthetic-guest.html` 可写入一份合成游客存档（820 分、1 条兑换）用于查看旧存档入口。

## 验证

本单按 Eric 23:16 的范围只测直接改动：欢迎页与数字键盘、家庭密码进游戏、旧入口与旧档保留。

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 入口单测 | `node --test tests/family-entry.test.js` | 6/6：含 dist/portal.js 与 private 同步且含解锁按钮、哈希前拦截、家长 JWT 解锁、邮箱门禁 |
| 受影响单测 | `node --test tests/egg-memory-account.test.js tests/family-entry.test.js tests/number-detective-store.test.js tests/private-closeout.test.js tests/star-cards-v11.test.js` | 37/37（公开离线缓存两条断言改为退役断言） |
| 浏览器验收 | `node scripts/family-entry-browser-check.mjs chromium\|webkit <已批设计目录>` | 两引擎各 4/4，截图与对照图在 `output/family-entry/<引擎>/` |
| Edge | `node scripts/stage-supabase-direct.mjs && deno check --node-modules-dir=none --no-lock supabase/functions/family/index.ts` | 通过；模块 39 → 40，仅新增 `family-entry.js` |
| 迁移 | 临时 PostgreSQL 16 依次执行全部迁移、配置脚本输出的 SQL 与 `--disable` | 通过；Edge 角色不能改哈希或代次、不能删票据，匿名与家长 Edge 无权读取 |

浏览器验收覆盖：三种尺寸的欢迎页与键盘；连续输错 5 次后正确码也被拒；锁定期内损坏盐仍返回锁定；**合成家长设置实际点击「清除家庭入口试错锁定」见成功反馈后，家庭密码重新进游戏**（验收输入为提交内 dist/portal.js）；五个旧入口停在欢迎页；入口启用时邮箱登录与旧票 403；深链、刷新、v24 升级与旧档路径仍过。

## 已知项

- 设计稿为 4 位演示圆点，实现为 6 位；手机欢迎页因去掉评审预览条，主体略向下居中。其余逐屏同稿。
- 错误尝试仍是全家共用计数（不记来源）。锁定后需等待、家长设置解锁或运维 `--unlock`。若要按来源分别限额，须新增可识别来源的采集并另报决策。
- 删除入口绑定的家庭档案会连带删除入口配置，入口显示「暂未开放」，需重新配置。
- 票据被服务器拒绝时标签页直接回到欢迎页，欢迎页不显示原因。
- 配对设备（家长在家长设置里配对的离线设备，LAN 私库路径）沿用原局域网授权；托管家庭入口启用后，托管侧玩法只认家庭密码票据。
- 仍按旧流程驱动玩法邮箱表单或公开页面的旧浏览器脚本未改：`scripts/number-detective-browser-check.mjs`、`scripts/supabase-public-parent-check.mjs`、`scripts/star-cards-36-browser.mjs`、`scripts/dino-fixed-score-browser.mjs`、`scripts/public-offline-browser.mjs`。按收窄范围本单不改造；数字小侦探结算代码本单未改动。
- 项目摘要中的 `ARCHITECTURE.md`、`PITFALLS.md` 不在 v24 基线里，本单未改。
