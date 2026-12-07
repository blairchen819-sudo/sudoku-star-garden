# 家庭星座图鉴与 iPad 缓存升级

W2-261206-19B4E082。比对基线 `28c1b5b575f2dac72b63bb46fb7cde520e1b2934`，即 Sites v20 和协调者确认的 family Edge v10。所有浏览器请求限于合成环境的 127.0.0.1 回环入口。分支 `feat/edu-star-cards-ipad-1206` 只在本工作树提交。

## 修订 9 · 普通到期保留整档与按条目消费待抽

在 `e96332cafa314034a3e89a8f94479abc7ba37715` 上修复复验指出的两个问题。WebKit 与 Chromium 家庭夹具均为无头 iPad Mini 竖屏 768 × 1024，使用回环入口和合成档案。

### P1 · 到期重登完整续接

- 普通 24 小时到期、401 或非撤权 403 停止旧适配器，账户缓存及其 `local`、`draft`、`pending`、`openings` 和星卡元数据逐字节保留。旧适配器迟到的响应不能推进同步。状态文案提示本机进度已保留，重登后继续同步。首条就绪 GET 注入 401 后，仍保留原档和备份，重登同 epoch 后读到 12 张旧卡、原种子及设备观察记录 `egg-obs-07`。 [首条 401 WebKit](revision-9/initial401-webkit.log) · [首条 401 Chromium](revision-9/initial401-chromium.log)
- 迁移后的驻留页让 SQLite 接受第一处笔记的 PUT，丢弃其回执，断网记录第二处笔记，再模拟 24 小时到期并触发 focus。两引擎均验证重登前原始缓存未变，重登后两处笔记均在本机及 SQLite，旧册 12 张、猎户座重复数 3、原种子、星卡账本与设备观察记忆全部保留。第一笔操作 ID 一次入库、一次幂等重试，待送队列排空，奖励账本保持原样。额外复现发现，重复回执后直接用过期修订提交后续草稿会导致服务端拒绝该草稿。候选先确认权威修订和快照正是冻结 PUT 的结果，然后续送后续草稿。存在其他权威更新时沿用原冲突规则。 [修前删档](revision-9/before-expiry.log) · [修前连续草稿](revision-9/before-duplicate-webkit.log) · [WebKit](revision-9/expiry-webkit.log) · [Chromium](revision-9/expiry-chromium.log)
- 到期后拿到更高 epoch 时，旧队列没有 PUT 请求，权威档不包含旧笔记或观察记忆，旧账本和备份已清理。可信 JSON 403 `session_revoked`、家长升代和删档仍关闭双标签，清除共享账户记录及同或更低 epoch 副本。 [升代重登 WebKit](revision-9/epoch-relogin-webkit.log) · [升代重登 Chromium](revision-9/epoch-relogin-chromium.log) · [可信 403 WebKit](revision-9/revoked-webkit.log) · [可信 403 Chromium](revision-9/revoked-chromium.log) · [家长升代 WebKit](revision-9/epoch-webkit.log) · [家长升代 Chromium](revision-9/epoch-chromium.log) · [删档 WebKit](revision-9/deleted-webkit.log) · [删档 Chromium](revision-9/deleted-chromium.log)

### P2 · 双适配器部分消费

同 epoch 的 `confirmed` 和 `pending` 分别按 ID 取并集，账户记录对同 ID 优先。消费时先把剩余条目落到账户记录，再从读取的同一份备份移除已写回或已消费的内容。账户记录还未建立时只从备份移除指定 ID，并保留剩余条目和旧收藏。旧适配器无法消费高 epoch 副本。

复现让两个适配器共享一份历史备份，内有两条已确认和两条旧待抽。A 普通退出，B 暂停首笔权威请求，写入自己的待抽，再消费一条确认。请求完成前后均读回另一条确认、两条旧待抽和 B 的新待抽。额外探针检查账户同 ID 优先、空账户下部分消费、较高 epoch 备份保留及停止的适配器不能改档。 [修前两条旧待抽丢失](revision-9/before-mixed.log) · [WebKit](revision-9/account-webkit.log) · [Chromium](revision-9/account-chromium.log)

### 回归及差分

- v20、v21 和 v22 的门闩普通刷新与离线草稿各在双引擎通过。真实 SQLite 保留红绿灯训练与路线、两日送蛋及离线笔记，客户端保留原 12 张收藏和设备观察记录。较高修订的 409 交接也通过。 [v20 直达 WebKit](revision-9/v20-direct-webkit.log) · [v20 离线 Chromium](revision-9/v20-offline-chromium.log) · [v21 离线 WebKit](revision-9/v21-offline-webkit.log) · [v22 离线 Chromium](revision-9/v22-offline-chromium.log) · [冲突 WebKit](revision-9/conflict-webkit.log) · [冲突 Chromium](revision-9/conflict-chromium.log)
- 私有 API 26 项逐项与 v22 一致，普通重登和 `403 null` 双标签复验通过。全量 `npm test` 219 项，212 通过、7 跳过、0 失败。v22 基线 218 项逐项相同，新增的门闩单测通过。 [API WebKit](revision-9/api-webkit.log) · [API Chromium](revision-9/api-chromium.log) · [重登 WebKit](revision-9/relogin-webkit.log) · [重登 Chromium](revision-9/relogin-chromium.log) · [403 null WebKit](revision-9/null-webkit.log) · [403 null Chromium](revision-9/null-chromium.log) · [TAP 对照](revision-9/npm-v22-comparison.log)
- 红绿灯和送蛋跨日浏览器回归双引擎通过。首批并行运行时，WebKit 红绿灯在家长暂停后的按钮等待超时，送蛋将合成会话检查的 401 计为控制台错误。用同一候选和同一夹具分别复跑通过。送蛋 Chromium 沿用修订 8 的本机适配夹具。 [红绿灯首轮及 Chromium](revision-9/insect-browser-initial.log) · [红绿灯 WebKit 复跑](revision-9/insect-webkit.log) · [送蛋 WebKit 首轮](revision-9/egg-webkit-initial.log) · [送蛋 WebKit 复跑](revision-9/egg-webkit.log) · [送蛋 Chromium](revision-9/egg-chromium.log)
- 本轮 Sites 只改家庭账户同步、会话文案和家庭 Worker 的 104 项清单。公开根游戏制品零变化。Edge 仍是相对 v22 的 37 个实际加载模块中仅有之前批准的 `family/index.ts` 及生成的 `public-game.js` 两项差异。本轮无新增 Edge 差分，`deno check` 通过，Supabase 迁移零变化。 [保护面](revision-9/protected-paths.log) · [Edge](revision-9/edge.log) · [模块哈希](revision-9/edge-diff.tsv) · [清单](revision-9/manifest.log)

**风险**。尚未接管的旧 v20/v21/v22 驻留页若在到期后先触发 focus，旧壳会在本机先删缓存。实体 iPadOS 主屏生命周期仍待实机验证。

## 修订 8 · 会话到期及旧草稿补齐

在 `9823e82661d86c7ce7aee5726e67fa60e17065ca` 上修复独立复验的 P1 和 P2。保留修订 1–7 的提交及证据。复验仅用 127.0.0.1、合成账号和数据、无头 WebKit 与 Chromium。家庭浏览器夹具使用 iPad Mini 竖屏 768 × 1024。

### P1 · 自然到期与授权撤回

普通会话到期、401 或非撤权 403 结束旧会话。停同步并移除账户缓存前，按同一 epoch 备份尚未迁移的收藏、旧待抽以及还未写进账本的确认和待抽状态。原图鉴和已有备份保留。如果无法写入必要的备份，账户缓存继续留在本机。账号重新登录后由同 epoch 的新同步适配器接回，图鉴消费备份并按已有局 ID 去重。

