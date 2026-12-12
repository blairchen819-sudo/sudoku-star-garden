# 项目架构

星星数独与恐龙凑十：给小朋友玩的中文触屏静态网页游戏。本文件描述**当前代码的结构与约束**，是开发前必读文件。踩过的坑与解决方式见 [PITFALLS.md](PITFALLS.md)，发布与协作流程见 [AGENTS.md](AGENTS.md)。

> 最近核对：2026-12-11。家庭密码确认后，在密码对话框里读完家庭档案再进入 `/play/`。下面第 1–3 节仍是 2026-12-05 静态游戏的模块图，家庭云档、Edge 函数和 `private/` 以代码为准。版本管理改为 GitHub 仓库，见 `AGENTS.md`。

> 家庭账号运行链（2026-12-13）：`dist/welcome.js` 配置家庭 API 并缓存档案，随后跳转 `/play/`。`dist/game-link.js` 先校验会话、读/同步本机档案并设置 `globalThis.syntheticGame`，然后才导入 `dist/play/game.js`；后者在模块初始化时捕获桥接对象。登录大厅保持隐藏，直到游戏模块、档案和首次账号额度读取就绪。额度暂时失败时后续同步恢复成功会打开大厅。离线时从 profile 与 epoch 专属缓存读取档案；恢复联网后再次校验额度。Same-revision play-state 响应仍调用续局恢复回调，以便新页面重新 attach 活跃局。服务端拒绝首笔保存时，UI 按 authoritative 通知放弃乐观棋盘，避免下次保存重发被拒内容。

> 数独首笔暂存：Sites 的 atomic-start 变换在服务端开局预览后，只允许一个乐观输入等待回执；成功时 `writeFirstAccountMove` 将数字和 `sudokuOpening` 标记一起写入，拒绝时恢复原格。等待期间的撤销、擦除和清空输入不另行写存档。

> 星座图鉴调用路径：活动页面由 `dist/play/game.js` 的 `loadStars()` 动态加载 `star-album.js` 与 `star-view.js`，并独立加载 `star-ledger.js`，之后调用 `setupStars()`。`dist/play/family-stars.js` 是随离线包提供的旧迁移辅助模块；生产入口没有导入它，也不依赖其 `readStars`/`clearStars` 桥接或 `stars=v2` 握手。未把此既有接线状态当成本次登录回归。

> Sites 候选暂存由 `scripts/stage-supabase-direct.mjs` 从 `dist/` 复制并只改 public API 配置，再对 `play/game.js` 应用 `stageAccountPlay`，最后重算 `/play/` service-worker manifest。不要把直接打开的 `dist/play/game.js` 当作已应用 hosted atomic-start 转换的 Sites 包。

## 1. 约束

- 纯静态站点，无构建、无运行时依赖、无第三方库，浏览器原生 ES 模块。部署目录是 `dist/`。
- `dist/index.html` 带严格 CSP：`default-src 'none'`，脚本、样式、图片、音频仅限同源，`connect-src 'none'`。**禁止**任何外部请求、统计、账号和同步。
- 全部数据存在当前浏览器的 `localStorage`，按访问地址（来源）隔离。
- 目标设备：iPad Safari，同时适配 375px 手机。主控件触控不小于 44px，支持减少动画和键盘操作。
- `package.json` 只有 `npm test`（`node --test`），`playwright` 在 `devDependencies`，仅用于本机浏览器验收脚本，单元测试不需要安装它。

## 2. 目录

| 路径 | 内容 |
| --- | --- |
| `dist/` | 全部线上文件：`index.html`、`style.css`、各 JS 模块、`library/`、`media/` |
| `dist/library/` | 题库数据（见第 5 节） |
| `dist/media/dino/` | 30 张恐龙图（`.webp`，`licenses.json` 记录来源）和 `voice/` 下 30 条英文配音（`.mp3`） |
| `tests/` | Node 原生测试，直接导入 `dist/` 模块 |
| `scripts/` | 题库生成与审核脚本、无头 WebKit 浏览器验收脚本 |
| `docs/` | 题库审核、各功能验收记录、机器可读审核报告，见第 8 节 |
| `.openai/hosting.json` | Codex Sites 项目 ID，静态目录 `dist`。随 GitHub 仓库做版本管理 |
| `.github/workflows/test.yml` | GitHub 仓库的 CI：推送和拉取请求时运行 `npm test` |

