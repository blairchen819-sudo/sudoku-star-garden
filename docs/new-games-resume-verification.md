# 三款新玩法续局验证

工单 W2-261205-90A1E8F3。基线提交 `6b65199e74af8ad5726b111b84e59b49fc38df5d`。在当前本机工作树验证公共大厅。

| 玩法 | 续局状态 | 超时或离屏 |
| --- | --- | --- |
| 恐龙送蛋 | 保留路线、步进度、原预览截止时间。已收起的路线在刷新后保持隐藏 | 达到整局截止时间后结束 |
| 昆虫红绿灯 | 保留序列、累计计数和已录入的点击。已离屏的试次无效，从后续试次继续 | 中断或失去计时的试次不计入有效机会，也不补记漏点 |
| 数字小侦探 | 保留已答、当前题、数轴草稿和原截止时间 | 超时、主动结束、家长暂停或无法安全恢复时记录中断。未提交的选择不产生答题事件 |

三款均以同一家庭存档事务更新快照、事件和结算。最新接管的标签页持有写入权。旧页面的动作在写入前校验持有者。退出到大厅保留本局，使用「结束本局」才主动结束。

## 复验命令

```sh
npm test
PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/new-games-resume-browser.mjs
RESUME_BROWSER=webkit PLAYWRIGHT_MODULE="$(npm root -g)/playwright" node scripts/new-games-resume-browser.mjs
```

浏览器脚本启动真实本地 HTTP 服务并打开 `dist/index.html`。Chromium 使用浏览器离线模式，WebKit 切断站点连接，两个浏览器均在断网后重新加载页面。脚本核对同一局 ID、题目、难度、模式、条件、绝对截止时间、额度和事件编号，覆盖跨标签接管及超时。首次断网打开依赖此前联网完成的公共游戏页面缓存。

既有 `scripts/lobby-browser-check.mjs` 第 140 行假定返回大厅后小侦探会结束并允许重新开局，与本次续局要求冲突。该脚本在本次派工允许路径之外，新脚本覆盖这一流程。

私库入口 `private/game-link.js` 在最终候选中已改为：授权仍验证且页面资产可加载时，可用当前标签缓存的额度恢复既有快照，不再在加载时主动记 `reload` 结束。新开局仍需在线授权。详见 `docs/private-acceptance-fix.md`。公共大厅续局证据仍以本文件与 `scripts/new-games-resume-browser.mjs` 为准。