- **候选已迁移后驻留 24 小时。** 修前可复现整本图鉴删除。修后让页面在卡面开启时跨过到期点，再触发 focus。会话关闭，临时账户缓存移除，独立账本和已存在备份保留。同账号同 epoch 重登读回原 12 张、重复数 3、原种子、旧抽卡账本和在途盘，备份正常消费。 [修前](revision-8/before-expiry.log) · [WebKit](revision-8/expiry-final-webkit.log) · [Chromium](revision-8/expiry-final-chromium.log)
- **首次同步 401。** 在候选第一次就绪 GET 注入 401，修前删除唯一备份。修后关闭会话仍保留备份，重登同 epoch 还原 12 张和原种子。账户探针另从未同步、未备份的本机记录直接结束会话，验证同 epoch 收录待抽及尚未应用确认，并验证备份拒写时原记录仍存在。 [修前](revision-8/before-initial401.log) · [WebKit](revision-8/initial401-webkit.log) · [Chromium](revision-8/initial401-chromium.log) · [账户探针 WebKit](revision-8/account-webkit.log) · [账户探针 Chromium](revision-8/account-chromium.log)
- **真正授权结束。** 可信 JSON 403 `session_revoked` 与家长的持久 epoch 升代、删档标记仍会关闭两个正打开图鉴的标签，删除同或较低 epoch 的星座账本和备份。账户探针也验证旧标签无权清掉新 epoch 副本。 [403 WebKit](revision-8/family-webkit.log) · [403 Chromium](revision-8/family-chromium.log) · [升代 WebKit](revision-8/epoch-webkit.log) · [升代 Chromium](revision-8/epoch-chromium.log) · [删档 WebKit](revision-8/deleted-webkit.log) · [删档 Chromium](revision-8/deleted-chromium.log)

独立复验发现 v20/v21/v22 **已经驻留的旧标签**在候选接管前到期并收到 focus 时，会先在本机删除唯一旧账户缓存，整个过程无需请求。Edge 门闩无法介入已缓存旧代码的这条分支。冷打开过期旧页会在启动阶段停在登录入口并保留旧记录，候选接管后同 epoch 重登可迁移旧册。此差异与候选首次 GET 401 或候选已迁移后的自然到期分开判断。

### P2 · 保留旧投影无法表达的权威字段

对照 v20 → v21 → v22 的家庭导出结构。v21 增加 `protection.insectTrained` 和 `protection.insectSeen`。v22 增加顶层 `egg`、相应关卡与结算记录，并扩展普通玩法导出的送蛋保护行。旧草稿明确被 `409 round_history_changed` 拒绝且权威修订相等时，从权威快照补入旧投影缺失的顶层、`protection` 字段及原有送蛋规则所需的历史，再通过原 PUT 校验。现有草稿字段和本机笔记优先，较高远端修订继续走原冲突流程。

双引擎从 v20、v21 和 v22 旧缓存断网进入，录入新的数独笔记，再恢复联网迁移。v20 的旧稿确实缺红绿灯字段，修前 SQLite 的训练值被旧稿重提删除。修后真实合成 SQLite 的原始快照及客户端都保留 `insectTrained: true`、`insectSeen: {"1":["GGRGG"]}`、两日送蛋进度和新增笔记，客户端仍有 12 张旧星座。服务器快照没有收到星座、种子或备份字段。 [修前](revision-8/before-insect.log) · [v20 WebKit](revision-8/v20-offline-webkit.log) · [v20 Chromium](revision-8/v20-offline-chromium.log) · [v21 WebKit](revision-8/v21-offline-webkit.log) · [v21 Chromium](revision-8/v21-offline-chromium.log) · [v22 WebKit](revision-8/v22-offline-webkit.log) · [v22 Chromium](revision-8/v22-offline-chromium.log)

### 回归及范围

三代旧缓存用普通刷新抽样，双引擎在较高远端修订下通过门闩交接。私有 API 26 项逐项与 v22 对照，普通重登与 `403 null` 通过。全量 219 项中 212 项通过、7 项默认跳过、0 失败。红绿灯和送蛋跨日复验完成。 [v20 直达 WebKit](revision-8/v20-direct-webkit.log) · [v21 直达 Chromium](revision-8/v21-direct-chromium.log) · [v22 直达 WebKit](revision-8/v22-direct-webkit.log) · [API WebKit](revision-8/api-webkit.log) · [API Chromium](revision-8/api-chromium.log) · [完整 TAP 对照](revision-8/npm-v22-comparison.log) · [红绿灯](revision-8/insect-browser.log) · [送蛋 WebKit](revision-8/egg-webkit.log) · [送蛋 Chromium](revision-8/egg-chromium.log)

送蛋 WebKit 首次并行运行收到一条合成 LAN 会话检查的 401 控制台错误，原脚本隔离复跑通过，期间未改产品或游戏夹具。 [首次日志](revision-8/egg-webkit-initial.log)

本轮产品差分为 Sites 账户同步、私有客户端及 104 项家庭 Worker 精确清单。Edge 相对修订 7 无差异，相对 v22 的 37 个实际加载模块仅保留修订 7 批准的 `family/index.ts` 与生成的 `public-game.js` 两项差异。独立 `deno check` 通过，Supabase 迁移、公开游戏和家长权限契约保持原样。未推送、发布或访问生产服务。 [Edge 模块](revision-8/edge-diff.tsv) · [Deno](revision-8/edge.log) · [清单](revision-8/manifest.log)

**风险**。尚未接管的旧驻留标签可能在本机过期清理时丢失其唯一旧副本。实体 iPadOS 主屏生命周期及在服换版仍待实机验证。

## 修订 7 · 家庭档案受控换档

按授权决定 A-3199cade56f14fd0a4fa98bf2e8a27a1，在 `4c4f76a38eac9113942cc2729eebd4031f1c3147` 上实现并回环复验。对照源为 Sites v22 和 family Edge v12 的 `c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2`。历史证据保持原样。

### 机制与安全边界

v21/v22 正常场景只在无待送更新且本机快照为空或远端修订更高时采用 GET。409 冲突则先 GET 再按原规则换入权威档案。旧壳控制同一路径时 `prepareOfflineShell()` 直接返回，后续更新靠浏览器导航触发的软更新。已确认 `accountRead` 原样提供权威 `revision`、`snapshot`、`server_now_utc` 和 `collect`。

仅 `SUDOKU_LEGACY_STAR_HOLD=1` 开启门闩。通过原 Origin、grant、账号绑定及 epoch 校验后，缺少 `?stars=v2` 的家庭档案 GET 立即收到不缓存的 `503 shell_upgrade_required`，不调用快照读取。旧客户端启动时显示「无法进入私库游戏 · shell_upgrade_required」，驻留页在 focus 同步时显示同步失败。原代码均保留会话和本机档案，专用错误也不触发两次 `store_busy` 重试。新版在档案同步锁内先写带 epoch 的独立本机备份，再发送就绪 GET，禁止覆盖同或更新 epoch 的备份及账本。备份写入失败时不会发送请求。PUT、家长读取、配对授权判断、公开模式、错误码兼容和 CORS 首部沿用原规则。 [Edge 单测](revision-7/units.log) · [备份锁与拒写 WebKit](revision-7/account-webkit.log) · [备份锁与拒写 Chromium](revision-7/account-chromium.log)

### 直达与时序

关闭门闩的 v21/v22 直达对照仍会在较高修订下丢失旧册。启用门闩且候选静态已就绪时，WebKit 和 Chromium 从 v21 与 v22 旧缓存各跑 6 个入口，共 24 次符合原直达验收。 [无门闩 v21 WebKit](revision-7/v21-race-webkit.log) · [无门闩 v21 Chromium](revision-7/v21-race-chromium.log) · [无门闩 v22 WebKit](revision-7/v22-race-webkit.log) · [无门闩 v22 Chromium](revision-7/v22-race-chromium.log)

| 入口 | 双引擎读回 |
| --- | --- |
| 普通刷新 `/play/` 和 `/play/#sudoku` | 保留原会话，浏览器自动导航到候选一次。 |
| 书签直达 `/play/` 和 `/play/#sudoku` | 同一次打开完成接管。 |
| 冷进程主屏模拟直达 `/play/` | 重启浏览器后，从原持久配置读回旧 Worker、CacheStorage 和本机档案，恢复已有的合成会话，随后直达保档。 |
| 从旧 Worker 缓存的公开首页点家庭链接 | 直接到家庭，未经过家长门户。 |

