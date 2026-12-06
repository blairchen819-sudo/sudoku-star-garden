# 36 张星座卡

适用工单 W2-261206-19B4E082，验收项 C5–C7。公开游戏的候选从 Sites 第 18 版实源 `b373bb579194cca97967e7ba6c06b5235820e771` 开始。家庭玩法使用独立的 `dist/play/`。星座模块只由公开游戏动态加载。

## 图鉴

图鉴展示 36 张卡的正面，保留首批 12 张的 ID、顺序和旧张数。点击已收集的卡会打开背面。详情可翻回正面，抽中弹窗先显示正面。未收集卡仍显示中英文名和星图轮廓，可查看正面。关闭详情会将焦点送回原卡，关闭图鉴会将焦点送回入口。原生按钮支持 Enter、Space 和触屏，Tab 在当前弹窗中移动，Esc 关闭，当前卡面由状态文字读出。翻阅只改变页面中的显示状态。

正面使用 432×648 WebP 无字插画和 SVG 星图。背面使用可换行的 HTML 中英文、可选故事、天文亮点、编号 SVG 和代表星距离，对应 Edna 包中的 `cards.json`、`star-data.json`。这些资料合成静态 `dist/media/constellations/catalog.js`，与页面一起在现有 CSP 下离线加载。未使用预导出的平面卡片。

全部 36 张图使用新包无字插画，包括原 12 张。素材包 SHA-256 为 `08008ca696a761546e3719d9c96e1639458def25794bab6d588cbb879c803657`。图鉴和卡背均可打开 [来源与许可](../dist/media/constellations/credits.html)。插画署名 Edna Mode / OpenAI ImageGen，星图连线使用 Olaf Frohn 的 d3-celestial（随附 BSD 3-Clause 全文），代表星数据来自 David Nash / Astronomy Nexus 的 HYG v4.1（CC BY-SA 4.0）。卡背列出 IAU 星图及逐卡资料链接。

## 结算和升级

- 常规数独完成时，新版先在 IndexedDB `sudoku-star-garden-writes` 版本 1 的 `writes` 存储、`star-results` 键提交意图，注明 roundId、难度、拟记积分和时间，然后提交本地计分。计分成功后立即在保存锁内写入单独的账本收据，记录 roundId、记分后余额及时间。只有 IndexedDB 写锁时，收据使用记分所在的第二个锁事务。Web Locks 可用时，两步持有同一把存档锁。仅有 IndexedDB 写锁时，先在锁事务中提交意图，再用相同写锁重读并核对同一原始存档后记分。旧页面仍可打开原数据库。
- 重新载入时，已记分的意图进入待补。证据来自计分收据、已完成轮次及对应的有效数独积分，或已验证的 v18 旧发卡。即使异局的过期旧档覆盖了积分和完成列表，有收据的轮次仍有资格结算星座卡。观察到 v18 有效旧发卡的存档通知时，账本保留凭证，防止随后一个过期整档写入把该旧记录抹掉。没有有效记分的意图在确认没有旧页后清理。仅有 IndexedDB 写锁的两步提交留出短暂验证期，以免另一标签在提交间隙清理仍在途的意图。
- 公共 Service Worker 会枚举同源根游戏页面，含尚未受控的页面、数独、恐龙和大厅。只有所有根页面都及时回复当前版本握手，且二次枚举的页面编号一致，才允许继续。家长、家庭路径和其他页面不参与。探测失败、过期或无 worker 时保持待补，页面重新取得当前 worker、旧页自然离开或恢复响应后，焦点、可见性和定时重试会重新检查。
- 通过握手之后，新版在存档锁内重读。该轮已有 v18 发卡记录或可靠写入凭证时，账本记录 `rule: 'legacy'`，沿用旧卡且不再弹窗。其余轮次使用同库 `star-seed`，在单个读写事务确认唯一的新版结果。无卡也会写入账本。种子尚未确认的标签可显示另一标签已确认的同一账本结果，只有拿到权威种子的标签才能决定新规则结果。
- 两个 53 位哈希输入分别决定出卡和卡种。均匀 53 位值的前四分之一出卡。卡种取值模 660，12 张稀有卡权重各 5，24 张普通卡权重各 25。每张卡条件概率偏差上界为 `25 / 2^53`，另用固定 24 万盘检验分布。旧待补沿用原 12 张、`seed:roundId` 和等权规则。
- `constellationsV2` 是权威账本的展示副本。同一 roundId 有多条两代记录时以账本裁决去重。没有争议的旧历史仍按原数显示。经验证且已经存入账本的旧卡凭证，即使原始记录被覆盖，也按同一 roundId 恢复一张。权威新版裁决优先于旧卡凭证。图鉴、弹窗、胜利提示和最近一张使用合并后的有效记录重新计算，因此晚来的重复裁决可以更新已打开的卡片。 最近一张按奖励时间或账本保留的计分时间选取，缺少计分证据时间时可使用裁决时间。相同的有效时间按 roundId 字典序确定，缺时间的旧记录仍沿用旧版最近提示。
- 公开缓存版本为 `v13-star-deferred`，保留精确预缓存和同 scope 清理。Worker 升级只接管请求，旧页面自然在下次加载时更新，正在排队的输入、弹窗及草稿不会被 worker 主动重载打断。

### 兼容边界

- 旧页处于浏览器无法枚举的状态，或在检查后、提交前从 bfcache 恢复时，仍可能执行旧版发卡，实机发生频率尚未测量。新版权威账本保留已确认的结果，图鉴忽略同局的重复记录。
- 没有可用的公共 Service Worker 时，新规则待补会持续保留，直至检测恢复。BroadcastChannel 和 localStorage 心跳只能证明已响应的新页存在，无法证明不回应的 v18 不在，因此本版不以心跳替代枚举。
- IndexedDB 无法打开，或意图事务因配额或中止未完成时，只要既有保存锁正常，积分照常保存，该局保留为本地待补，恢复后重新登记。登记或收据尚未成功就遭遇旧整档覆盖时，仍可能失去资格。Web Locks 和 IndexedDB 写锁均不可用时，继续适用原有安全保存限制。
- 异局 v18 过期整档写入可覆盖原积分、进度和未见证的旧收藏。这属于已发布 v18 的继承行为。修订保护已确认结果、已存入账本的旧卡凭证和有计分收据的发卡资格。卡可能保留而原积分已丢失。恢复发卡时维持当前积分、完成表和兑换记录。
- 分数写入失败后仍显示胜利提示属于 v18 继承行为（F3），本次修订保留该路径。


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
