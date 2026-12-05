# 星星数独发布

每次完成游戏更新后，在交付的同一轮使用 Codex Sites 发布，并在现有网址确认发布成功。Eric 明确要求仅本地时按该次要求执行。

- 读取并沿用 `.openai/hosting.json` 中的项目 ID。正式网址为 https://sudoku-star-garden.mirroredpumpkin8.chatgpt.site。
- 游戏静态文件位于 `dist/`，无需构建。先跑 `npm test`，并用无头浏览器验证受改动影响的玩法。
- 使用当前 Sites 技能，将通过验证的源码提交推到站点绑定的源仓库，再用同一提交的归档更新已绑定站点。发布后读取部署状态与正式网址。
- 保留当前访问权限。访问权限变更以 Eric 的指示为准。