24 次均显示 36 张新图，卡背双语且版权页可达。逐项保留 12 个旧 ID、猎户座重复数 3、原种子、按旧规则处理的待抽、在途盘及笔记、积分及奖励、家长设置与送蛋历史，v22 的本机送蛋观察记录也保留。远端设置由 48 更新为 55，读回权威修订 2。合成夹具以首次到达 `/play/` 为 0，旧 GET 得到 503 在 +18–340 ms，候选 Worker 首次请求在 +680–1644 ms，安装完成在 +2600–4061 ms，接管导航在 +2611–5110 ms。所有样本先于首个就绪 GET 写入本机备份。每个入口只有一次 Worker 发起的整页导航。带版本查询的 URL 随后由 `replaceState` 复原，首次落在大厅的用例只在接管后打开数独以检查图鉴。时间含夹具的 1.8 秒预取延迟。 [24 组原始导航和缓存时序](revision-7/handoff-timing.tsv)

### 兼容矩阵与回退

| 用例 | 两引擎结果 |
| --- | --- |
| 旧 v21/v22 断网直达 | 从旧缓存续玩并真实增加一处笔记，恢复联网后普通打开触发换版。原 12 张、在途笔记和送蛋历史保留。v21 草稿的投影缺少 v22 送蛋状态，原来在同修订收到 `409 round_history_changed`。候选在显式拒绝并确认修订相等后，把权威送蛋字段补入旧草稿，以新 ID 提交成功。 [v21 WebKit](revision-7/v21-hold-offline-webkit.log) · [v21 Chromium](revision-7/v21-hold-offline-chromium.log) · [v22 WebKit](revision-7/v22-hold-offline-webkit.log) · [v22 Chromium](revision-7/v22-hold-offline-chromium.log) |
| 慢网和短故障 | Worker 脚本延迟 2.4 秒，候选 GET 先遭遇实际 5 秒超时，再收到 503 `store_busy`，随后正常取回修订 2。此前备份已落盘。 [WebKit](revision-7/v22-hold-retry-webkit.log) · [Chromium](revision-7/v22-hold-retry-chromium.log) |
| 多标签 | 旧驻留标签在 focus 后收到门闩错误，保留会话及旧资料。另一标签导航触发新壳，两张标签最终读取同一份迁移账本。常规升级回归验证丢回执、同局去重、合法跨标签撤权及异常 403 不撤权。 [驻留 WebKit](revision-7/v22-hold-focus-webkit.log) · [驻留 Chromium](revision-7/v22-hold-focus-chromium.log) · [常规 WebKit](revision-7/family-webkit.log) · [常规 Chromium](revision-7/family-chromium.log) |
| 旧草稿 PUT | 修订相等的有效草稿先提交，随后旧 GET 被挡。旧 v21/v22 草稿遇到更高修订，两个旧壳均收到 409，再被门闩拦住冲突跟进 GET；新版备份后重试，采用权威修订及原冲突语义。冲突的未接受改动按原规则不生效，原权威在途盘保留。 [有效草稿](revision-7/v22-hold-draft-webkit.log) · [v21 冲突](revision-7/v21-hold-conflict-webkit.log) · [v22 冲突](revision-7/v22-hold-conflict-chromium.log) |
| 新 Sites + 旧 Edge v12 | 已升级客户端发 `?stars=v2`，由归档 v12 的实际路由忽略查询字段并成功响应。候选静态先出现但旧壳还在运行的窗口仍可能发生原竞态。 [WebKit](revision-7/v22-hold-old-edge-webkit.log) · [Chromium](revision-7/v22-hold-old-edge-chromium.log) |
| 新 Edge 先于 Sites、旧壳无档 | 模拟约 3 秒发布间隔，旧壳收到 503 并保留资料。候选静态可用后正常打开即迁移。旧空缓存收到 503 后没有生成存档，接管后正常初始化。 [间隔 WebKit](revision-7/v22-hold-gap-webkit.log) · [间隔 Chromium](revision-7/v22-hold-gap-chromium.log) · [空缓存 WebKit](revision-7/v22-hold-cold-webkit.log) · [空缓存 Chromium](revision-7/v22-hold-cold-chromium.log) |
| 关闭开关或整套回退 | 关闭开关后旧 GET 恢复原样，候选 GET 与旧 Edge 可兼容。整套恢复 v22 静态和 v12 路由后，同一 epoch 的独立图鉴账本逐字段保留。 [关开关 WebKit](revision-7/v22-hold-flag-off-webkit.log) · [关开关 Chromium](revision-7/v22-hold-flag-off-chromium.log) · [整套 WebKit](revision-7/v22-hold-rollback-webkit.log) · [整套 Chromium](revision-7/v22-hold-rollback-chromium.log) |

### 部署边界

先准备候选静态制品，随后在新 Edge 显式启用 `SUDOKU_LEGACY_STAR_HOLD=1`，确认旧 GET 获得门闩错误后发布候选 Sites。不要在门闩还关闭时让高修订旧壳先换档。已经在两次部署间隔打开并检查过旧 Worker 的用户需正常重新打开一次，两个制品就绪后的首次直达不需要手动刷新第二次。仅回退 Edge 时可关开关或恢复 v12，新壳继续取档。整套回退可先恢复 Edge，再恢复静态，并保留同源数据。关闭门闩时仍未迁移的旧客户端会重新遇到原覆盖风险。

Edge 图保持 37 个加载模块，只有 `supabase/functions/family/index.ts` 和 `supabase/functions/_generated/private/public-game.js` 两项字节变化，后者来自 `private/public-game.js`。单独 `deno check` 通过，无星座或 UI 模块进入 Edge，Supabase 迁移和数据库结构不变。回环路由复用真实 `publicGame`、合成 SQLite 账号授权和存档，仅以夹具替代 Supabase 账号绑定查询。用例检查请求、响应以及 SQLite 的原始快照字段，未发现任何星座持久字段或种子。门闩在预期 RequestError 分支返回，Edge 日志没有新增记录或 payload 打印。静态 Worker 精确清单仍为 104 项，根站和公开玩法保持 v22 字节。 [Edge 模块差分](revision-7/edge-diff.tsv) · [Deno](revision-7/deno-check.log) · [SQLite 审计](revision-7/v22-hold-draft-webkit.log) · [静态清单](revision-7/manifest.log)

全量改动前 218 项和 v22 逐项一致，新增的门闩单测通过，合计 212 通过、7 默认跳过、0 失败。星座四单测、送蛋、昆虫、私有 API 26 项、门户故障、公开星座 36 张及 307、v11 与 seedAbort、恐龙固定计分、红绿灯和送蛋跨日回归均完成。红绿灯夹具首次并行运行在目标出现断言超时，复跑双引擎通过。送蛋 Chromium 用修订 6 的回环证书和页面等待适配夹具。 [TAP 对照](revision-7/npm-v22-comparison.log) · [红绿灯](revision-7/insect-browser.log) · [首次红绿灯](revision-7/insect-browser-initial.log) · [送蛋 WebKit](revision-7/egg-webkit.log) · [送蛋 Chromium](revision-7/egg-chromium.log)

**实机待验**。主屏用例重启了持久浏览器进程，并恢复合成会话状态。实体 iPadOS 的主屏 Web App 生命周期、是否延续旧会话、在服换版仍待实机验证。本轮未发布或访问生产服务。

## 修订 6 · 合流 Sites v22／family Edge v12

将 `c09cd7f3fa34b11cb6fc3bf7c88b0a7f418a5ec2` 合入 `ba2c95c3040fab3552d768ee314594ead7a3fb52`，保留两侧历史和修订 1–5 证据。复验在 127.0.0.1 使用合成账号和无头浏览器，家庭旧缓存用例使用 iPad Mini 竖屏 768 × 1024。

### 合并与回归

手动处理了 `dist/account-sync.js`、`dist/play/game.js` 和 `dist/play/offline-worker.js` 的冲突。自动合流的 `dist/game-link.js` 保留 v22 限次与家庭启动规则，`dist/play/index.html` 保留送蛋入口，`scripts/stage-supabase-direct.mjs` 沿用原 Edge 生成路径及独立的 Sites 静态分支。

