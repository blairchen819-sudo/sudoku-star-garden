# 星座集卡 v11 集成（W2-261206-19B4E082 / EDU-STAR-CARDS-1206-01）

基线为五款公开站 v11 提交 `efc7c4a15d8379261d33885d5e932b840c0f2e8d`。卡片、素材与实现取自已验收候选 `acf7ff2c249092598455489d42d6444a531afea9`，候选工作树只读。本单只在 `feat/edu-star-cards-v11-integration-1206` 做本地提交，没有推送、Sites 发布或访问权限变更。

## 方案

同一套 Edna 12 张卡（schemaVersion 1，collectionId `star-sudoku-constellations`，ID 为 ori、cas、cru、uma、umi、cyg、lyr、aql、sco、tau、gem、leo）接入 v11 数独。图鉴、详情和抽卡弹窗独立于恐龙图鉴。中英科普与神话分段显示。

**只在公开版加载。** `game.js` 在非私库模式下动态加载 `star-album.js` 与 `star-view.js`，并注入 `star-cards.css`。私库壳（`globalThis.syntheticGame`）不加载这些文件。原因有三点：

1. 私库离线壳的精确清单 `private/play-assets.js` 不含星座文件。若 `game.js` 或 `family.js` 静态引入星座模块，私库断网时模块图加载失败，整个游戏无法打开。
2. `scripts/stage-supabase-direct.mjs` 只把 `playAssets` 里的 JS 复制给 Edge 函数。`family.js` 若引入 `star-album.js`，Edge 包会缺少该文件。
3. 默认不扩大私库面。私库白名单、离线 worker 与 Edge 暂存脚本都没有改动。

**存档与结算。** 数独首次有效结算（`awardCompletion` 返回真）时，`settleStarDraw(game, round.id)` 与积分写入同一次 `save()`。`draws[roundId]` 保证幂等。刷新、跨标签同步和重载后的状态文字都从 `draws[round.id]` 读回同一张卡。`family.js` 未改动：`readSave`/`readFamily`/`serializeFamily` 原样透传顶层 `constellations`，`exportPlaySave` 按显式字段投影，因此会去掉该字段。旧档升级时不预先写入空收藏，收藏在首张卡时写入，读取时用 `normalizeStarAlbum` 视作空收藏。这一点与原候选不同：原候选在 `readFamily` 中补空收藏，需要静态引入星座模块，与上面第 1、2 点冲突。

**规则对照。**

- BR-01：4×4、6×6、9×9 首次有效结算发一张。普通积分不变，无十题门槛、恐龙额度或随卡加分。旧盘已结算不补送。未完成、错误填满、换题或退出都不触发 `awardCompletion`，所以不发卡。
- BR-02：12 张等概率（`chooseStarCard` 取模）。`draws[roundId]` 幂等。两个标签同时结算时，v11 的写锁让后到的标签在 `refreshFromStorage` 发现棋盘已变，不再执行，因此只发一张，两个标签都读回同一张。重复只加张数。锁定、已收集、重复都有状态文字。抽卡弹窗关闭后焦点回到棋盘格（胜利后数字键禁用）。图鉴关闭后焦点回到「星座」按钮。
- BR-03：v11 合成旧档升级后，积分余额、兑换流水、礼物、贴纸计数字段、恐龙图鉴、家长 PIN 与限额、五款进度与限次都不变，只新增 `constellations` 收藏和结算标记。单测与无头都有断言。
- BR-04/05：同原候选。卡面、科普、神话、来源与授权链接不变。没有新探针、上传、付费或行为采集。

**入口与样式。** 「星座」按钮位于顶栏「贴纸册」之后。`lobby-host.js` 与 `dino-view.js` 的顶栏可见性列表加入该按钮，所以它只在数独路由显示。`style.css` 用 `#star-album-open:not([data-ready])` 隐藏未就绪的按钮，私库壳和模块加载失败时都不显示。两个星座弹窗包在 `<div class="star-dialogs">` 中。原因是 `star-cards.css` 中有 `body:has(> .constellation-ui)` 规则，原本为独立预览页设计，原候选中这条规则命中游戏页，把整页背景染成深蓝。包裹后 `star-cards.css` 仍与候选逐字节一致，页面背景恢复 v11 原色（无头断言）。顶栏不需要移植原候选的 ≤640px 断点改动，因为 v11 已在 ≤700px 改为换行布局，实测五种竖屏宽度下顶栏高度和棋盘位置与 v11 完全一致（`layout-compare.txt`）。

