# 发布与回退｜W2-261209-0CDF99D8

候选基线相对在服：Sites v27 静态 `8d3795b` / Edge v18 源 `5593396`。

工程候选：以本分支 HEAD 为准（统一公开入口边界 + 单家庭管理员初始家长口令；承接大厅图鉴补证 5923708546a6f5d1739eff70bbf01fa0a3627449）。

## 候选范围

- Sites：`dist/`（根欢迎页；`/garden/` `/parent/` `/family/` 跳转统一登录；`/play/` 无邮箱首屏，含星座／恐龙图鉴与家长数字口令门）
- Edge：`private/family-entry.js`（根 `{code}`）、`private/family-parent-code.js`（`--admin-initial` / `allowWeak`）、`private/public-game.js`、`supabase/functions/family/index.ts`
- 库：`supabase/migrations/20261209090000_family_parent_code.sql`

## 发布顺序（Peter 授权后）

1. 应用迁移 `20261209090000_family_parent_code.sql`
2. Edge：`SUDOKU_FAMILY_ENTRY_KEY`（既有）+ `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID=<public_id>`；部署本候选 Edge 源
3. 注入正式家庭口令与家长口令（`family-entry-code.mjs` / `family-parent-code.mjs`；单家庭用户指定初始口令用 `--admin-initial` + `SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID`）；**勿写入台账**
4. Sites：归档本候选 `dist/`，保留当前访问权限
5. 抽检：匿名打开 `/` `/play/` `/garden/` `/parent/` `/family/` → 统一家庭登录；口令进大厅 → 图鉴与家长数字口令；旧 `/join/?e=` 与无关家庭仍隔离

## 回退

1. Sites → v27 静态源 `8d3795bb7a85a8fe5540b66c1292c8907772a45f`（或本单前根离线大厅）
2. Edge → `5593396b3fa0b6bd441ab4501bcddd7ec196c6a2`
3. 新表可保留；清空 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID` 即关闭根 `{code}`；`--disable` 关闭家长数字口令

## 工程验证（本候选）

| 检查 | 结果 |
| --- | --- |
| `npm test` | 见终态（以 HEAD 实测为准） |
| `family-entry-browser-check.mjs chromium` | 见终态 |
| `family-entry-browser-check.mjs webkit` | 见终态 |
| 独立评审 | 见终态 |
