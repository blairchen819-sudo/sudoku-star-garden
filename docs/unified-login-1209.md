# 统一公开家庭登录｜W2-261209-0CDF99D8

基线：Sites v27 / Edge v18 · `5593396b3fa0b6bd441ab4501bcddd7ec196c6a2`。关联已关闭 W2-261207-0EA41762。

## 规则

- **ENTRY**：正式站根路径 `/` 即家庭欢迎页与 6 位数字键盘。正确口令进入 `/play/` 大厅；错码限次。`/join/?e=<public_id>` 仍可用。根路径请求体为 `{ code }`，由 Edge 密钥 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID` 绑定档案；**静态包不含**家庭 public_id 或口令。无会话访问 `/play/`、`/garden/`、`/parent/`、`/family/` 均回根登录（`?next=`）；有效玩法会话访问旧路径进入 `/play/`。`/play/` 首屏不出现旧邮箱登录表单。
- **PARENT**：大厅「每日限额／家长设置」复用原界面。家庭账号用**独立家长数字口令**（与家庭入口口令不同）换短期家长票据；玩法票据不能写家长操作。默认口令拒绝易猜数字串；**仅**管理员指定的单家庭可用 `--admin-initial`（需 `SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID` 与 `--family` 一致）写入用户选定的初始六位口令。
- **CARDS**：家庭登录后的 `/play/` 壳加载星座图鉴（并入 `playAssets`）与恐龙图鉴；**大厅**提供「星座图鉴」「恐龙图鉴」两个清楚入口（不必先进入数独／凑十）。家庭通关星座写入授权档案账本（`includeOnline` 投影保留 `constellations`）；恐龙抽卡随玩法存档。刷新与新浏览器重登读回同一档案；游客本机旧档单独保留（欢迎页可下载），不自动投影到家庭。
- **PARENT 范围**：数字家长票据签发时绑定当时玩法档案；服务端只允许该档案的约定设置写操作。同户其他档案、异户、过期票据、私库流水／删除等均拒绝。
- **保全**：旧档、积分、卡片、兑换、续局不丢不重复。根路径清理旧公开离线 SW／缓存后仍显示统一登录。

## 运维（Peter）

1. 迁移 `supabase/migrations/20261209090000_family_parent_code.sql`。
2. Edge 密钥：既有 `SUDOKU_FAMILY_ENTRY_KEY`；新增 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID=<该户 public_id>`（与 `/join/?e=` 相同值）。
3. 家庭入口口令：`SUDOKU_FAMILY_ENTRY_KEY=… node scripts/family-entry-code.mjs --profile <档案 id>`（合成测试勿用正式口令）。
4. 家长口令（默认强口令）：`SUDOKU_FAMILY_ENTRY_KEY=… node scripts/family-parent-code.mjs --family <家庭 id>`。
5. 单家庭管理员初始家长口令（可接受用户指定弱口令）：`SUDOKU_PARENT_CODE_ADMIN_FAMILY_ID=<同一家庭 id> SUDOKU_FAMILY_ENTRY_KEY=… node scripts/family-parent-code.mjs --admin-initial --family <家庭 id>`。
6. 部署顺序：库 → Edge（含本单源）→ Sites（`dist/`，根为欢迎页）。正式双口令仅 Peter 注入。

## 回退

- Sites 回到 v27 静态源 `8d3795b`（或本单前根离线大厅）；Edge 回到 `5593396`；新表可保留。
- 关闭根入口：清空 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID`；`/join/?e=` 仍可按户使用。
- 关闭家长数字口令：`node scripts/family-parent-code.mjs --disable --family <id>`。

## 本机合成

```sh
node --test tests/family-entry.test.js
node scripts/family-entry-preview.mjs
node scripts/family-entry-browser-check.mjs chromium
# 根路径验收覆盖在同一浏览器脚本的 unified root 用例中
```

合成口令见 `scripts/family-entry-fixture.mjs`（`SYNTHETIC_FAMILY_CODE` / `SYNTHETIC_PARENT_CODE` / `SYNTHETIC_ADMIN_PARENT_CODE`）；勿写入台账。
