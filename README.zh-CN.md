# DeepSeek Harness for VS Code

[English](README.md) | **简体中文**

在 VS Code 中原生运行 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 AI 编码助手扩展。无需克隆上游仓库、安装 Node/npm 或手动部署 Harness；安装匹配平台的 VSIX 即可使用。

> 当前源码分支已跟进至官方 npm 包 **`@deepseek-ai/dsh@0.4.0-alpha.2`**（alpha 预发布版，Typert Remote 协议）与独立 Node `24.22.3`（最新已发布 VSIX 为 **0.6.3 正式版**）。DeepSeek Harness 仍处于 Developer Preview。

当前分支将内置运行时升级至 DSH `0.4.0-alpha.2` 与 Node `24.22.3`，迁移会话分页（`session/events`）与流式中文/子串全文搜索（`session/searchStream` + 安全 `<mark>` 命中高亮），适配 Workspace v3 多目录环境协议，新增 `deepseekHarness.computerUseSystemInput` 开关（对齐 `0.3.0-rc.4+` 按会话审批的系统输入能力），启用内置进度更新与辅助模型并显式关闭产品遥测，随包 `dsh-chat-import` 升级至 `0.27.0`，同时保留旧 `timer` 社区插件对 `std:timer` 的兼容。详见[中文更新日志](CHANGELOG.md)。

> **运行时升级提示：** Harness 采用 V4 会话格式，且 DSH `0.4.0` 会将 `workspace.json` 与 `schedule.json` 升级至 v3 结构（并记录 `environment/change` 事件）。恢复受支持的旧日志时会生成新一代文件并保留原文件，但旧运行时无法读取 V4 日志及 v3 工作区/定时任务元数据；建议升级前备份共享历史目录（默认 `~/.dsh`）及扩展私有目录 `~/.dsh/vscode/harness-home`，不要对正在使用的配置目录直接降级。依赖已移除的 `ctx.agent` 或运行时 `Inbox` API 的第三方插件需要自行适配。本扩展继续使用原生 VS Code 界面，不嵌套官方 Web UI。

启动优先使用官方运行时包解析器。仅在确认是旧版模块冲突时执行一次有备份的修复，不再在每次启动或安装插件前搬动普通配置包。

## 未发布更新（DSH 0.4.0-alpha.2 适配）

当前源码在已发布的 `0.6.3` 基础上，将工作台升级并适配至 DSH `0.4.0-alpha.2`：

- **内置 DSH `0.4.0-alpha.2` 与 Node `24.22.3`**：同步更新 `@deepseek-ai/dsh`、`allowScripts` 与连接探测补丁白名单，继承 `pi-ai` 1.11 模型目录与 Gemini 兼容修复。
- **流式中文/子串搜索与 `session/events` 分页**：迁移至流式 `session/searchStream`（`session-search-sqlite`）与 `session/events`，自动取消被覆盖的在途搜索，在会话列表安全渲染 `<mark>` 命中高亮，并移除过时的 `session-query-sqlite` 覆盖。
- **Workspace v3 多目录环境协议**：处理 `workspace/follow` 的 `replace` / `environment` / `environmentRemoved` 增量帧，并接入 `workspace/updateEnvironment` 与 `workspace/checkResources` 接口。
- **Computer Use 系统级输入开关与隐私默认项**：新增 `deepseekHarness.computerUseSystemInput`（默认 `true`，对齐上游按会话审批的系统输入请求；设为 `false` 可禁用），并显式关闭 `desktop-product-telemetry` 与 `product-analytics`。
- **插件生态兼容**：随包 `dsh-chat-import` 升级至 `0.27.0`（支持 `<0.5.0`），并在 `gateway-runtime-plugin` 中为声明 `inject: ['timer']` 的旧社区插件（如随包 `dsh-super-injector@0.3.3`）提供 `timer` → `std:timer` 兼容桥接。

