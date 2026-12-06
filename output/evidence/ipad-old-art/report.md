# 家庭星座图鉴与 iPad 缓存升级

W2-261206-19B4E082。比对基线 `28c1b5b575f2dac72b63bb46fb7cde520e1b2934`，即 Sites v20 和协调者确认的 family Edge v10。所有浏览器请求限于合成环境的 127.0.0.1 回环入口。分支 `feat/edu-star-cards-ipad-1206` 只在本工作树提交。

## 修订 1 独立复验回执

以 `971e4fb5368ed3f0bf470d00e62957ed5cc87e26` 为修订起点。**损坏 JSON 与 epoch 清理已修，首次刷新竞态仍为发布 BLOCKER。** 以下所有读写和故障注入仅用 127.0.0.1 合成数据。

### 竞态与技术可行性

保持独立复验的两个条件，刷新前把远端修订从 1 提升到 2，候选预缓存的版权响应延迟 1.8 秒。正常刷新一次，控制器路径保持 `/play/offline-worker.js`，实际缓存从 v20 切为候选，仍只有一次初始登录，在途盘与记号相同。两个引擎都读到 36 张候选图，但旧收藏为 **0/12**，重复数为 **0/3**，旧种子和待抽裁决均未保留。断言保留为失败。

| 引擎 | v20 家庭缓存 → 候选家庭缓存（缩写） | v20 覆盖本机 → 浏览器首次请求候选 Worker |
| --- | --- | --- |
| WebKit | `993c9d944771` → `6038a7e58010` | `1796574232732` → `1796574233588`，先覆盖 856 ms |
| Chromium | `44b4ca2681e2` → `0d5553148542` | `1796574232241` → `1796574233926`，先覆盖 1685 ms |

v20 Worker 命中缓存的启动脚本，旧 `account-sync.js` 读取直接 API 后，把整个本机缓存替换成服务器投影。旧收藏只有本机那一份，服务器投影排除了收藏、待抽和种子。浏览器随后才请求候选 Worker，所以仅把候选的接管提前到安装资源之前也赶不上。早接管实验同样失败且未合入。候选静态制品没有机会读取已被替换的字段。保持旧地址普通刷新这一验收条件，需要在旧客户端换档之前有可控的归档或同步暂停点。当前任务禁止修改 Edge，现有 v20 缓存没有可更新的交接代码。独立的同源迁移地址是另一个可授权的入口，需要调整普通刷新验收条件。 [WebKit 竞态](revision-1/race-webkit.log) · [Chromium 竞态](revision-1/race-chromium.log) · [早接管实验](revision-1/race-diagnostic-webkit.log)

### 已修复

- 损坏的内层 JSON 只使旧快照不可读。账户仍 pull 和采用健康快照，修订号相同也可修复；两引擎探针读回版本 4 和零网络写入。
- 图鉴在账户作用域键中带 epoch。新 grant 修订不同则忽略旧图鉴和旧种子；epoch 提升、旧缓存无版本、撤权及删除清理本地副本。已打开的卡面和图鉴立即关闭。双引擎探针验证另一档案逐字节未改、旧标签撤权不会删除新 epoch 副本，家庭脚本另外在打开卡面时触发本地撤权通知。 [WebKit 探针](revision-1/account-webkit.log) · [Chromium 探针](revision-1/account-chromium.log) · [家庭 WebKit](revision-1/family-webkit.log) · [家庭 Chromium](revision-1/family-chromium.log)
- 非账户私有分支在存在有效普通数独授权盘时，把待抽 ID 写入该私有存档的本机 `constellationsV2.pending`，经本机积分凭证确认后由本机账本结算。该分支不创建账户同步适配器，待抽和账本都没有进入任何事件或存档网络 payload。原授权事件仍只发送原字段。账户 PUT 成功分支先持久化现有 revision、outbox 和本地抽卡确认，随后 `changed()` 只发本地 UI 通知。它本身不再写缓存，也不发请求。UI 消费已确认结果时更新独立图鉴账本。

### 回归、边界与短差分复盘

