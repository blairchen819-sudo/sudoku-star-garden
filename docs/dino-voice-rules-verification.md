# W2-261205-CAB841B5 工程验收

基线是 Sites 第 9 版 `1b230dcfe3475347e4d6992af2a55347e7f04e3a`。候选位于 `feat/dino-voice-and-rules-cab841b5`，静态目录仍为 `dist/`。原站点发布由 Peter 处理。

## 规则摘要

- 每局固定完成 10 题；至少一次正确凑 10 才计完成；不可跳过未完成题。
- 第 10 题首次答对即完整结算并发一张随机卡；刷新 / 跨标签对同一 run id 只发一次。
- 提前结束或超时：显示本次答题反馈与未完成，不抽卡、不记入月积分，不计入每日三局。
- 上海自然日两档合计最多 3 局完整结算；完成后拒绝第四局；跨日恢复。
- 旧档 5 题 / 15 题等额度在加载时被改写为固定 10×3，家长只能改每局秒数。升级日旧 usage 不回填新 completes（有限影响仅迁移当天）。
- 已解锁卡片详情提供「播放英文配音」；点按才播，可停；切卡 / 退出停止；未解锁无按钮。

## 积分与未完成

只有完整十题结算才 `recordCompletion` 入账并可兑换；提前退出或超时保留结束页反馈分数文案，但 `credited=false`，月余额不变。单元测试与无头脚本覆盖退出/超时无积分、完成入账、重复结算不重复记分。

## 复验

```sh
python3 -m http.server 8875 --bind 127.0.0.1 --directory dist
npm test
PLAYWRIGHT_MODULE=$PWD/node_modules/playwright SUDOKU_URL=http://127.0.0.1:8875/ \
  node scripts/dino-voice-rules-browser-check.mjs
```

浏览器脚本覆盖：30 素材 SHA、未完成不抽卡、第 10 题结算抽卡、刷新 / 跨标签、第三 / 第四局、跨日、真实点击播放 / 停止、未解锁无按钮、礼物与每月挑战家长入口、iPad 横竖屏截图。

证据默认在 `output/playwright/`（本地，已 gitignore）。同源 SHA 清单入库于 `docs/dino-voice-sha256.json`，干净检出可复验 `dist/media/dino/voice/`。
