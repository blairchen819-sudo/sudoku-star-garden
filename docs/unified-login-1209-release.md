# 发布与回退｜W2-261209-0CDF99D8

在服：Sites **v28** 部署 `appgdep_6b18ba6408388191920015013e0a8eec`，候选 `8d500f1d02f50c964295c8d3b77f4111be2c846f`，正式站 https://sudoku-star-garden.mirroredpumpkin8.chatgpt.site ，受众 public。Edge 生产回读 v20（部署回执）。

相对旧基线：Sites v27 静态 `8d3795b` / Edge v18 源 `5593396`。

## 候选范围

- Sites：`dist/`（根欢迎页；`/garden/` `/parent/` `/family/` 跳转统一登录；`/play/` 无邮箱首屏，含星座／恐龙图鉴与家长数字口令门）
- Edge：`private/family-entry.js`（根 `{code}`）、`private/family-parent-code.js`（`--admin-initial` / `allowWeak`）、`private/public-game.js`、`supabase/functions/family/index.ts`
- 库：`supabase/migrations/20261209090000_family_parent_code.sql`

## 已执行发布（Peter）

1. 应用家长口令迁移与正式家庭绑定
2. Edge 根入口密钥与家长配置
3. Sites 归档同版 `dist/` 并部署 v28（`archive_hash` 见票目录 `20261209-v28部署回执.json`）
4. 生产双浏览器验收通过（票目录 `20261209-v28生产双浏览器验收.json`）；独立复核中

## 回退

1. Sites → v27 静态源 `8d3795bb7a85a8fe5540b66c1292c8907772a45f`（或本单前根离线大厅）
2. Edge → `5593396b3fa0b6bd441ab4501bcddd7ec196c6a2`
3. 新表可保留；清空 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID` 即关闭根 `{code}`；`--disable` 关闭家长数字口令

## 工程验证（交付候选）

| 检查 | 结果 |
| --- | --- |
| `npm test` | 258 pass / 8 skip |
| `family-entry-browser-check.mjs chromium` | 9/9 |
| `family-entry-browser-check.mjs webkit` | 9/9 |
| 独立评审 | PASS（补证复检） |
| 同版无头证据（已迁出工作树） | `outputs/STAR-SUDOKU-UNIFIED-LOGIN-1209/evidence-8d500f1-family-entry/` |
