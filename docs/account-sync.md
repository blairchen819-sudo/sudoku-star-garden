# 多设备家庭档案与合成预览

浏览器在同一个已验证的 HTTPS 来源打开家长入口与五款游戏。Node API 使用现有账号密码、应用角色和数据库驱动。公开静态入口继续匿名游玩。家长令牌只在已登录家长页面的内存中，游戏令牌绑定一个档案与同意版本。家长页可切换档案、修改保护性额度、凑十时长与礼物、关闭采集、导出和删除。返回家长页时需重新输入账号密码。

## 启动

需要 Node 22、依赖及 HTTPS 证书。仅在本机用临时目录与合成账号。正式接入使用设备正常信任的公开 HTTPS 证书。以下命令创建一日有效的本机预览证书，浏览器证书确认只用于合成预览。

```sh
npm install
preview_dir="$(mktemp -d)"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 \
  -addext 'subjectAltName=IP:127.0.0.1' -keyout "$preview_dir/key.pem" -out "$preview_dir/cert.pem"
PRIVATE_STORE_ACCOUNT_SYNC=1 PRIVATE_STORE_DIR="$preview_dir" \
  PRIVATE_STORE_TLS_CERT="$preview_dir/cert.pem" PRIVATE_STORE_TLS_KEY="$preview_dir/key.pem" npm run private:dev
```

打开 `https://127.0.0.1:4785/`，使用 `private/seed.js` 的合成账号。合成模式从空档案开始，家长主动允许采集后可演练流水。默认启动路径保留 SQLite 私库兼容行为。

```sh
npm test
npx playwright install chromium
npm run private:test:account
PRIVATE_TEST_ACCOUNT=1 PRIVATE_TEST_PG_BIN=/opt/homebrew/opt/postgresql@16/bin npm run private:test:postgres
```

如果系统 openssl 不支持 `-addext`，两项浏览器测试可通过 `OPENSSL_BIN` 指定 OpenSSL 3。自动测试使用自签证书和独立浏览器上下文，同时用 Node TLS 客户端校验本机证书信任链与地址。

## 状态、离线和迁入

- 每个档案维护服务端版本。存档按版本提交，重复操作 ID 返回原确认。过期版本拒绝写入，设备加载服务端当前档案并提示本机待送改动未生效。不会合并两个离线分支的积分、兑换或棋盘。
- 迁入仅限空档案，由家长上传公开入口导出的普通玩法文件。相同文件重复上传返回确认并保留当前版本。另一台设备的不同旧档返回冲突，可导至账号下的其他空档案。迁入保留积分账本、图鉴、普通局与限玩设置，采集历史、观察存档和本地 PIN 不进入云端。迁入的普通局可继续，已有开局计入相应上海日的额度。云端家长控制使用家长密码。
- 新局与观察模式需联网。断网可继续本机已加载、尚在时限内的普通局。存档与流水各自保留待送。普通局结算在服务端确认前是暂存结果，基于上海月、保护状态和已有时限检查，拒绝后以服务端状态为准。兑换需先联网校验并收到服务端确认，丢失回执后用原操作 ID 重试。多设备持有同一档案时，正式开局以服务端上海日和交易内额度为准。
- 采集默认关闭，普通续玩仍可用。允许采集后使用既有字典和授权流水接口，服务端为同一局的多设备事件分配连续流水序号，设备重试沿用原事件 ID。撤回使此前发放的游戏令牌失效，包括普通玩法待送队列，重新进入可从服务端继续普通局。删档级联清除游戏会话、玩法存档、额度记录与流水。其他离线设备在重新连接后收到吊销或删除结果。

旧版公开页面只有本机存档时，家长可在该设备的公开页面控制台执行以下代码下载副本，再通过家庭入口迁入。已有导出按钮的版本可直接使用按钮。旧站已有凑十每日次数会随普通档案迁入，旧版数独无开局日期的存档仍可续玩。

```js
const rawSave = localStorage.getItem('sudoku-star-garden-v6');
if (rawSave) {
  const save = JSON.parse(rawSave);
  delete save.parent;
  save.parent = { pin: null, failures: 0, retryAt: 0, attempt: null };
  const url = URL.createObjectURL(new Blob([JSON.stringify(save)], { type: 'application/json' }));
  const link = Object.assign(document.createElement('a'), { href: url, download: 'star-sudoku-local-save.json' });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
```

## 正式接入的前置

由 Peter 部署 Node 服务、验证 HTTPS 端点并配置正式项目。使用受限应用角色连接 PostgreSQL，先用独立迁移角色执行 `001` 和 `002`，随后用应用角色启动。沿用 [PostgreSQL 连接手册](private-postgres-prep.md) 的 TLS 验证与留存设置。启用 `PRIVATE_STORE_ACCOUNT_SYNC=1`。可让 HTTPS 反代转发到本机回环，设置 `PRIVATE_STORE_PUBLIC_ORIGIN=https://已授权的家庭域名`，让反代保留正式 Host 并给登录接口配置限流。生产监听由反代保护，家长入口可以从正式公开页面显式链接至已验证的家庭 HTTPS 地址。

在 Supabase 控制台确认 `family_private` 不在 Data API Exposed schemas 内，浏览器始终只调用 Node HTTPS API。正式留存必须先获得批准，采集仍由家长逐档案开启。真实站部署、账号发放、真实数据迁入和采集均需单独授权。

[只读 SQL](account-event-read.sql) 可按上海日期、玩法、题库版本、字典版本和条件核查一个已授权档案。字段解释、事件类别、禁止载荷以及各玩法条件见 [运行时事件字典](event-dictionary-runtime.md)。`start_shanghai_date` 用服务器开局日，`shanghai_date` 用事件日期，`time_source` 标明客户端时刻或缺失时刻，`seq` 是单局服务端接收顺序。观察条件与刺激应继续按题库版本分组解读。
