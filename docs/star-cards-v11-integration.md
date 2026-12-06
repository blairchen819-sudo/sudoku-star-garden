# 星座集卡 v11 集成（W2-261206-19B4E082 / EDU-STAR-CARDS-1206-01）

基线为五款公开站 v11 提交 `efc7c4a15d8379261d33885d5e932b840c0f2e8d`。卡片、素材与实现取自已验收候选 `acf7ff2c249092598455489d42d6444a531afea9`，候选工作树只读。本单只在 `feat/edu-star-cards-v11-integration-1206` 做本地提交，没有推送、Sites 发布或访问权限变更。

首次集成提交为 `7785c530d841d8d1f608fc60a29619f24423a24a`。独立评审在该提交上提出三项阻断，修复提交为 `2094207a06e3ddb2998a06949bf320ac830fb1bc`，见「独立评审修复」。复审确认这三项已通过，但又在待发补卡路径上提出两项新阻断，修复见「复审修复」。

## 方案

同一套 Edna 12 张卡（schemaVersion 1，collectionId `star-sudoku-constellations`，ID 为 ori、cas、cru、uma、umi、cyg、lyr、aql、sco、tau、gem、leo）接入 v11 数独。图鉴、详情和抽卡弹窗独立于恐龙图鉴。中英科普与神话分段显示。

**只在公开版加载。** `game.js` 在非私库模式下动态加载 `star-album.js` 与 `star-view.js`，并注入 `star-cards.css`。私库壳（`globalThis.syntheticGame`）不加载这些文件。原因有三点：

1. 私库离线壳的精确清单 `private/play-assets.js` 不含星座文件。若 `game.js` 或 `family.js` 静态引入星座模块，私库断网时模块图加载失败，整个游戏无法打开。
2. `scripts/stage-supabase-direct.mjs` 只把 `playAssets` 里的 JS 复制给 Edge 函数。`family.js` 若引入 `star-album.js`，Edge 包会缺少该文件。
3. 默认不扩大私库面。私库白名单、离线 worker 与 Edge 暂存脚本都没有改动。

**存档与结算。** 数独首次有效结算（`awardCompletion` 返回真）时，`settleStarDraw(game, round.id)` 与积分写入同一次 `save()`，保存成功后才弹卡。星座模块还没加载完时，同一次保存改为写入待发标记 `constellations.pending`，模块就绪后再补发（见「独立评审修复」）。`draws[roundId]` 保证幂等。刷新、跨标签同步和重载后的状态文字都从 `draws[round.id]` 读回同一张卡。`family.js` 未改动：`readSave`/`readFamily`/`serializeFamily` 原样透传顶层 `constellations`，`exportPlaySave` 按显式字段投影，因此会去掉该字段。旧档升级时不预先写入空收藏，收藏在首张卡时写入，读取时用 `normalizeStarAlbum` 视作空收藏。这一点与原候选不同：原候选在 `readFamily` 中补空收藏，需要静态引入星座模块，与上面第 1、2 点冲突。

**规则对照。**

- BR-01：4×4、6×6、9×9 首次有效结算发一张。普通积分不变，无十题门槛、恐龙额度或随卡加分。旧盘已结算不补送。未完成、错误填满、换题或退出都不触发 `awardCompletion`，所以不发卡。
- BR-02：12 张等概率（`chooseStarCard` 取模）。`draws[roundId]` 幂等。两个标签同时结算时，v11 的写锁让后到的标签在 `refreshFromStorage` 发现棋盘已变，不再执行，因此只发一张，两个标签都读回同一张。重复只加张数。锁定、已收集、重复都有状态文字。抽卡弹窗关闭后焦点回到棋盘格（胜利后数字键禁用）。图鉴关闭后焦点回到「星座」按钮。
- BR-03：v11 合成旧档升级后，积分余额、兑换流水、礼物、贴纸计数字段、恐龙图鉴、家长 PIN 与限额、五款进度与限次都不变，只新增 `constellations` 收藏和结算标记。单测与无头都有断言。
- BR-04/05：同原候选。卡面、科普、神话、来源与授权链接不变。没有新探针、上传、付费或行为采集。

