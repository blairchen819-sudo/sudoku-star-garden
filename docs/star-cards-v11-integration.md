# 星座集卡 v11 集成（W2-261206-19B4E082 / EDU-STAR-CARDS-1206-01）

基线为五款公开站 v11 提交 `efc7c4a15d8379261d33885d5e932b840c0f2e8d`。卡片、素材与实现取自已验收候选 `acf7ff2c249092598455489d42d6444a531afea9`，候选工作树只读。本单只在 `feat/edu-star-cards-v11-integration-1206` 做本地提交，没有推送、Sites 发布或访问权限变更。

首次集成提交为 `7785c530d841d8d1f608fc60a29619f24423a24a`。独立评审在该提交上提出三项阻断，修复提交为 `2094207a06e3ddb2998a06949bf320ac830fb1bc`，见「独立评审修复」。复审确认这三项已通过，但又在待发补卡路径上提出两项新阻断，修复提交为 `cfc309fef671eaa714a652840b078f62b44e3a01`，见「复审修复」。之后先以 `--no-ff` 合并 Sites v12 源 `e03640d7f1f968ca7aeab5ee81619082afdf2034`（合并提交 `7b647c0abf28f62406b3a3ac9298b1120461d30a`，见「合并线上 v12」）。线上随后升到 Sites v13，于是又以 `--no-ff` 合并 v13 源 `8f305a6d20aa646c54e97c00f4c8a78c5e0042d4`（合并提交 `14d64fb39c80c4e37d4de135d2be9b1486851cc0`，见「合并线上 v13」）。线上再升到 Sites v14 后，以 `--no-ff` 合并 v14 源 `6240dd68cc98b863f01d49e1ce3e2f02c365adba`（合并提交 `39858acfcf98c99bc94ab157f9ef8fb662c4f97e`，见「合并线上 v14」）。独立复审又在合并提交上发现两个标签同时完成同一题时会各弹一张卡，于是在其上补了一个提交：卡由浏览器 IndexedDB 中的权威种子按轮次决定，两个标签即使读到旧存档（含没有种子的旧存档）也算出同一张卡，见「双标签同时完成同一题」。当前基线为 v14，公开缓存为 v7。

## 方案

同一套 Edna 12 张卡（schemaVersion 1，collectionId `star-sudoku-constellations`，ID 为 ori、cas、cru、uma、umi、cyg、lyr、aql、sco、tau、gem、leo）接入 v11 数独。图鉴、详情和抽卡弹窗独立于恐龙图鉴。中英科普与神话分段显示。

**只在公开版加载。** `game.js` 在非私库模式下动态加载 `star-album.js` 与 `star-view.js`，并注入 `star-cards.css`。私库壳（`globalThis.syntheticGame`）不加载这些文件。原因有三点：

1. 私库离线壳的精确清单 `private/play-assets.js` 不含星座文件。若 `game.js` 或 `family.js` 静态引入星座模块，私库断网时模块图加载失败，整个游戏无法打开。
2. `scripts/stage-supabase-direct.mjs` 只把 `playAssets` 里的 JS 复制给 Edge 函数。`family.js` 若引入 `star-album.js`，Edge 包会缺少该文件。
3. 默认不扩大私库面。私库白名单、离线 worker 与 Edge 暂存脚本都没有改动。

**存档与结算。** 数独首次有效结算（`awardCompletion` 返回真）时，`settleStarDraw(game, round.id)` 与积分写入同一次 `save()`，保存成功后才弹卡。星座模块还没加载完时，同一次保存改为写入待发标记 `constellations.pending`，模块就绪后再补发（见「独立评审修复」）。`draws[roundId]` 保证幂等。刷新、跨标签同步和重载后的状态文字都从 `draws[round.id]` 读回同一张卡。`family.js` 未改动：`readSave`/`readFamily`/`serializeFamily` 原样透传顶层 `constellations`，`exportPlaySave` 按显式字段投影，因此会去掉该字段。旧档升级时不预先写入空收藏，收藏在首张卡时写入，读取时用 `normalizeStarAlbum` 视作空收藏。这一点与原候选不同：原候选在 `readFamily` 中补空收藏，需要静态引入星座模块，与上面第 1、2 点冲突。

**规则对照。**

- BR-01：4×4、6×6、9×9 首次有效结算发一张。普通积分不变，无十题门槛、恐龙额度或随卡加分。旧盘已结算不补送。未完成、错误填满、换题或退出都不触发 `awardCompletion`，所以不发卡。
- BR-02：12 张近似等概率（候选为 `chooseStarCard` 取模；现为种子哈希取模，口径见「双标签同时完成同一题」）。`draws[roundId]` 幂等。两个标签同时结算时，v11 的写锁让后到的标签在 `refreshFromStorage` 发现棋盘已变，不再执行，因此只发一张，两个标签都读回同一张。重复只加张数。锁定、已收集、重复都有状态文字。抽卡弹窗关闭后焦点回到棋盘格（胜利后数字键禁用）。图鉴关闭后焦点回到「星座」按钮。
- BR-03：v11 合成旧档升级后，积分余额、兑换流水、礼物、贴纸计数字段、恐龙图鉴、家长 PIN 与限额、五款进度与限次都不变，只新增 `constellations` 收藏和结算标记。单测与无头都有断言。
- BR-04/05：同原候选。卡面、科普、神话、来源与授权链接不变。没有新探针、上传、付费或行为采集。

**入口与样式。** 「星座」按钮位于顶栏「贴纸册」之后。`lobby-host.js` 与 `dino-view.js` 的顶栏可见性列表加入该按钮，所以它只在数独路由显示。`style.css` 用 `#star-album-open:not([data-ready])` 隐藏未就绪的按钮，私库壳和模块加载失败时都不显示。两个星座弹窗包在 `<div class="star-dialogs">` 中。原因是 `star-cards.css` 中有 `body:has(> .constellation-ui)` 规则，原本为独立预览页设计，原候选中这条规则命中游戏页，把整页背景染成深蓝。包裹后 `star-cards.css` 仍与候选逐字节一致，页面背景恢复 v11 原色（无头断言）。顶栏不需要移植原候选的 ≤640px 断点改动，因为 v11 已在 ≤700px 改为换行布局，实测五种竖屏宽度下顶栏高度和棋盘位置与 v11 完全一致（`layout-compare.txt`）。

**公开离线。** 按 [NX-01 公开入口与断网续玩](public-offline-external.md) 的规则，`games-common.js` 新增 `PUBLIC_STAR_ASSETS`（3 个模块/样式与 12 张 WebP），并入精确预取清单。合并 v14 后缓存为 v7，共 118 项：v14 的 103 项（离线壳按根地址 `/` 缓存）加 15 项星座资源（见「合并线上 v12」「合并线上 v13」「合并线上 v14」）。清单直接列出卡 ID，不引入 `star-album.js`，原因同上：私库壳和 Edge 包也带 `games-common.js`。`cards.json` 和 `source/D3-CELESTIAL-LICENSE.txt` 不进预取清单，运行时不读取它们。断网时详情里的「授权说明」链接打不开，游戏、抽卡与卡面不受影响。若星座模块加载失败（只可能发生在首次联网未完成时），数独照常结算，不显示「星座」按钮。结算时写下的待发标记留在存档里，下次模块加载成功后补发。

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