- 账户同步保留 v22 的 `eggOver`、`withoutEgg`、`mergeDeviceLocal`、权威 `base` 和重复回执后的取档顺序，候选星座备份、待抽、确认回执和撤权检查继续在本机生效。基准修订不匹配的 PUT 清空待送项后，等待权威 GET，再确认星卡。两引擎在持住 GET 时验证，同源读取者即使能读到旧缓存分数，也不能提前确认，覆盖有无旧 `base` 两类存档。 [修前 WebKit](revision-6/account-rebase-before-webkit.log) · [修前 Chromium](revision-6/account-rebase-before-chromium.log) · [修后 WebKit](revision-6/account-webkit.log) · [修后 Chromium](revision-6/account-chromium.log)
- 家庭游戏保留 v22 的观察、送蛋和红绿灯路径，在普通数独有效结算时传递本机星座待抽。非家庭分支保留 v22 公开星座逻辑。Worker 取 v22 的送蛋资源清单，沿用星座制品的缓存接管和版权页窄 307 校验，家庭精确清单为 104 项。公开浏览器夹具更新到 v22 的 154 个预缓存条目，并用仍走通用表单的数字小侦探完成普通和观察局，验证无星卡。 [家庭 WebKit](revision-6/v22-family-webkit.log) · [家庭 Chromium](revision-6/v22-family-chromium.log) · [清单](revision-6/manifest.log) · [静态 staging](revision-6/sites-staging.log)
- 星座四单测、送蛋和昆虫单测共 65 项，全量 npm test 的 218 项逐项与 v22 一致，211 通过、7 默认跳过、0 失败。两引擎运行家庭所有模式、门户故障矩阵、公开星座含 Sites 307、v11 全量及 seedAbort、恐龙固定计分、红绿灯和游戏续玩。私有 API 每引擎 26 项逐条与 v22 一致。送蛋专用 WebKit 矩阵覆盖跨日、32 天不重样、离线、并发、限次及家长权限。 [单测](revision-6/units.log) · [TAP 对照](revision-6/npm-v22-comparison.log) · [API WebKit](revision-6/api-webkit.log) · [API Chromium](revision-6/api-chromium.log) · [送蛋 WebKit](revision-6/egg-webkit.log) · [红绿灯](revision-6/insect-browser.log)
- 送蛋补跑 Chromium 时，直接替换引擎在候选和 v22 基线都读到了换日前的额度。临时夹具等待新额度和新路线落盘，并只信任该次回环 HTTPS 的自签名公钥，完整 Chromium 矩阵通过。原 WebKit 专用脚本照常运行。 [Chromium 通过](revision-6/egg-chromium.log) · [临时夹具差分](revision-6/egg-chromium-fixture.diff) · [v22 原夹具 Chromium](revision-6/egg-v22-chromium.log)

### 两套旧缓存及普通入口

| 入口与条件 | v21 旧缓存 | v22 旧缓存 |
| --- | --- | --- |
| 普通刷新，远端修订 2、本机修订 1 | **BLOCKER**。候选显示 36 张新版，但旧 12 张、重复数、种子和待抽丢失。 | **BLOCKER**。同样丢失星座字段，保留本机送蛋观测记录。 |
| 普通刷新，远端修订等于本机 | 旧 12 张、重复数 3、种子和待抽保留，新图 36 张。 | 同 v21，并保留本机送蛋观测记录。 |
| 经在线 `/parent/` 或 `/family/` 进入，旧同伴标签在备份后换档 | 旧 12 张、重复数 3、种子和待抽保留，备份消费一次，无重登。 | 同 v21，并保留本机送蛋观测记录。 |
| 直接书签或从缓存的公开首页点进家庭，远端修订较新 | 同普通刷新 BLOCKER。 | 同普通刷新 BLOCKER。 |
| 只提供 v22 制品，直接普通刷新 | 不适用。 | 高修订同样丢失旧收藏，相等保留原字段。控制器和家庭缓存仍为 v22，未安装候选。 |

两引擎在以上场景均保留原会话、在途盘及由权威档案提供的两天送蛋路线曝光和最近结算。只有 v22 旧缓存带独有的送蛋观测记录，合成同意档确认其在换档后保留。v22 的 `mergeDeviceLocal` 合并本机观察用数据，包括 `egg.obsSeen`，星座字段仍随旧快照被覆盖。 [v22-only WebKit](revision-6/v22-only-race-webkit.log) · [v22-only Chromium](revision-6/v22-only-race-chromium.log) · [v22-only 等修订 WebKit](revision-6/v22-only-equal-webkit.log) · [v22-only 等修订 Chromium](revision-6/v22-only-equal-chromium.log)

高修订普通刷新以旧本机快照首次覆盖为 0，候选 Worker 首次请求比覆盖晚 174–1559 ms。相等修订没有覆盖，以首次请求为 0。控制器路径始终为 `/play/offline-worker.js`，接管用观察到的控制器及新缓存名确认。下表只描述对应回环样本，夹具的版权预取延迟 1.8 秒用于区分安装时点。 [全部 8 组时序及缓存版本](revision-6/upgrade-timing.tsv)

| 缓存和引擎 | 首次请求、安装开始、安装完成、激活、接管读回（距覆盖，ms） |
| --- | --- |
| v21 WebKit | 174、180、2391、2414、2432 |
| v21 Chromium | 1559、1565、5356、6384、6541 |
| v22 WebKit | 385、402、2783、2791、2807 |
| v22 Chromium | 1550、1565、5392、6413、6458 |

### 验收与回退条件

- 最窄已验证路径是保持现有同源家长门户地址。在线打开 `/parent/` 或 `/family/`，让候选入口脚本先备份旧星座并准备家庭 Worker，再点家庭链接。已有 v21/v22 公开 Worker 的 `/parent/` 和没有公开 Worker 的 `/family/` 均验证。门户整页冷启动离线、入口脚本加载失败、在脚本执行前跳转或旧标签抢先换档，都无法保证本机保档。 [v21 门户 WebKit](revision-6/v21-portal-webkit.log) · [v21 门户 Chromium](revision-6/v21-portal-chromium.log) · [v22 门户 WebKit](revision-6/v22-portal-webkit.log) · [v22 门户 Chromium](revision-6/v22-portal-chromium.log) · [v22 无公开 Worker WebKit](revision-6/v22-parent-first-webkit.log) · [v22 无公开 Worker Chromium](revision-6/v22-parent-first-chromium.log)
- 影响条件同时包括仍受 v21/v22 家庭旧 Worker 控制、星座数据仅存在于该浏览器旧档、没有可用门户备份，以及旧同步在换壳前收到并采用更高远端修订。等修订用户、已迁移账本或完成先行备份的合成档未触发该损失。主屏图标只用同地址书签模拟。
- 门户备份或恢复断言失效、同步越过本机数据边界，或既有游戏回归失败时应停止候选静态换版。继续使用 v22 静态制品可恢复原入口行为。任何回退都要保留已迁移的同源账本和备份，旧版本的换档无法补回已经覆盖的数据。
- 原验收包含直接书签和普通刷新，当前候选仍不满足。若收窄为在线门户路径，由 Peter 确认验收边界，Eric 确认入口变化。若要保持原入口，可评估旧客户端在换档 GET 前的受控迁移窗口，其所需 Edge/API 改动沿用修订 2 的方案评估，本轮未实施。

Sites 差分集中于家庭静态资源、账户同步与现有家长门户。公开根游戏、v22 公开 Worker 及其版权规则保持原字节。与 `c09cd7f3` 对照，Edge 37 个实际模块的集合和逐文件哈希一致，Deno 检查通过，`private/`、`supabase/`、迁移和完整 `_generated` 目录零差异。本地校验以共同源的制品为准，未重算在服平台打包哈希。未推送或发布。 [Edge 校验](revision-6/edge.log) · [保护边界](revision-6/protected-diff.log)

**风险**。真实 iPad 仍可能在新 Worker 接管前丢失仅存在于本机的旧册，未在实机上复验。

## 修订 5 · JSON `null` 与 v21 对齐

从 `9dd13805675cbe3c027fef000d97a07fa05e25df` 继续。私有 API 先保留 directLogin 的 HTTP 状态及固定文案，其余非 2xx 响应恢复直接读取 `payload.error`。401、403、500 正文为 JSON `null` 时，WebKit 和 Chromium 的原生 `TypeError` 类型、文案和无状态形态均与各自的 v21 基准相同。directLogin 收到同一正文时仍返回原 401 登录错误。原 22 项加这 4 项共 26 项每引擎通过，两种 409 仍采用权威存档。 [WebKit](revision-5/api-webkit.log) · [Chromium](revision-5/api-chromium.log)

