# 36 张星座卡

适用工单 W2-261206-19B4E082，验收项 C5–C7。公开游戏的候选从 Sites 第 18 版实源 `b373bb579194cca97967e7ba6c06b5235820e771` 开始。家庭玩法使用独立的 `dist/play/`。星座模块只由公开游戏动态加载。

## 图鉴

图鉴展示 36 张卡的正面，保留首批 12 张的 ID、顺序和旧张数。点击已收集的卡会打开背面。详情可翻回正面，抽中弹窗先显示正面。未收集卡仍显示中英文名和星图轮廓，可查看正面。关闭详情会将焦点送回原卡，关闭图鉴会将焦点送回入口。原生按钮支持 Enter、Space 和触屏，Tab 在当前弹窗中移动，Esc 关闭，当前卡面由状态文字读出。翻阅只改变页面中的显示状态。

正面使用 432×648 WebP 无字插画和 SVG 星图。背面使用可换行的 HTML 中英文、可选故事、天文亮点、编号 SVG 和代表星距离，对应 Edna 包中的 `cards.json`、`star-data.json`。这些资料合成静态 `dist/media/constellations/catalog.js`，与页面一起在现有 CSP 下离线加载。未使用预导出的平面卡片。

全部 36 张图使用新包无字插画，包括原 12 张。素材包 SHA-256 为 `08008ca696a761546e3719d9c96e1639458def25794bab6d588cbb879c803657`。图鉴和卡背均可打开 [来源与许可](../dist/media/constellations/credits.html)。插画署名 Edna Mode / OpenAI ImageGen，星图连线使用 Olaf Frohn 的 d3-celestial（随附 BSD 3-Clause 全文），代表星数据来自 David Nash / Astronomy Nexus 的 HYG v4.1（CC BY-SA 4.0）。卡背列出 IAU 星图及逐卡资料链接。

## 结算和升级

- 常规数独首次有效记分时与积分一起保存新版待补标记。新版把已保存的轮次登记到 IndexedDB `sudoku-star-garden-writes` 版本 1、`writes` 对象存储中的 `star-results` 键。权威种子仍为同对象存储中的 `star-seed`。库版本和结构沿用 v18，旧页面可以继续打开它。
- 结算用一个 `readwrite` 事务读、判、写账本。每个 roundId 只确认一次，保存 `id`、`first`、`count` 和 `rule: 'v2'`，另记新版计数、最近卡和已经登记的待补。无卡也写入账本。种子未就绪时可先登记待补。数据库打开或事务失败时，已保存的积分及待补留档，恢复后用权威种子继续。旧版待补沿用原 12 张、`seed:roundId` 和等权规则。
- 两个带不同前缀的 53 位哈希输入分别决定出卡和卡种。均匀 53 位值位于前四分之一时出卡。第二个值模 660 落入 12 个权重为 5 的稀有区间或 24 个权重为 25 的普通区间。每个余数与理想值的偏差最多为 `1 / 2^53`，因此一张卡的条件概率偏差上界为 `25 / 2^53`。确定性的 24 万盘单测另验证哈希输出分布。
- `constellationsV2` 为账本的本地展示副本。新版启动、存档变化或页面恢复时读取账本并重建展示。共享存档已含对应轮次的记分时，新版会把修复后的副本写回。图鉴将两代计数相加，同一 roundId 同时出现在新版账本与 v18 旧 draw 时，以账本结果为准，从合并计数扣除一张旧卡。账本里无该 roundId 的 v18 真正历史发卡依原数呈现。
- v18 先发卡、新版后手读取过期存档并确认无卡时，旧页已经显示的卡无法撤回。新版以账本的无卡结果呈现，该局在图鉴中不重复入册，积分仍保留一次。新版先无卡或先发新卡、v18 后手覆盖整档时，账本同样优先。
- 公开缓存版本为 `v10-star-ledger`。精确清单包括新版账本模块、目录、36 张插画、来源页和 BSD 许可全文，退役缓存按注册 scope 匹配。公共 worker 激活和 claim 后询问根游戏页面是否已执行新版入口代码。未确认的根游戏页最多由该次激活导航一次，使用临时版本查询参数强制替换整个文档，保留游戏片段并由新版入口清除参数。已运行新版的页面及家庭路径保持原页。自动导航失败时可手动刷新。
- 星座结果和种子只用于公开本地存档。家庭同步与家长导出采用既有允许列表。数独记分、兑换、恐龙结算和家长设置沿用原实现。

### 旧页面仍存活时

Service Worker 不可用、旧页从 bfcache 恢复或自动导航未成功时，已加载的 v18 可以继续运行。它若用过期整档完成同一局，仍可能弹出一张旧规则卡。新版以权威账本呈现，忽略该旧重复，保持同局积分。IndexedDB 尚未成功登记待补时，恢复依赖本地存档或仍在线的新版页面重试。LocalStorage 和 IndexedDB 各自提交，在两次写入之间若同一存档被旧页覆盖且新版页同时退出，账本可能尚未收到待补。账本保护已经登记的记录，家庭及其他游戏整档的通用冲突处理沿用既有行为。

## 回环复验

安装仓库依赖后运行 `npm test`。浏览器运行使用已安装的 Playwright Chromium 和 WebKit。

```sh
npm install --no-package-lock --ignore-scripts
mkdir -p node_modules/.star-v18
git archive b373bb579194cca97967e7ba6c06b5235820e771 | tar -x -C node_modules/.star-v18
node scripts/star-cards-36-browser.mjs
STAR_ENGINE=chromium node scripts/star-cards-36-browser.mjs
node scripts/c36-review-browser.mjs
STAR_ENGINE=chromium node scripts/c36-review-browser.mjs
node scripts/star-cards-v11-regressions.mjs
STAR_ENGINE=chromium node scripts/star-cards-v11-regressions.mjs
```

旧的 12 项浏览器回归使用在加权规则下会出卡的确定性种子，仍检查原有慢加载、失败保存、读失败、焦点、跨标签和种子重试。新版脚本覆盖无卡、稀有卡重复、普通卡、旧新标签、混合模块及真实 SW 升级。复审脚本另外固定两代写入顺序，冻结后手的读取视图，逐次检查 localStorage、IndexedDB 和弹窗。截图和记录写入 `output/evidence/star-cards-36/`。

手动查看可运行 `node scripts/star-cards-36-browser.mjs --serve`，打开脚本输出的 `http://127.0.0.1:<随机端口>/#sudoku`。