## 合并线上 v12

本节记录 v12 合并时的状态。其后合并 v13 时，缓存再升到 v6，升级用例也随之调整，见「合并线上 v13」。

**背景。** 公开站当前为 Sites v12，源提交 `e03640d7f1f968ca7aeab5ee81619082afdf2034`。它是 v11 `efc7c4a` 之上的单个提交「Cache the public offline shell at canonical root instead of index.html.」，只改了 `dist/games-common.js` 和 `scripts/public-offline-browser.mjs`，两个文件都与本分支相交。本分支用 `git merge --no-ff` 合并 v12，没有 rebase，`7785c53`、`2094207`、`cfc309f` 原样保留为祖先。

**`dist/games-common.js`。** Git 自动合并，没有文本冲突，但缓存版本需要人工决定：

- 保留 v12 的全部修复：离线壳按 `new URL('', scope)`（即 `/`）预取与提供，不再预取 `index.html`；Content-Type 规整；根入口按 HTML 校验并检查入口标记；安装成功后 `skipWaiting`。
- 15 项 `PUBLIC_STAR_ASSETS` 并入 v12 清单。
- 缓存版本：v12 现值为 `v4`（103 项，无星座）；本分支合并前也叫 `v4`（118 项，仍预取 `index.html`）。两者同名但内容不同，所以合并后升为 `v5`，共 118 项。
- 清单逐项核对：`npm test` 检查每个星座资源都存在且非空；public-offline 两种引擎都实测 118 项全部写入缓存，包含 `/`，不含 `/index.html`。
- v12 与 v11 的旧缓存在 v5 激活时按同作用域前缀清理。

**`scripts/public-offline-browser.mjs`。** 一处文本冲突，处理如下：

- 冲突块改用 v12 的 `assertCanonicalCache`，期望值改为 v5、118 项、包含 `/`、不含 `/index.html`、12 张星座图，以及 `star-album.js`、`star-view.js`、`star-cards.css`。
- 本分支的离线星座检查保留在离线完成数独的步骤中，并新增一项断言：离线页面的 `star-cards.css` 已应用（有规则），`star-album.js` 和 `star-view.js` 已加载。
- v12 新增的 `--sites-307` 场景全部保留：真实 HTTP `/index.html` 307→`/`、四种非法根入口或重定向资源拒绝安装、v3 在 307 下拒绝安装。
- v12 的 v3→v4 升级用例泛化为 `assertUpgrade(version)`。`PUBLIC_OFFLINE_V3_WORKER`（v11 worker）与新增的 `PUBLIC_OFFLINE_V4_WORKER`（线上 v12 worker）分别验证 v3→v5 和 v4→v5：打开中的页面被新 worker 接管、旧缓存清除、合成旧档断网续玩。其中 v4→v5 是线上用户实际会经历的升级。

**其他随合并更新的文件。** `tests/star-cards-v11.test.js` 断言缓存为 v5、清单首项为 `''`、不再含 `'index.html'`。`docs/public-offline-external.md` 补充 v12 与 v5 的说明。

**祖先验证**（合并提交上执行）：

```sh
git merge-base --is-ancestor e03640d7f1f968ca7aeab5ee81619082afdf2034 HEAD   # 0
git merge-base --is-ancestor 2094207a06e3ddb2998a06949bf320ac830fb1bc HEAD   # 0
git merge-base --is-ancestor cfc309fef671eaa714a652840b078f62b44e3a01 HEAD   # 0
git merge-base --is-ancestor 7785c530d841d8d1f608fc60a29619f24423a24a HEAD   # 0
git diff --quiet e03640d HEAD -- private supabase dist/family.js             # 0（无差异）
```

**路由形态。** 线上 `/` 返回 200，`/index.html` 307 到 `/`。`public-offline-browser.mjs --sites-307` 用自带的 loopback 源站复现这一形态，Chromium 与 WebKit 都完成五款离线续玩、星座卡图/CSS/JS 离线可用，并达成「离线游戏文件已就绪」。`public-offline-route-probe` 在两种形态下都得到 `star-garden-offline-v5=118`、`ready: true`，没有向 `/index.html` 发出预取（`route-offline-probe-v12-merge.txt`）。

## 合并线上 v13

本节记录 v13 合并时的状态。其后合并 v14 时，缓存再升到 v7，见「合并线上 v14」。

**背景。** 线上为 Sites 第 13 版，源提交 `8f305a6d20aa646c54e97c00f4c8a78c5e0042d4`，其祖先包含 v12 `e03640d`。它只有一个提交「Sudoku board: fill on open, hand-entry colors, clear hand entries」，内容如下：

- 去掉「开始这题」按钮，第一次填数才占用当天开局；被限次或暂停时显示 `#sudoku-blocked` 提示。
- 手填格与题目格使用不同底色。
- 新增「清空手填」，可以一键撤销恢复。
- 撤销按批次恢复。
- 公开缓存升到 v5，清单不变。

v12 已经在本分支上合并完成（`7b647c0`），所以在它之上直接 `git merge --no-ff 8f305a6`，没有 abort，也没有 rebase。合并提交的父提交为 `7b647c0` 与 `8f305a6`。

**冲突处理。**

- `README.md`：浏览器验收命令同时列出 v13 的 `board-ux-browser-check` 与本分支的两个星座脚本，并保留 v13 的棋盘验收链接与本分支的星座文档链接。
- `dist/games-common.js`：两边都把同一行改成 `v5`，Git 视为相同改动，没有标出冲突。线上已是 v5，本分支手动升到 **v6**。相对 v13，本分支只多出 `PUBLIC_STAR_ASSETS` 15 项和 v5→v6。v13 的全部清单项与根地址 `''` 缓存都保留，共 118 项，逐项存在（`npm test` 检查文件，public-offline 实测 118 项写入）。
- `scripts/public-offline-browser.mjs`：v13 把升级用例改成单个旧版本，可以用 `PUBLIC_OFFLINE_LEGACY_DIST` 提供完整旧版 dist，并从 worker 自动识别旧缓存版本。合并时保留这个设计，同时保留本分支一次验证多个旧版本的能力：
  - `PUBLIC_OFFLINE_V3_WORKER`（v11）、`PUBLIC_OFFLINE_V4_WORKER`（v12）、`PUBLIC_OFFLINE_LEGACY_DIST`（线上 v13 完整 dist，v5）依次升级到 v6。
  - `currentVersion` 改为 `v6`，`assertCanonicalCache` 期望 118 项含星座资源。
  - v13 用 `#sudoku-start` 判断旧 dist 已安装。v13 本身已没有这个按钮，所以改用「没有 `#star-album-open`」作为不带星座的旧版标记。
  - v13 新增的断网续玩断言全部保留：没有开始按钮、手填格有底色、「清空手填」可用。