双标签重连同步下，修订 4 的 403 JSON `null` 让接收标签退出并删除共享存档和备份。修复后，两标签各自保留会话、12 张旧卡和原种子，账本、共享存档、备份及 epoch 标记逐字节相同，两张已打开的卡面保持可见。合法 JSON 403 `session_revoked` 仍关闭两张标签并清除旧账本、共享存档与备份。 [修前 WebKit](revision-5/null-before-webkit.log) · [修前 Chromium](revision-5/null-before-chromium.log) · [修后 WebKit](revision-5/null-webkit.log) · [修后 Chromium](revision-5/null-chromium.log) · [合法撤权 WebKit](revision-5/family-webkit.log) · [合法撤权 Chromium](revision-5/family-chromium.log)

常规家庭、在线门户和门户故障矩阵双引擎通过。完整 npm test 与 v21 的 199 项逐项一致，192 通过、7 默认跳过、0 失败。产品差分仅为 Sites 私有 API 客户端和家庭 Worker 的 99 项精确清单版本。Edge 对照 v21 的 37 个模块零差异，Deno 检查通过，Supabase、private、迁移及生成目录无差异。未推送或发布。 [门户 WebKit](revision-5/portal-webkit.log) · [门户 Chromium](revision-5/portal-chromium.log) · [门户故障 WebKit](revision-5/portal-fallback-webkit.log) · [门户故障 Chromium](revision-5/portal-fallback-chromium.log) · [TAP 对照](revision-5/npm-v21-comparison.log) · [Edge](revision-5/edge.log) · [保护范围](revision-5/protected-diff.log) · [清单](revision-5/manifest.log)

**风险**。远端修订较新时直接刷新旧 `/play/` 的丢档竞态仍是发布 BLOCKER，沿用修订 4 双引擎证据。 [WebKit](revision-4/race-webkit.log) · [Chromium](revision-4/race-chromium.log)

## 修订 4 · 私有 API 错误兼容

从 `04b2a369d6a9483de8039bfaf364e557da5fffc7` 继续。错误行为和 Edge 对照均以 v21 `22456caa6f9c716a9c6bed8a24d8c24c53e0fec5` 为基准。浏览器用例在无头 iPad Mini 竖屏上使用 127.0.0.1 和合成档。

### 错误行为与撤权

- 已解析的非 2xx 响应恢复 v21 的 `PrivateStoreError`、HTTP 状态和原 `payload.error` 文案。缺少 `error` 时沿用空文案。读正文超时保留已收到的非 2xx 状态，文案为状态短语或 `http_error`。原家庭登录错误文案保留。正文确实无法解析时，502 纯文本和损坏 JSON 均沿用 v21 冒泡的原生 `SyntaxError`。每个引擎逐项比对 22 个错误断言，其中包括 401/403、JSON 与错标 MIME 的 409、429 和限次、500、502 与超时。两种 MIME 的 409 均实际触发冲突取档，采用权威修订 2 并清空待送队列。 [WebKit](revision-4/api-matrix-webkit.log) · [Chromium](revision-4/api-matrix-chromium.log)
- `apiCode` 只取自 MIME 为 `application/json` 且含非空字符串 `error` 的已解析响应。跨标签撤权仍要求 `status === 403` 及 `apiCode === 'session_revoked'`，`dist/game-link.js` 未改。验证同名状态短语和延迟正文、坏 JSON、错标为 `text/plain` 的 JSON 403 时，两张卡、原 epoch、图鉴与备份保留。合法 JSON 403 仍让两个标签关闭、清理并拒绝旧 epoch 重建。 [异常 WebKit](revision-4/revocation-response-webkit.log) · [异常 Chromium](revision-4/revocation-response-chromium.log) · [合法 WebKit](revision-4/family-webkit.log) · [合法 Chromium](revision-4/family-chromium.log)
- 通过家庭页焦点事件触发同步时，错标 MIME 的 JSON 401、仅含 `code/message` 的 401、仅含 `message` 的 403，以及正文未完成的同名状态短语 403 均让接收响应的标签回到原重登流程。另一标签的家庭页保持打开，持久 epoch 未变。 [WebKit](revision-4/api-relogin-webkit.log) · [Chromium](revision-4/api-relogin-chromium.log)

### 回归与范围

门户故障矩阵、备份 epoch 探针、家庭各模式、公开星座与 Sites 307、v11 全量与独立 seedAbort、恐龙固定计分及昆虫灯光矩阵均双引擎复验。常规家庭用例 WebKit 连续完成三次。星座四个单测文件共 33 项，昆虫单测 11 项。完整 npm test 与 v21 的 199 项逐项一致，192 通过、7 默认跳过、0 失败。 [门户 WebKit](revision-4/portal-fallback-webkit.log) · [门户 Chromium](revision-4/portal-fallback-chromium.log) · [账户 WebKit](revision-4/account-webkit.log) · [账户 Chromium](revision-4/account-chromium.log) · [常规家庭第 2 次](revision-4/family-webkit-repeat-2.log) · [第 3 次](revision-4/family-webkit-repeat-3.log) · [TAP 对照](revision-4/npm-v21-comparison.log) · [昆虫矩阵](revision-4/insect-browser.log)

本轮 Sites 仅改私有 API 客户端 `dist/client.js` 和随内容重算的家庭 Worker 精确清单，99 个条目，SHA-256 为 `a198ca0473c0be6287b28ec1e53ea92665389d288033755559f9703ef52b0460`。v21 Edge 实际加载的 37 个模块集合和逐文件哈希一致，Deno 检查通过，`supabase/`、`private/`、迁移与完整 `_generated` 目录差分为空。公开根游戏及其 Worker 仍与 v21 一致。未推送或发布。 [清单](revision-4/manifest.log) · [Edge](revision-4/edge.log) · [生成目录](revision-4/generated-diff.log)

**技术结论**。高远端修订时，双引擎直接普通刷新 `/play/` 仍在候选 Worker 首次请求前覆盖仅存于本机的旧星座字段。此用例复现原 **BLOCKER**。修订相等的对照和在线门户保档路径均保留旧 12 张、重复数 3、旧种子、待抽及在途盘。 [直接刷新 WebKit](revision-4/race-webkit.log) · [直接刷新 Chromium](revision-4/race-chromium.log) · [相等 WebKit](revision-4/equal-webkit.log) · [相等 Chromium](revision-4/equal-chromium.log) · [门户 WebKit](revision-4/portal-webkit.log) · [门户 Chromium](revision-4/portal-chromium.log)

**风险**。带旧 Worker 的实际 iPad 若从书签或主屏直接进入并先采用更高远端修订，仍可能丢失仅存本机的旧册。

## 修订 3 · 独立复验修复

本轮从 0ff9a50383a06669f34960d29a9313065fc934a1 继续，保持 v21／family Edge v11 基准 22456caa6f9c716a9c6bed8a24d8c24c53e0fec5。四项新增缺陷已用合成档复验。原直接入口阻断仍在。

| 缺陷 | 修复与证据 |
| --- | --- |
| P2 门户失去家庭入口 | 两门户的原生链接可见并保留 /play/。脚本具备时，只拦截普通点击，备份和 Worker 更新等待最多 5 秒。portal.js 独立加载。两引擎逐一测试禁用 JS、模拟浏览器忽略模块、入口 404、client.js 404、依赖未返回、Worker 挂起和无 Worker API。所有用例均实点到 /play/。模块失效时登录按 v21 保持默认禁用。Worker 挂起时登录先可用，点击在约 5 秒跳转。健康门户保档路径继续通过。 [WebKit](revision-3/portal-fallback-webkit.log) · [Chromium](revision-3/portal-fallback-chromium.log) · [健康门户 WebKit](revision-3/portal-webkit.log) · [健康门户 Chromium](revision-3/portal-chromium.log) |
| P2 误撤权 | 只从成功解析的 JSON 错误响应提取 API 错误码，跨标签清理要求 HTTP 403 和该字段为 session_revoked。HTTP 状态短语不参与。双引擎模拟同名 403 状态行，分别使用正文读超时、截断 JSON、text/plain（即使内容写作 JSON）。原 epoch、两份打开中的卡面、账号快照、图鉴及备份都在。明确且有效的 JSON 403 仍关闭两标签并清理。 [异常 WebKit](revision-3/revocation-response-webkit.log) · [异常 Chromium](revision-3/revocation-response-chromium.log) · [合法撤权 WebKit](revision-3/family-webkit.log) · [合法撤权 Chromium](revision-3/family-chromium.log) |
| P3 旧 epoch 备份残留 | clearStars 与 clear 共用备份清理判据。探针验证低、同和无效 epoch 删除，高 epoch 逐字节保留。 [WebKit](revision-3/account-webkit.log) · [Chromium](revision-3/account-chromium.log) |
| P3 WebKit 夹具 | 同伴打开图鉴前，如果已弹出牌，先通过可见关闭按钮关闭。WebKit 常规用例连续三次完整通过，产品代码没有改动抽卡显示。 [第一次](revision-3/family-webkit.log) · [第二次](revision-3/family-webkit-repeat-2.log) · [第三次](revision-3/family-webkit-repeat-3.log) |

