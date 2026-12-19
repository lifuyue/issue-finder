# Issue Finder for Codex

在 Codex 里打开一条任务时间线。可以从 GitHub 搜索、指定 Issue 或已有工作区开始。面板只显示已有证据，需要人作决定时定位到相应节点。

## 安装

需要支持本地插件和 MCP Apps 的 Codex、Git。受管执行还需要已登录的 Codex CLI。建议先用 `gh auth login` 登录 GitHub，未登录时面板会缩小搜索范围。

- **从发行包安装**　解压与系统和 CPU 匹配的压缩包，把 `issue-finder-local` 放在长期保留的目录中，运行其中的 `./register.sh`。
- **从源码安装**　在仓库根目录运行 `./plugins/issue-finder/install.sh`。需要 Python ≥3.9、Rust ≥1.89、Node.js 22.12+ 和 npm。脚本构建前端和专用 CLI，默认放在 `~/.local/share/issue-finder/codex`。
- **隔离试用**　安装前可指定 `CODEX_HOME`、`CODEX_BIN` 和 `ISSUE_FINDER_PLUGIN_DIR`。源码安装支持 `--state-dir /绝对路径` 固定独立任务目录。默认沿用 Issue Finder 的本地状态。不要删除或移动已注册的市场目录。

在新对话中选择 Issue Finder，或说“打开 Issue Finder，搜索 rust-lang/cargo 的 bug”。可以传入 `owner/repo#123`、Issue 链接、工作区路径或运行 ID。插件声明了会话和全局入口。面板位置、全屏、上下文及提问按钮由宿主能力决定。如果只有工具、没有面板，请检查当前客户端是否开放 MCP Apps。脚本不会更改实验开关。

## 使用

1. 展开候选查看评分、排除依据和讨论，可勾选 2–4 项对比，或标记已读、忽略和恢复。只有 CLI 支持 Decisions 时才显示 Luna 开关。勾选后会将公开候选摘要和偏好交给 CLI 调用 OpenAI，按 API 用量计费。
2. 选择并评估 Issue。准备时重新检查状态和门槛。**当前会话**由当前 Codex 完成修改和验证，面板读取工作区与已记录结果。**受管执行**先审核任务包，再批准执行。两次审批分别对应不同权限。
3. 在执行树里查看计划、命令、输出、文件差异和验证证据。用于当前对话的“询问 Codex”和发给后台 Worker 的“补充指令”相互独立。权限请求就地处理，涉及保密输入的请求留给原生客户端。
4. 关闭面板后，已启动的 Supervisor 仍会运行。通过历史记录恢复，或用滑块回放已保存的事件。回放不执行命令。中断保留已写入的文件，重新提请执行会关联原记录并重新请求批准。
5. 最终状态取自验收结果。若现有策略生成 GitHub 评论草稿，请核对内容，批准后再确认发布。插件不自动发布评论、推送或创建 PR。

## 开发

```sh
python3 plugins/issue-finder/build.py --archive dist/issue-finder-local.zip
cargo build --locked --bin issue-finder
cd plugins/issue-finder/app
npm test
npm run test:browser
```

浏览器测试使用 Chrome 或 Playwright Chromium。安装态用例需提供隔离的 `PANEL_CODEX_HOME`、`PANEL_CODEX_BIN` 和一条已完成且有差异的受管记录。见 [验证报告](VALIDATION.md)。

调试纯 stdio 时，将 `ISSUE_FINDER_PANEL_HTML` 指向构建出的 `app/dist/index.html` 绝对路径，运行 `issue-finder mcp --profile panel`。插件内置资源与二进制一起发布，无须前端服务器。模型使用 `issue_panel_open` 和 `issue_panel_read`。应用使用私有的 `issue_panel_sync`、`issue_panel_action` 读取增量和提交操作。

`src/ui/` 将现有业务记录投影为 [AG-UI 事件](https://docs.ag-ui.com/concepts/events)。时间线保存在任务目录的 `panel/timeline.sqlite3`，包含本地路径、已过滤的日志和差异，请按项目数据保护。历史缺口会明确标记，未记录的排名、费用或执行过程不会补造。

宿主集成参考 [Codex 插件构建指南](https://developers.openai.com/codex/plugins/build)、[MCP Apps 参考](https://developers.openai.com/plugins/reference) 和 [OpenAI 入口扩展](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)。