- 语义复核：`dist/game.js` 相对 v13 只多出星座代码，包括异步加载、首次结算发卡、待发标记与补发、保存失败回滚、`replayPeerStar`、胜利文案。v13 的以下行为原样保留：
  - `queueBoardAction` 第一次编辑时占用开局，以及 `sudokuBlock`/`syncSudokuAccess`。
  - 「清空手填」与批次撤销。
  - 私库多格事件。

  `dist/index.html` 与 `dist/style.css` 相对 v13 只多出星座按钮、弹窗和未就绪隐藏规则。`dist/progress.js` 与 `private/sudoku-observation.js` 直接采用 v13，没有另外改动。
- 本分支脚本随 v13 调整：`star-cards-v11-browser-check` 删除跨标签步骤中对已移除的 `#sudoku-start` 的点击。`star-cards-v11-regressions` 新增 `boardTools` 用例，验证星座待发期间换题、清空手填与撤销不发卡、不丢标记；模块加载后为先前那一题补发一张卡且不弹窗，之后再清空、撤销也不会多发。

**清空、撤销、换题与发卡的关系。** 发卡只在 `awardCompletion` 返回真时发生，也就是一题第一次被正确填满时，与 v11、v13 的积分规则一致。

- 「清空手填」只清除非题目格，不可能使棋盘填满，因此不会发卡。
- 撤销在过关后被禁用。过关前撤销恰好使棋盘正确填满的情况，按 v13 规则正常结算积分，卡随积分发出。
- 换题不改动 `constellations`，待发标记跟随已完成的回合 ID，不受当前棋盘影响。

**祖先验证**（合并提交上执行）：

```sh
git merge-base --is-ancestor 8f305a6d20aa646c54e97c00f4c8a78c5e0042d4 HEAD   # 0
git merge-base --is-ancestor e03640d7f1f968ca7aeab5ee81619082afdf2034 HEAD   # 0
git merge-base --is-ancestor cfc309fef671eaa714a652840b078f62b44e3a01 HEAD   # 0
git merge-base --is-ancestor 2094207a06e3ddb2998a06949bf320ac830fb1bc HEAD   # 0
git merge-base --is-ancestor 7785c530d841d8d1f608fc60a29619f24423a24a HEAD   # 0
git diff --quiet 8f305a6 HEAD -- private supabase dist/family.js dist/progress.js   # 0（无差异）
```

**路由形态与升级。** `public-offline-browser --sites-307` 在 Chromium 与 WebKit 上验证了以下内容（`runs/v13-merge/public-offline-*-sites-307.log`）：

- 真实 HTTP `/index.html` 307→`/`，`/` 返回 200。
- 五款离线续玩，星座卡图、CSS、JS 离线可用，离线就绪。
- v3、v4 和完整 v13 dist（v5）都升级到 v6：打开中的页面被接管，旧缓存清除，合成旧档断网续玩。

`public-offline-route-probe` 在两种引擎、两种形态下都得到 `star-garden-offline-v6=118`、`ready: true`。

## 合并线上 v14

**背景。** 线上为 Sites 第 14 版，源提交 `6240dd68cc98b863f01d49e1ce3e2f02c365adba`。它是 v13 `8f305a6` 之上的单个提交「Sudoku board: keep the completed hand-entry tint after reload」，改动如下：

- 完成题的浅绿手填底色从 `.victory .cell.filled` 改挂到 `.board.complete .cell.filled`。
- `render()` 每次按 `award` 同步 `complete` 类，`renderNoRound()` 清除它。所以刷新、切换档位和离线续玩后，完成题仍是绿底；欢呼动画只在通关当下播放。
- 公开缓存升到 v6，清单不变。

本分支（`14d64fb`）与 v14 的共同祖先是 `8f305a6`，两边缓存都叫 v6，但内容不同：v14 是 103 项，本分支是 118 项。直接沿用 v6 会让已装 v14 的设备不更新缓存，还会在同一缓存键下混装两套资源。因此在 `14d64fb` 之上 `git merge --no-ff 6240dd6`，并把缓存升到 v7。合并提交的父提交为 `14d64fb` 与 `6240dd6`。

**冲突处理。**

- `dist/games-common.js`：两边都把版本行改成 `v6`，Git 静默自动合并。合并后手动改为 **v7**。清单仍是 118 项：v14 的全部 103 项（含根 `''`，不含 `index.html`）加 `PUBLIC_STAR_ASSETS` 15 项，逐项存在。
- `scripts/public-offline-browser.mjs`（唯一的文本冲突）：
  - 保留本分支依次验证多个旧版本的设计。`PUBLIC_OFFLINE_LEGACY_DIST` 改为可以用 `:` 分隔列出多个完整旧版 dist，从旧到新排列。本次的升级链是 v3 worker、v4 worker、v13 完整 dist（v5）、v14 完整 dist（v6），依次升到 v7。
  - 采用 v14 判断旧版是否已安装的写法：比较缓存里的 `/game.js` 与该旧版 dist 的 `game.js`，逐字节相同才算装好。同时保留「旧缓存不含星座资源」的断言。
  - 新增一条断言：升级后断网打开的页面必须有 `#star-album-open`，确认它来自新缓存，而不是旧文档。
  - `currentVersion` 改为 `v7`。
- `dist/game.js`、`dist/style.css` 自动合并，相对 v14 只多出星座代码和未就绪隐藏规则。星座逻辑不依赖 `.victory` 类，所以 v14 改挂绿底不影响抽卡。v14 的 `complete` 同步与星座的以下逻辑共存：首次结算发卡、待发补发、写失败回滚、`replayPeerStar`、`boardTools` 用例所覆盖的清空/撤销/换题。
- `dist/progress.js`、`dist/family.js`、`private/`、`supabase/`、`package.json` 与 v14 完全一致。v14 的 `scripts/board-ux-browser-check.mjs` 与 `docs/board-ux-verification.md` 直接采用。
- 随合并更新：`tests/star-cards-v11.test.js` 断言 v7，`docs/public-offline-external.md` 补充 v6/v7 说明。

**真实 v14 → v7 的同一浏览器升级。** 新增 `scripts/star-cards-upgrade-snapshot.mjs`，模拟家里已经装好线上版的设备。同一个 loopback 源站先提供完整 v14 dist（`git archive 6240dd6`），步骤如下：

1. 浏览器安装 v14 并达成离线就绪（缓存只有 v6），用合成存档完成一题，确认绿底。
2. 源站切换为候选 dist，打开中的页面检查更新。脚本轮询直到新 worker 成为控制者、注册上没有 installing/waiting，并且缓存只剩 v7，然后刷新。
3. 确认以下几点：
   - 已完成题仍是绿底，没有为升级前的胜局补发星座卡，存档逐字段不变。
   - 断网后再刷新，页面仍来自 v7 缓存，绿底和存档都不变，「清空手填」保持禁用。
   - 候选版本完成下一题时只结算一次，发一张卡。

Chromium 与 WebKit 都通过。分阶段快照写在 `runs/v14-merge/upgrade-snapshot-{webkit,chromium}.json`，可读的对比在 `runs/v14-merge/upgrade-snapshot-summary.txt`。快照字段包括积分、胜场、完成记录、兑换记录、礼物、家长 PIN 与锁定状态、恐龙图鉴、限次设置、五款轮次、数独进度、星座收藏。

