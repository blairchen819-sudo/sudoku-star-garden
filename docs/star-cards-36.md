# 36 张星座卡

适用工单 W2-261206-19B4E082，验收项 C5–C7。公开游戏的候选从 Sites 第 18 版实源 `b373bb579194cca97967e7ba6c06b5235820e771` 开始。家庭玩法使用独立的 `dist/play/`。星座模块只由公开游戏动态加载。

## 图鉴

图鉴展示 36 张卡的正面，保留首批 12 张的 ID、顺序和旧张数。点击已收集的卡会打开背面。详情可翻回正面，抽中弹窗先显示正面。未收集卡仍显示中英文名和星图轮廓，可查看正面。关闭详情会将焦点送回原卡，关闭图鉴会将焦点送回入口。原生按钮支持 Enter、Space 和触屏，Tab 在当前弹窗中移动，Esc 关闭，当前卡面由状态文字读出。翻阅只改变页面中的显示状态。

正面使用 432×648 WebP 无字插画和 SVG 星图。背面使用可换行的 HTML 中英文、可选故事、天文亮点、编号 SVG 和代表星距离，对应 Edna 包中的 `cards.json`、`star-data.json`。这些资料合成静态 `dist/media/constellations/catalog.js`，与页面一起在现有 CSP 下离线加载。未使用预导出的平面卡片。

全部 36 张图使用新包无字插画，包括原 12 张。素材包 SHA-256 为 `08008ca696a761546e3719d9c96e1639458def25794bab6d588cbb879c803657`。图鉴和卡背均可打开 [来源与许可](../dist/media/constellations/credits.html)。插画署名 Edna Mode / OpenAI ImageGen，星图连线使用 Olaf Frohn 的 d3-celestial（随附 BSD 3-Clause 全文），代表星数据来自 David Nash / Astronomy Nexus 的 HYG v4.1（CC BY-SA 4.0）。卡背列出 IAU 星图及逐卡资料链接。

## 结算和升级

- 常规数独只在首次有效记分时抽取。权威种子沿用 `sudoku-star-garden-writes/writes` 中的 `star-seed`，同源标签共享。IndexedDB 无法打开时沿用旧版在序列化写入中采用本地存档种子的退路，已打开的数据库若事务失败则保留待补并重试。
- 两个带不同前缀的 53 位哈希输入分别决定出卡和卡种。均匀 53 位值位于前四分之一时出卡。第二个值模 660 落入 12 个权重为 5 的稀有区间或 24 个权重为 25 的普通区间。每个余数与理想值的偏差最多为 (1/2^{53})，因此一张卡的条件概率偏差上界为 (25/2^{53})。确定性的 24 万盘单测另验证哈希输出分布。
- 新结果存为同一本地存档中的独立顶层字段 `constellationsV2`，按 roundId 持久化。无卡结果为 `{ id: null }`，重复卡只加该卡数量。暂时无法结算时先同积分保存新版 `pending`。读取已有结果时不修改计数、结果或最近出卡记录。
- v18 的 `game.js` 通过 `readFamily`/v4 `readSave` 读入完整存档，并以 `serializeFamily` 展开保存顶层字段。旧代码只会重写 `constellations`，旧待补只会消费 `constellations.pending`。新旧版继续使用原有 Web Locks 或 IndexedDB 写入锁，由首次有效记分的页面决定本局归属。新版续补旧待补时保持旧哈希、原始 12 张顺序及等权规则。图鉴把两个计数字段相加。新版模块仍提供 v18 的函数签名，旧 `game.js` 加载新版模块时继续用旧规则，并检查该 roundId 是否已由新版认领。
- 公开缓存版本为 `v9-star-cards`。精确清单包括新版目录模块、36 张插画、来源页和 BSD 许可全文。清理仍按注册 scope 匹配。
- 星座结果和种子只用于公开本地存档。家庭同步与家长导出采用既有允许列表。数独记分、兑换、恐龙结算和家长设置沿用原实现。

## 回环复验

安装仓库依赖后运行 `npm test`。浏览器运行使用已安装的 Playwright Chromium 和 WebKit。

```sh
npm install --no-package-lock --ignore-scripts
mkdir -p node_modules/.star-v18
git archive b373bb579194cca97967e7ba6c06b5235820e771 | tar -x -C node_modules/.star-v18
node scripts/star-cards-36-browser.mjs
STAR_ENGINE=chromium node scripts/star-cards-36-browser.mjs
node scripts/star-cards-v11-regressions.mjs
STAR_ENGINE=chromium node scripts/star-cards-v11-regressions.mjs
```

旧的 12 项浏览器回归使用在加权规则下会出卡的确定性种子，仍检查原有慢加载、失败保存、读失败、焦点、跨标签和种子重试。新版脚本补充专门的无卡、重复稀有卡、普通卡、新旧标签、混合模块和真实 SW 缓存升级。截图和记录写入 `output/evidence/star-cards-36/`。

手动查看可运行 `node scripts/star-cards-36-browser.mjs --serve`，打开脚本输出的 `http://127.0.0.1:<随机端口>/#sudoku`。
