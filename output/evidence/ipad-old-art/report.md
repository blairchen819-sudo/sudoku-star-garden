# 家庭星座图鉴与 iPad 缓存升级

W2-261206-19B4E082。比对基线 `28c1b5b575f2dac72b63bb46fb7cde520e1b2934`，即 Sites v20 和协调者确认的 family Edge v10。所有浏览器请求限于合成环境的 127.0.0.1 回环入口。分支 `feat/edu-star-cards-ipad-1206` 只在本工作树提交。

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