调试时发现一点：Playwright 的 `waitForFunction` 不会等待异步谓词，返回的 Promise 会被当作真值，条件立即通过，于是刷新落在新 worker 安装中途，看到的仍是旧页面。快照脚本因此改为自己轮询，做法与 `public-offline-browser` 的 `waitForWorkerCondition` 相同。按正确条件等待后，v13→v14 与 v14→候选在两种引擎下刷新都拿到新版，Service Worker 本身没有问题（`runs/v14-merge/sw-upgrade-reload-check.txt`）。

**祖先验证**（合并提交上执行）：

```sh
git merge-base --is-ancestor 6240dd68cc98b863f01d49e1ce3e2f02c365adba HEAD   # 0
git merge-base --is-ancestor 8f305a6d20aa646c54e97c00f4c8a78c5e0042d4 HEAD   # 0
git merge-base --is-ancestor e03640d7f1f968ca7aeab5ee81619082afdf2034 HEAD   # 0
git merge-base --is-ancestor cfc309fef671eaa714a652840b078f62b44e3a01 HEAD   # 0
git merge-base --is-ancestor 14d64fb39c80c4e37d4de135d2be9b1486851cc0 HEAD   # 0
git diff --quiet 6240dd6 HEAD -- private supabase dist/family.js dist/progress.js package.json   # 0（无差异）
```

**昆虫跨标签续玩（`unsafe_resume`）。** 此前并发初跑时，`insect-light` 的跨标签步骤偶尔报「上一局无法安全恢复」。这次在串行的 `public-offline` WebKit `--sites-307` 中又出现一次。为判断是否由本单引入，候选与 v14 基线（`/tmp` 克隆检出 `6240dd6`）用同样次数分别跑了两个脚本，结果在 `runs/v14-merge/insect-resume/`：

| 脚本与引擎 | 候选 | v14 基线 |
| --- | --- | --- |
| `public-offline` WebKit `--sites-307`，串行 5 次 + 并发 2 批×2 | 9/9 通过 | 8/9，并发 1 次 `unsafe_resume` |
| `new-games-resume` Chromium，串行 5 次 + 并发 2 批×3 | 11/11 | 11/11 |
| `new-games-resume` WebKit，串行 5 次 + 并发 2 批×3 | 串行 5/5，并发 4/6（2 次 `unsafe_resume`） | 串行 4/5，并发 2/6（共 5 次 `unsafe_resume`） |

结论：v14 基线同样复现，而且次数更多，所以不是本单引入的。负载越高越容易出现，多数出现在 WebKit。独立复审时，Chromium 的 `public-offline` 首跑也出现过一次（`public-offline-browser.mjs:324`），同一命令重跑通过，所以并不限于 WebKit。`unsafe_resume` 由 `lobby-host.js` 的时钟回拨判定触发：家庭时钟发现当前墙钟早于存档里的 `wallFloor`。两个测试脚本给第二个标签装的假时钟只比第一个标签晚 1 秒起步，而昆虫游戏的计时会持续推高 `wallFloor`。一旦打开第二个标签用时超过 1 秒，就会被判为时钟回拨。这是根据代码做出的推断，没有单独插桩证实。真实浏览器的多个标签共用同一个系统时钟，不会出现这种偏差。本单不修改既有五款及其测试脚本，此项记为既有不稳定。

### 双标签同时完成同一题

**现象。** 独立复审在合并提交 `39858ac` 上并发跑 `star-cards-v11-browser-check`，两标签同盘结算的断言首跑出现两个星座弹窗（`2 !== 1`），之后 6/6 通过，`14d64fb` 也是 6/6。

**根因（已核实）。** 存档写入经 `write()` 串行化（Web Locks，没有时退回 IndexedDB 事务），但 localStorage 的跨进程同步是异步的。后拿到锁的标签读到的仍可能是另一标签写入前的存档，`save()` 里 `current === rawSave` 的比较照样成立，于是两个标签都执行 `settleStarDraw`，都弹窗。原来每个标签用自己的随机数抽卡，两边抽到不同的卡时，后写入的覆盖先写入的，先写入的标签会继续显示一张不在图鉴里的卡。该缺陷自 `cfc309f` 引入跨标签回读时就存在，`14d64fb` 同样有。

**修复：卡由浏览器内的权威种子决定。** 抽卡规则不变，但每个标签的卡不再来自自己的随机数：

- 每轮的卡为 `starCardFor(seed, roundId)`：`cyrb53("seed:roundId")` 取模 12。种子为 128 位随机数（`crypto.getRandomValues` 生成 32 位十六进制），不能由轮次 ID 推出；53 位哈希取模 12 的理论模偏差小于 2^-49，单测与大样本统计近似均匀。同一种子、同一轮必得同一张卡。
- 权威种子存在 `dist/game.js` 已有的 IndexedDB 库 `sudoku-star-garden-writes`（store `writes`，键 `star-seed`）。公开版现在无论有没有 Web Locks 都打开这个库，写锁回退与种子共用同一连接；私库壳在有 Web Locks 时不打开它，也不加载星座模块，因此从不写 `star-seed`。
- 星座模块加载后，`ensureStarSeed` 先调 `resolveStarSeed`：在 `writes` 上开一个 readwrite 事务。已有合法种子就直接采用，绝不覆盖；没有才把存档里的种子（兼容预置种子的存档）或新随机种子写入，等事务提交后返回。IndexedDB 的 readwrite 事务在同源所有标签和进程间串行，提交后立即可见。所以即使 B 的 localStorage 返回没有种子的旧存档、B 的随机源也不同，B 拿到的仍是 A 写入的同一个种子。之后在 `write()` 内，若存档里的 `constellations.seed` 与它不同就写回。
- 结算（`applyMove` 与 `settlePendingStars`）只在星座模块与权威种子都就绪时进行，并先用 `withStarSeed(album, starSeed)` 强制使用该种子，旧存档无种子时不会再生成新种子。种子未就绪时（极早落子）只写待发标记，不弹窗、不猜卡，种子就绪后由 `settlePendingStars` 补发，所以第一次显示的卡一定来自权威种子。
- 两个标签即使读到旧存档，算出的卡、计数与积分都相同，覆盖写入不改变结果。同盘只加一次积分、只发一张卡；已有 `draws[roundId]` 时照旧 `replayed`。
- 只有 IndexedDB 库打不开（浏览器禁用 IndexedDB、打开出错或被 blocked）时，才退回在串行写锁内读写存档里的种子；既没有 IndexedDB 又没有串行写锁时不结算（这种环境本来也无法保存）。库已打开但某次种子事务出错或中止时，绝不退回本地种子：本标签保持种子未知，显示存档提示，完成的盘只记待发标记，不弹窗也不猜卡。之后只要仍有待发标记，就会重试种子事务（同时只跑一次）：每次胜利保存、收到存储同步、页面重新可见（`visibilitychange`）或获得焦点（`focus`）时，以及失败后按 0.5、1、2、4 秒……退避、间隔上限 30 秒的定时器（只保留一个，拿到种子或待发清空即停）；所以孩子停在胜利页不动，也会在数据库恢复后自动补卡。重试成功即按 IndexedDB 种子补发同一张卡，若另一标签已结算则读回它的卡。
- `star-seed` 只在本机浏览器的 IndexedDB 里，存档里的副本只在本地存档中；两者都不进入公开请求、play 导出、家庭同步、私库与 Supabase（`tests/star-cards-v11.test.js` 断言导出与账号同步不含种子）。
- 先前的显示收敛补丁（`fada760`）已撤回。只把种子存在 localStorage 的版本（`801eb23`，未推送）也被本修复取代：Web Locks 只串行执行，不刷新另一进程的 localStorage 缓存，B 读到无种子旧存档时会自己生成第二个种子并覆盖 A 的。复审在两种引擎下都复现了首张卡与最终图鉴不一致。
- `dist/star-album.js` 因此与候选不再逐字节一致（见「改动文件」与「素材 sha256 对照」）。它仍在 v7 缓存清单中；v7 尚未发布，所以缓存版本不变，若已对外发布则必须递增。