**入口与样式。** 「星座」按钮位于顶栏「贴纸册」之后。`lobby-host.js` 与 `dino-view.js` 的顶栏可见性列表加入该按钮，所以它只在数独路由显示。`style.css` 用 `#star-album-open:not([data-ready])` 隐藏未就绪的按钮，私库壳和模块加载失败时都不显示。两个星座弹窗包在 `<div class="star-dialogs">` 中。原因是 `star-cards.css` 中有 `body:has(> .constellation-ui)` 规则，原本为独立预览页设计，原候选中这条规则命中游戏页，把整页背景染成深蓝。包裹后 `star-cards.css` 仍与候选逐字节一致，页面背景恢复 v11 原色（无头断言）。顶栏不需要移植原候选的 ≤640px 断点改动，因为 v11 已在 ≤700px 改为换行布局，实测五种竖屏宽度下顶栏高度和棋盘位置与 v11 完全一致（`layout-compare.txt`）。

**公开离线。** 按 [NX-01 公开入口与断网续玩](public-offline-external.md) 的规则，`games-common.js` 新增 `PUBLIC_STAR_ASSETS`（3 个模块/样式与 12 张 WebP），并入精确预取清单，缓存从 v3 升到 v4，共 118 项（v11 为 103 项）。清单直接列出卡 ID，不引入 `star-album.js`，原因同上：私库壳和 Edge 包也带 `games-common.js`。`cards.json` 和 `source/D3-CELESTIAL-LICENSE.txt` 不进预取清单，运行时不读取它们。断网时详情里的「授权说明」链接打不开，游戏、抽卡与卡面不受影响。若星座模块加载失败（只可能发生在首次联网未完成时），数独照常结算，不显示「星座」按钮。结算时写下的待发标记留在存档里，下次模块加载成功后补发。

## 独立评审修复

独立评审（Codex GPT-6.2 Sol）在 `7785c53` 上提出三项阻断。三项都已转为仓库内回归 `scripts/star-cards-v11-regressions.mjs`（WebKit、竖屏触控、自带 loopback 源站、合成存档）。

**确认方法。** 用 `git archive 7785c53 dist` 解出旧版，以 `STAR_DIST=<旧 dist>` 运行同一脚本，三项都失败，失败原因与评审一致（日志 `star-cards-v11-regressions-7785c53.txt`）：

- startup：棋盘等待星座模块。
- quota：`{"draws":0,"dialogOpen":true,"warning":true}`。
- focus：无关的跨标签保存后焦点落到 BODY。

修复后用同一脚本运行，三项全部通过（`star-cards-v11-regressions.txt`）。评审原始复现脚本也在修复版上复跑：

- `review-startup`：通过。
- `review-quota`、`review-focus`：在等待出错状态（弹卡、焦点落到 BODY）时超时。这两个脚本先等出错状态出现再断言，超时说明出错状态不再出现。

**1. 启动不再等待星座模块。** 原实现在 `game.js` 顶层 `await` 星座模块，模块慢时棋盘和大厅都不初始化。现在 `starsLoading.then(...)` 在后台挂载图鉴，棋盘、大厅与 `showActiveRound` 照常执行。模块就绪前结算的处理如下：