### 回归与边界

家庭脚本全部模式及账户探针在两套引擎运行。普通门户和无公开 Worker 的父母门户均保留旧档。直接刷新、书签式导航、公开首页直达的高远端修订用例继续预期读回旧册丢失，结论是 BLOCKER。等修订控制组仍保留 12 张、重复数 3、旧种子、待抽和在途盘。只有门户准备脚本已跑完且旧数据当时仍在，才有保档路径。脚本失败或用户在它执行前点击时，原生链接依然会按原方式跳转。 [直接刷新 WebKit](revision-3/race-webkit.log) · [直接刷新 Chromium](revision-3/race-chromium.log) · [相等控制 WebKit](revision-3/equal-webkit.log) · [相等控制 Chromium](revision-3/equal-chromium.log)

星座四文件 33 个用例、昆虫单测 11 个、公开星座含 Sites 307、v11 全量和 seedAbort、恐龙固定计分双引擎通过。昆虫浏览器矩阵首次在家长暂停后的按钮状态切换超时，隔离复跑两引擎通过，期间没有改动昆虫产品或夹具。完整 npm test 与 v21 每项相同，199 项中 192 通过、7 默认跳过、0 失败。Edge 实际加载的 37 模块逐文件相同，Deno check 通过，迁移和完整 _generated 目录零差异。Sites 家庭精确清单仍为 99 项，本次版本 ed5e5968fb7aae1fb6a0101ed564a2b7c2ae10436073597bb3b1fa429f966cde。公开根入口和游戏逐字节一致。未推送或发布。 [TAP 对照](revision-3/npm-v21-comparison.log) · [昆虫矩阵复跑](revision-3/insect-browser.log) · [首次超时](revision-3/insect-browser-initial.log) · [Edge](revision-3/edge.log) · [生成目录](revision-3/generated-diff.log) · [清单](revision-3/manifest.log)

**风险**。真实 iPad 的直接入口仍可能在候选 Worker 接管前失去仅存本机的旧册。实际设备入口和缓存仍待核验。

## 修订 2 · v21／family Edge v11

**家长门户的普通入口保档和双标签撤权均通过双引擎。直接打开或刷新 /play/ 仍有阻断。** 本次对照为 22456caa6f9c716a9c6bed8a24d8c24c53e0fec5。先以合并提交 2943d7a4026097e2404dea06dfb77fd88ecbd11b 并入 v21，保留 a5a0ff1ba79a483a2a92e029ef672b7ab3e7bc8e 与前两轮证据。所有浏览器均为 127.0.0.1 合成档，无头 iPad Mini 768 × 1024。

### 合并与制品

显式冲突只有 dist/play/offline-worker.js 的清单头。采用 v21 清单，保留其三枚昆虫 SVG，再生成家庭 36 张资源条目，沿用候选 Worker 正文内的窄版权 307 和 #sudoku 接管。99 项静态清单版本为 ec0c0b00dd96dcd35081c0c4747ead70924cdb5a4ff6c62d10bbe7fa8c00914e。自动合并的 dist/game-link.js 保留 v21 昆虫限次与旧局续玩，scripts/stage-supabase-direct.mjs 保留 v21 的传统 staging 输入和候选静态 Sites 路径。公开页、公开游戏、公开 Worker v17 和版权页的窄 307 规则与 v21 字节一致。 [静态清单](revision-2/manifest.log)

### 直接刷新与其他普通入口

v21 家庭 controller 为 /play/offline-worker.js，普通导航启动链仍从其旧缓存返回。候选接管后 controller 脚本地址一致，CacheStorage 版本变化。旧档含 12 张、猎户座 3 张、原种子、旧待抽和在途盘。新远端从修订 1 升至 2。双引擎均在候选 Worker 首次请求之前发生旧档换档。延后版权预取 1.8 秒记录安装与接管顺序。

| 场景 | 引擎 | 时序（毫秒） | 家庭缓存（缩写） |
| --- | --- | --- | --- |
| 新远端 | WebKit | 本机覆盖 0，脚本首次请求 +879，开始安装 +881，安装完成 +2747，激活 +2747，候选控制器及新缓存读回 +2777 | 5e4b1d80372f → e8136113d57c |
| 新远端 | Chromium | 本机覆盖 0，脚本首次请求 +1595，开始安装 +1598，安装完成 +3467，激活 +4486，候选控制器及新缓存读回 +4536 | 20e5b828fd7e → ad6623aca14b |
| 修订相等 | WebKit | 无覆盖。以首次请求为 0，开始安装 +5，安装完成 +1869，激活 +1870，候选控制器及新缓存读回 +1899 | c5dca526dc24 → e0557bcdfa7d |
| 修订相等 | Chromium | 无覆盖。以首次请求为 0，开始安装 +7，安装完成 +1878，激活 +2893，候选控制器及新缓存读回 +2929 | 359acee784e3 → b5d98de1713b |

修订相等时，普通刷新一次保留旧 12 张、重复数 3、种子、旧待抽和在途盘。新远端时，普通刷新、书签式导航，以及从 v21 公开首页「使用家庭玩法账号」直接进入均显示新图，但收藏 0、重复 0、种子和旧待抽丢失。在途盘保留、没有重登。Playwright 的书签式导航模拟相同 URL，iPadOS 主屏 App 的生命周期尚未实测。 [刷新相等 WebKit](revision-2/equal-webkit.log) · [刷新相等 Chromium](revision-2/equal-chromium.log) · [刷新竞态 WebKit](revision-2/race-webkit.log) · [刷新竞态 Chromium](revision-2/race-chromium.log) · [书签 WebKit](revision-2/bookmark-webkit.log) · [书签 Chromium](revision-2/bookmark-chromium.log) · [公开直达 WebKit](revision-2/public-link-webkit.log) · [公开直达 Chromium](revision-2/public-link-chromium.log)

### 已实现的普通门户路径

从现有公开首页点「家长私库」，或打开现有 /parent/ 或 /family/，再点「家庭玩法账号」。若家长门户在更新前已打开，在线刷新门户一次。已有根 Worker 时，门户在根作用域内，但 v21 /games-common.js 的精确清单不含门户文档或启动脚本，实际 GET 到达网络。两引擎也在从未打开公开页的上下文直接打开 /family/，controller 为 null，备份和迁移同样成功。公开首页本身由 v21 的 v17 Worker 命中旧缓存，候选保持公开游戏和 Edge 共用 Worker 原字节。无需更新根缓存才能进入新门户。

门户先把有限的星座字段写入带档案前缀和 epoch 的本机键，再对作用域精确为 /play/ 的注册调用 update()。正常更新在入口可点前完成。准备超过 5 秒时入口恢复可用，已成功备份仍由后续候选消费。双引擎故意暂停候选安装，让另一张旧家庭标签在备份后采用更高远端修订并清除旧字段。放行安装后进入原 /play/，仍保留 12 张、重复数 3、原种子、旧待抽和在途盘，继续使用同一会话。本机账本写入后消费备份，刷新不重复发卡。缺少已确认积分的旧待抽保存在同 epoch 本机册，补证后沿用旧规则。星座字段未进入请求、远端或家长快照。 [门户 WebKit](revision-2/portal-webkit.log) · [门户 Chromium](revision-2/portal-chromium.log) · [截图](revision-2/portal-webkit/protected-album.png) · [无公开 Worker WebKit](revision-2/parent-first-webkit.log) · [无公开 Worker Chromium](revision-2/parent-first-chromium.log)