**公开离线。** 按 [NX-01 公开入口与断网续玩](public-offline-external.md) 的规则，`games-common.js` 新增 `PUBLIC_STAR_ASSETS`（3 个模块/样式与 12 张 WebP），并入精确预取清单，缓存从 v3 升到 v4，共 118 项（v11 为 103 项）。清单直接列出卡 ID，不引入 `star-album.js`，原因同上：私库壳和 Edge 包也带 `games-common.js`。`cards.json` 和 `source/D3-CELESTIAL-LICENSE.txt` 不进预取清单，运行时不读取它们。断网时详情里的「授权说明」链接打不开，游戏、抽卡与卡面不受影响。若星座模块加载失败（只可能发生在首次联网未完成时），数独照常结算，不发卡，也不显示「星座」按钮。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `dist/game.js` | 公开版动态加载星座模块并注入样式；首次结算抽卡；胜利文案附带卡名；跨标签存储事件刷新已打开的图鉴 |
| `dist/index.html` | 顶栏「星座」按钮；包裹后的图鉴与卡片弹窗 |
| `dist/style.css` | 未就绪时隐藏「星座」按钮 |
| `dist/lobby-host.js`、`dist/dino-view.js` | 顶栏按路由显示列表加入 `star-album-open` |
| `dist/games-common.js` | `PUBLIC_STAR_ASSETS` 进入公开预取清单，缓存 v4 |
| `dist/family.js` | 未改动（理由见上文） |
| `dist/star-album.js`、`dist/star-view.js`、`dist/star-cards.css`、`dist/media/constellations/*`、`dist/source/D3-CELESTIAL-LICENSE.txt` | 与候选逐字节一致 |
| `tests/star-album.test.js` | 候选单测；两项旧档用例改为 v11 语义（首张卡时写入收藏） |
| `tests/star-cards-v11.test.js` | 素材 sha256、预取清单、私库/Edge 隔离、导出/导入/账号同步/事件契约不外传、v11 旧档升级只多星座字段 |
| `scripts/star-cards-v11-browser-check.mjs` | 本单 WebKit 竖屏触控走查（见下文） |
| `scripts/star-cards-browser-check.mjs` | 候选脚本；改为直接进入 `#sudoku` |
| `scripts/star-dialog.mjs` | 与候选逐字节一致 |
| `scripts/browser-check.mjs`、`scripts/dino-browser-check.mjs` | 并入候选的抽卡弹窗关闭钩子 |
| `scripts/public-offline-browser.mjs` | 缓存 v4、118 项、12 张星座图；断网完成数独时断言抽卡弹窗与卡面可显示 |
| `scripts/public-offline-route-probe.mjs` | 两种路由形态下的公开离线就绪探针 |
| `README.md`、`docs/public-offline-external.md` | 玩法说明、复跑命令、缓存版本记录 |

## 素材 sha256 对照

下列文件的 sha256 与 `git show acf7ff2c:<path>` 逐一相同，`tests/star-cards-v11.test.js` 每次 `npm test` 都会复核。