- `applyMove` 在保存积分的同一次 `save()` 中写入 `constellations.pending: [roundId]`。这是一个新对象，不改动原收藏。
- 模块就绪后，`settlePendingStars()` 在 v11 写锁内运行：先 `refreshFromStorage`，再确认存储快照与 `rawSave` 一致，然后对每个待发回合调用 `settleStarDraw`，并在同一次 `save()` 中写入。
- 待发回合必须已在 `completed` 中。`settleStarDraw` 经 `normalizeStarAlbum` 去掉 `pending` 字段，`draws[roundId]` 保证同一回合只发一次。保存失败时回滚到写前收藏，标记保留。
- 补发后，若当前回合正是这一回合、数独页可见且没有其他弹窗，就弹出抽卡窗口；否则只写入图鉴，并刷新状态文字。
- 模块已就绪时再结算，会把之前积压的待发回合与本回合放进同一次保存，避免 `normalizeStarAlbum` 丢掉旧标记。
- 跨标签收到带待发标记的存档时，已加载模块的标签负责补发。两个标签同时补发时由写锁和快照比对保证只写一次。
- 私库壳不加载模块，也不写标记。`exportPlaySave` 的投影本来就去掉整个 `constellations`，所以标记同样不会进入导出、账号同步或私库事件（新增单测覆盖）。

选择标记而不是在内存里排队，是为了让「模块未就绪时刷新或关页」也不丢卡：标记与积分同一次落盘，任何一次后续加载都能补发。

回归 startup：

- 服务器挂起 `star-album.js`。750 ms 内 `#board` 已有 `puzzleId`，「星座」按钮仍隐藏。
- 挂起期间完成一题：存档只有 `{ pending: [roundId] }`，不弹卡。
- 挂起中刷新，再放行模块：弹出「新发现」，`draws` 只有该回合，`pending` 消失，总张数为 1。
- 再刷新只回放同一张卡，不再弹窗。

**2. 保存失败不弹卡。** `applyMove` 在结算前记下 `albumBefore`。`save()` 失败时把 `game.constellations` 恢复为写前对象，丢弃本次抽卡，并沿用 v11 的 `#save-warning` 提示，不打开弹窗。同时在内存中记一个待发标记。v11 失败时把积分留在内存里，下一次成功保存会把积分一并写入；标记跟着积分一起落盘，再由 `settlePendingStars` 补发。这样卡只跟随已落盘的积分出现，既不提前出现，也不会丢。

回归 quota：

- 最后一格写入时 `setItem` 对家庭存档键抛出 `QuotaExceededError`。断言 `{"draws":0,"dialogOpen":false,"warning":true}`，持久化存档与写前完全一致。
- 恢复 `setItem` 后点「换一题」：积分与卡在同一次成功保存后落盘，只有 1 张，没有残留标记。
- 另开一个上下文，写失败后直接刷新：没有积分，也没有卡。

**3. 跨标签同步保留图鉴焦点。** 修复分两处：

- `refreshFamilyView` 在 `refreshFromStorage` 前后比较 `JSON.stringify(game.constellations)`，只有星座数据实际变化时才调用 `starView.refresh()`。
- `star-view.js` 的 `renderGrid` 改为首次渲染时建好 12 个卡片按钮（带 `data-card-id`），之后只原地更新 `data-state`、状态文字、图片 `alt` 与 `data-locked`。点击处理在点击时读取当前收藏，不再捕获渲染时的张数。

卡片节点不再重建，焦点和详情弹窗记录的 `detailOpener` 都保持有效。详情弹窗内容不随同步改写，打开中不会被打断。

回归 focus：

- 聚焦已收集卡片后，另一标签写入无关字段：焦点仍在同一节点（以节点上的 JS 标记核对）。
- 另一标签新增一张卡：进度变为 2/12，新卡显示已收集，焦点不动。
- 详情打开时另一标签再新增一张：进度 3/12，详情保持打开，焦点仍在关闭按钮；关闭后回到原卡片节点。

## 复审修复

复审（Codex GPT-6.2 Sol）在 `2094207` 上确认原三项阻断已经通过，同时在待发补卡路径上提出两项新阻断。两项都并入 `scripts/star-cards-v11-regressions.mjs`，用例为 `pendingPeer` 和 `pendingRead`。共用的前置步骤是：挂起星座模块，完成一题，存档里只有 `{ pending: [roundId] }`。

**确认方法。** 用 `git archive 2094207 dist` 解出旧版，以 `STAR_DIST` 运行同一脚本，新增两项都失败，原三项仍通过（`star-cards-v11-regressions-2094207.txt`）：

