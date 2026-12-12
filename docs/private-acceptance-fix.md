# 私库验收修复

工单 W2-261205-90A1E8F3。使用本机 SQLite、合成账号和 Chromium 无头浏览器验证。新走查从空流水开始，两天的送蛋记录均由实际操作产生。未提交、未发布。

## 家长限额和接口

- 家长登录私库后，可逐款保存每日总开局、其中观察开局和暂停。输入范围 0–100，观察额度不超过总额度。旧档案默认沿用总计 3 次、其中观察 1 次。保存后显示上海日期、实余和暂停状态。
- `GET /api/profiles/:profile/limits` 和 `PUT /api/profiles/:profile/limits/:game` 需要家长授权，写入字段为 `daily_limit`、`observation_limit`、`paused`。服务端校验授权对应的家庭和档案。
- 游戏授权用 `GET /api/game/limits` 读取 `{shanghai_date, games}`。每款返回配置、`paused` 和 `remaining: {total, observation}`。暂停时保留数值余额，页面显示暂停并禁止开局。页面定期和重新聚焦时刷新，后端开局在写事务内再次检查。调整到低于当日已用时实余为 0，跨上海午夜重新计算。
- `POST /api/game/rounds` 同事务扣减和分配。成功返回真实额度、服务端开始时间和截止时间。幂等重复提交不再扣次。暂停返回 `game_paused`，额度不足返回 `daily_limit`。另一个授权可用 `POST /api/game/rounds/:id/attach` 接手同档案、同同意世代的既有流水，无新开局扣次。
- 公开匿名入口继续使用本机 PIN 和保护限额。私库页的设置入口指向家长私库，个人积分仍由该档案的浏览器存档计算。

## 产品模式和观察比较

| 页面玩法 | 私库 mode | phase | category |
| --- | --- | --- | --- |
| 普通玩法，包括数独、经典凑十、扩展练习和三新玩法普通入口 | `play` | `practice` | `play` |
| 观察，包括独立数独观察入口和凑十观察 | `observation` | `formal` | `observation` |

三新玩法的普通渲染器保留内部枚举 `practice`，私库桥接统一记 `play`。旧 API 普通别名和既有流水读作 `play`，按 `mode=play` 查询时同时覆盖旧值。昆虫教学示范不进入正式开局，历史教学流水可用 `teaching` 查询。

- 送蛋按档案与难度保存分配。每对同起点、终点、步数、转弯数和分支数，行走序列不同。初始条件交替，另一条路线在较晚的上海日期分配。保留记录覆盖已分配但尚未呈现的路线，避免重复用作未见题。超过原流水保留窗口后，分配记录继续去重。
- 查询和导出支持上海日期、游戏、题库版本、条件、难度、模式、阶段和类别。事件聚合按难度分组。送蛋和数独的 `assignments` 另给出已分配记录和证据状态，区分完成、显式中断、缺呈现、缺末尾与原流水已过期。`gap_before` 表示到达事件前缺失的序号，累计值不将未收到的动作当作答案。
- 数独观察使用独立冻结的 `sudoku-observation-v1`，按当前难度用档案的未分配题。新增独立棋盘和零分结算，不改变普通难度、棋盘进度或月积分。答题和结局可按版本、条件与难度回查。
- 凑十观察复用 `dinoObservationPlan`、`dinoObservationEvents`。首题签名随开局事务登记，后续每道题呈现前登记升序牌面。其他授权读同一档案的服务端已见集合，重复牌面在分配时拒绝。离线不得确认新的凑十观察题。

## 存档、续局与删除

- 同源浏览器的私有进度、积分、可恢复局和游戏设置使用稳定档案键 `synthetic-profile:<id>:`。Bearer 仅在当前标签的会话存储，与档案存档分离。家长限额、观察分配与私库流水在服务端跨授权共享，其余本地游戏进度不按设备同步。公开存档不导入私库。旧临时私有存档仅在原授权标签仍保存时能迁入。
- 三新玩法用同一大厅快照恢复，私库桥接不再在加载时主动记 `reload` 结束。当前版本的私库使用 Service Worker 缓存游戏资源。账号模式要求在线开局；已配对设备可使用事先领取的离家预留。分别见[断网续局](private-offline-resume.md)与[离家开新局](away-new-rounds.md)。
- 待送仍按授权隔离，条目附档案和同意世代。同一浏览器成功撤回或删除后，家长标签写入档案撤回标记，清理该档案待送。删除同时清理该档案游戏存档，阻止旧标签重新写入。其他档案待送保留。撤回后已收历史仍可查询或导出，删除后服务端相关数据级联移除。
- 完全离线的其他物理设备无法收到删除或撤回通知。重连后服务端拒绝过期或已撤回的授权，待送按错误回执清理。新授权不会主动重放旧授权队列。合成私库仍为本机回环服务，跨设备测试使用同一服务的两个隔离浏览器上下文。

## 验证

- 自动化单测 `npm test`，见 `output/evidence/private-fix/unit.txt`。
- Chromium 无头 `node scripts/private-fix-browser.mjs`，见 `output/evidence/private-fix/browser.json` 和 `browser.txt`。包含两上海日真实送蛋配对、两次授权、私库余额、数独零分、凑十状态及待送删除。
- Chromium 五款玩法、家长查导、公共旧存档回归 `node scripts/private-closeout-browser.mjs`，见 `output/evidence/private-fix/closeout-regression.txt`。
- Chromium 待送回放回归 `node scripts/private-browser-check.mjs`，见 `output/evidence/private-fix/queue-regression.txt`。
