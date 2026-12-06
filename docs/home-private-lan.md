# 家庭局域网 SQLite 启用与回滚

工单 W2-261205-90A1E8F3。普通玩法可以在家庭内经同一账号跨设备同步。原始流水采集需要单独的家长同意和批准的留存期。公开游戏沿用原网址和原浏览器资料，私库有自己的 HTTPS 来源。

## 主机、监听与现有信任

- 选择 Eric 已批准、可持续在线且有受限本地磁盘的家用主机。由 Peter 确认主机已分配的 RFC 1918 IPv4、接口子网和固定入口。应用拒绝未分配地址、通配监听、非接口子网 TCP 来源以及错误的 Host、Origin。设备始终使用同一个协议、地址和端口。
- 现有信任覆盖私网 IPv4 时，可直接运行 HTTPS。证书 IP SAN 匹配 `PRIVATE_STORE_HOST`，完整证书链已受各目标设备信任，私钥只允许服务账户读取。启动后用设备正常信任打开 `https://<已批准的私网 IPv4>:<端口>/`，核对无警告、家长页可登录以及游戏缓存可安装。
- 如果已存在设备信任的家庭 HTTPS 主机名和仅私网可达的反代，可由该反代保留原 Host，把请求转入 Node 的 `127.0.0.1` 监听。设置 `PRIVATE_STORE_PUBLIC_ORIGIN` 为完整 HTTPS 来源，例如 `https://<已批准的现有主机名>`，末尾无斜杠。此变量仅配置来源校验，反代负责保留请求头、限制监听与客户端来源。Node 只看得到反代的回环 TCP 地址，无法替反代过滤真实客户端。确认路由没有公网入站映射、公开隧道或外网可用的转发。
- 本次只确认此机器可绑已分配的私网接口，使用进程限定临时 TLS；尚无可据以验收的正式 HTTPS 来源、匹配证书链、目标设备信任或独立外网测试来源。检查时发现端口 4785 已有回环监听，使用前由 Peter 核对归属或选空闲端口。不得据临时 TLS 推断正式设备信任。账号登录、家长同意、浏览器 HTTPS 是三个独立条件。无需指定单台设备或额外安装证书。若现有可信私网路线缺失，由 Eric 决定是否启用一条设备现已信任的私网 HTTPS 路线，以及是否授权其必要的反代或本地 DNS 改动。

## 启动和首次登录

使用 Node.js 22.13+。将已验证程序放在独立版本目录，以下启动变量由目标主机上的运行账户设置。将状态目录与程序分开，目录设为 `0700` 并由服务账户拥有，SQLite 和辅助文件留在同目录，初始化文件及 TLS 私钥设为 `0600`。首次启动在本地安全编辑器创建 `PRIVATE_STORE_INIT_PARENT_FILE`，内容为带 `username`、`password` 字段的 JSON，密码 16–128 字符。凭据文件不进程序目录、日志、交付资料或同步盘。

```sh
PRIVATE_STORE_MODE=production \
PRIVATE_STORE_DRIVER=sqlite \
PRIVATE_STORE_ACCOUNT_SYNC=1 \
PRIVATE_STORE_DIR="$FAMILY_STATE_DIR" \
PRIVATE_STORE_HOST="$FAMILY_LAN_IPV4" \
PRIVATE_STORE_PORT="$FAMILY_PORT" \
PRIVATE_STORE_TLS_CERT="$FAMILY_TLS_CERT" \
PRIVATE_STORE_TLS_KEY="$FAMILY_TLS_KEY" \
PRIVATE_STORE_INIT_PARENT_FILE="$FAMILY_FIRST_PARENT_FILE" \
npm run private:dev
```

使用现有私网反代时，改为 `PRIVATE_STORE_HOST=127.0.0.1`，设置 `PRIVATE_STORE_PUBLIC_ORIGIN`，由反代终止 TLS 时省略两个 TLS 文件变量。首次启动创建 `family-production.sqlite`、正式库标识和首个家长空档。验证登录后移除初始化文件，后续启动省略 `PRIVATE_STORE_INIT_PARENT_FILE`，已有库若收到此变量会拒绝启动。私库不开放网页注册。

先省略 `PRIVATE_STORE_APPROVED_RETENTION_DAYS`。此时家长可登录、跨设备同步普通档案、查询或删除已有内容，详细事件采集和旧式采集授权保持关闭。核对 `GET /api/policy` 的 `production:true`、`accountSync:true`、`collectionEnabled:false`。两台已信任设备登录同一账号并选同档，确认普通进度和积分在家联网同步。正式用户验收时按[迁入与同意说明](consent-migration-production-recheck.md)核对。

## 留存、停机和程序回滚

Eric 明确批准整数 **8–365 天**后才传入 `PRIVATE_STORE_APPROVED_RETENTION_DAYS`。重启核对策略，默认未同意的档案仍无详细采集，由家长逐档操作。启动、每小时和受管 API 请求触发原始流水清理；停机期间无定时器，复启时补扫。观察去重与恢复边界见[留存与删除](retention-and-handoff.md)。

1. 用服务管理器停止已确认的私库进程，或在其前台按 Ctrl+C。确认目标端口不可连接，记录停止时浏览器尚未确认的队列状态。停止不会删除库，客户端待送条目仍受原期限约束。
2. 查阅上一版程序与当前 SQLite schema 兼容性。按同一监听、同一状态目录切换至已验证的上一版程序，保留刚停机的数据库及同目录辅助文件。先使用省略留存环境变量的配置关闭采集，验证家长入口、保留数据、删档 404 和旧授权 401。需要恢复采集时须沿用 Eric 已批准的留存配置。
3. 如果旧程序无法读取当前 schema，保持服务停止或切回可读取当前库的程序，安排向前修复。保留程序版本用于回滚。备份未获批准，本次不开备份。旧数据库快照会恢复快照时的档案、同意和有效授权，不能作为常规回滚输入。

合成演练用生产标志和独立 SQLite 状态目录，先停服务，切换到基线程序，再以候选程序重启。三个阶段使用同一数据库，读回未删家庭流水并验证删档和旧授权状态。命令和证据见[合成验收](closeout-verification.md)。
