# Issue Finder 面板验证记录

2026-12-19 在 macOS arm64 验证。代码基于独立工作树的 `a566a92`。所有安装均使用临时 `CODEX_HOME`，所有业务数据均使用独立的 `ISSUE_FINDER_HOME`。没有修改正在运行的项目、全局插件配置或冻结版本。

## 已安装插件与真实任务

用桌面应用内置的 Codex CLI `0.179.0-alpha.5.1` 注册本地市场并安装插件。启动该版本的 App Server，单独传 `--enable enable_mcp_apps`，创建临时只读线程。服务返回了 `issue_finder_panel`、四个工具、会话与全局入口，以及 `text/html;profile=mcp-app` 单文件资源。测试未向安装态进程注入前端开发路径。

Chrome 在沙箱 iframe 里加载安装后的真实资源。测试宿主负责提供 MCP Apps 消息通道、主题、尺寸和交互回执。工具请求经过真实 App Server 转发。全屏切换、向 Codex 提问和传递上下文验证到宿主消息边界。没有在用户当前原生右侧栏操作或向现有对话发消息。该版本把 MCP Apps 标记为开发中功能。

受管任务使用临时 Git 仓库和合成的 Python 问题。真实 Codex Worker 只修改 `greeting.py`，去掉名字末尾的 ASCII 空格，保留开头空格。独立复跑 `python3 -B test_greeting.py` 得到 `2 passed`。每次都核对真实 Outcome，并用 `@ag-ui/core/schemas` 逐事件校验、检查顺序与父子关系，回放末帧与后端快照逐字段一致。

| 隔离场景 | 帧 | 事件 | 节点 | 记录时长 |
|---|---:|---:|---:|---:|
| 运行中补充指令，关闭并重新连接面板服务 | 91 | 225 | 49 | 47.7 秒 |
| 首轮结束后才回答问题，第二轮继续 | 122 | 299 | 66 | 58.6 秒 |
| 从安装态面板操作运行中的 Worker | 121 | 298 | 66 | 62.1 秒 |

第三次先经 MCP 导入交接文件、审核和启动，关闭服务，再用安装后的面板重连。Playwright 在界面处理了 13 次限于该测试任务的 `read_context` 或 `submit_result` 授权和一次澄清。最终验收五项通过，策略为 `no_comment`。另一次中断测试收到 Codex 确认后进入 `cancelled`，重新提请生成独立提案，拒绝新提案后原记录仍可查。

## 回归检查

| 检查 | 结果 |
|---|---|
| `cargo fmt --all -- --check`、`cargo clippy --locked --all-targets -- -D warnings` | 通过 |
| `cargo test --locked --offline` | 287 通过，3 项真实运行时测试默认忽略 |
| `real_codex_runtime` 的 3 项忽略测试 | 隔离 stdio 模式全部通过，覆盖权限拒绝、恢复同一线程、进行中断线对账。仅测试进程启用 `request_permissions_tool` |
| 独立 Python Skill | 22 通过 |
| TypeScript、Vite、Vitest | 构建通过，三次已完成任务分别加载真实回放通过 |
| Playwright | 8 项通过，覆盖直接打开、宿主能力降级、搜索、对比、反馈、匿名请求量、临时 Git 工作区、拒绝执行、当前会话、关闭 Issue、深色窄栏、宽屏、回放缺页与模型字段展示 |

Rust 用例还覆盖了事件队列拥塞、并行命令、跨页重复消费、答复过期、竞态启动、敏感日志、面板进程退出和重复审批。GitHub 评论只对本机回环服务验证，重复点击只产生一次写请求。一次全量测试中模拟 GitHub 登录检查失败，单项和整套复跑均通过。

## 数据范围与限制

- 使用本机已登录的 GitHub CLI 只读搜索 `rust-lang/cargo`，返回 3 个候选。评估 `#17872` 时星标样本接口返回 404，面板保留部分结果和原始警告。匿名实测遇到限流后降低单次请求量，用本地服务复测。没有在真实 GitHub 仓库写入内容。
- 此分支未合入并行开发的 Decisions 算法。用协议样本核对辅助评分、风险和费用。未发起新的 Luna 评测。CLI 缺少对应能力时面板隐藏开关。
- 面板通过游标读取记录，活跃时约 450 毫秒检查一次。断线重连按持久化记录核对。未被后端保存的文本片段无法还原。回放不调用 Worker 或 GitHub。
