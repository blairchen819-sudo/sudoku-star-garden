# W2-261205-3DDD5267 恐龙图鉴与题库验收

基线是公开第 8 版 `29e166a3f20a3e56ca5f480b47c2849909304b5a`。候选位于本工作树 `feat/sudoku-dino-cards`，静态目录仍为 `dist/`。Sites 绑定清单 `appgprj_6b1359f6f3688191a31ed013866a827e` 与正式网址由 Peter 沿用同址发布。

## 复跑

```sh
python3 -m http.server 8766 --bind 127.0.0.1 --directory dist
npm test
node scripts/dino-puzzle-bank.mjs verify
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" SUDOKU_URL=http://127.0.0.1:8766/ node scripts/dino-browser-check.mjs
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" SUDOKU_URL=http://127.0.0.1:8766/ node scripts/dino-cards-browser-check.mjs
```

## 机制摘要

- 题库：入门 / 进阶各 120，合计 240；按多重集查重；每档本地洗牌队列，走完再洗并尽量避免跨轮紧邻重复；发题时牌位再洗。
- 抽卡：设计稿列表前 15 为通用组，后 15 为三张牌独占。两张牌只抽通用；三张牌先抽分组（独占 70% / 通用 30%）再组内均匀。允许重复，结算页显示首次 / 重复与张数，不加分。
- 结算抽卡与本局结算同一次本地存档提交；同一 `run.id` 幂等，刷新 / 重试不重抽。
- 图鉴与陪玩、足迹倒计时、减少动态效果；图片来自 Peter 开放授权 manifest，附 `docs/dino-image-licenses.json` 与 `dist/media/dino/licenses.json`。

## 截图

默认保存在 `output/playwright/`：

- `dino-cards-draw-portrait.png` / `dino-cards-draw-landscape.png`
- `dino-cards-album-portrait.png` / `dino-cards-album-landscape.png`
- `dino-cards-detail-portrait.png`
- `dino-ipad-portrait.png` / `dino-ipad-landscape.png`