星座四文件 33 项通过，完整 npm test 与 v20 逐项一致（184 通过、7 默认跳过、0 失败）。普通家庭升级、公开 36 张、公开 Sites 307、v11 全量及单跑 seedAbort、恐龙双引擎每套 10 项均通过。候选静态家庭清单共 96 项，SHA-256 为 `21e6ccc82c1612c85ee691c1eedd5a3d9088916115eaac8d581d506ed42265cf`。Edge 37 个模块逐字节相同，Deno check 通过，基线与候选的生成目录 `diff -qr` 返回 0，`private/`、`supabase/` 与迁移没有变化。公开根游戏和 v16 Worker 保持原字节。 [TAP 对照](revision-1/npm-v20-comparison.log) · [Edge](revision-1/edge.log) · [生成目录差分](revision-1/generated-diff.log) · [静态清单](revision-1/manifest.log)

产品差分集中于 Sites 的账户缓存解析、授权生命周期和家庭图鉴。Worker 正文沿用起点，只随静态资源重算清单版本。对提前激活的实验保持独立，不用削弱预缓存安装完整性来把问题标为通过。没有推送、发布或接触真实家用档案。

**风险**。真机若同时符合旧 Worker、仅本机旧档和更高远端修订，仍会丢旧册。Eric 的实际入口、缓存和档案条件尚未做实机复核。

## 首次候选历史记录

以下为修订起点的验收记录，当前结论以本报告的修订 1 为准。

## v20 实际路径

`/play/` 经过 `family-play.js` 和家庭登录器加载 `game-link.js`。登录后 `globalThis.syntheticGame` 为真，v20 的 `/play/game.js` 跳过星座模块，按钮因缺少 `data-ready` 而隐藏。回环实测旧模块地址返回 404，家庭旧猎户座素材仍可下载。家用在服路径的表现是没有图鉴入口。旧素材路径只能证明旧图存在，无法定位 Eric 实际 iPad 当时访问的页面或缓存。已核对本分支历史，正式家庭静态目录从 `ae440d2` 起带首批 12 张图，没有发现当时家庭登录路径加载星座模块的证据。测试由旧静态文件和已安装的原控制器出发，合成已有收藏、待补和家庭进度。

| 猎户座 WebP | SHA-256 |
| --- | --- |
| v20 家庭 | `5029484fd792df4ad403192b07eb25ff2ef466edaaa8ff2f8d3c34e980f9a421` |
| v20 公开、候选公开、候选家庭 | `27ee4bfeb8b2bb4ca417a8bc077e58486b6a687dd9b2fd4e89f2c7e79eb7fa5e` |

## 核验

- iPad Mini 竖屏 768 × 1024，WebKit 与 Chromium 都先在同源安装 v20 公共和家庭 Worker。一次普通刷新触发家庭新 Worker 接管，两张家庭标签自动载入新版。带 `#sudoku` 的 URL 通过有版本参数的完整文档导航交接，然后恢复原 URL。会话一致，登录次数仍为 1。积分、胜场、完成列表、活动盘及记号、排队盘、奖励、恐龙收藏、家长和限次设置逐字段相同。日志列出两次 controller 读回和各自缓存名。发布静态家庭清单从 v20 的 `a014d32ba9e10ee1af94e957aac798eed6e88e2a16dc5283c584d4ebd8f05b07` 更新。测试环境替换了 API 地址，缓存版本随本地端口重算。 [WebKit](family-ipad-webkit.log) · [Chromium](family-ipad-chromium.log) · [静态清单](official-manifest.log)
- 家庭与公开 43 份共用星座文件逐字节一致。家庭读回 12 个已有 ID 和重复次数，24 张未收集，旧待补按旧等权规则结算。触摸和键盘翻面，卡背双语、编号星图与来源可达。服务器断开时卡图和版权页可读，版权页的规范 307 只接受指定同源地址。错误版权目标、其他文件重定向均拒绝 worker 安装并清理未完成的缓存。 [家庭正面](webkit/family-album-front.png) · [双语背面](webkit/family-bilingual-back.png) · [公开刷新](webkit/root-after-refresh.png)
- 家庭先写普通数独积分并待账户同步确认。合成验证使用内存 SQLite 上的当前数独结算逻辑和同源 HTTP 适配器。实际填写盘面验证错误和未完成均不发卡。用确定种子连续验证稀有、无卡、重复稀有。服务端先收录积分，再人为中断第一次回执，重试得到幂等回执，另一标签和刷新都不加发。409 拒绝只回读档案，无星座结果。家庭和公开复用同一个 roundId，却分别持有不同种子和裁决。家庭不改公开 IndexedDB 中任何键值，公开结算后家庭账本逐字节稳定。请求体和服务端快照中没有星座种子、收藏或同步标记。 [WebKit](family-ipad-webkit.log) · [Chromium](family-ipad-chromium.log)
- 四个星座单元文件 33 项通过。完整 npm test 候选与 v20 的 191 项逐条一致，184 通过，7 个默认跳过的本机 PostgreSQL 用例，0 失败。公开星座、Sites 307 模式、v11 回归和 `seedAbort` 在两引擎均通过。 [TAP 对照](npm-v20-comparison.log) · [星座单元](star-unit.log) · [公开 WebKit](star-browser-webkit.log) · [公开 Chromium](star-browser-chromium.log) · [307 WebKit](star-sites-webkit.log) · [307 Chromium](star-sites-chromium.log) · [v11 WebKit](star-regressions-webkit.log) · [v11 Chromium](star-regressions-chromium.log)
- 恐龙固定计分 17 个单元用例通过，双引擎各跑完 10 个公开检查。现有本机恐龙家庭账户定时、限次重试和双引擎旧壳切换用例通过。 [固定计分单元](dino-fixed-unit.log) · [WebKit](dino-fixed-webkit.log) · [Chromium](dino-fixed-chromium.log) · [账户计时](dino-question-timer-account.log) · [账户限次](dino-retry-quota-account.log) · [家庭旧壳 WebKit](family-base-shell-webkit.log) · [家庭旧壳 Chromium](family-base-shell-chromium.log)