- `pendingPeer`：落败标签的状态只有积分，没有卡名。
- `pendingRead`：页面抛出未处理的 `SecurityError: synthetic read failure`。

修复版五项全部通过（`star-cards-v11-regressions.txt`）。`pendingPeer` 与 `pendingRead` 又单独连跑 4 次，全部通过。复审原始脚本 `review-pending-peer`、`review-pending-read` 在修复版上也都通过。

**4. 落败标签读回同一张卡。** 原因：两个标签竞争补发同一待发标记，只有写入胜出的标签更新胜利文案。另一个标签收到同步时，棋盘没变，`refreshFromStorage` 直接返回，`refreshFamilyView` 只刷新图鉴，于是这个标签只显示积分。

修复：新增 `replayPeerStar(albumBefore)`，在以下两处调用：

- `refreshFamilyView` 检测到星座数据变化时。
- `settlePendingStars` 在写锁内执行 `refreshFromStorage` 之后。这一处覆盖了同步事件晚于本标签读取存档的情况。

触发条件：当前可见回合已结算，同步前收藏里没有该回合的抽卡，同步后有。满足时只调用 `say(victoryMessage(round))`，文案与胜出方逐字相同。这个函数不记账、不写存档，也不弹抽卡窗口，所以不会打断正在看的图鉴、详情或其他游戏，抽卡窗口仍只在写入方弹出。

回归 `pendingPeer`：

- 两个标签都挂载星座模块，并把写锁请求延迟 750 ms，制造竞争。
- 断言存档只有 1 张卡、没有残留标记，两个标签的状态文字完全一致且都含同一卡名，两个标签中恰好只有一个抽卡窗口打开。

**5. 补发读取失败不再抛出。** 原因：已有待发标记时，若 `localStorage.getItem` 抛出 `SecurityError`，`refreshFromStorage` 接住了第一次读取（按 v11 语义显示存档提示并返回），但补发中的第二次 `loadSnapshot()` 没有兜底。三个调用点都不等待返回的 promise：`save()` 的 microtask、`refreshFamilyView`、模块加载回调。异常因此成为未处理的 rejection。

修复：

- 第二次读取包在 `try` 中。失败时显示 v11 的 `#save-warning` 并结束本次补发，内存与存档中的待发标记都保留。
- `settlePendingStars` 返回的 promise 末尾统一 `.catch`，失败时同样显示存档提示，所以所有不等待它的调用点都不会产生未处理异常。

回归 `pendingRead`：

- 放行模块前，让家庭存档键的 `getItem` 抛出 `SecurityError`。断言没有页面错误，存档仍为 `{ pending: [roundId] }`，不弹窗，显示存档提示。
- 恢复读取后点「换一题」：下一次成功保存补发这张卡，只有 1 张，标记被清除。