| 路径 | sha256 |
| --- | --- |
| `dist/media/constellations/cards.json` | `80ba25aab2e6131b8d30b89bf2865bc46a65b972201aa1a74bc64b94cc96a140` |
| `dist/media/constellations/constellation-aql.webp` | `5fd6a37b5e2c4e2476d81f32c819315c2bb0c4b9dffbef5305c2633ab36c2e32` |
| `dist/media/constellations/constellation-cas.webp` | `3f48ff7e46f5cfdd96f7429ce6caabfb632e6d88cad2b6edfb870f6e0926abd9` |
| `dist/media/constellations/constellation-cru.webp` | `403632aff209539bf4393f035b4b54faf737f63fd3bf392f3a449c568c1c6be2` |
| `dist/media/constellations/constellation-cyg.webp` | `2197747b653c3ea8f3d37341f548c1468e3704f06bc45b46f0183fe0621af504` |
| `dist/media/constellations/constellation-gem.webp` | `cac8169c4f582f92be247f865aca18ee1d4b7f1c1b05638f49baec70db0c1531` |
| `dist/media/constellations/constellation-leo.webp` | `90195512a25cb98a427e014b818c9d3ffadad33934bf3e1e2344a0cf9420cf14` |
| `dist/media/constellations/constellation-lyr.webp` | `9fd9cd69dfbdc969e6b04d8649c7b9ba212742eb43b10b36a5550fba0db978ae` |
| `dist/media/constellations/constellation-ori.webp` | `5029484fd792df4ad403192b07eb25ff2ef466edaaa8ff2f8d3c34e980f9a421` |
| `dist/media/constellations/constellation-sco.webp` | `ada8e3cace541e76bdbbb8757e63a9dc921414030064c6d8b3a2df69ef96f2fc` |
| `dist/media/constellations/constellation-tau.webp` | `c1c36798b8e2ca646f796fe581658f3001ab49742b50ab99fe101e8b499412b1` |
| `dist/media/constellations/constellation-uma.webp` | `444bd99cfb05ab29c9374b9c12be6deaeaf632657b320ebd9a812015b5c70332` |
| `dist/media/constellations/constellation-umi.webp` | `eabe2279739e038d9dfd24cca6f83a15bc97aa594803f5a925c0a7a391fb0e32` |
| `dist/source/D3-CELESTIAL-LICENSE.txt` | `a8c79239001ad4bea243d1796b85084e1fc39309c5c5a663930a1b46320254c6` |
| `dist/star-album.js` | `87545984623440fe2575ea5ab6c746d3c4b525ecb4dd086a720b5d143e7aa347` |
| `dist/star-view.js` | `d5903617c45005cffdc0ab5682c57e50d9f717877398d9e625be25b724726b8a` |
| `dist/star-cards.css` | `ed21e436e4a627fe6bfd7c4527b3a8a6df622eabfdd5f9c4bb694c38cf859efa` |
| `scripts/star-dialog.mjs` | `e2b02af7ba6192eeca6c45a971a9e6fb7fe11c02d92787d13f3e85cf84d88e9f` |

## 测试结果

证据保存在 `output/evidence/star-cards-v11/`。该目录只在本机生成，已被 gitignore。

`npm test`：124 项，117 通过，7 跳过，0 失败（`npm-test.txt`）。7 项跳过都需要一次性本地 PostgreSQL 集群，与 v11 基线相同（基线 109 项，102 通过，7 跳过）。新增 15 项全部通过。

无头浏览器脚本用 Playwright 1.57 全局安装（WebKit 26.4，私库脚本用 Chromium），只连 loopback 源站与内存 SQLite 私库，不连 Supabase。对照组在 `/tmp` 下的基线克隆中运行同一脚本。日志在 `runs/`，基线日志在 `runs/v11-baseline/`。

| 脚本 | 集成版 | v11 基线 | 结论 |
| --- | --- | --- | --- |
| `star-cards-v11-browser-check` | 通过 | 不适用 | 本单 |
| `star-cards-browser-check`（候选） | 通过 | 不适用 | 本单 |
| `lobby-browser-check` | 通过 | 通过 | 无回归 |
| `new-games-browser-check` | 通过 | 通过 | 无回归 |
| `new-games-resume-browser` | 通过 | 通过 | 无回归 |
| `public-offline-browser`（Chromium / WebKit） | 通过 | 通过 | 无回归，另验断网卡面 |
| `private-browser-check` | 通过 | 通过 | 私库壳无回归 |
| `private-offline-resume-browser`（Chromium / WebKit） | 通过 | 通过 | 私库离线无回归 |
| `private-first-sync-browser` | 通过 | 通过 | 无回归 |
| `account-sync-browser`（SQLite） | 通过 | 通过 | 无回归 |
| `browser-check` | 失败 | 失败（同一步） | v11 既有 |
| `dino-browser-check` | 失败 | 失败（同一步） | v11 既有 |
| `dino-cards-browser-check` | 失败 | 失败（同一步） | v11 既有 |
| `dino-voice-rules-browser-check` | 失败 | 失败（同一步） | v11 既有 |
| `private-fix-browser` | 失败 | 失败（同一步） | v11 既有 |
| `private-closeout-browser` | 失败 | 失败（同一步） | v11 既有 |