**影响面。** 只发生在同一设备、同一站点开着两个标签并且几乎同一瞬间填入同一题最后一格时。存档中该轮只有一条记录，计数与积分正确；修复后两个标签显示的是同一张卡。

**验收与回归。**

- `star-cards-v11-regressions` 新增 `staleRace` 与 `seedlessRace`，WebKit 与 Chromium 都跑。两者都让 A/B 的 `getRandomValues` 返回不同的数，并让 B 在 A 写入前冻结存档快照，然后结算同一盘最后一格。`seedlessRace` 的冻结存档没有种子（模拟首次升级），A 重载后读回浏览器种子；B 的 `Uint8Array(16)` 随机字节经挑选，若生成新种子就会得到另一张卡。断言：两边第一次显示的弹窗与文案都是最终存档里的卡（`starCardFor(seed, roundId)`），种子未被替换；存档该轮只有一条 draw、总张数为 1、积分只加一次；两边各刷新两次不重发、不再弹窗。`seedlessRace` 在 `801eb23` 的 dist 上两种引擎都失败（A 先显示大熊座或金牛座，B 显示双子座，种子被换成全 0；`runs/v14-converge/c2-seedlessRace-801eb23-*.log`）。修复前（`39858ac`）的竞态证据是独立复审的并发日志（`/tmp/star-review.9DPjYN/stars.log`）。
- 另有 `firstOpenSeedless` 与 `deferredSeedless`（WebKit 与 Chromium 都跑）：全新 context，IndexedDB 里还没有 `star-seed`，存档是不含星座的 v14 式旧档。两个标签同时首次打开，脚本先于页面注入不同的候选种子字节，两个候选对这一盘会给出不同的卡；B 读存档时只看到这份旧档与自己的写入，像一个看不到另一标签的进程缓存。两边填到只差最后一格，B 再冻结为去掉种子的旧档，然后同时落最后一格。`deferredSeedless` 扣住 `star-album.js`，两边先在模块未加载时完成该盘（只记待发标记），放行后经 `ensureStarSeed` 与 `settlePendingStars` 补卡。断言：两边首个可见的星座文案与弹窗都是存档中 `draws[roundId]` 的卡；存档种子与两个标签读到的 IndexedDB `star-seed` 相同，且是其中一个候选，两边写入的存档里从未出现第二个种子；该轮只有一条记录，卡总数 1，积分只加一次，待发标记清除；两边各刷新 2 次不重发、不弹窗。同两项在 `801eb23` 上作为对照会失败（存档里出现第二个种子，或首个文案不是最终的卡），日志只作参考。
- `star-cards-v11-browser-check` 的两标签同盘结算断言：允许 1 或 2 个弹窗，但每个打开的弹窗与两边文案都必须是存档中的同一张卡，计数取存档值。注释写明跨进程 localStorage 异步这一约束。
- `seedAbort`（WebKit 与 Chromium 都跑）沿用上项的首开场景，让 B 的 `star-seed` 事务在已打开的库上中止。子场景 a 一直中止：A 首弹权威种子的卡，B 只记待发标记、不弹窗、无卡名文案，并显示存档提示；解除中止与旧档冻结并触发同步后，B 的文案读回 A 的卡。子场景 b 只中止 B 启动时的第一次事务：B 落子后重试成功，补发的首个弹窗与文案就是 A 的卡。两项都断言 IndexedDB `star-seed` 是 A 的候选、全程未写入第二个种子、只有一条 draw、积分只加一次、刷新不重发。同项在 `8697a71` 上两个引擎都失败（B 在事务中止后退回本地生成种子）。
- `pendingIdle`（WebKit 与 Chromium 都跑）沿用 `deferredSeedless` 的场景，但放行模块后让两个标签的首次 `star-seed` 事务各中止一次，之后不刷新、不再落子、不触发同步。断言 10 秒内两边自动补出同一张卡（实测约 0.8 秒），期间没有焦点或可见性事件，即由退避定时器补发；其余断言同首开用例。同项在 `1af726a` 上两个引擎都超时失败。
- 单测：同一种子与轮次必得同一张卡；12000 个轮次在 12 张上各 900–1100 次。

## 改动文件