**与候选的差异。** `dist/star-view.js` 不再与候选逐字节一致。候选 sha256 为 `d5903617c45005cffdc0ab5682c57e50d9f717877398d9e625be25b724726b8a`，v11 版为 `98d17cc3a7962ff2cc4611d09f028f1fce97bc043a95bf65c297f9bc9db3dd57`，只改了 `renderGrid`，原因见第 3 项。卡面、文字与样式不变，`cards.json`、12 张 WebP、`star-album.js`、`star-cards.css`、授权文件仍与候选逐字节一致。测试的 sha 表把 `star-view.js` 单列为 v11 值。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `dist/game.js` | 公开版后台加载星座模块并注入样式，不阻塞启动；首次结算抽卡，保存成功后才弹卡，失败回滚；模块未就绪时写待发标记并补发（补发读取兜底、不产生未处理异常；他页补发后本页胜利文案读回同一张卡）；胜利文案附带卡名；跨标签只在星座数据变化时刷新图鉴 |
| `dist/index.html` | 顶栏「星座」按钮；包裹后的图鉴与卡片弹窗 |
| `dist/style.css` | 未就绪时隐藏「星座」按钮 |
| `dist/lobby-host.js`、`dist/dino-view.js` | 顶栏按路由显示列表加入 `star-album-open` |
| `dist/games-common.js` | `PUBLIC_STAR_ASSETS` 进入公开预取清单，缓存 v4 |
| `dist/family.js` | 未改动（理由见上文） |
| `dist/star-album.js`、`dist/star-cards.css`、`dist/media/constellations/*`、`dist/source/D3-CELESTIAL-LICENSE.txt` | 与候选逐字节一致 |
| `dist/star-view.js` | 仅 `renderGrid` 改为卡片节点建一次、原地更新（与候选的差异见上文） |
| `tests/star-album.test.js` | 候选单测；两项旧档用例改为 v11 语义（首张卡时写入收藏） |
| `tests/star-cards-v11.test.js` | 素材 sha256（`star-view.js` 单列 v11 值）、预取清单、私库/Edge 隔离、导出/导入/账号同步/事件契约不外传、v11 旧档升级只多星座字段、待发标记随存档保留且被抽卡消费 |
| `scripts/star-cards-v11-browser-check.mjs` | 本单 WebKit 竖屏触控走查（见下文） |
| `scripts/star-cards-v11-regressions.mjs` | 独立评审三项阻断的 WebKit 回归（startup / quota / focus） |
| `scripts/star-cards-browser-check.mjs` | 候选脚本；改为直接进入 `#sudoku` |
| `scripts/star-dialog.mjs` | 与候选逐字节一致 |
| `scripts/browser-check.mjs`、`scripts/dino-browser-check.mjs` | 并入候选的抽卡弹窗关闭钩子 |
| `scripts/public-offline-browser.mjs` | 缓存 v4、118 项、12 张星座图；断网完成数独时断言抽卡弹窗与卡面可显示 |
| `scripts/public-offline-route-probe.mjs` | 两种路由形态下的公开离线就绪探针 |
| `README.md`、`docs/public-offline-external.md` | 玩法说明、复跑命令、缓存版本记录 |

## 素材 sha256 对照

除 `dist/star-view.js` 外，下列文件的 sha256 与 `git show acf7ff2c:<path>` 逐一相同，`tests/star-cards-v11.test.js` 每次 `npm test` 都会复核。`dist/star-view.js` 一行是候选值；v11 版为 `98d17cc3a7962ff2cc4611d09f028f1fce97bc043a95bf65c297f9bc9db3dd57`，测试按 v11 值复核。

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

`npm test`：125 项，118 通过，7 跳过，0 失败（`npm-test.txt`）。7 项跳过都需要一次性本地 PostgreSQL 集群，与 v11 基线相同（基线 109 项，102 通过，7 跳过）。新增 16 项全部通过。

下表为评审修复后的复跑结果，日志在 `runs/`，汇总在 `runs/summary-fix.txt`。复审修复只改了 `game.js` 的补发路径，之后复跑了 `npm test`（结果同上）、`star-cards-v11-regressions`、`star-cards-v11-browser-check`、`public-offline-browser` 双引擎与 `lobby-browser-check`，全部通过（`runs/summary-reaudit.txt`）。

无头浏览器脚本用 Playwright 1.57 全局安装（WebKit 26.4，私库脚本用 Chromium），只连 loopback 源站与内存 SQLite 私库，不连 Supabase。对照组在 `/tmp` 下的基线克隆中运行同一脚本。日志在 `runs/`，基线日志在 `runs/v11-baseline/`。

