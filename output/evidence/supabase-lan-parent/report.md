# Supabase 正式存储与家庭 LAN 家长入口 · 隔离候选交付

> 历史验收。当前公网家长入口、切换计划和证据见[新报告](../supabase-public-parent/report.md)。

工单 W2-261205-90A1E8F3 · 决定 A-950d43d0a1454bd19d6351010c3fe474 · 基线 `8ff562b0850c798c2f634090db4b2472d38acc95`。合成验证，未提交、未发布、未读写真实项目及孩子资料。生产采集逻辑保持关闭。

**技术可行性**：本机可用受限角色和 TLS 连接 PostgreSQL，同一私有库支持公网游戏和家长 LAN 双入口。正式可达性取决于既有 Supabase 配置与家庭 HTTPS 信任、路由和设备。

**风险**：基线公开 Edge 代码包含家长操作，真实部署是否使用该版本未核实；阶段三须验证一切公网家长入口均已拒绝。

## 01 · C1–C4 逐项验收

按角色边界、数据和网络验收范围把 C1–C4 映射如下。

| 编号 | 已验收 | 尚未验证 |
|---|---|---|
| C1 公网角色与公开匿名 | 公网游戏路由测试覆盖家长 GET、POST、PUT、DELETE 与 OPTIONS。用已知档案 ID、家长 JWT、游戏 JWT/游戏 grant 和旧版 grant 请求家长查询、导出、删除均为 404。旧或未绑定账号、绑定尚未获同意、父子角色误配均无法领取游戏票据。匿名会话不能读写家庭档案，独立公开根页保留五款与根 URL 离线缓存 | 真实 Edge 部署、实际 GoTrue 注册与匿名设置、别名和旧公网入口 |
| C2 LAN 与数据库 | 合成 LAN 验证家长登录、明确授权、上海日查询、导出、删档、限额、账号同步开关。错误 Host、Origin、Fetch Site 为 403。PostgreSQL 16 TLS 1.3 完整迁移、预提交回滚和 ACL。直接用 anon、authenticated、authenticator、service_role 执行私有表/视图/例程均拒绝 | 实际家庭 TLS 设备信任、子网出入口、真实 Data API/RPC/Realtime、Supabase 连接配置 |
| C3 玩法、重连和兼容 | 无头 Chromium 和 WebKit 分别用手机/平板大小的独立上下文测试外侧账号从零开局、五款跨两上海日、LAN 回查、切换、额度并发。断网后重传使用同一操作 ID，丢首个回执时两次回执为新增和重复，数据库仅一笔。旧档迁入保留积分、兑换、图鉴和设置且去掉 PIN。停止同步、重新授权、删除后的旧待送拒绝。v12 和 8f305a6 的账号数独均通过首改计次、在挂起预检时离开/刷新/切档、双端同操作并发重放 | 实体手机和平板、实际跨家庭 Wi‑Fi/蜂窝、正式托管延迟与限速 |
| C4 详细流水、策略和回滚 | 数独观察用独立合成事件验证原字典字段、事件 ID、条件与版本过滤、跨沪日排序、重复回执、导出和撤回后旧批次拒绝。两浏览器默认关采集；普通档案照常保存。根资产与 v12 相同，四周题量回归通过 | 合成观察批次经 API 验证，未逐游戏在候选浏览器生成观察流；正式留存、排重及备份均待批准，生产迁移和回滚未执行 |

## 交付索引

- [C3 数独独审补证、主动用时及普通凑十回查](c3-evidence/report.md) · [Chromium LAN 流水](c3-evidence/chromium-events.json) · [WebKit LAN 流水](c3-evidence/webkit-events.json)
- [正式采集开关与五款实玩明细的合成隔离返工报告](collection/report.md)
- [02 真实项目最小变更计划和回滚](02-production-plan-and-rollback.md)
- [03 私网网关和现场验收](03-private-gateway-and-field-check.md)
- [04 留存、排重、备份](04-retention-dedup-backup.md)
- [05 迁移检查、当前配置、技术边界](05-migration-and-current-configuration.md)
- [06 账号数独首改计次竞态](06-sudoku-first-move.md)

## 验证记录

- [C3 补证 npm test](c3-evidence/npm-test.log) 为 111 通过、0 失败、7 项依赖 PostgreSQL 的条件跳过。见[C3 流水专项](c3-evidence/postgres-c3.log)及[账号生成专项](c3-evidence/account-stage.log)。[原 PostgreSQL 套件](postgres-baseline.log) 为 13 通过、无跳过，并跑通原私库 Chromium 回归。
- [本轮 PostgreSQL 与双浏览器命令记录](postgres-browser.log)、[结构化结果](verification.json)、[首改竞态独立双浏览器日志](sudoku-reservation.log)、[首改竞态结果](reservation-verification.json)、[Deno 检查](deno-check.log)。
- [公开 Chromium](public-chromium.log)、[公开 WebKit](public-webkit.log) 单独跑 v12 根 307 和原五款离线续玩。双入口测试另对生成站点验证 307、匿名零 API 请求和根缓存。
- 复验 `PRIVATE_TEST_HOSTED=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres`。测试用隔离临时 PostgreSQL、临时证书、合成身份与资料。没有执行生产脚本。两台设备对应两个独立浏览器上下文。

原隔离候选的源码文件与摘要见 [SHA-256 清单](candidate-files.sha256)。C3 独审补证的改动与验证见 [C3 报告](c3-evidence/report.md)。

## 四栏收口

| 未完成 | 已完成 | 阻塞 | 下一行动人 |
|---|---|---|---|
| 实际第三阶段上线与真实账号验收 | 候选代码、ACL、TLS、浏览器及事件字典合成验收 | 前置发布顺序、既有项目的真实变更授权、Auth/Data API 配置核查 | Peter 在前两阶段完成后重放并核查候选，Eric 决定正式执行范围 |
| 实体 LAN、Wi‑Fi/蜂窝和网关复用 | 同机私网/测试 TCP、Host、Origin 及 Node HTTPS 的本地验证 | 家庭入口、证书信任、路由和实体设备未确认 | Peter 按现场清单核查 |
| 留存、排重、备份和现有副本确认 | 已整理独立可选方案与供应商公开资料 | Eric 未批准开启采集和这些策略；现有副本未核实 | Peter 只读确认真实配置，Eric 决定三项政策 |
