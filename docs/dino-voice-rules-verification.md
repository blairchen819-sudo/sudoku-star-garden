# W2-261205-CAB841B5 工程验收

基线是 Sites 第 9 版 `1b230dcfe3475347e4d6992af2a55347e7f04e3a`。候选位于 `feat/dino-voice-and-rules-cab841b5`，静态目录仍为 `dist/`。原站点发布由 Peter 处理。

## 规则摘要

- 每局固定完成 10 题；至少一次正确凑 10 才计完成；不可跳过未完成题。
- 第 10 题首次答对即完整结算并发一张随机卡；刷新 / 跨标签对同一 run id 只发一次。
- 提前结束或超时：显示未完成，不抽卡，不计入每日三局。
- 上海自然日两档合计最多 3 局完整结算；完成后拒绝第四局；跨日恢复。
- 旧档 5 题 / 15 题等额度在加载时被改写为固定 10×3，家长只能改每局秒数。
- 已解锁卡片详情提供「播放英文配音」；点按才播，可停；切卡 / 退出停止；未解锁无按钮。

## 积分与未完成

未完成局若已有答对得分，仍记入当月恐龙积分（保留原计分），但不抽卡、不消耗完整局额度。单元测试 `incomplete end and timeout keep score but never draw or consume a complete slot` 覆盖该取舍。

## 复验

```sh
python3 -m http.server 8875 --bind 127.0.0.1 --directory dist
npm test
PLAYWRIGHT_MODULE=$PWD/node_modules/playwright SUDOKU_URL=http://127.0.0.1:8875/ \
  node scripts/dino-voice-rules-browser-check.mjs
```

浏览器脚本覆盖：30 素材 SHA、未完成不抽卡、第 10 题结算抽卡、刷新 / 跨标签、第三 / 第四局、跨日、真实点击播放 / 停止、未解锁无按钮、礼物与每月挑战家长入口、iPad 横竖屏截图。

证据默认在 `output/playwright/`（本地，已 gitignore）。同源 SHA 清单入库于 `docs/dino-voice-sha256.json`，干净检出可复验 `dist/media/dino/voice/`。
