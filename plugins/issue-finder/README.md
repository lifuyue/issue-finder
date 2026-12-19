# Issue Finder for Codex

从 GitHub 搜索、指定 Issue 或已有工作区开始。面板优先展示当前任务、待处理操作和交付结果。分段栏用于回看已经发生的阶段，右上角始终标明任务状态。

## 不安装就能联调

在源码仓库根目录运行。需要 Git、Rust ≥1.89、Node.js ≥22.12、npm，以及 Chrome 或 Playwright Chromium。首次构建可能需要下载依赖。

```sh
./plugins/issue-finder/lab.sh                         # 打开独立浏览器，手动操作
./plugins/issue-finder/lab.sh --check                 # 无界面跑完整流程
./plugins/issue-finder/lab.sh --interrupt             # 重连后补充指令，再中断
./plugins/issue-finder/lab.sh --app-server --preview  # 经独立 App Server 验证并导出离线回放
```

沙盒使用临时 Git 仓库、本机模拟的 GitHub 和模型服务、真实 CLI 和 Supervisor。模拟 Worker 会询问重复参数的取值，按答案修改测试仓库、编译并运行测试。搜索框已填入 `parser`，选择第一项后依次评估、准备、审核、启动。可在等待答复时按「重连」检查恢复。顶部可切换宽度和主题。「接口」仅显示调用名称，发给 Codex 的消息和外链会在沙盒拦截。关闭窗口即退出。

加上 `--app-server` 会启动独立的 stdio 进程，使用临时 `HOME`、`CODEX_HOME` 和 `ISSUE_FINDER_HOME`，不注册插件、不连接现有客户端。可用 `PANEL_LAB_SERVER` 指定支持 MCP Apps 的 Codex 可执行文件。沙盒无需登录或 API 密钥。

`--preview` 仅导出本次沙盒数据到 `dist/issue-finder-lab.html`。用浏览器打开，选「跳到…」可直接回看审批、答复和文件修改。预览只读，无需后台服务。

若要验证解压后的发行包，从源码仓库中运行下列命令。脚本跳过编译，直接用包内 CLI，并逐字节核对 MCP 返回的面板。

```sh
PANEL_LAB_PACKAGE=dist/issue-finder-local ./plugins/issue-finder/lab.sh --app-server --check
```

## 在插件中操作

- **选题**　勾选 2–4 个候选对比评分。面板的「AI 筛选」默认关闭。开启后会将 Issue、讨论和偏好发给提示中显示的[模型服务商](https://github.com/lifuyue/issue-finder/blob/main/docs/decision-providers.md)，可能产生费用。评估会刷新 GitHub 证据，不再调用模型。
- **准备**　面板通过独立的 control 流程准备工作区。CLI 此时检查门槛，若拦截会展示理由和可用操作。默认 session 工具仍只有 `scout` 和 `assess`。
- **执行**　「当前会话」展示 CLI 创建的工作区、分支和文件状态。可从历史记录或已准备的工作区路径恢复。「受管执行」先审核任务包，再单独授权 Worker。补充指令发给当前 Worker，询问 Codex 发给宿主对话。涉及保密输入时使用原生客户端。
- **验收**　点检查图标查看依据，点文件和测试命令查看差异、输出。发布评论需核对草稿并单独确认。插件不会自动发布、推送或创建 PR。
- **追查**　展开「执行轨迹」查看并行活动、命令与授权。点时间条定位活动，左右键逐条移动，Home / End 到首尾，点「回放此处」回到对应帧。文档图标打开完整记录树。关闭面板后 Supervisor 继续运行，可从历史记录恢复。中断会保留已经写入的文件。

## 安装与开发

需要支持本地插件和 MCP Apps 的 Codex。真实受管执行需要已登录的 Codex CLI。搜索和评估需要插件进程能读取 `GH_TOKEN`、CLI 配置中的 GitHub 凭据或 `gh` 登录状态。

- 发行包解压后将 `issue-finder-local` 放在长期保留的位置，再运行其中的 `./register.sh`。
- 从源码安装用 `./plugins/issue-finder/install.sh`，另需 Python ≥3.9。默认目录为 `~/.local/share/issue-finder/codex`。可设置 `CODEX_HOME`、`CODEX_BIN`、`ISSUE_FINDER_PLUGIN_DIR` 或 `--state-dir /绝对路径`。
- 在新对话中选择 Issue Finder，或说“打开 Issue Finder，搜索 rust-lang/cargo 的 bug”。也可传入 `owner/repo#123`、Issue 链接、工作区或运行 ID。侧栏位置、全屏和对话操作取决于宿主支持。

```sh
python3 plugins/issue-finder/build.py --archive dist/issue-finder-local.zip
cargo build --locked --bin issue-finder
cd plugins/issue-finder/app
npm test
npm run test:browser
```

前端采用 [OpenAI Apps SDK UI](https://github.com/openai/apps-sdk-ui) 和 [Tailwind CSS 4](https://tailwindcss.com/docs/installation/using-vite)，打包为单个 MCP Apps HTML 资源。开发时可将 `ISSUE_FINDER_PANEL_HTML` 指向构建后的 `app/dist/index.html`，运行 `issue-finder mcp --profile panel`。模型可调用 `issue_panel_open` 和 `issue_panel_read`，面板使用私有的 `issue_panel_sync` 和 `issue_panel_action`。

`src/ui/` 将业务记录转换为 [AG-UI 事件](https://docs.ag-ui.com/concepts/events)。任务目录的 `panel/timeline.sqlite3` 含本地路径、过滤后的日志和差异，请按项目数据保护。验证范围见[验证记录](VALIDATION.md)。宿主接口见 [Codex 插件指南](https://developers.openai.com/codex/plugins/build)、[MCP Apps 参考](https://developers.openai.com/plugins/reference) 和 [OpenAI 入口扩展](https://github.com/openai/mcp-extensions/blob/main/docs/spec.md#thread-entrypoint)。
