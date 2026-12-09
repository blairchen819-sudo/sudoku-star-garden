# 工程复盘｜W2-261209-0CDF99D8

| 实际工作 | 角色 | 会话／调用 | 模型 | 备注 |
| --- | --- | --- | --- | --- |
| 接单、设计、实现、验收、发布资料 | 本单 ORCA PM（主执行） | 本工作树终端 `term_3d698f5f-…` | Cursor Auto（本会话） | 直接实现，未另派开发 Worker |
| 独立评审 | 只读评审 | Cursor Task | composer-2.5 | PASS |

观察：

1. 根路径统一登录的关键是「静态包不含 public_id」：用 Edge 密钥 `SUDOKU_FAMILY_ENTRY_ROOT_PUBLIC_ID` 承接根 `{code}`，与既有 `/join/?e=` 并存。
2. 星座卡在家庭壳被故意关闭；恢复需同步改 `playAssets`、stage 读根 `dist/*.js` 的约定，以及 `stageAccountPlay` 对 `lobby-host.js` 的补丁锚点——改 `dist/play/` 而不改 `dist/` 根会导致 stage 仍出旧壳。
