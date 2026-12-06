# W2-261206-19B4E082 天文星座集卡验收

基线公开提交 `2af9e285393fc36d6d34b65a676637ef4beb7fc0`。候选位于本工作树 `feat/edu-star-cards-1206-01`，静态目录仍为 `dist/`。视觉素材取自 Edna 同版包 W2-261206-129A28BB。

## 素材对照

| 字段 | 值 |
| --- | --- |
| schemaVersion | 1 |
| collectionId | `star-sudoku-constellations` |
| 卡 ID | `constellation-ori` `constellation-cas` `constellation-cru` `constellation-uma` `constellation-umi` `constellation-cyg` `constellation-lyr` `constellation-aql` `constellation-sco` `constellation-tau` `constellation-gem` `constellation-leo` |

运行时目录嵌入 `dist/star-album.js`（CSP `connect-src 'none'`，不 fetch）。卡面 WebP 在 `dist/media/constellations/`，上游许可 `dist/source/D3-CELESTIAL-LICENSE.txt`。

## 复跑

```sh
python3 -m http.server 8775 --bind 127.0.0.1 --directory dist
npm test
SUDOKU_URL=http://127.0.0.1:8775/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/star-cards-browser-check.mjs
SUDOKU_URL=http://127.0.0.1:8775/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/browser-check.mjs
SUDOKU_URL=http://127.0.0.1:8775/ PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/dino-browser-check.mjs
```

结算仍会自动打开 `#star-card-dialog`。既有走查通过 `scripts/star-dialog.mjs` 的 `dismissStarCardDialog` 在胜利后关闭弹窗，再点题库 / 恐龙等控件；不改变产品弹窗策略。窄屏 masthead 收紧（≤640 CSS px）并缩短入口文案为「星座」，避免新增入口撑破首屏 layout 断言。

`scripts/browser-check.mjs` 在候选上可完整跑通。`scripts/dino-browser-check.mjs` 已越过胜利抽卡拦截，但仍卡在基线十题语义欠账：脚本期望 `#dino-quota` 匹配 `/15 题.*3 局/`，现网文案为「今日还剩 3 / 3 完整局」（另有 `/第 1 \/ 5 题/` 等旧题量断言）。

## 机制摘要

- BR-01：4×4 / 6×6 / 9×9 仅在 `awardCompletion` 首次成功后调用 `settleStarDraw`；普通积分不变；无十题局 / 恐龙每日额度 / 随卡加分；升级旧档不补送。
- BR-02：12 卡等概率；`draws[roundId]` 幂等；重复只加张数；独立「星座图鉴」与详情；锁定 / 解锁 / 重复状态可观察。
- BR-03：`readFamily` 对旧档与缺字段的 v6 档仅附加空 `constellations`；恐龙 / 积分 / 贴纸 / 家长 PIN 边界不变。
- BR-04：中英 `name`/`fact`、独立 `myth`、详情图可点按放大。
- BR-05：无新探针 / 上传 / 付费 / 私库字段；不依赖五款工单数据方案。

## 无头覆盖与截图

默认保存在 `output/playwright/`（本地生成，已 gitignore）：

- `star-cards-album-locked.png` — 12 张未解锁
- `star-cards-detail-locked.png` — 锁定详情提示
- `star-cards-album-owned.png` — 首次解锁后 1/12
- `star-cards-detail-owned.png` — 双语科普与 myth（猎户座）
- `star-cards-detail-duplicate.png` — 重复计数「2 张」
- `star-cards-browser-check.txt` — 走查日志

未覆盖：真机 iPad Safari、家庭 Wi‑Fi、Sites 正式发布后的线上回归。

## 与五款工单（W2-261205-90A1E8F3）直接冲突点

日后同基线复验时优先核对：

1. **存档形状**：本单在家庭档 `sudoku-star-garden-v6` 增加顶层 `constellations`（`collectionId`/`counts`/`draws`/`last`）。五款私库 / 同步若假设 payload 白名单或严格 schema，需放行或映射该字段，否则同步可能丢收藏或拒写。
2. **结算时序**：本单在数独首次有效结算同事务写入星座抽卡。五款若改写 `awardCompletion`、事件流水或「完成」定义，需保证仍只在首次有效结算触发一次，且不补发历史完成。
3. **大厅 / 导航**：本单在 masthead 增加「星座图鉴」入口，并在切到恐龙时隐藏。五款大厅若替换 masthead 或统一壳层，需保留独立入口或等价导航。
4. **静态资源与 CSP**：新增 `star-cards.css`、`media/constellations/*`、`source/D3-CELESTIAL-LICENSE.txt`；仍保持 `connect-src 'none'`。五款若改 CSP 或资源打包路径，需继续允许同源卡面。
5. **命名空间隔离**：星座收藏键为 `star-sudoku-constellations`，与恐龙 `dino.album` 分离。五款若做统一「图鉴」抽象，不可合并计数或共用 draw 幂等键。
6. **不并入本分支**：本单不实现账号同步、私库事件、观察模式或另外三款玩法；合入顺序上应先对齐上述存档与结算边界再叠五款方案。