`star-cards-v11-browser-check` 用 WebKit 竖屏触控视口（834×1194 与 390×844），只用合成存档，依次验证：

1. `/index.html` 307 到 `/` 后游戏正常启动，页面没有指向 `index.html` 的硬链接。
2. 五个大厅入口都能进入，「星座」按钮只在数独路由显示。
3. 空图鉴显示 12 张锁定卡，锁定详情正常，关闭后焦点回到「星座」按钮。
4. v11 合成旧档（积分 95、兑换流水、礼物、恐龙图鉴、家长 PIN、限额、其他游戏记录）升级后字段不变，此时还没有星座收藏。
5. 未填完与错误填满都不加分、不发卡。
6. 正确填满后只加该档积分，发出一张卡，弹窗卡面加载完成，状态文字带卡名，关闭后焦点回到棋盘格。
7. 刷新后读回同一张卡，不再弹窗。
8. 两个标签同时完成下一题，只落一次重复卡（共 2 张），两个标签与刷新都读回同一张，只有完成写入的标签弹窗。
9. 图鉴显示 1/12 与「2 张」，详情含中英科普与神话。
10. 旧兑换流水、礼物、恐龙图鉴、PIN、限额不变，只新增两笔数独积分，限额设置仍需 PIN 解锁。
11. 手机竖屏图鉴可用，页面背景保持 v11 原色。
12. 全部请求都是同源静态文件，没有跨源、私库、账号或 Supabase 路径，没有页面错误。

截图：

- `lobby-phone.png`：大厅
- `album-locked-phone.png`、`detail-locked-phone.png`：锁定
- `draw-first-ipad.png`：首次抽卡弹窗
- `draw-duplicate-ipad.png`：跨标签重复抽卡弹窗
- `album-owned-duplicate-ipad.png`、`album-owned-duplicate-phone.png`：已收集与重复
- `detail-owned-duplicate-ipad.png`、`detail-owned-duplicate-phone.png`：详情
- `sudoku-phone.png`：数独页背景与顶栏

候选脚本的截图写在 `output/playwright/star-cards-*.png`。

**星座字段不外传的断言**（`tests/star-cards-v11.test.js`）：

- `exportPlaySave` 无论是否含在线局，输出都不含 `constellation`。`importPlaySave` 会去掉伪造的收藏。
- 私库 `importPlay` / `accountWrite` 收到带收藏的快照后，`accountRead` 不含该字段。账号同步的 `projectSave` 也走同一个 `exportPlaySave` 投影。
- 私库事件契约 `eventRow` 拒绝顶层或 `details` 中的星座字段。
- `private/` 与 `supabase/` 下的 JS、TS、SQL、HTML 都不引用星座模块或字段，`playAssets` 不含星座文件。
- `family.js`、`games-common.js` 等私库也加载的模块不静态引入星座模块。
- 私库数独观察样本（`private/sudoku-observation.js`）使用自己的会话存储回合，不读取家庭存档。

## 路由形态

线上 `/` 是根入口，`/index.html` 返回 307 到 `/`。本单的资源引用全部相对文档基址（`./star-album.js`、`./media/constellations/...`），不依赖 `/index.html` 路径，无头脚本按 307 形态验证通过。

`public-offline-route-probe.mjs`（`route-offline-probe.txt`）发现一个 v11 既有问题：公开 Service Worker 安装时以 `redirect: 'error'` 预取 `index.html`。直接返回 `index.html` 的源站上，基线 v3 预取 103 项后就绪，集成版 v4 预取 118 项后就绪。按线上 307 形态时，基线与集成版都安装失败，没有缓存，「离线游戏文件已就绪」不会出现。按工单要求，本单只标注、不修复。该结论来自 loopback 模拟，Sites 正式站上的实际表现待发布方核对。

