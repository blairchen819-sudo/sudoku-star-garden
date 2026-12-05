# 首版工程验收记录

原单 W2-261204-FE899563。验证范围为本地静态站点、无头 WebKit 和局域网绑定的同主机访问。

| 验证 | 结果 |
| --- | --- |
| `npm test` | 12 项通过，独立搜索校验四档 256 局各有唯一解，验证分级技巧、变体和稳定 ID。覆盖四档在 0、1、2 次提示下的结算、存档恢复和完成锁定。 |
| 无头 WebKit 26.4 触控 | 验证 834×1194、1194×834、768×1024、1024×768 四种 iPad 视口，以及 375×667 手机竖屏。各视口检查两种棋盘尺寸和主控件至少 44px，完成触控填数。四种 iPad 视口内棋盘和主控件均可见，手机竖屏可向下滚动到控件。 |
| 浏览器完整游戏 | 4×4 在竖屏完成，使用两次提示后获得 4 分和首张贴纸。9×9 在横屏完成，获得 20 分。验证题目固定、冲突、检查、擦除、撤销、笔记、提示额度、换题保护、键盘、切换难度续玩、刷新续玩和同局防重复计分。 |
| 存储和网络 | 无存储时可完成题目，损坏存档可在下一次保存时恢复。浏览器访问和资源请求全部同源，无浏览器及 HTTP 错误。WebKit 可用主机的局域网地址访问，`public/` 外的产品说明返回 404。 |
| 独立只读复盘 | 初审发现双标签页同步后可能重置选中格。已修复并加入浏览器回归验证。独立复核在 WebKit 重跑 12 次，原局同步均保留选中格，另一页换题后须重新选格才可填写。 |

可复跑命令见 README。工作树本地的 `output/playwright/results-lan.txt` 和 `unit-tests.txt` 保留运行日志，同目录保留横屏、竖屏、手机与胜利贴纸截图。

实体 iPad Safari、真实设备旋转和另一台设备经家庭 Wi-Fi 访问待 Peter 试玩验收。工程验证使用短暂的本地测试监听，最终试玩用 README 中的启动命令建立。

## 6×6 与每月挑战工程验证

原工单 W2-261205-FFC5E114。Orca 原生 PM 会话 `98787a34-4aa8-48f8-8eb7-2d4d85f99ae3`，Codex 线程 `01a243be-d90c-78d3-9ef2-dd066c216611`。开工时 `orca agent show` 已确认工作树 `Star-Sudoku-Monthly-Rewards` 和 Peter 的原生回报地址。会话记录显示 Orca Desktop → Codex `gpt-6.2-sol`（medium）。开工时 `git status -sb` 干净，分支为 `feat/sudoku-six-monthly-rewards`，HEAD 为 `9bee7fd450e4a4cd1babef78d715839a86d23aaa`。

| 验证 | 结果 |
| --- | --- |
| `npm test` | 22 项通过。覆盖 6×6 三档各 67 道题的唯一解和技巧等级、变体稳定性、旧题号、计分、迁移与跨月兑换。 |
| 无头 WebKit 26.4 | 用触控实走四个 iPad 视口及 375×667 手机视口。完整完成 4×4、6×6 和 9×9，验证独立续玩、提示、键盘、过关分数和刷新。 |
| 每月挑战及礼物 | 页面设置目标和礼物，查看锁定原因，过关解锁并确认一笔兑换。两标签页同时确认同一礼物只扣一次。调整时钟跨北京时间月初，旧确认失效，余额归零，改名停用后历史仍显示原名和原积分。 |
| 跨标签页及旧版 | 测试 Web Locks 及禁用 Web Locks 时的 IndexedDB 回退。另测旧版存档升级和旧版标签页回写保护。页面存储不可用时仍可玩，损坏存档可在后续保存时恢复。 |

证据见 `output/playwright/unit-monthly.txt`、`output/playwright/browser-monthly.txt` 和同目录截图。仓库无 GitHub 工作流，传统 GitHub CI 不适用。实体 iPad Safari、真实旋转、另一台设备跨 Wi-Fi 及 Sites 正式网址上的本次版本留给 Peter 验收。Sites 绑定和访问权限沿用原配置。

## 题库工程验证

工单 W2-261205-22432F7C。Orca 原生 Codex PM 会话 `bf9c4d9e-18fd-4cea-b48f-bea0d8a98805` 在隔离工作树 `Star-Sudoku-Puzzle-Library` 和分支 `feat/sudoku-puzzle-library` 开工，起点为 `42ca7f48731614821928a46fc3d19599af36cbd8`。

| 验证 | 结果 |
| --- | --- |
| `node scripts/puzzle-library.mjs verify` | 7 档各 1,000 道，共 7,000 道。逐题审核答案、唯一解、行列宫、档位、逐格重复和对称等价。检查旧种子及其布局和变体。见[全量审核](puzzle-library-audit.md)及[机器报告](puzzle-library-audit.json)。 |
| `npm test` | 29 项通过，包括原解题器对全库的分档复核、v1/v2 迁移、可追踪完成记录、各档续玩、跨月、跳题回绕、耗尽、重复结算与损坏的当前题恢复。 |
| 无头 WebKit 26.4 | 四个 iPad 视口与一个手机视口通过 44px 控件和三种棋盘触控测试。iPad 横竖屏均从题库入口实走到完成、计数变化和换题。首载读取清单和当前档数据，测试请求全部同源。 |
| 双标签和跨月 | Web Locks 和 IndexedDB 两个路径均验证同一题并发完成只计一笔积分和题库记录。第三标签打开题库实时看到变化。等待另一标签的切档写锁时停用旧棋盘。北京时间跨月后月度积分从零累计，题库完成数及总积分保留。 |
| 旧玩法和边界 | 实走贴纸、月度礼物、重复兑换保护、旧档累计积分、浏览器无存储、跳过后回访、耗尽提示和切档。 |

```sh
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/browser-check.mjs
```

工作树的 `output/playwright/` 内保留 `unit-library.txt`、`catalog-library.txt`、`browser-library.txt`、`library-portrait.png` 和 `library-landscape.png`。该仓库无 GitHub 工作流，GitHub CI 不适用。正式站点发布及真实设备验收由 Peter 负责，工程候选只在此工作树提交。
