# 家庭局域网私库（NX-02/03/04）

公开网址沿用自己的浏览器存档，包括旧积分、已兑换礼物、余额和本地限次。它不持有私库地址或授权，也不读写家庭资料。需要家庭流水的设备，从同一个家庭 LAN HTTPS 地址进入家长私库，经家长同意并发放游戏会话后，在原游戏标签页继续。离家时仍可使用已经缓存的私库游戏壳，也可另开公开网址独立游玩。

## 本机启动

默认运行 `npm run private:dev`，仅监听 `127.0.0.1:4785`。家庭主机 en1 的当前地址为 `192.168.0.109/24`。以下配置需要证书的 IP SAN 覆盖实际 LAN 地址，私钥留在主机本地。

```sh
PRIVATE_STORE_HOST=192.168.0.109 \
PRIVATE_STORE_TLS_CERT=/path/to/lan-server-cert.pem \
PRIVATE_STORE_TLS_KEY=/path/to/lan-server-key.pem \
npm run private:dev
```

可通过 `PRIVATE_STORE_PORT` 和 `PRIVATE_STORE_DIR` 分别选择端口和合成数据库目录。LAN 模式仅接受本机已分配的 RFC 1918 IPv4 地址，通过其接口子网验证 TCP 来源，按配置的 IP、实际端口及 HTTP/HTTPS 校验 Host 与 Origin。默认回环和 LAN 使用不同的浏览器来源。保持回家时使用相同协议、IP 和端口。维持现有家庭路由配置，不配置端口映射、反向代理或公网隧道。

同源 API 使用请求体提交登录、使用 Authorization 请求头携带短时授权，响应带 `Cache-Control: no-store` 和 `Referrer-Policy: no-referrer`，无 Cookie 跨域通路。游戏令牌保留在标签页的 `sessionStorage`，待送流水保留在该浏览器来源的 `localStorage`。Service Worker 只缓存静态游戏壳和白名单资源。设备的浏览器存储留存、系统账号和设备访问控制共同决定本机待送流水是否仍可访问。当前数据和账号均为合成测试数据。

## 离家与回家

- 出发前要在私库确认游戏壳准备完成并开局。私库失联时，可以在当前授权、当前题和截止时间约束内继续，恐龙观察题的下一道未见题仍需私库。全断网刷新应使用原标签页。无授权或家长未同意时，私库游戏壳保持关闭，公开页正常记录本机进度。
- 返回家庭网络后，打开的游戏页会在网络上线、重新聚焦或约每五秒重试。待送流水保持原 round ID、event ID、发生时间和局内序号。收到匹配回执后才清除。服务端按原 ID 和局内序号去重，当日归属用上海时区。回执丢失时重复提交同一事件。
- 家长撤回或删除后，服务端拒绝旧会话。该设备本机已知撤回可立即清空队列。另一设备操作时，旧设备最早在私库重新可达时获知并清空。队列上限为每授权 500 条，游戏授权签发后有效 24 小时。关闭标签页、清除站点数据、被浏览器回收存储或授权超期时，原标签授权可能无法恢复，旧队列不能交给新授权补传。

## 限次边界

公开页限次和奖励在当前浏览器档案计算。两台设备离线时各自有本地额度与记录，公开进度不会跨设备合并。家庭私库开局时按档案、玩法、上海日检查并登记一次，联网设备共用这个额度。断网只续原有局，续传结算事件不会再扣一次开局额度。已经发出的局遇到跨日仍属于原开局日，事件查询保留各动作的实际发生日。设备离线时无法实时获知远端暂停、撤回或额度变动。

## HTTPS 与 iPad 验收缺口

HTTP LAN 只用于合成数据诊断，允许家长 API 鉴权测试，游戏会提示需要受信 HTTPS。已用本机真实 LAN IP 进行 Chromium HTTPS 验证，Node 只在测试进程加载临时证书，Chromium 只在测试进程接受指定证书公钥。WebKit 使用安全回环来源补验。未改系统信任根或路由器，未在实体 iPad 验证。

Peter 唯一需要处理的设备设置是**在验收 iPad 安装并启用家庭测试 CA 的完全信任**。HTTPS 服务端应使用该 CA 签发且包含 `192.168.0.109` IP SAN 的叶证书。完成信任后，使用同一个私库 HTTPS 来源做一次离家续局和回家回传。只向 iPad 提供 CA 公有证书。 [Apple 的 iPadOS 证书信任说明](https://support.apple.com/en-ie/102390)

## 复测与证据

```sh
npm test
PRIVATE_STORE_HOST=192.168.0.109 node scripts/private-lan-check.mjs
PRIVATE_OFFLINE_OUTPUT=../output/evidence/home-private-lan/ node scripts/private-offline-resume-browser.mjs webkit
PRIVATE_CLOSEOUT_OUTPUT=../output/evidence/home-private-lan/ node scripts/private-closeout-browser.mjs
```

复测 LAN HTTPS 时，为 `scripts/private-offline-resume-browser.mjs chromium` 设置上面的 LAN 和 TLS 环境变量，再用 `NODE_EXTRA_CA_CERTS` 指向本次测试 CA PEM，并设置 `PRIVATE_TEST_TLS_SPKI` 为测试叶证书公钥的 Base64 SHA-256。测试会停掉自己创建的私库监听模拟外部网络，再恢复同一监听。公开测试源是独立浏览器来源上的本地静态副本。测试不改变实际网络基础设施。

证据输出于 `output/evidence/home-private-lan/`，包括 LAN 鉴权、两个浏览器的续传、公开旧档迁移及离线结算结果。所有验证采用合成账号与内存数据库。