## 3. 模块职责与依赖

```
index.html ──> game.js（入口，数独界面与存档读写）
                 ├─ puzzles.js      棋盘档位定义 LEVELS、4×4 与旧种子题
                 ├─ library.js      题库按档异步加载、题号到档位映射
                 │    └─ library/*  题库数据
                 ├─ progress.js     数独存档结构、迁移、填数/撤销、通关结算、贴纸
                 │    └─ rewards.js
                 ├─ family.js       家庭存档(v6)读取、单调时钟、家长 PIN 工具
                 │    ├─ dino.js
                 │    └─ progress.js
                 ├─ reward-view.js  每月挑战、礼物、家长设置界面
                 ├─ dino.js         凑十规则、额度、结算（纯逻辑）
                 │    ├─ rewards.js
                 │    ├─ dino-album.js  恐龙卡、抽卡、图鉴、陪玩、图片与配音路径
                 │    └─ library/dino-two.js, dino-three.js
                 └─ dino-view.js    凑十界面与图鉴界面
```

- `rewards.js` 是**两款游戏共用**的积分层：北京时间（`Asia/Shanghai`）的日、月、自然周键，月度目标 800 分，积分流水，礼物上架与兑换，每件礼物每周兑换一次。
- `progress.js`、`dino.js`、`rewards.js`、`dino-album.js`、`family.js`、`library.js` 不碰 DOM，Node 测试可直接加载。`game.js`、`reward-view.js`、`dino-view.js` 操作 DOM，由无头浏览器脚本验证。
- 凑十的积分只通过 `rewards.recordCompletion(..., source)` 入账，与数独走同一条流水。

## 4. 存档与并发

- **当前存档键**：`sudoku-star-garden-v6`（家庭存档），内容为数独存档加 `dino`（设置、当日用量、当前局、图鉴、洗牌队列）、`parent`（PIN 摘要、失败次数、重试时间）、`clockFloor`、`wallFloor`。
- **迁移链**：`v1 → v2 → v3 → v4 → v5 → v6`。读取顺序见 `game.js` 的 `saveKeys`，旧键内容由 `progress.readSave` 与 `family.readFamily` 升级，仅升级一次。旧版标签继续写旧键，刷新后才读新存档。
- **数独存档要点**：`rounds[level]` 是各档当前题，`queuedRounds` 是暂存题，`completed` 是可追踪的完成记录，`lastLevels` 记住 6×6 和 9×9 各自的档位。题目身份是 `v1-<level>-<serial>`（旧种子题）或 `lib-<level>-<sha256>`（题库题）。
- **跨标签写入**：所有写操作进 `game.js` 的 `write()`。优先用 Web Locks；没有 Web Locks（如 HTTP 局域网地址）时退到 IndexedDB（库名 `sudoku-star-garden-writes`）的读写事务。两者都不可用时不可兑换礼物。`storage` 事件让其他标签实时同步。
- **存储不可用或损坏**：游戏仍可玩，页面显示存档警告，下一次保存时尝试恢复。
- **时钟**：`createFamilyClock` 以单调时钟加已存的高水位（`clockFloor`、`wallFloor`）估计当前时间。检测到回拨时凑十提前结算并暂缓开新局。

## 5. 题库

`dist/library/` 按档拆分，由 `library.js` 用动态 `import()` 按需加载。

| 文件 | 内容 |
| --- | --- |
| `warmup`、`easy`、`medium`、`hard` | 4×4（1,000 题）和 9×9（1,500 / 900 / 600 题） |
| `easy6-new`、`medium6-new`、`hard6-new` | **现行** 6×6，1,500 / 900 / 600 题共 3,000 题，按给定数区间分档 |
| `easy6`、`medium6`、`hard6` | 历史 6×6 题库，仅用于恢复旧棋盘和旧记录 |
| `manifest.js`、`membership.js`、`membership6-new.js` | 各档题数，历史与现行的题号到档位映射 |
| `dino-two`、`dino-three` | 凑十入门和进阶，各 120 题，每题 6 张牌 |