如需预构建安装包，可从最新已发布的 [v0.6.3 正式版页面](https://github.com/skymecode/deepseek-harness-for-vscode/releases/tag/v0.6.3) 下载对应平台 VSIX，安装后重新加载 VS Code。完整中文变更见[更新日志](CHANGELOG.md)。

## 内核更新策略

本扩展会根据 DeepSeek Harness 上游版本的实际更新内容，有选择地升级内置内核（运行时），不会每发布一个上游版本就自动跟进。我们会评估与扩展相关的新功能、Bug 和安全修复，以及破坏性变更，完成兼容适配与回归验证后再引入，重点关注 Windows、macOS、Linux 的使用体验、已有会话历史和插件兼容性。早期 0.1.7 的能力核对记录在[升级审计](docs/DSH_0_1_7_NATIVE_GAP_ANALYSIS.zh-CN.md)中；当前适配情况见本 README 和更新日志。

相比始终追随最新版本，我们优先保障稳定性和老用户的升级体验，减少未经充分验证的内核更新带来的回归问题。尚需验证或存在兼容风险的上游版本可能暂缓升级；扩展自身发布新版本时，也可能继续使用当前固定的内核版本。实际内置版本及升级注意事项会在本 README 和[更新日志](CHANGELOG.md)中说明。

## 功能

- **原生 VS Code 工作台**：全部交互都在侧边栏完成；本地 Harness Gateway 只开放回环 API 传输，不再提供或嵌入官方 WebUI。
- **首次配置提示**：未配置密钥时显示三步引导，可直接打开连接设置；历史会话默认仅查看，继续执行前显示原项目与工作目录。
- **共享本机历史**：扩展自带的运行时与独立安装的官方 DSH 可读取同一份已保存会话。无需额外安装官方 CLI；密钥和插件配置仍然隔离。
- **可分离工作台**：可在编辑器区打开同步的对话面板，需要更大空间时可将其移到另一个 VS Code 窗口。
- **完整会话管理**：持久化历史、新建、切换、重命名、分支、归档/恢复、导出，以及导入官方 DSH 会话 ZIP、ChatGPT 导出 ZIP 和其他 Agent 会话（通过 `dsh-chat-import`）；会话开始后固定 DSH 预设；仍可调整模型和推理强度，需要其他预设时主动新建会话。
- **Markdown 流式回复**：支持标题、列表、表格、代码块、一键复制、安全外链及可点击跳转的工作区文件引用。
- **稳定增量渲染**：流式更新保留推理/工具卡展开状态和用户滚动位置。
- **渐进式推理时间线**：推理步骤出现时才创建节点，只连接同一轮已出现的推理步骤；结束后的时间线保留在可展开的过程区内。
- **会话标题**：自动标题与手动重命名统一由官方会话服务管理。
- **会话管理**：以真实文件夹作为项目，官方桌面/Web 与扩展创建、位于同一共享历史中的会话按原始项目文件夹统一分组；执行目录变化不会改变项目归属，同一 Git 仓库的不同子文件夹保持独立。历史默认仅查看，点击“在此继续”才恢复原会话；原生写锁冲突显示为其他运行时占用。区分项目目录、独立工作区、缺失/待确认目录；跨项目提供新窗口入口。草稿随会话保存，旧会话不再自动迁移或新建分支。归档和置顶仍属于当前 Host 的管理状态，共享日志不等于两个 Host 的管理设置自动同步。
- **逐轮文件更改**：完全使用官方 `@deepseek-ai/dsh-workspace-changes` 的每轮快照、净增删行数和历史 diff，扩展只负责 VS Code 展示；不再从工具参数估算变更。显示官方路径、二进制/过大文件及列表截断提示。Git 仓库内覆盖 shell 改动；非 Git 目录仅记录文件工具覆盖的改动。快照只在当前 Harness Host 的 Session 存活期间可用，重启后旧卡片隐藏。新会话直接使用选中的项目文件夹，由 DSH 原生 Workspace 注册并创建；扩展不再创建 worktree、分支或自动合并。旧扩展 worktree 及文件保留，仅提供手动处理入口。
- **简洁的已完成轮次**：思考、工具调用和中间说明收进“用时”折叠行，最终结论与文件更改保持可见。
- **阅读友好的流式输出**：对话流式推进时仍可自由上滑查看历史内容——自动跟随会让位于你的滚动，仅在回到最底部后恢复。最终结论通过分隔线与思考块（无思考时位于消息顶部）清晰隔开。
- **DeepSeek Harness 原生推理**：推理以原生 reasoning 块呈现，默认折叠并实时更新摘要，用户可手动展开；流式更新保留展开状态。已完成思考的耗时显示下限为一秒。
- **编辑器上下文**：选中代码会显示为可移除的上下文卡片；可通过编辑器右键菜单固定一个或多个选区（自动吸附卡片跟随当前选区，最多八张固定卡片同时保留）；在输入框键入 `@` 可模糊检索并附加工作区文件。
- **斜杠命令**：支持 Harness 官方命令及 `/model`、`/reasoning`、`/preset` 扩展命令。
- **Harness 原生能力**：推理过程、工具调用、审批、结构化问题、Todo、Skills、Goal、Plan 和后台任务。
- **模型与 Agent 设置**：模型能力和推理选项来自官方目录，新会话默认使用 `deepseek-flash`；PTC 预设使用 `ptc`，旧 `code` 会话保留兼容预设。
- **Token 用量**：在输入区显示当前会话输入和输出 Token。
- **原生 DSH 插件中心**：搜索精选目录、按分类和原生兼容性筛选、查看已安装插件，或安装 npm/GitHub/本地/tarball 插件包。
- **原生变更记录**：每轮快照和 diff 由 DSH 负责，不为展示改动创建额外会话或目录；旧 `worktreeAutoMerge` 设置已停用。快照记录变化，不隔离多个会话同时写同一文件。
- **外部 MCP 服务**：通过“更多 → MCP 服务”、命令面板或 VS Code 设置 `deepseekHarness.mcpServers` 管理。经过校验的 stdio / Streamable HTTP 条目写入 DSH Profile，修改会等待模型回合空闲后重载 Host；工具使用 `mcp__github__create_issue` 这类名称。`toolCallTimeoutMs`、`maxInstructionBytes`、`failOnStartupError` 和受限的 `reconnect` 选项使用 DSH 原生 MCP 客户端。
- **自动本地化**：根据 VS Code 显示语言自动切换英文或简体中文。
- **免部署运行时**：官方 `dsh`、pnpm 和独立 Node 24.22.3 随平台 VSIX 分发，生命周期由扩展管理。

快捷键：Windows/Linux 使用 `Ctrl+Alt+H`，macOS 使用 `Cmd+Alt+H` 打开工作台。

## 界面预览

以下截图使用 **0.5.9** 工作台界面和示例会话，不包含私人账户数据。此页展示中文界面，[英文 README](README.md#interface-preview) 展示对应英文界面。点击缩略图可查看原始分辨率截图。

<table>
  <tr>
    <td align="center" width="58%">
      <a href="docs/images/workbench-preview.zh-CN.png">
        <img src="docs/images/workbench-preview.zh-CN.png" alt="DeepSeek Harness 0.5.9：单行顶栏、已折叠的对话过程、最终结论和文件更改" width="460">
      </a>
    </td>
    <td align="center" width="42%">
      <a href="docs/images/model-and-effort.zh-CN.png">
        <img src="docs/images/model-and-effort.zh-CN.png" alt="DeepSeek Harness 0.5.9：Flash／Pro 模型、四种 DSH 模式和推理等级滑杆" width="300">
      </a>
    </td>
  </tr>
  <tr>
    <td align="center"><sub>0.5.9 工作台 —— 折叠过程、最终结论与逐轮文件更改</sub></td>
    <td align="center"><sub>Flash／Pro、四种 DSH 模式与推理等级滑杆</sub></td>
  </tr>
</table>

## 安装

1. 从 [0.6.3 正式版页面](https://github.com/skymecode/deepseek-harness-for-vscode/releases/tag/v0.6.3) 下载与你的平台匹配的 VSIX。
2. 打开 VS Code 扩展面板（`Cmd/Ctrl+Shift+X`）。
3. 点击右上角 `...` → **从 VSIX 安装...**，选择下载的文件。
4. 按提示重新加载 VS Code 窗口。

例如，Apple Silicon Mac 应选择 `darwin-arm64` 包。

## 快速开始

1. 打开要开发的代码项目。
2. 点击 Activity Bar 中的 **DeepSeek Harness** 图标。
3. 打开“连接设置”，配置 DeepSeek 官方来源或添加中转来源；也可以运行 `DeepSeek Harness: 设置 API Key` 为官方来源保存密钥。
4. 新建会话直接使用项目目录；多文件夹工作区会提示选择所属项目。旧会话先查看历史，点击“在此继续”再恢复。
5. 在输入框描述任务并发送。

无需执行任何 Harness 安装或启动命令。

## 与官方 DSH 共享历史

扩展仍自带并启动经过测试的 Harness／Node 运行时，**不要求单独安装官方 CLI**，也不会自动替换成 PATH 中的任意版本。同一台机器、同一系统用户下，两个独立后端默认使用官方历史位置：

| 系统 | 共享历史根目录 |
| --- | --- |
| Windows | `%USERPROFILE%\.dsh` |
| macOS | `~/.dsh` |
| Linux | `~/.dsh` |

继承的 `DSH_HOME` 优先。官方 DSH 使用其他目录时，可在应用级设置 `deepseekHarness.historyHome` 中填写同一个绝对路径。所有新会话固定读写所选的共享 `sessions/`，附件使用同一 Home 的 `attachments/`；旧扩展会话库仅作为一次性迁移来源，单个旧记录不兼容不会切换数据源。目标共享库本身不可用时明确报错，不再另开私有会话库。历史面板显示实际数据源和迁移详情。扩展密钥、插件配置与缓存仍保存在 `~/.dsh/vscode/harness-home`，归档和置顶使用扩展私有 Home 下的 DSH 原生工作区注册表，与独立启动的官方 DSH 仍各自保存。标签与 VS Code 历史筛选仍属于当前工作台。卸载 VS Code 扩展不会移除共享历史。

迁移仅复制可读取的旧历史，保留原始记录；同 ID 的分歧使用官方 fork 保存。旧记录不兼容、占用或附件冲突会显示在迁移详情中，运行时仍使用共享目标。共享目标本身不可用时明确报错，不切换到另一份私有历史。

打开 VS Code 的历史面板会刷新列表；官方 Web UI 可刷新页面发现另一端新建的会话。VS Code 默认按当前项目过滤，官方界面可能将 worktree 会话列在独立工作区或未分组列表中。共享的是**已保存的历史**，不是跨进程转发实时 token。同一会话仍受系统写锁保护：关闭持有它的后端后再从另一端继续，或新建分支；两边的模型密钥和插件分别配置。

**“其他运行时占用”**表示另一个 DSH 后台持有此会话的原生写入锁。此时仍可查看历史，继续对话需要等待占用端释放。回答结束或关闭网页标签不一定释放后台；请在原端释放会话，或在使用结束后停止对应后台，再在扩展点击“重试继续”。目前独立 Host 之间尚未实现自动移交执行权。

两个运行时必须支持相同日志与元数据格式：本版使用 **V4 日志 / Workspace v3（DSH 0.4.0-alpha.2）**。旧官方 CLI 无法读取新增的 V4 日志或 v3 工作区/定时任务元数据，需升级后使用共享功能；保留 V2/V3 原文件不代表支持降级双向同步。这不是云端、跨设备或 Windows／WSL 跨内核同步，请勿通过网络盘／同步盘同时运行共享日志。大版本升级前建议备份共享目录和原私有目录。

## DSH 插件

点击工作台标题栏的 **⊞ 插件**，可以直接浏览 [`dsh-plugin` GitHub Topic](https://github.com/topics/dsh-plugin) 中的仓库。市场结果还会合并 [Awesome DSH Plugin](https://awesome-dsh-plugin.com/) 的精选分类、中文介绍和 npm 安装参数。在“已安装”页可直接输入 npm 包、`github:owner/repository`、不含 shell 元字符的本地路径或 tarball URL。

<p align="center">
  <a href="docs/images/plugin-marketplace.zh-CN.png">
    <img src="docs/images/plugin-marketplace.zh-CN.png" alt="DeepSeek Harness 0.5.9 插件中心：内置目录条目与兼容性标识" width="500">
  </a>
  <br>
  <sub>0.5.9 插件中心 —— 展示内置目录示例，并非完整的实时 GitHub 市场</sub>
</p>

在线目录由 GitHub Topic 和精选目录合并；若网络失败，界面会报告失败来源并保留本次运行中已成功加载的结果，可点击右上角刷新重试。首次加载失败且没有缓存时，只显示三个扩展内置条目。

普通插件包改用运行中的官方 Plugin Manager 安装、取消、启停和卸载，并显示只读、被覆盖或需要重启的结果。Node/pnpm 随包提供，无需系统包管理器。可选 Routing Suite 保留预设安装编排及停机 CLI 流程。Super Injector 不再自动安装，用户已有安装仍保留。

插件提供的宿主工具、策略和运行时服务可以在本扩展中工作。部分插件还包含专门面向上游 DSH 浏览器应用的客户端 UI，这些界面无法由原生 VS Code 工作台通用渲染，因此会标记为 **官方 Web UI**。

市场卡片会把已知插件标记为 **Agent 功能兼容**、**Agent 功能可用 · Web UI 不可用** 或 **仅官方 Web UI**。纯主题、布局等 UI 插件不能改变原生工作台，因此安装按钮会被禁用；只有 GitHub 元数据、尚未进入精选目录的仓库会标记为 **兼容性未知**。

## MCP 服务管理

运行命令 **DeepSeek Harness：管理 MCP 服务**，或打开工作台 **更多 → MCP 服务**。可以添加本地 stdio 程序或 Streamable HTTP 地址，编辑 JSON、启停、移除服务，并查看原生已注册工具。配置修改会等待当前模型回合空闲后重载 Host；不是单服务器热更新，后台进程不保证跨重载续运行。无效配置会显示错误，不再静默丢项。

工具列表是全局注册目录，不代表实时连接健康；需要在对话中请求 Agent 调用并核对结果。尚未实现 OAuth 登录与提示词模板管理。完整功能差距及后续路线见 [DSH / MCP / Agent 客户端调研](docs/DSH_MCP_AGENT_GAP_ANALYSIS.zh-CN.md)。

## 配置

当前扩展内置 DSH `0.4.0-alpha.2`。在 VS Code 设置中，`deepseekHarness.webSearchProvider` 可选 `auto`（默认：DeepSeek 模型使用服务端 Messages 搜索且不按次收费，其他模型使用 Search API，由本地 HTTP 抓取页面）、`messages`（始终使用 Messages 搜索＋本地 HTTP 抓取）或 `search-api`（原生 DeepSeek Search/Fetch API）。修改后重载工作台生效。直接 API 使用官方 DeepSeek 凭据，与聊天提供商独立，需账号具备对应 API 权限。关闭 `deepseekHarness.webSearch` 会禁用两种 DeepSeek 网页提供者，保留本地 HTTP 抓取。与官方 DSH 一致，Search API 请求可能附带触发问题的前 128 个字符。


DSH 0.2.1 的官方 DeepSeek 适配器仅支持 Messages，默认地址为 `https://api.deepseek.com/anthropic`。旧手工配置中的 `llm-deepseek.protocol` 需删除；需要 Chat Completions 的端点应配置为自定义提供商。第三方提供商的协议保持不变。

MCP 配置示例：

```json
[
  {
    "serverName": "local",
    "transport": "stdio",
    "command": "node",
    "args": ["/absolute/path/server.mjs"],
    "env": { "MCP_TOKEN": "$env:MCP_TOKEN" }
  }
]
```

MCP 默认关闭。启用前请检查 MCP Server 的代码、权限和网络行为。

默认关闭 OTel、请求附带会话日志 `dsh_session_log` 和插件清单 `dsh_plugin_packages`。正常模型请求仍包含用户提交的消息、上下文和附件。

工作区文件使用官方持久上传凭据提交，支持任意文件类型（每个 20 MiB、每次总计 40 MiB、最多 8 个）；选区文本继续由 VS Code 提供。交付文件可打开到 VS Code 编辑器或已安装的格式查看器。子代理会话暂不接收二进制附件。

本版不提供官方 Web 的 Office/PDF 内嵌预览和语音输入，对应的大型运行时已从 VSIX 排除，Office 转 PDF／文档预览 Profile 行已禁用。文件上传、编辑器打开和 DSH 文件 API 继续可用。内置 Computer Use 工具（`cua` / `cua_run_code`）、原生审批卡片与 `computer-use` Skill 在 macOS 与 Windows 上可直接工作（可通过 `deepseekHarness.computerUse` 开关控制）；官方 Web UI 的实时窗口预览面板、会话终端恢复与 SSH/Browser Use 专用界面暂未接入原生工作台。实验性权限不会因升级自动开启。

| 设置 | 默认值 | 说明 |
|---|---|---|
| `deepseekHarness.model` | `deepseek-flash` | 新会话默认模型 |
| `deepseekHarness.reasoningEffort` | `high` | `off` / `low` / `high` / `max` |
| `deepseekHarness.agentPreset` | `standard` | 新会话默认 Agent Preset（`standard` / `chat` / `ptc` / `minimal` / `cordis`） |
| `deepseekHarness.provider` | `deepseek-official` | 在扩展“连接设置”面板中选择的默认来源 |
| `deepseekHarness.permissionMode` | `workspace-write` | `read-only` / `workspace-write` / `danger-full-access` |
| `deepseekHarness.computerUse` | `true` | 在 macOS 与 Windows 上启用内置 Computer Use |
| `deepseekHarness.computerUseSystemInput` | `true` | 允许 Computer Use 请求系统级鼠标/键盘输入（按会话审批）；设为 `false` 可阻止 |
| `deepseekHarness.autoAttachSelection` | `true` | 发送时自动附加当前编辑器选区 |

提供商端点与只写凭据引用统一交给内置 Harness 设置/凭据服务管理。API Key 保存在扩展私有的 Harness Home 中，不会回传给 Webview，也不会写入项目 `.vscode/settings.json`。本地 OpenAI 兼容端点可以不填写 API Key。旧版 `deepseekHarness.apiKey`、`baseUrl` 和 `providers` 会在首次连接时迁移并清除。

可在“连接设置”面板中新增、编辑、测试或移除 OpenAI 兼容或 Anthropic Messages 来源。自定义来源通过上游 `llm-pi-ai` 适配器实时注册；测试连接可导入其公布的模型 ID，也可手动填写。本地端点（如 llama-server、llama-swap、Ollama 兼容服务）可以不填写 API Key。已配置的来源及其模型会按提供商分组显示在模型面板中。

模型输入能力、上下文窗口与推理选项来自官方 LLM 解析器。端点未公布上下文大小时，可填写 `model-id:32k` 等显式覆盖。编辑提供商保留已有模型声明，新建空目录不会虚构 DeepSeek 模型；扩展不再维护独立容量表或视觉名称猜测。

自动附加的选区最长为 16 KB，超出部分会截断。手动附加同一文件选区后，宿主不会再次自动附加。

## 命令

| 命令 | 说明 |
|---|---|
| `DeepSeek Harness: 打开工作台` | 打开侧边栏工作台 |
| `DeepSeek Harness: 在新窗口打开工作台` | 打开可分离的编辑器区工作台 |
| `DeepSeek Harness: 重新加载工作台` | 重启运行时并重新连接 |
| `DeepSeek Harness: 设置 API Key` | 保存 API Key |
| `DeepSeek Harness: 清除 API Key` | 清除 API Key |
| `DeepSeek Harness: 显示日志` | 打开诊断日志 |
| `DeepSeek Harness: 导入会话` | 导入 DSH ZIP、ChatGPT ZIP 或其他 Agent 会话 |

## 系统通知

当前和后台会话工作结束后使用 **Windows/macOS 原生系统通知**，不再使用 VS Code 窗口内的完成弹窗。重复空闲事件、子 Agent 完成，以及在本扩展中主动停止都不会额外提醒。排队追问在队列处理结束、Agent 空闲时提醒一次；打开历史不会补发通知。审批和提问提示保持原样。

用户设置（立即生效，无需重启 Harness）：

```json
"deepseekHarness.systemNotifications.enabled": true,
"deepseekHarness.systemNotifications.sound": false,
"deepseekHarness.systemNotifications.includeConversationTitle": false
```

在命令面板运行 **DeepSeek Harness：测试系统通知**，无需调用模型即可测试。失败信息写入 **DeepSeek Harness：显示日志**，不会回退到窗口内弹窗。通知不会包含回复正文或详细错误；开启会话标题后，标题可能显示在锁屏上。

- **macOS：** 使用系统 AppleScript 通知服务。在“系统设置 → 通知”中允许对应发送者的通知和横幅（可能显示为 Script Editor／脚本编辑器／osascript，不是单独的 Harness 应用）。
- **Windows：** 使用系统 Windows PowerShell 调用 Windows Toast，读取当前 VS Code 的 AppUserModelID，兼容 Insiders。需要已安装、已注册开始菜单快捷方式的 VS Code；便携版或缺少通知身份的自定义构建可能无法显示。不会修改注册表，无需管理员权限或额外安装通知包。
- 系统权限、专注／勿扰模式、企业策略可能阻止横幅，即使系统提交已经成功。当前仅支持**本地桌面扩展宿主**，暂不支持 Linux、Remote SSH、WSL、容器和浏览器版 VS Code；断线期间结束的工作不会在重连后补发。

## 语言

扩展默认语言为英文，并提供简体中文语言包。命令、设置说明、宿主弹窗和对话工作台都会跟随 VS Code 的显示语言。修改显示语言后执行 **Developer: Reload Window** 即可生效。

## 安全与隐私

- Harness Gateway 只监听 `127.0.0.1` 随机端口。
- Webview 使用严格 CSP，不加载远程脚本或 iframe。
- 插件目录 JSON 由 Extension Host 获取并投影为严格校验的 UI 数据，文字统一通过 `textContent` 渲染。
- Markdown 原始 HTML 默认禁用，渲染结果经过 DOMPurify 白名单净化。
- Markdown 远程图片默认禁用；http(s) 外链会先经扩展宿主校验。
- 文件和命令访问由 `permissionMode` 与 Harness 审批策略控制。
- API Key 不发送给 Webview，也不会写入扩展日志。
- 第三方 DSH 插件属于受信任的 Extension Host 依赖，会在 Agent 沙箱之外运行；安装前请检查源码。

## 平台支持

扩展 ID 和 Marketplace 产品始终只有一个，但由于内置 Node、PTY 和 sandbox 包含原生二进制，需要分别构建平台 VSIX：

- macOS：`darwin-arm64`、`darwin-x64`
- Linux：`linux-arm64`、`linux-x64`
- Windows：`win32-arm64`、`win32-x64`

当前 GitHub Actions 托管矩阵覆盖 `darwin-arm64`、`linux-arm64`、`linux-x64` 和 `win32-x64`。其他架构需要自托管 runner 或本机打包。

## 开发与打包

```sh
npm install
npm run check-types
npm run lint
npm test
npm run compile
npm run package
```

`npm run package` 会根据当前操作系统和 CPU 架构生成对应 VSIX。`npm ci` 会执行原生依赖所需的生命周期脚本，因此请只在可信提交和锁文件上构建。

项目提交信息统一使用英文。架构与安全边界详见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 许可证

扩展代码采用 [MIT License](LICENSE)。DeepSeek Harness、Node.js 和其他依赖的许可信息见 [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) 及各依赖附带的许可证文件。
