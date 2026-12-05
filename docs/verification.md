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

## 6×6 新题库工程验证

工单 W2-261205-2EB15B54。Orca 原生 Codex PM 会话 `2bdad3a0-c986-4061-bd49-489944c7966e`，工作树 `Star-Sudoku-New-Six-Bank`，分支 `feat/sudoku-new-six-bank`，基线 `8d2ca3729c87be785798a6549c12516375b38070`。Lucy V2 的原工单登记了此工作树、PM 会话和 Peter 的固定原生回报窗口。

| 验证 | 结果 |
| --- | --- |
| 全量题库 | 按 [新库审核](puzzle-library-six.md) 运行审核与复现。两条命令输出均与 [机器报告](puzzle-library-six-audit.json) 逐字节相同。原重分档工具复验旧数据通过。按补充验收替换简单档第 1,260 题，新旧均为 18 个给定数。隔离放回原题时，审核按预期报错。其余 2,999 道题逐题比对无变动。 |
| 单元 | `npm test` 37 项通过。覆盖给定数配额、简单档全部只用裸单、题号、迁移、计分、礼物、月周边界和续玩。 |
| 无头 WebKit 26.4 | iPad 834×1194 和 1194×834 均从实际入口按档开局，验证三个给定数区间和题库总数、简单首题给定 19 个数字、触屏获 10 分、新库已解加一、切档、刷新和下一题。另测小 iPad、短横屏、分屏和手机，以及原 4×4、9×9 与礼物流程。 |
| 旧存档与并发 | 同一原点运行基线和候选，真实基线页面生成留有提示的进阶旧题。候选恢复题面及提示，完成得 20 分，新库进阶仍为已解 0/900，换新题后刷新仍在新库。旧页面继续写入 V4 后，候选仍保有新题和 20 分。另测 V3 同档暂存恢复、V4 双标签结算及 Web Locks / IndexedDB 写入回退。 |
| 独立 Claude Code 只读复盘 | Claude Code 2.1.332 经 CCSwitch 使用 Qwen3.8 Flash，medium。审阅迁移与跨标签、旧题结算和新库派发、配额与裸单、唯一解与保宫不变量，以及原玩法的代码和验收证据。结论为无阻断项，指出旧标签必须刷新才读取新版存档。工具模式收到 HTTP 400 后改用只读源码和日志输入，测试实际由工程环境运行。成功复盘的 CLI 记录为输入 6、缓存写入 21,657、输出 9,269 tokens。原始报告在 `output/playwright/claude-six-final-bundle.json`。 |

浏览器复跑命令见 README。本地证据在 `output/playwright/`，包括 `unit-six-bank.log`、`browser-check-six-bank-final.log`、`browser-live-baseline-upgrade.log` 及两种 iPad 方向的三档截图。WebKit 使用隔离测试配置验证密码门槛，Peter 负责正式站点的发布与真实设备验收。

新版在首次恢复时将原存档迁入新存储键。仍加载旧版脚本的标签继续写原键，刷新标签后即可使用新版存档。
