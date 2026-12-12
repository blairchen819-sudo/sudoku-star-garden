# SQLite 家庭私库合成复验

> 本页记录旧方案。当前入口和部署见 [Supabase 家庭账号](account-sync.md)。

工单 W2-261205-90A1E8F3，候选基线 `e03640d7f1f968ca7aeab5ee81619082afdf2034`。本批证据写入 `output/evidence/lan-delivery/`。命令均使用合成家庭、独立服务和无头浏览器。

```sh
npm test
PRIVATE_CLOSEOUT_OUTPUT=../output/evidence/lan-delivery/closeout/ node scripts/private-closeout-browser.mjs
for engine in chromium webkit; do
  PRIVATE_ACCOUNT_PRODUCTION=1 PRIVATE_ACCOUNT_OUTPUT=../output/evidence/lan-delivery/account/ node scripts/account-sync-browser.mjs "$engine" || break
done
PRIVATE_AWAY_OUTPUT=../output/evidence/lan-delivery/paired/ node scripts/private-away-browser.mjs chromium webkit
PRIVATE_OFFLINE_OUTPUT=../output/evidence/lan-delivery/legacy-resume/ node scripts/private-offline-resume-browser.mjs chromium webkit
PRIVATE_TEST_LAN_HOST="$TEST_ASSIGNED_PRIVATE_IPV4" node scripts/private-lan-delivery-check.mjs e03640d7f1f968ca7aeab5ee81619082afdf2034
```

安装 Playwright 的 Chromium 和 WebKit 后可运行。使用系统已有依赖时，可通过 `PLAYWRIGHT_MODULE` 提供模块路径；OpenSSL 需要支持 `req -addext`，可通过 `OPENSSL_BIN` 指定。生命周期脚本可以省略 `PRIVATE_TEST_LAN_HOST` 仅测回环，此时不覆盖 off-subnet。临时证书只限测试进程和浏览器上下文。数据库目录在操作系统临时路径下，程序回滚另解包 Git 基线源码，测试完成后移除临时目录。

账号路线在在线登记普通局后断网续玩，返家保持同一事件 ID；查看 `account/`。旧式设备路线在家先领取额度，停掉私库监听后在外新开普通局，返家补送并清除过期条目；查看 `paired/`。旧式原标签续局和成功入库但未收到回执的证明位于 `legacy-resume/`。正式启用、两台家庭设备的信任和独立外网验证见[家庭部署手册](home-private-lan.md)。