| 文件 | 改动 |
| --- | --- |
| `dist/game.js` | 公开版后台加载星座模块并注入样式，不阻塞启动；加载后取得 IndexedDB 权威种子并写回存档（`ensureStarSeed`），种子就绪前只写待发标记，库已打开但种子事务失败时不退回本地种子，胜利保存、同步、页面可见或获得焦点时重试，失败后按退避定时器重试；首次结算抽卡，保存成功后才弹卡，失败回滚；模块未就绪时写待发标记并补发（补发读取兜底、不产生未处理异常；他页补发后本页胜利文案读回同一张卡）；胜利文案附带卡名；跨标签只在星座数据变化时刷新图鉴（见「双标签同时完成同一题」） |
| `dist/index.html` | 顶栏「星座」按钮；包裹后的图鉴与卡片弹窗 |
| `dist/style.css` | 未就绪时隐藏「星座」按钮 |
| `dist/lobby-host.js`、`dist/dino-view.js` | 顶栏按路由显示列表加入 `star-album-open` |
| `dist/games-common.js` | `PUBLIC_STAR_ASSETS` 进入公开预取清单；合并 v12–v14 的根地址离线壳后缓存为 v7 |
| `dist/family.js` | 未改动（理由见上文） |
| `dist/star-album.js` | 与候选相比只增加种子工具（`withStarSeed`、`validStarSeed`、`randomStarSeed`、`starCardFor`、`cyrb53`）与卡的取值方式；卡的目录与其余逻辑不变（见「双标签同时完成同一题」） |
| `dist/star-cards.css`、`dist/media/constellations/*`、`dist/source/D3-CELESTIAL-LICENSE.txt` | 与候选逐字节一致 |
| `dist/star-view.js` | 仅 `renderGrid` 改为卡片节点建一次、原地更新（与候选的差异见上文） |
| `tests/star-album.test.js` | 候选单测；两项旧档用例改为 v11 语义（首张卡时写入收藏） |
| `tests/star-cards-v11.test.js` | 素材 sha256（`star-view.js` 单列 v11 值）、预取清单、私库/Edge 隔离、导出/导入/账号同步/事件契约不外传、v11 旧档升级只多星座字段、待发标记随存档保留且被抽卡消费 |
| `scripts/star-cards-v11-browser-check.mjs` | 本单 WebKit 竖屏触控走查（见下文）；两标签同盘结算允许 1 或 2 个弹窗，但必须都是存档里的卡 |
| `scripts/star-cards-v11-regressions.mjs` | 评审、复审、v13 共存与双标签的回归（startup / pendingPeer / pendingRead / boardTools / quota / focus / staleRace / seedlessRace / firstOpenSeedless / deferredSeedless / seedAbort / pendingIdle）；默认 WebKit，`STAR_ENGINE=chromium` 跑 Chromium |
| `scripts/star-cards-upgrade-snapshot.mjs` | 升级时只允许多出存档里的种子副本这一字段，其余存档字段须逐项不变 |
| `scripts/star-cards-upgrade-snapshot.mjs` | 同一浏览器先装线上完整 dist 并离线就绪，再换候选：接管、旧缓存退役、存档分阶段快照对比（见「合并线上 v14」） |
| `scripts/star-cards-browser-check.mjs` | 候选脚本；改为直接进入 `#sudoku` |
| `scripts/star-dialog.mjs` | 与候选逐字节一致 |
| `scripts/browser-check.mjs`、`scripts/dino-browser-check.mjs` | 并入候选的抽卡弹窗关闭钩子 |
| `scripts/public-offline-browser.mjs` | 合并 v12–v14 的根地址、307 与棋盘断言；缓存 v7、118 项、12 张星座图；断网完成数独时断言抽卡弹窗、卡面、星座 CSS/JS 可用；v3/v4 worker 与 v5/v6 完整旧 dist→v7 升级，升级后断网页面来自新缓存 |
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
| `dist/star-album.js` | `c574a40a8022809cd6065fcd2e3d431010c0ee106fe8e500a7fd6d06349bdbaa`（候选为 `87545984…`，此处加入按种子取卡；cyrb53 注释写明模偏差上界以哈希输出均匀为前提） |
| `dist/star-view.js` | `d5903617c45005cffdc0ab5682c57e50d9f717877398d9e625be25b724726b8a` |
| `dist/star-cards.css` | `ed21e436e4a627fe6bfd7c4527b3a8a6df622eabfdd5f9c4bb694c38cf859efa` |
| `scripts/star-dialog.mjs` | `e2b02af7ba6192eeca6c45a971a9e6fb7fe11c02d92787d13f3e85cf84d88e9f` |

## 测试结果

证据保存在 `output/evidence/star-cards-v11/`。该目录只在本机生成，已被 gitignore。

`npm test`：128 项，121 通过，7 跳过，0 失败（`npm-test.txt`，合并 v14 后的副本在 `runs/v14-merge/npm-test.txt`）。7 项跳过都需要一次性本地 PostgreSQL 集群，与 v11 基线相同（基线 109 项，102 通过，7 跳过）。

复跑分五批，每批汇总在 `runs/` 下：

- 评审修复后：`runs/summary-fix.txt`。
- 复审修复后：`runs/summary-reaudit.txt`。复审修复只改了 `game.js` 的补发路径，复跑了 `npm test`、`star-cards-v11-regressions`、`star-cards-v11-browser-check`、`public-offline-browser` 双引擎与 `lobby-browser-check`，全部通过。
- 合并 v12 后：`runs/summary-v12-merge.txt`。
- 合并 v13 后：`runs/v13-merge/summary.txt`。
- 合并 v14 后：`runs/v14-merge/summary.txt` 与各脚本日志，下表即这一批的结果。
- 双标签种子补提交后：`runs/v14-converge/summary.txt`，见下表之后的说明。

无头浏览器脚本用 Playwright 1.57 全局安装（WebKit 26.4，私库脚本用 Chromium），只连 loopback 源站与内存 SQLite 私库，不连 Supabase。

- 合并前的对照组：`/tmp` 下的 v11 基线克隆，日志在 `runs/v11-baseline/`。
- 合并后的对照组：同一克隆检出 v14 `6240dd6`。旧红灯脚本两侧都以各自的 loopback 静态源（127.0.0.1:8801 与 8802）运行，日志与汇总在 `runs/v14-merge/legacy-v14/`。合并 v12、v13 时的对照在 `runs/legacy-v12/`、`runs/legacy-v13/`。

| 脚本 | 合并 v14 后 | 对照基线 | 结论 |
| --- | --- | --- | --- |
| `star-cards-v11-browser-check`（WebKit 模拟 iPad/手机竖屏触控，非真机） | 通过 | 不适用 | 本单 |
| `star-cards-v11-regressions` | 六项通过（startup、pendingPeer、pendingRead、boardTools、quota、focus） | 不适用 | 评审、复审修复与 v13/v14 共存 |
| `star-cards-browser-check`（候选） | 通过 | 不适用 | 本单 |
| `star-cards-upgrade-snapshot` Chromium / WebKit | 通过 | 不适用 | 真实 v14 完整 dist（v6）→v7：接管、v6 退役、绿底与存档不变（含断网刷新）、不补发旧胜局、下一题只发一张卡 |
| `board-ux-browser-check`（v14） | 通过 | v14 通过 | 热身 4×4、6×6、9×9 三档棋盘；完成题刷新与切档后仍是绿底；积分只记一次；欢呼不重播；完成后「清空手填」禁用 |
| `board-ux-private-browser`（v13/v14） | 通过 | v14 通过 | 私库多格事件无回归 |
| `public-offline-browser` Chromium / WebKit × 静态 200 / `--sites-307` | 四组通过；307 组含 v3、v4 worker 和 v5、v6 完整 dist→v7 升级 | v14 通过 | 无回归；另验离线星座卡图/CSS/JS、升级后断网页面来自新缓存。WebKit 307 在串行套件中首跑因昆虫 `unsafe_resume` 失败一次，同一命令随后 9/9 通过（见「合并线上 v14」） |
| `public-offline-route-probe` Chromium / WebKit | 两种形态都就绪，v7=118 | v11 在 307 下不就绪 | v12 修复保持 |
| `lobby-browser-check` | 通过 | 通过 | 无回归 |
| `new-games-browser-check` | 通过 | 通过 | 无回归 |
| `new-games-resume-browser` Chromium / WebKit | 套件中通过；WebKit 并发下偶发 `unsafe_resume` | v14 同样偶发且更多 | 既有不稳定，未恶化 |
| `private-browser-check` | 通过 | 通过 | 私库壳无回归 |
| `private-offline-resume-browser`（Chromium / WebKit） | 通过 | 通过 | 私库离线无回归 |
| `private-first-sync-browser` | 通过 | 通过 | 无回归 |
| `account-sync-browser`（SQLite） | 通过 | 通过 | 无回归 |
| `browser-check` | 失败：等待可见 `#board` | v14 同一步失败 | 既有，未恶化；行号差 1 来自并入的抽卡弹窗关闭钩子 |
| `dino-browser-check` | 失败：点击 `#new` | v14 同一步失败 | 既有，未恶化；行号差 1，原因同上 |
| `dino-cards-browser-check` | 失败：第 37 行点击 `#choose-dino` | v14 同一行失败 | 既有，未恶化 |
| `dino-voice-rules-browser-check` | 失败：第 142 行点击 `#choose-dino` | v14 同一行失败 | 既有，未恶化 |
| `private-fix-browser` | 失败：第 94 行 `waitForFunction` 超时 | v14 同一行失败 | 既有、不稳定（合并 v13 时一侧偶然通过），未恶化 |
| `private-closeout-browser` | 失败：第 340 行 | v14 同一行失败 | 既有，未恶化 |