| 脚本 | 集成版 | v11 基线 | 结论 |
| --- | --- | --- | --- |
| `star-cards-v11-browser-check` | 通过 | 不适用 | 本单 |
| `star-cards-v11-regressions` | 五项通过（`7785c53` 上原三项失败，`2094207` 上新两项失败） | 不适用 | 评审与复审修复 |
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
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-v11-regressions.mjs
# 对照旧提交：git archive 7785c53 dist | tar -x -C /tmp/old && STAR_DIST=/tmp/old/dist/ STAR_LABEL=7785c53 …（同上，预期 startup/quota/focus 与两项待发用例失败）
# 对照 2094207：同样解出后以 STAR_LABEL=2094207 运行，预期只有 pendingPeer、pendingRead 失败；STAR_REGRESSION=pendingPeer,pendingRead 可只跑这两项
SUDOKU_URL=http://127.0.0.1:8765/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-browser-check.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs
PUBLIC_OFFLINE_BROWSER=webkit PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-route-probe.mjs
```

`star-cards-v11-browser-check` 自带 loopback 源站，并模拟 307 路由形态。私库脚本中，用 `await import(...)` 加载 Playwright 的那些需要可解析的 `playwright` 包（本机用 gitignore 的 `node_modules` 软链），运行时不要设置 `PLAYWRIGHT_MODULE`。全部只用合成资料，不需要外网预览。

## 在服基线变更时的再验条件

v12 及以后改动下列文件时，需复跑对应项目：

- `dist/family.js`、`dist/progress.js`（存档形状、`readSave` 字段透传、`exportPlaySave` 投影）：`npm test`（重点是 `star-cards-v11` 的导出/导入、账号同步与旧档升级用例）和 `star-cards-v11-browser-check`。若投影改为透传未知字段，或 `readFamily` 改为白名单重建，必须重新确认星座收藏既不丢失也不外传。
- `dist/game.js`（`applyMove`、`awardCompletion` 调用、`save()` 失败路径与 `#save-warning`、`refreshFromStorage`、`refreshFamilyView`、写锁、启动顺序、`victoryMessage`）：`star-cards-v11-browser-check`（结算、错误填满、刷新、跨标签）、`star-cards-v11-regressions`（启动不等模块、待发补发、写失败不弹卡、跨标签焦点、竞争补发两标签文案一致、补发读失败不抛出）、`public-offline-browser` 双引擎、`lobby-browser-check`。注意以下约束：

- 顶层不可再 `await` 星座模块。
- `updateFamily` 不比较 `constellations`，星座写入不能改走它。
- `settlePendingStars` 必须保持不 reject，内部读取存储都要兜底。
- `refreshFromStorage` 若改为在只有星座字段变化时也重绘回合，需要重新确认 `replayPeerStar` 不会重复播报。
- `dist/star-view.js`：`star-cards-v11-regressions` 的 focus 用例与 `star-cards-v11-browser-check`；改动后同步更新测试中的 v11 sha。`renderGrid` 必须继续原地更新卡片节点。
- `dist/index.html`（顶栏、弹窗结构、CSP）：`star-cards-v11-browser-check`（入口可见性、背景色断言、同源请求）、布局对照、`private-browser-check`（私库壳由该 HTML 生成）。弹窗不可再变回 `body` 的直接子元素。CSP 必须继续允许同源 `style-src` 与 `img-src`。
- `dist/style.css`：`star-cards-v11-browser-check` 截图、布局对照，以及 `#star-album-open:not([data-ready])` 规则是否仍然存在。
- `dist/lobby-host.js`、`dist/dino-view.js`（顶栏按路由显示列表）：`star-cards-v11-browser-check` 的五入口步骤。
- `dist/games-common.js`（公开 Service Worker）：递增缓存版本并核对 `PUBLIC_STAR_ASSETS`，复跑 `npm test`、`public-offline-browser` 双引擎与 `public-offline-route-probe`。
- `private/play-assets.js`、`private/offline-worker.js`、`private/server.js`、`scripts/stage-supabase-direct.mjs`（私库白名单）：`npm test`（私库隔离用例）、`private-browser-check`、`private-offline-resume-browser`。若私库将来也要启用星座，需要另开工单，同时评估白名单、Edge 包与同步投影。
- 新增或替换卡片与素材：更新 `star-album.js`、`PUBLIC_STAR_ASSETS`、测试中的 sha256 表并递增缓存版本。