## 部署边界与差分

Sites 变动包括 `/play/` 页面、游戏、离线 Worker、星座代码和素材，以及供家庭页面使用的 `/family-play.js`、`/game-link.js`、`/account-sync.js`。公开游戏、公开 Worker v16 和 v15 的版权跳转修正均逐字节保持。原先家庭目录里未被使用的 `cards.json` 仍可下载，活动图鉴和新缓存均使用 `catalog.js`。单独的 LAN 私库文件保持原样。脚本、说明和证据不在 Sites 的 `dist/` 目录内。 [全文件差分及原因](protected-diff.tsv)

Edge 命令 `node scripts/edge-artifact-check.mjs 28c1b5b575f2dac72b63bb46fb7cde520e1b2934` 读回 37 个实际本地模块，集合不变，文件 SHA-256 集合一致，无星座模块，Deno 检查通过，迁移无变化。排序后的模块路径和内容哈希清单 SHA-256 为 `5e941f8992e077005582b055f6a16b56bcd847d78284e002c0d5bcc59cbb1435`，基线和候选相同。协调者给出的在服 Supabase 打包制品哈希为 `57edea79dba92aea014581ab18eb49b27469baaef7e55d79029c57b0d6259781`，本次仅复算本地 Deno 实际模块清单，未复算平台打包字节。没有部署或更改 Supabase。 [Edge 校验](edge-artifact.log) · [模块哈希清单](edge-loaded-modules.sha256)

差分复盘。公开规则直接复用，家庭端只在现有账户同步的本地缓存标记并确认普通数独，再用家庭档案作用域账本消费一次。避免引入第二套计分、服务端玩法或星座数据上传。Worker 继续精确预缓存，增加家用版权页的窄重定向例外和带片段路由的版本导航。除 Sites 静态内容及本地复验文件外，无产品边界变化。

风险。只有 v20 先于新客户端换入较新的远端快照时，旧代码可能已移除合成旧档的星座字段，候选能保留切换时仍存在的字段。两引擎复现了这项旧版行为；实际 iPad 的入口与缓存来源尚未经实机确认。没有推送、发布、重登、清数据或触碰真实存档。

## 复验

```sh
node scripts/play-manifest.mjs
node scripts/family-star-cards-ipad-browser.mjs webkit
node scripts/family-star-cards-ipad-browser.mjs chromium
```

现有公开脚本准备方法见 [星座规则与复验](../../../docs/star-cards-36.md)。依赖使用 `npm install --no-package-lock --ignore-scripts`，仓库没有可供 `npm ci` 使用的锁文件。