**权威种子修订后的复跑**（`runs/v14-converge/summary.txt`，证据前缀 `c2-`）：`npm test` 133 项（126 通过，7 跳过，0 失败）。`star-cards-v11-regressions` 在 WebKit 与 Chromium 下八项都通过（含 `staleRace` 与 `seedlessRace`）；同一 `seedlessRace` 在只用 localStorage 种子的 `801eb23` 上两个引擎都失败（A 首先显示一张卡，旧读的 B 显示另一张并改写种子）。`star-cards-v11-browser-check` 在 WebKit 下 4 次全部通过（串行 2 次，并行 1 批×2 次；其中一次两个标签各开一个弹窗，均为存档中的同一张卡）。候选自带的 `star-cards-browser-check` 与 `board-ux-browser-check` 通过。`star-cards-upgrade-snapshot` 在 WebKit 与 Chromium 下从真实 v14 完整 dist（`git archive 6240dd6`）升到候选，通过，且除种子外存档逐项不变。`public-offline-browser` `--sites-307` 在 WebKit 与 Chromium 下各 17 项通过，含 v3、v4 worker 与 v5、v6 完整 dist 升到 v7。

**首次打开与延迟补卡的定向回归**（证据前缀 `c3-`）：`star-cards-v11-regressions` 在 WebKit 与 Chromium 下十项都通过（原八项加 `firstOpenSeedless`、`deferredSeedless`），`npm test` 133 项（126 通过，7 跳过，0 失败）。两项新用例未发现实现缺陷，`dist/` 未改动；其余检查沿用上一段的证据。

**种子事务中止的修复**（证据前缀 `c4-`）：`dist/game.js` 的 `resolveStarSeed` 区分「库不可用」与「单次事务失败」，后者不再退回本地种子（见上）。`star-cards-v11-regressions` 在 WebKit 与 Chromium 下十一项都通过，`seedAbort` 另在两个引擎各连跑 6 次通过；`npm test` 133 项（126 通过，7 跳过，0 失败）；`star-cards-v11-browser-check` 与 `star-cards-upgrade-snapshot`（从 v14 完整 dist 升级）在 WebKit 下通过。其余检查沿用前面的证据。

**待发卡的自动重试**（证据前缀 `c5-`）：种子事务失败且仍有待发卡时，`dist/game.js` 按退避定时器重试，页面可见或获得焦点时也重试（见上）。`star-cards-v11-regressions` 在 WebKit 与 Chromium 下十二项都通过（加 `pendingIdle`）；`npm test` 133 项（126 通过，7 跳过，0 失败）；`star-cards-v11-browser-check` 与 `star-cards-upgrade-snapshot`（从 v14 完整 dist 升级）在 WebKit 下通过。`dist/star-album.js` 只改了 cyrb53 注释，sha256 随之更新。

**公开请求边界。** 以下脚本都断言只请求同源静态资源，没有跨源、私库、账号或 Supabase 路径：`public-offline-browser`、`star-cards-v11-browser-check`、`star-cards-upgrade-snapshot`、`board-ux-browser-check`。星座字段不进入导出、私库与账号同步，由 `tests/star-cards-v11.test.js` 断言（见下文）。

**素材。** 12 张星座 WebP 与 `cards.json` 和候选 `acf7ff2c` 逐字节一致（`runs/v14-merge/assets-vs-acf7ff2c.txt`）。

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

截图都是 WebKit 模拟的 iPad 竖屏（834×1194）或手机竖屏（390×844）触控视口，不是真机截图。真机 iPad Safari 回归仍待做。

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

`public-offline-route-probe.mjs`（`route-offline-probe.txt`）曾发现一个 v11 既有问题：公开 Service Worker 安装时以 `redirect: 'error'` 预取 `index.html`，线上 307 形态下安装失败，不会出现「离线游戏文件已就绪」。线上 v12 已修复这个问题，改为按根地址 `/` 缓存离线壳。合并 v12 后，Chromium 与 WebKit 在两种形态下都就绪，没有向 `/index.html` 发出预取请求（`route-offline-probe-v12-merge.txt`）。合并 v13、v14 后复跑结果相同，合并 v14 后缓存为 `star-garden-offline-v7=118`（`runs/v14-merge/public-offline-route-probe-*.log`）。这一结论来自 loopback 模拟，发布后仍需在正式站核对。

## 五款集成影响与独立故障

本单对五款的影响仅限于以下几点：数独结算后多写一个收藏字段并弹出卡片；数独路由顶栏多一个按钮；公开缓存在 v14 的 v6 之上升到 v7，多 15 项。大厅、其余四款、限次、家长锁、观察样本、私库壳、账号同步、Edge 代码路径，以及 v13/v14 的棋盘交互与完成题绿底，都没有被本单改动，复跑结果见上表。

下列为既有故障，本单不修。合并 v14 后复核，前 5 项与第 7 项在 v14 上同样存在，合并后没有恶化：

1. `browser-check`：起步等待可见 `#board`，但现版默认先进入大厅。
2. `dino-browser-check`：`#new` 不可见，原因同为大厅门控。
3. `dino-cards-browser-check`、`dino-voice-rules-browser-check`：点击已被大厅取代、处于隐藏状态的 `#choose-dino`。
4. `private-fix-browser`：结果不稳定，多在第 94 行 `waitForFunction` 超时，偶尔在第 265 行断言失败或通过。
5. `private-closeout-browser`：第 340 行期望迁移后的家长 PIN，实际为 `pin: null`。
6. ~~公开离线在线上 `/index.html` 307 形态下无法就绪~~：已由 v12 修复，合并后验证通过（见「路由形态」）。
7. 昆虫跨标签续玩偶发 `unsafe_resume`（`public-offline-browser`、`new-games-resume-browser`），多数在 WebKit 出现，Chromium 也出现过一次：测试脚本里两个标签的假时钟只相差 1 秒，并发负载下更容易出现，v14 基线复现次数更多（见「合并线上 v14」）。

前 3 项是脚本过时；`browser-check` 与 `dino-browser-check` 已并入抽卡弹窗关闭钩子，脚本修好后不会被星座弹窗卡住。

## 本机 loopback 受控预览

候选只在本机回环地址预览，不开隧道、不绑定局域网地址、不上外网。README 里「家庭同 Wi‑Fi 试玩」那一步（把 `127.0.0.1` 换成局域网 IP）不适用于本候选。

1. 选一个空闲端口。本机 8765 已被一个无关的局域网预览进程占用，下面用 8799：

   ```sh
   lsof -nP -iTCP:8799 -sTCP:LISTEN          # 无输出才可用
   python3 -m http.server 8799 --bind 127.0.0.1 --directory dist
   ```