门槛是门户拿到候选页面和脚本、本机可写、旧字段在门户开始备份时仍存在。用户只需正常打开门户一次，再进家庭。双引擎证明冷启动离线时即使有公开根缓存，门户也无法加载。旧家庭标签若在门户备份前已换档，已消失的字段无法恢复。直接书签或主屏路径没有门户的先行备份。

### 一次远端撤权关闭两标签

修前独立复验记录了第一标签收到 403 后，第二标签重建同 epoch 的空册和新种子。候选在共用家庭请求层识别明确的 403 session_revoked，先写档案 epoch 作废标记，再清本机记录与备份。其他标签读取标记并关闭卡片和图鉴。异步回执与星座写入检查相同的授权状态，一般 401/403 沿用原处理。双引擎只收到一次远端 403，两张已打开卡背的标签均关闭，随后触发焦点也未重建，家长快照与公开 IDB 不变。账户探针验证新 epoch 不消费旧备份、已迁移的档案不重复创建备份、撤权清理备份及另一档案逐字节不变。 [修前 WebKit](revision-2/handoff-multi-webkit.log) · [修前 Chromium](revision-2/handoff-multi-chromium.log) · [修后 WebKit](revision-2/family-webkit.log) · [修后 Chromium](revision-2/family-chromium.log) · [账户 WebKit](revision-2/account-webkit.log) · [账户 Chromium](revision-2/account-chromium.log)

### 直接入口的两种后续方案评估

- 专用同源迁移入口。增加家庭 Worker 作用域外的静态文档和网络可加载的启动脚本，复用门户的 epoch 备份、Worker 更新和家庭消费。用户在同浏览器打开专用地址一次，再进入现有 /play/。回退移除入口和链接，保留已迁移账本。旧标签抢先覆盖、离线和本机写入失败仍会阻断。用 --parent-first 的无公开缓存和远端领先场景可复核同一原理。本候选没有增加专用地址。
- 服务端控制旧换档。最小范围涉及 private/public-game.js 的授权 GET /game/play-state 路由与 CORS 白名单、supabase/functions/family/index.ts 的临时窗口配置、以及候选家庭页的迁移就绪信号。旧客户端的健康换档响应需暂缓，兼容客户端获得原权威投影并沿用原授权与修订检查。用户仍可从原地址刷新。回退关闭临时窗口即可恢复原 GET。暂缓会延后跨设备与家长更新，就绪信号不得让旧客户端误认为已取得权威档案。复核方式是在 --race 的更高修订下，用合成本机代理持住首个健康 GET 至本机迁移落盘，再放行原响应。此次没有实施该协议或 Edge 变更。

### 回归与部署范围

四个星座单测 33 个、昆虫单测 11 个通过。完整 npm test 与 v21 逐项相同，199 项中 192 通过、7 默认跳过、0 失败。普通家庭升级、账户探针、公开星座含 307、v11 含 seedAbort、恐龙固定 5 分各 10 项、昆虫完整矩阵均双引擎通过。v21 新增 SVG，原 v11 浏览器夹具未声明 SVG MIME，原 v21 归档单跑 seedAbort 也失败。只补该夹具的 image/svg+xml 后全量及独立 seedAbort 均通过。 [npm 对照](revision-2/npm-v21-comparison.log) · [昆虫矩阵](revision-2/insect-browser.log) · [v21 旧夹具](revision-2/v21-seed-svg-baseline.log) · [新夹具 WebKit](revision-2/v11-fixed-webkit.log) · [新夹具 Chromium](revision-2/v11-fixed-chromium.log)

Sites 变动限于家庭静态层及既有家长门户。Edge 对照 37 模块、集合和逐文件哈希相同，模块清单 SHA-256 两边均为 40272073f1f6ab0e33432bb30744aa69be44f13002d32893c90a99626f19ab1d，Deno check 通过，完整 _generated 目录 diff -qr 零差异，supabase/、private/ 及迁移差分为空。Peter 提供的在服平台哈希为 fffe482be08c0052cad6417123e8e87cd880fce06dbdc6daa23555806ebca6b7，本机验的是加载模块及生成文件。差分把备份限制在普通门户，把恢复落到既有家庭本机账本，撤权复用既有 epoch 标记。未推送、未发布、未接触真实档案。 [Edge 校验](revision-2/edge.log) · [逐文件 SHA-256](revision-2/edge-loaded-modules.sha256) · [生成目录对照](revision-2/generated-diff.log)

**风险**。实际 iPad 从直接入口启动且高修订先被旧代码采用时，可能丢失仅存本机的旧册。实际入口和 iPadOS 调度待实机验收。

## 修订 1 独立复验回执

以 `971e4fb5368ed3f0bf470d00e62957ed5cc87e26` 为修订起点。**损坏 JSON 与 epoch 清理已修，首次刷新竞态仍为发布 BLOCKER。** 以下所有读写和故障注入仅用 127.0.0.1 合成数据。

### 竞态与技术可行性

保持独立复验的两个条件，刷新前把远端修订从 1 提升到 2，候选预缓存的版权响应延迟 1.8 秒。正常刷新一次，控制器路径保持 `/play/offline-worker.js`，实际缓存从 v20 切为候选，仍只有一次初始登录，在途盘与记号相同。两个引擎都读到 36 张候选图，但旧收藏为 **0/12**，重复数为 **0/3**，旧种子和待抽裁决均未保留。断言保留为失败。

| 引擎 | v20 家庭缓存 → 候选家庭缓存（缩写） | v20 覆盖本机 → 浏览器首次请求候选 Worker |
| --- | --- | --- |
| WebKit | `993c9d944771` → `6038a7e58010` | `1796574232732` → `1796574233588`，先覆盖 856 ms |
| Chromium | `44b4ca2681e2` → `0d5553148542` | `1796574232241` → `1796574233926`，先覆盖 1685 ms |

v20 Worker 命中缓存的启动脚本，旧 `account-sync.js` 读取直接 API 后，把整个本机缓存替换成服务器投影。旧收藏只有本机那一份，服务器投影排除了收藏、待抽和种子。浏览器随后才请求候选 Worker，所以仅把候选的接管提前到安装资源之前也赶不上。早接管实验同样失败且未合入。候选静态制品没有机会读取已被替换的字段。保持旧地址普通刷新这一验收条件，需要在旧客户端换档之前有可控的归档或同步暂停点。当前任务禁止修改 Edge，现有 v20 缓存没有可更新的交接代码。独立的同源迁移地址是另一个可授权的入口，需要调整普通刷新验收条件。 [WebKit 竞态](revision-1/race-webkit.log) · [Chromium 竞态](revision-1/race-chromium.log) · [早接管实验](revision-1/race-diagnostic-webkit.log)

### 已修复

- 损坏的内层 JSON 只使旧快照不可读。账户仍 pull 和采用健康快照，修订号相同也可修复；两引擎探针读回版本 4 和零网络写入。
- 图鉴在账户作用域键中带 epoch。新 grant 修订不同则忽略旧图鉴和旧种子；epoch 提升、旧缓存无版本、撤权及删除清理本地副本。已打开的卡面和图鉴立即关闭。双引擎探针验证另一档案逐字节未改、旧标签撤权不会删除新 epoch 副本，家庭脚本另外在打开卡面时触发本地撤权通知。 [WebKit 探针](revision-1/account-webkit.log) · [Chromium 探针](revision-1/account-chromium.log) · [家庭 WebKit](revision-1/family-webkit.log) · [家庭 Chromium](revision-1/family-chromium.log)
- 非账户私有分支在存在有效普通数独授权盘时，把待抽 ID 写入该私有存档的本机 `constellationsV2.pending`，经本机积分凭证确认后由本机账本结算。该分支不创建账户同步适配器，待抽和账本都没有进入任何事件或存档网络 payload。原授权事件仍只发送原字段。账户 PUT 成功分支先持久化现有 revision、outbox 和本地抽卡确认，随后 `changed()` 只发本地 UI 通知。它本身不再写缓存，也不发请求。UI 消费已确认结果时更新独立图鉴账本。

### 回归、边界与短差分复盘