题库文件由 `scripts/` 生成并审核，**不要手改**。审核报告在 `docs/`。改动题库必须重跑对应的 `verify` 并更新报告。

## 6. 数独规则与积分

- 档位定义在 `puzzles.js` 的 `LEVELS`：热身 4×4 (10 分)，6×6 简单/进阶/挑战 (10/20/40 分)，9×9 简单/进阶/挑战 (30/50/100 分)。
- 每题唯一解，每题只结算一次，防重复靠题号和 `completed` 记录。不提供提示或答案填充。
- 贴纸 6 张，定义在 `progress.js` 的 `STICKERS`。

## 7. 凑十规则

- 入门用 2 张牌凑 10，进阶用 3 张。同一答案忽略顺序和同数字替换。
- **每局固定 10 题**，每天（北京时间）两档合计最多 **3 局**完整结算。家长只能改每局秒数（10–600，默认 60）。旧存档的题量和额度加载时被改写为固定值。
- 每个新答案 10 分，加速度分 `max(0, 5 − floor(t/2))`。
- **只有完整完成 10 题才结算**：入账月积分，并按局号只抽一张恐龙卡。提前结束或超时不入账、不抽卡、不占每日局数。
- 抽卡池：入门只抽 15 张通用卡，进阶 30 张全抽（专属组约 70%）。重复卡只加张数。已收集的卡可作陪玩，卡详情可播放英文配音。
- 全部逻辑在 `dino.js` 与 `dino-album.js`，随机数可注入以便测试。

## 8. 家长 PIN

PIN 为 6–12 位数字，用随机盐和 PBKDF2-HMAC-SHA-256（600,000 次）在本机验证，错误有递增等待。需要 `crypto.subtle`，即 HTTPS 或本机回环地址。家长设置每次进入都重新验证，设置关闭、切换游戏、刷新后锁定。

## 9. 测试与验证

| 手段 | 命令 | 覆盖 |
| --- | --- | --- |
| 单元测试 | `npm test` | 题库唯一解与分档、迁移、结算与防重复、礼物与跨月周、凑十规则、图鉴与配音 SHA 清单 |
| 题库审核 | `node scripts/puzzle-library-six.mjs verify` 与 `reproduce`、`node scripts/puzzle-library-regroup.mjs verify`、`node scripts/dino-puzzle-bank.mjs verify` | 唯一解、配额、去重、可复现 |
| 浏览器验收 | `PLAYWRIGHT_MODULE=... node scripts/<name>.mjs`，需本机服务 `dist/` | `browser-check`（数独与礼物）、`dino-browser-check`、`dino-cards-browser-check`、`dino-voice-rules-browser-check` |

浏览器脚本的日志和截图写入 `output/playwright/`（已被 git 忽略，不入库）。GitHub 仓库的 CI 只运行 `npm test`，浏览器验收只能在本机手动执行。

## 10. 分支与仓库

- 版本管理仓库是 https://github.com/blairchen819-sudo/sudoku-star-garden。本地 `main` 收齐各功能分支后，以这个仓库上的 `main` 为基准。
- 发布仍走 Codex Sites，不由 GitHub 推送自动发布。规则见 `AGENTS.md`。

## 11. 文档索引

| 文件 | 用途 |
| --- | --- |
| `README.md` | 面向玩家和本机运行者的说明 |
| `AGENTS.md` | 协作规范、发布流程 |
| `ARCHITECTURE.md` | 本文件 |
| `PITFALLS.md` | 开发中踩过的坑、解决方式和预防办法 |
| `docs/verification.md` | 首版、6×6、题库、新 6×6 的工程验收 |
| `docs/dino-verification.md`、`dino-cards-verification.md`、`dino-voice-rules-verification.md` | 凑十、图鉴、配音与固定规则的验收 |
| `docs/dino-puzzle-bank.md`、`puzzle-library-*.md` | 题库生成与审核说明 |
| `docs/dino-voice-sha256.json`、`dino-image-licenses.json`、`puzzle-library-*.json` | 机器可读的清单与审核报告，测试和脚本会读取，不要手改 |
| `docs/build-brief.md` | 最初的开发说明，**已过时**，仅作历史参考 |