2. 用一个全新的浏览器无痕窗口或独立配置打开 `http://127.0.0.1:8799/#sudoku`。空存储会生成全新的合成家庭存档，不会读到家庭设备上的数据。按 Ctrl+C 结束服务；关闭无痕窗口即丢弃存档和离线缓存。

3. 需要已有卡片的合成存档时，在仓库根目录生成：

   ```sh
   node --input-type=module -e "import { readFamily, serializeFamily } from './dist/family.js'; import { newStarAlbum } from './dist/star-album.js'; const family = readFamily(null, true); family.constellations = { ...newStarAlbum(), counts: { 'constellation-ori': 2, 'constellation-leo': 1 } }; console.log(serializeFamily(family));"
   ```

   在该预览页的开发者工具控制台执行 `localStorage.setItem('sudoku-star-garden-v6', '<上面的输出>'); location.reload()`。

4. `python3 -m http.server` 对 `/index.html` 直接返回 200，不能复现线上的 307。需要线上路由形态时，运行下面的脚本：它们各自启动只监听 `127.0.0.1` 的源站，测试结束即关闭。
   - `public-offline-browser.mjs --sites-307`
   - `public-offline-route-probe`
   - `star-cards-v11-browser-check`
   - `star-cards-v11-regressions`
   - `star-cards-upgrade-snapshot`

## 本地测试入口（仅 loopback）

```sh
npm test
python3 -m http.server 8799 --bind 127.0.0.1 --directory dist   # 浏览器打开 http://127.0.0.1:8799/#sudoku
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-v11-browser-check.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-v11-regressions.mjs
# 对照旧提交：git archive 7785c53 dist | tar -x -C /tmp/old && STAR_DIST=/tmp/old/dist/ STAR_LABEL=7785c53 …（同上，预期 startup/quota/focus 与两项待发用例失败）
# 对照 2094207：同样解出后以 STAR_LABEL=2094207 运行，预期只有 pendingPeer、pendingRead 失败；STAR_REGRESSION=pendingPeer,pendingRead 可只跑这两项
SUDOKU_URL=http://127.0.0.1:8799/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-browser-check.mjs
git show efc7c4a:dist/games-common.js > /tmp/worker-v3.js   # v11 worker
git show e03640d:dist/games-common.js > /tmp/worker-v4.js   # v12 worker
mkdir -p /tmp/live-v13 && git archive 8f305a6 dist | tar -x -C /tmp/live-v13   # v13 完整 dist（缓存 v5）
mkdir -p /tmp/live-v14 && git archive 6240dd6 dist | tar -x -C /tmp/live-v14   # 线上 v14 完整 dist（缓存 v6）
SUDOKU_URL=http://127.0.0.1:8799/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/board-ux-browser-check.mjs
for engine in chromium webkit; do
  PUBLIC_OFFLINE_BROWSER=$engine PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs
  PUBLIC_OFFLINE_BROWSER=$engine PUBLIC_OFFLINE_V3_WORKER=/tmp/worker-v3.js PUBLIC_OFFLINE_V4_WORKER=/tmp/worker-v4.js \
    PUBLIC_OFFLINE_LEGACY_DIST=/tmp/live-v13/dist:/tmp/live-v14/dist \
    PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-browser.mjs --sites-307
  PUBLIC_OFFLINE_BROWSER=$engine PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/public-offline-route-probe.mjs
  STAR_SNAPSHOT_BROWSER=$engine STAR_UPGRADE_FROM=/tmp/live-v14/dist \
    PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-upgrade-snapshot.mjs
done
```

`star-cards-v11-browser-check` 自带 loopback 源站，并模拟 307 路由形态。私库脚本中，用 `await import(...)` 加载 Playwright 的那些需要可解析的 `playwright` 包（本机用 gitignore 的 `node_modules` 软链），运行时不要设置 `PLAYWRIGHT_MODULE`。全部只用合成资料，不需要外网预览。

## 在服基线变更时的再验条件

本分支已合并线上 v14（`6240dd6`，其祖先含 v13 `8f305a6` 与 v12 `e03640d`）。v15 及以后改动下列文件或行为时，需复跑对应项目。在服基线再前进时，同样以 `--no-ff` 合并（不 rebase），并在合并提交上复核祖先关系与受保护路径无差异：

```sh
git merge-base --is-ancestor <在服源> HEAD
git merge-base --is-ancestor 6240dd68cc98b863f01d49e1ce3e2f02c365adba HEAD
git merge-base --is-ancestor cfc309fef671eaa714a652840b078f62b44e3a01 HEAD
git diff --quiet <在服源> HEAD -- private supabase dist/family.js dist/progress.js package.json
```

- **公开 Service Worker 清单或版本**（`dist/games-common.js`）：新版本必须高于线上现值（当前线上 v6，本分支 v7）。v13 与 v14 两次合并时，两边都把版本行改成同一个值，Git 都没有报冲突，所以每次合并后都要手动核对并上调。清单需保留根地址 `''`，不得重新加入 `index.html`，并保留全部 `PUBLIC_STAR_ASSETS`。同步更新 `public-offline-browser.mjs` 中的 `currentVersion` 与 `assertCanonicalCache` 项数，以及 `tests/star-cards-v11.test.js` 中的版本断言。复跑：`npm test`；`public-offline-browser` 双引擎 × 静态 200 与 `--sites-307`，并在 `PUBLIC_OFFLINE_LEGACY_DIST` 末尾追加当时线上的完整 dist 验证升级；`public-offline-route-probe` 双引擎；`star-cards-upgrade-snapshot` 双引擎，`STAR_UPGRADE_FROM` 指向当时线上的完整 dist。
- **数独棋盘交互**（v13 的首次填数占用开局、清空手填、撤销批次、限次提示；v14 的完成题绿底挂在 `board.complete`）：`board-ux-browser-check`、`board-ux-private-browser`、`star-cards-v11-regressions` 的 `boardTools`、`star-cards-v11-browser-check`、`star-cards-upgrade-snapshot`（升级与断网刷新后的绿底）。若开局重新需要显式按钮，`star-cards-v11-browser-check` 的跨标签步骤需要重新加上点击。
- **根路由形态**（Sites 对 `/`、`/index.html` 或其他别名的处理变化）：`public-offline-browser --sites-307` 的服务器分支需要跟着调整；复跑 `public-offline-route-probe`、`star-cards-v11-browser-check` 第 1 步、`public-offline-browser` 双引擎。
- **`dist/game.js` 的结算或启动顺序**：复跑 `star-cards-v11-regressions` 全部六项、`star-cards-v11-browser-check`，以及 `public-offline-browser` 双引擎（离线完成数独时的弹卡、星座 CSS/JS 断言）。

其余文件：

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
- `private/play-assets.js`、`private/offline-worker.js`、`private/server.js`、`scripts/stage-supabase-direct.mjs`（私库白名单）：`npm test`（私库隔离用例）、`private-browser-check`、`private-offline-resume-browser`。若私库将来也要启用星座，需要另开工单，同时评估白名单、Edge 包与同步投影。
- 新增或替换卡片与素材：更新 `star-album.js`、`PUBLIC_STAR_ASSETS`、测试中的 sha256 表并递增缓存版本。