## 五款集成影响与独立故障

本单对五款的影响仅限于以下几点：数独结算后多写一个收藏字段并弹出卡片；数独路由顶栏多一个按钮；公开缓存升到 v4，多 15 项。大厅、其余四款、限次、家长锁、观察样本、私库壳、账号同步与 Edge 代码路径都没有改动，复跑结果见上表。

下列为 v11 既有故障，本单不修：

1. `browser-check`：起步等待可见 `#board`，但 v11 默认先进入大厅并需点「开始这题」。
2. `dino-browser-check`：`#new` 不可见，原因同为大厅与开局门控。
3. `dino-cards-browser-check`、`dino-voice-rules-browser-check`：点击已被大厅取代、处于隐藏状态的 `#choose-dino`。
4. `private-fix-browser`：第 94 行 `waitForFunction` 超时。
5. `private-closeout-browser`：第 341 行期望迁移后的家长 PIN，实际为 `pin: null`。
6. 公开离线在线上 `/index.html` 307 形态下无法就绪（见「路由形态」）。

前 3 项是脚本过时；`browser-check` 与 `dino-browser-check` 已并入抽卡弹窗关闭钩子，脚本修好后不会被星座弹窗卡住。

## 本地测试入口（仅 loopback）

```sh
npm test
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist   # 浏览器打开 http://127.0.0.1:8765/#sudoku
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-v11-browser-check.mjs
SUDOKU_URL=http://127.0.0.1:8765/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-browser-check.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs
PUBLIC_OFFLINE_BROWSER=webkit PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-route-probe.mjs
```

`star-cards-v11-browser-check` 自带 loopback 源站，并模拟 307 路由形态。私库脚本中，用 `await import(...)` 加载 Playwright 的那些需要可解析的 `playwright` 包（本机用 gitignore 的 `node_modules` 软链），运行时不要设置 `PLAYWRIGHT_MODULE`。全部只用合成资料，不需要外网预览。

## 在服基线变更时的再验条件

v12 及以后改动下列文件时，需复跑对应项目：

- `dist/family.js`、`dist/progress.js`（存档形状、`readSave` 字段透传、`exportPlaySave` 投影）：`npm test`（重点是 `star-cards-v11` 的导出/导入、账号同步与旧档升级用例）和 `star-cards-v11-browser-check`。若投影改为透传未知字段，或 `readFamily` 改为白名单重建，必须重新确认星座收藏既不丢失也不外传。
- `dist/game.js`（`applyMove`、`awardCompletion` 调用、`refreshFromStorage`、写锁、`victoryMessage`）：`star-cards-v11-browser-check`（结算、错误填满、刷新、跨标签）、`public-offline-browser` 双引擎、`lobby-browser-check`。
- `dist/index.html`（顶栏、弹窗结构、CSP）：`star-cards-v11-browser-check`（入口可见性、背景色断言、同源请求）、布局对照、`private-browser-check`（私库壳由该 HTML 生成）。弹窗不可再变回 `body` 的直接子元素。CSP 必须继续允许同源 `style-src` 与 `img-src`。
- `dist/style.css`：`star-cards-v11-browser-check` 截图、布局对照，以及 `#star-album-open:not([data-ready])` 规则是否仍然存在。
- `dist/lobby-host.js`、`dist/dino-view.js`（顶栏按路由显示列表）：`star-cards-v11-browser-check` 的五入口步骤。
- `dist/games-common.js`（公开 Service Worker）：递增缓存版本并核对 `PUBLIC_STAR_ASSETS`，复跑 `npm test`、`public-offline-browser` 双引擎与 `public-offline-route-probe`。
- `private/play-assets.js`、`private/offline-worker.js`、`private/server.js`、`scripts/stage-supabase-direct.mjs`（私库白名单）：`npm test`（私库隔离用例）、`private-browser-check`、`private-offline-resume-browser`。若私库将来也要启用星座，需要另开工单，同时评估白名单、Edge 包与同步投影。
- 新增或替换卡片与素材：更新 `star-album.js`、`PUBLIC_STAR_ASSETS`、测试中的 sha256 表并递增缓存版本。