星座四文件 33 项通过，完整 npm test 与 v20 逐项一致（184 通过、7 默认跳过、0 失败）。普通家庭升级、公开 36 张、公开 Sites 307、v11 全量及单跑 seedAbort、恐龙双引擎每套 10 项均通过。候选静态家庭清单共 96 项，SHA-256 为 `21e6ccc82c1612c85ee691c1eedd5a3d9088916115eaac8d581d506ed42265cf`。Edge 37 个模块逐字节相同，Deno check 通过，基线与候选的生成目录 `diff -qr` 返回 0，`private/`、`supabase/` 与迁移没有变化。公开根游戏和 v16 Worker 保持原字节。 [TAP 对照](revision-1/npm-v20-comparison.log) · [Edge](revision-1/edge.log) · [生成目录差分](revision-1/generated-diff.log) · [静态清单](revision-1/manifest.log)

产品差分集中于 Sites 的账户缓存解析、授权生命周期和家庭图鉴。Worker 正文沿用起点，只随静态资源重算清单版本。对提前激活的实验保持独立，不用削弱预缓存安装完整性来把问题标为通过。没有推送、发布或接触真实家用档案。

**风险**。真机若同时符合旧 Worker、仅本机旧档和更高远端修订，仍会丢旧册。Eric 的实际入口、缓存和档案条件尚未做实机复核。

## 首次候选历史记录

以下为修订起点的验收记录，当前结论以本报告的修订 1 为准。

## v20 实际路径

`/play/` 经过 `family-play.js` 和家庭登录器加载 `game-link.js`。登录后 `globalThis.syntheticGame` 为真，v20 的 `/play/game.js` 跳过星座模块，按钮因缺少 `data-ready` 而隐藏。回环实测旧模块地址返回 404，家庭旧猎户座素材仍可下载。家用在服路径的表现是没有图鉴入口。旧素材路径只能证明旧图存在，无法定位 Eric 实际 iPad 当时访问的页面或缓存。已核对本分支历史，正式家庭静态目录从 `ae440d2` 起带首批 12 张图，没有发现当时家庭登录路径加载星座模块的证据。测试由旧静态文件和已安装的原控制器出发，合成已有收藏、待补和家庭进度。

| 猎户座 WebP | SHA-256 |
| --- | --- |
| v20 家庭 | `5029484fd792df4ad403192b07eb25ff2ef466edaaa8ff2f8d3c34e980f9a421` |
| v20 公开、候选公开、候选家庭 | `27ee4bfeb8b2bb4ca417a8bc077e58486b6a687dd9b2fd4e89f2c7e79eb7fa5e` |

## 核验

- iPad Mini 竖屏 768 × 1024，WebKit 与 Chromium 都先在同源安装 v20 公共和家庭 Worker。一次普通刷新触发家庭新 Worker 接管，两张家庭标签自动载入新版。带 `#sudoku` 的 URL 通过有版本参数的完整文档导航交接，然后恢复原 URL。会话一致，登录次数仍为 1。积分、胜场、完成列表、活动盘及记号、排队盘、奖励、恐龙收藏、家长和限次设置逐字段相同。日志列出两次 controller 读回和各自缓存名。发布静态家庭清单从 v20 的 `a014d32ba9e10ee1af94e957aac798eed6e88e2a16dc5283c584d4ebd8f05b07` 更新。测试环境替换了 API 地址，缓存版本随本地端口重算。 [WebKit](family-ipad-webkit.log) · [Chromium](family-ipad-chromium.log) · [静态清单](official-manifest.log)
- 家庭与公开 43 份共用星座文件逐字节一致。家庭读回 12 个已有 ID 和重复次数，24 张未收集，旧待补按旧等权规则结算。触摸和键盘翻面，卡背双语、编号星图与来源可达。服务器断开时卡图和版权页可读，版权页的规范 307 只接受指定同源地址。错误版权目标、其他文件重定向均拒绝 worker 安装并清理未完成的缓存。 [家庭正面](webkit/family-album-front.png) · [双语背面](webkit/family-bilingual-back.png) · [公开刷新](webkit/root-after-refresh.png)
- 家庭先写普通数独积分并待账户同步确认。合成验证使用内存 SQLite 上的当前数独结算逻辑和同源 HTTP 适配器。实际填写盘面验证错误和未完成均不发卡。用确定种子连续验证稀有、无卡、重复稀有。服务端先收录积分，再人为中断第一次回执，重试得到幂等回执，另一标签和刷新都不加发。409 拒绝只回读档案，无星座结果。家庭和公开复用同一个 roundId，却分别持有不同种子和裁决。家庭不改公开 IndexedDB 中任何键值，公开结算后家庭账本逐字节稳定。请求体和服务端快照中没有星座种子、收藏或同步标记。 [WebKit](family-ipad-webkit.log) · [Chromium](family-ipad-chromium.log)
- 四个星座单元文件 33 项通过。完整 npm test 候选与 v20 的 191 项逐条一致，184 通过，7 个默认跳过的本机 PostgreSQL 用例，0 失败。公开星座、Sites 307 模式、v11 回归和 `seedAbort` 在两引擎均通过。 [TAP 对照](npm-v20-comparison.log) · [星座单元](star-unit.log) · [公开 WebKit](star-browser-webkit.log) · [公开 Chromium](star-browser-chromium.log) · [307 WebKit](star-sites-webkit.log) · [307 Chromium](star-sites-chromium.log) · [v11 WebKit](star-regressions-webkit.log) · [v11 Chromium](star-regressions-chromium.log)
- 恐龙固定计分 17 个单元用例通过，双引擎各跑完 10 个公开检查。现有本机恐龙家庭账户定时、限次重试和双引擎旧壳切换用例通过。 [固定计分单元](dino-fixed-unit.log) · [WebKit](dino-fixed-webkit.log) · [Chromium](dino-fixed-chromium.log) · [账户计时](dino-question-timer-account.log) · [账户限次](dino-retry-quota-account.log) · [家庭旧壳 WebKit](family-base-shell-webkit.log) · [家庭旧壳 Chromium](family-base-shell-chromium.log)

## 部署边界与差分

Sites 变动包括 `/play/` 页面、游戏、离线 Worker、星座代码和素材，以及供家庭页面使用的 `/family-play.js`、`/game-link.js`、`/account-sync.js`。公开游戏、公开 Worker v16 和 v15 的版权跳转修正均逐字节保持。原先家庭目录里未被使用的 `cards.json` 仍可下载，活动图鉴和新缓存均使用 `catalog.js`。单独的 LAN 私库文件保持原样。脚本、说明和证据不在 Sites 的 `dist/` 目录内。 [全文件差分及原因](protected-diff.tsv)

Edge 命令 `node scripts/edge-artifact-check.mjs 28c1b5b575f2dac72b63bb46fb7cde520e1b2934` 读回 37 个实际本地模块，集合不变，文件 SHA-256 集合一致，无星座模块，Deno 检查通过，迁移无变化。排序后的模块路径和内容哈希清单 SHA-256 为 `5e941f8992e077005582b055f6a16b56bcd847d78284e002c0d5bcc59cbb1435`，基线和候选相同。协调者给出的在服 Supabase 打包制品哈希为 `57edea79dba92aea014581ab18eb49b27469baaef7e55d79029c57b0d6259781`，本次仅复算本地 Deno 实际模块清单，未复算平台打包字节。没有部署或更改 Supabase。 [Edge 校验](edge-artifact.log) · [模块哈希清单](edge-loaded-modules.sha256)

差分复盘。公开规则直接复用，家庭端只在现有账户同步的本地缓存标记并确认普通数独，再用家庭档案作用域账本消费一次。避免引入第二套计分、服务端玩法或星座数据上传。Worker 继续精确预缓存，增加家用版权页的窄重定向例外和带片段路由的版本导航。除 Sites 静态内容及本地复验文件外，无产品边界变化。

风险。只有 v20 先于新客户端换入较新的远端快照时，旧代码可能已移除合成旧档的星座字段，候选能保留切换时仍存在的字段。两引擎复现了这项旧版行为；实际 iPad 的入口与缓存来源尚未经实机确认。没有推送、发布、重登、清数据或触碰真实存档。

## 复验

```sh
node scripts/play-manifest.mjs
node scripts/family-star-cards-ipad-browser.mjs webkit
node scripts/family-star-cards-ipad-browser.mjs chromium
```

现有公开脚本准备方法见 [星座规则与复验](../../../docs/star-cards-36.md)。依赖使用 `npm install --no-package-lock --ignore-scripts`，仓库没有可供 `npm ci` 使用的锁文件。
