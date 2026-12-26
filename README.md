# ACP Remote

[![CI](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml)

一个极简的桌面原型：**工作区留在你的电脑上，Harness（如 DSH）在你自己的服务器上运行。**

个人电脑 A 打开桌面客户端，通过 SSH 连接到服务器 B；在 B 上发现可用的 Harness 实例（DSH、Codex 等），新建会话时选择工作区文件放在哪台机器、以及 Harness 的命令允许在哪台机器上执行，然后像平常一样和它对话。

Harness 自身的原生工具（读文件、跑命令等）在服务器 B 上执行；同时每个会话都会自动附加一组 `acp_remote_a` 工具，让 B 上的 Harness 能在你的电脑 A 上执行命令和读写工作区文件：

| 工具 | 作用 |
| --- | --- |
| `a_shell` | 在电脑 A 上以工作区为当前目录运行 shell 命令（Linux 用 `bash -lc`，Windows 用 PowerShell） |
| `a_read_file` | 读取电脑 A 上的工作区文件（支持行偏移/行数） |
| `a_write_file` | 写入/创建电脑 A 上的工作区文件 |
| `a_list_dir` | 列出电脑 A 上的工作区目录 |

路径被限制在当前对话的本地工作区内（包括符号链接解析后），越界请求会被拒绝。

## 文件与环境：每个会话的两种选择

新建会话时选择两个独立维度：

1. **工作区文件放在哪里**：`我的电脑 A` 或 `服务器 B`。
2. **Harness 允许在哪台机器上执行命令**：`仅 A`、`仅 B`、`A 和 B`（共享）。

| 组合 | 工作区文件 | Harness 可用工具 | 文件共享方式 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | A 的目录 | 仅 B 的原生工具（不挂载 A 桥接） | B 用 SSHFS 挂载 A 的目录（经反向隧道） |
| 文件 B · 仅 B 环境 | B 上的目录（默认 `~/.acp-remote/workspaces/<id>`，也可填已有绝对路径） | 仅 B 的原生工具（不挂载 A 桥接） | 文件只保存在 B |
| 文件 A · 仅 A 环境 | A 的目录，不复制到 B | 仅 A 的桥接工具；B 原生工具被隐藏（目前仅 DSH 支持） | 文件只在 A，命令也只在 A |
| 文件 A · A+B 共享环境 | A 的目录 | B 原生工具 + A 桥接工具 | B 用 SSHFS 挂载 A 的目录（经反向隧道） |

“仅 A 环境”的实现：Host 给 DSH 的启动参数追加 `--patch ~/.acp-remote/patches/only-a.yml`，该 overlay 把所有原生工具插件（bash、fs、web、todo 等）设为 `disabled: true`，模型只剩 `acp_remote_a` 的 A 工具。`harness.list` 里的 `supportsOnlyA` 表示该 Harness 是否支持这种受限模式；Codex ACP 目前关不掉 `apply_patch` 等原生工具，因此 `supportsOnlyA=false`，选“仅 A”时会明确报错而不是退化成共享环境。自定义 Harness 可在 `~/.acp-remote/harnesses.json` 里声明 `"supportsOnlyA": true`。

“文件 B · 仅 B 环境”时 `cwd` 是 B 上的目录，Host 会在不存在时创建它（`mkdir -p` 语义）；`workspaceLocal` 为空。

### 文件在 A 而 B 要用：SSHFS 挂载（无副本、无同步）

当选择“文件在 A”且环境包含 B 时：

1. 客户端在连到 B 的那条 SSH 连接上追加 `-R 0:127.0.0.1:22`，OpenSSH 在 B 的 `127.0.0.1` 上分配一个临时端口，转回电脑 A 的 sshd（`ssh -V` 新版会在 stderr 打印 `Allocated port <n> for remote forward`，客户端读取该端口）。
2. 客户端生成一把专用 ed25519 密钥（存放在应用的 state 目录 `sftp_key`），并把它的公钥以 `restrict,command="internal-sftp"` 形式追加到电脑 A 的 `~/.ssh/authorized_keys`——只能做 SFTP，不能开 shell、不能转发端口。首次添加会在会话里显示一条系统消息。
3. Host 通过已建立的 stdio JSON-RPC 让 B 上的 `sshfs` 把 `user@127.0.0.1:<A 的目录>` 挂载到 B 上的会话目录（`~/.acp-remote/workspaces/<会话id>`），SSH 端口是隧道端口，私钥是刚上传的 `sftp_key`。
4. Harness 的 `cwd` 就是这个挂载点。B 的原生工具、A 上的编辑器、A 桥接工具看到的都是同一份文件：B 写文件会立刻出现在 A 上，不再需要任何复制或写回。

对话删除、Host 退出（SSH 断开、`bye`）时会自动 `fusermount3 -u` 卸载。

环境要求：电脑 A 运行 sshd 且允许 TCP 转发（本地 NixOS 的 `/etc/ssh/sshd_config` 默认允许）；服务器 B 安装 `sshfs`（`apt-get install sshfs`）且 `/dev/fuse` 可用（测试的服务器 B 已安装）。如果 A 的 sshd 不在 22 端口，用环境变量 `ACP_REMOTE_A_SSHD_PORT` 指定；用户名用 `ACP_REMOTE_A_USER` 覆盖（默认取当前系统用户）。

> **Windows 客户端注意**：以上共享挂载方案需要电脑 A 运行 sshd 并写入 `authorized_keys`，本版本在 Windows 客户端上**不支持**（新建会话时“A 和 B”选项会置灰并说明原因，控制器也会明确拒绝），`ACP_REMOTE_A_*` 环境变量仅在 Linux 客户端上生效。Windows 客户端请选“仅 A 环境”或把工作区放到服务器 B。详见 [docs/windows.md](docs/windows.md)。

## 使用

### 下载安装包

从 [Releases](https://github.com/Hifive55555/acp-remote/releases) 下载 beta 构建：

- **Windows x64**：`acp-remote-<版本>-win-x64-setup.exe`（NSIS 安装包）。当前没有代码签名，首次运行 SmartScreen 可能提示“未知发布者”，选择“仍要运行”即可。
- **Linux x64**：`acp-remote-<版本>-linux-x86_64.AppImage`（`chmod +x` 后直接运行）或 `acp-remote-<版本>-linux-amd64.deb`（`sudo apt install ./acp-remote-<版本>-linux-amd64.deb`）。

安装包从 GitHub Releases 下载，本身不包含 Harness 或 Node.js；Windows 上使用本机模式前请先安装想用的 Harness（例如 `dsh`）。Linux 上 AppImage 如遇沙箱问题可用 `--no-sandbox` 启动。发布页同时提供 `SHA256SUMS.txt` 校验文件。

### 从源码运行

需要 Node.js >= 22.12 和 pnpm 12（仓库的 `pnpm-workspace.yaml` 用 pnpm 12 的 `allowBuilds` 允许 Electron 安装脚本运行）。

首次安装并启动：

```sh
pnpm install
pnpm build
pnpm start
```

开发模式（Vite 热更新 + Electron）：

```sh
pnpm dev
```

> 在 Linux 上首次运行会为 Electron 的沙箱问题自动加上 `--no-sandbox`（`scripts/start.mjs`）。
> 如果 Electron 二进制没有自动下载，执行一次 `node node_modules/electron/install.js`。

### Windows 客户端

Windows 客户端支持本机模式 + 连接 Linux 服务器 B；可以直接下载上面的 Windows 安装包，也可以从源码运行：

- 需要 Windows 10 22H2 及以上 / Windows 11、Node.js >= 22.12、pnpm 12；在 PowerShell 里执行 `pnpm install`、`pnpm build`、`pnpm start`（开发模式 `pnpm dev`）。
- **本机模式**：在 Windows 上安装要用的 Harness（如 `dsh`，npm 安装后是 `.cmd` 包装，Host 会自动找到并经 `cmd.exe` 启动），打开应用默认即连本机 localhost；不需要 SSH、WSL 或管理员权限。
- **连接远程服务器 B**：需要系统 OpenSSH 客户端（`ssh`，可在“设置 → 应用 → 可选功能”安装 OpenSSH 客户端）；缺失时应用会给出中文提示。服务器 B 仍需是 Linux（Node.js >= 18）。
- **桥接工具**：`a_shell` 在 Windows 上通过 PowerShell（`powershell.exe -NoLogo -NoProfile -NonInteractive -Command`）执行，超时会杀掉进程树；文件工具按 Windows 路径规则（盘符、大小写、符号链接/junction）限制在工作区内。
- **共享挂载（文件在 A + A+B 共享）在 Windows 客户端上暂不支持**；请选“仅 A 环境”（DSH）或“文件在 B · 仅 B 环境”。Linux 客户端保持原有行为。

完整步骤、PowerShell 差异、排错与验证清单见 **[docs/windows.md](docs/windows.md)**；协议与能力协商见 [docs/protocol.md](docs/protocol.md)。

默认服务是本机（**localhost**）：客户端自己作为自己的服务，不需要 SSH 配置，也不需要在别的机器上启动任何东西。应用会在本机启动 `host/host.mjs`（使用应用自带的 Node 运行时），工作区和 Harness 的运行环境是同一台电脑，所以没有“文件 A/B”“仅 A/仅 B”的选项——新建对话时只需选 Harness 和本地工作区目录。本机需要已安装要用的 Harness（例如 `dsh --profile acp` 在终端可运行）；如果本机没有 `~/.acp-remote/env`，Harness 会继承应用启动时的环境变量。

也可以通过「服务器设置」添加或切换到 SSH 服务器：

1. 选择 **SSH 配置别名**（读取 `~/.ssh/config`，例如 `Host buildbox`），或切换到 **手动连接**，填写服务器地址、端口、用户名和私钥文件。
2. 点击「保存并连接」。应用会通过 SSH 检查服务器、上传 `host/host.mjs` 到服务器 `~/.acp-remote/host.mjs` 并启动它。
3. 连接成功后，主页会列出服务器上可用的 Harness 实例。点击一个实例（如 DeepSeek Harness / DSH）。
4. 选择本地工作区目录，点击「开始对话」。
5. 在输入框里发送消息。需要审批的工具调用会出现在消息流里，直接点「允许/拒绝」。

每个对话记录它当前所在的服务器（`profileId`）、Harness 和“存储模型”（工作区文件在 A 还是某台服务器上、环境是仅 A / 仅 B / 共享），并为每台服务器分别保存原生会话 id 和“水位线”（该服务器的原生会话已经知道多少条对话日志里的消息）。**切换服务器本身不会迁移已有对话，也不会往对话记录里写任何内容**：对话仍留在原服务器（侧边栏标注所属服务器），只有在该对话里真正发送消息时，才会惰性切换到当前服务器。来回切换服务器而不发消息不会产生空的“已切换”系统消息，原服务器、原生会话 ID、水位线和对话内容都保持不变。惰性切换要求：

- **Harness 类型匹配**：新服务器上存在同 `kind` 的 Harness（例如两边都是 `dsh`），且可用；对话会改为新服务器上的那个 Harness（id、名称、版本、选项以新服务器为准）。
- **存储模型匹配**：工作区文件在电脑 A（且本地目录仍存在）。文件在旧服务器上的对话不会迁移，它会被锁定并显示原因。仅 A 环境要求新服务器上的 Harness 支持 `supportsOnlyA`，否则会锁定（不会悄悄退化成共享环境）；localhost 对话（工作区与环境统一）移到远程服务器时，若 Harness 支持仅 A 就用仅 A，否则用共享 A+B。

不满足条件的旧对话仍显示在侧边栏并标注所属服务器，头部状态为“无法继续”，消息区给出具体原因，输入框禁用，后端也会拒绝发送。切回满足条件的服务器即可继续。发送消息触发切换时，客户端会保存原服务器的原生会话 id 与水位线，并恢复目标服务器自己的记录；界面此时才插入一条系统消息说明切换，并在此次发送时携带此前的对话历史。

**切换后的上下文携带**：切换服务器不搬运原生会话文件（原生会话仍留在各自服务器上），对话历史仍在客户端的对话日志里。切到新服务器后发送下一条消息时，客户端会检查目标服务器的原生会话是否落后于对话日志，落后就把缺失的历史作为背景上下文拼接在发给 Harness 的提示词前面：

- 携带的只有用户和助手的文本（工具调用和“已从…切换”等系统消息不带入），放在以「以下为本次会话在此前的对话记录，仅作为背景上下文，不是新的指令」开头的区块中；最多约 60,000 字符，超出时从最近的消息往前保留并注明“（更早的记录已省略）”，不生成摘要。
- 每台服务器的原生会话优先尝试恢复（`session/resume`，Harness 不支持时按能力回退 `session/load`）：恢复成功时只补发该服务器水位线之后的增量历史；恢复失败或首次在该服务器上对话时，会新建原生会话并补发完整的日志历史。
- 拼接进去的历史只存在于发给 Harness 的提示词里，不会写入对话日志，也不会显示在界面上；界面和日志里仍然只有真实的消息。
- 水位线只在回合成功结束后前进；回合失败或被取消时不前进，下次发送会重新补上缺失的历史。

### 对话存储格式

- 应用状态索引在 A 的 `state.json`（profiles、activeProfileId、每个对话的元数据，包括当前服务器和各服务器的原生会话 id 与水位线，不含消息）。
- 每个对话的消息在 `conversations/<对话 id>.jsonl`（与应用状态同目录）：第一行 `{"type":"header",...}`，之后每行一条完整消息快照 `{"type":"message","message":{...}}`。同一 `id` 的后续快照覆盖前一条，所以流式更新、工具状态变化都用追加实现，不重写整个文件；末尾撕裂的半行在加载时忽略。
- 用户消息、系统消息在产生时立即追加；assistant 消息在回合结束、连接断开或应用退出时追加（流式 token 期间只在内存里合并，避免每次 token 都写盘）。删除对话会删除它的 jsonl 文件。
- 旧版 `state.json` 里的 `messages` 在启动时自动迁移到对应 jsonl 并升级到 `version: 3`。

## 服务器 B 需要什么

- 客户端可以是 **Linux 或 Windows**（本版本按这两个平台设计；macOS 未作为目标平台验证）。下面要求针对服务器 B，与客户端平台无关。
- 已配置好的 SSH 登录（**密钥登录、非交互**；不支持密码登录），你可以在 `~/.ssh/config` 里定义一个 `Host` 别名，或直接填写 IP/端口/私钥路径。
- Node.js **>= 18**（服务器上 `command -v node` 能找到）。
- `sshfs` 与 `/dev/fuse`，用于把电脑 A 的工作区挂载到 B（仅“文件 A + 允许 B 环境”的会话需要；**仅 Linux 客户端可用**，Windows 客户端不支持共享挂载）。
- **服务器 B 本身要求是 Linux**；本版本不支持 Windows 服务器。
- 要使用的 Harness 已安装在服务器上并可直接运行：
  - DSH：`dsh --profile acp`（服务器 PATH 或常见配置目录中能找到 `dsh`）
  - Codex：`codex-acp`（`npm i -g @zed-industries/codex-acp`，或解包后把 `codex-acp` 链接到 PATH）
  - 可选的内置探测：`claude-agent-acp`、`agy acp ...`
- **DSH 的 API 密钥**：Harness 进程继承远程 SSH 会话的环境。如果 `dsh` 在你的服务器上需要 `DEEPSEEK_API_KEY`，把它放到服务器的 `~/.acp-remote/env`（每行 `KEY=VALUE`，支持 `#` 注释和引号），例如：

  ```sh
  DEEPSEEK_API_KEY=sk-...
  ```

  该文件权限应为 `600`，Host 只在启动时加载。

### 自定义 Harness 实例

除了内置的 dsh / codex-acp / claude-agent-acp / agy，服务器可以在 `~/.acp-remote/harnesses.json` 中注册其它 ACP 实例：

```json
[
  {
    "id": "my-agent",
    "kind": "my-agent",
    "name": "My ACP Agent",
    "command": "/usr/local/bin/my-agent",
    "args": ["--acp"],
    "versionArgs": ["--version"]
  }
]
```

`versionArgs` 是传给 `command` 的参数（默认 `["--version"]`），用来在列表中显示版本。`env` 可选，用于给这个 Harness 附加环境变量。

## 工作区

- 文件在 A、环境含 B：B 通过 SSHFS 挂载 A 的目录，只有一份文件，没有副本、没有同步；挂载依赖上面的反向隧道，SSH 连接断开后挂载点自动卸载。
- 文件在 B：文件只在 B 上（默认 `~/.acp-remote/workspaces/<conversation-id>`），没有本地副本。
- 文件在 A、仅 A 环境：文件只在 A 上，不复制到 B；B 上的 Harness 通过 `acp_remote_a` 桥接工具读写。
- 删除对话会结束远程会话并卸载对应挂载点，不删除 A 或 B 上的实际文件。
- 旧的“每轮同步 + 写回本地”已移除（`electron/lib/sync.mjs` 删除）。

## 电脑 A 桥接工具的工作方式

Host 在服务器 B 的 `127.0.0.1` 上启动一个临时的 MCP（Streamable HTTP）端点，每个 ACP 会话注册一个随机路径的端点，并在 `session/new` / `session/resume` 时通过 `mcpServers` 交给 Harness。Harness 调用这些工具时：

1. B 上的 Host 收到 MCP `tools/call`；
2. Host 通过已有的 SSH stdio JSON-RPC 通道向客户端 A 发一个 `{type:"rpc", id, method, params}` 请求；
3. 客户端 A 在对话的本地工作区中执行命令或读写文件，把结果原样返回；
4. Host 把结果作为 MCP 工具结果返回给 Harness。

整个过程不需要新的端口、反向隧道或 SSH 连接；任一端断开时挂起的桥接请求会被拒绝，Harness 会收到工具错误。Tool 卡片会把它们显示为「在电脑 A 上执行命令 / 读取电脑 A 上的文件」等。

### 模型列表从哪里来

客户端不直接访问模型网关，也不硬编码模型名。它显示的模型和推理强度选项来自 ACP `session/new`（以及运行中的 `config_option_update`）返回的 `configOptions`，也就是每个 Harness 自己报告的选项：

- DSH 的选项来自 DSH 的 provider/model 配置（服务器 B 上 `deepseek-flash` / `deepseek-v4-pro`）。
- Codex 的选项来自 Codex 的模型目录；不配置时是 Codex 内置列表（`gpt-5.5`、`gpt-5.2` 等），可能与你的网关不匹配。因此服务器 B 用上面的脚本把 Codex 的 `model_catalog_json` 切到网关 `/v1/models` 的结果。

模型是否能真正调用由服务器 B 上的 Harness 配置（base URL、密钥、模型名）决定；客户端只负责把 Harness 报告的选项呈现出来并通过 `session/set_config_option` 切换。

## 工具审批与提问卡片（ACP）

对话里会出现两类等待你决定的卡片，都来自标准 ACP 请求，经 Host 转发到客户端：

- **工具审批**：Harness 发 `session/request_permission` → Host 转成 `session.permission` 通知 → 界面显示允许/拒绝卡片（`PermissionCard`）。回复走 `session.permissionReply`，Host 再回 ACP 的 selected/cancelled 结果。
- **提问/表单**：Harness 发 `elicitation/create`（`mode: "form"`）→ Host 校验 schema 后转成 `session.question` 通知 → 界面显示 `QuestionCard`。支持单选（`oneOf`/`enum`）、多选（`array` + 选项）、文本、数字/整数、布尔和自由输入的数组字段；按钮为「提交回答」「跳过」「取消」，分别对应 ACP 的 `accept`/`decline`/`cancel`。回复走 `session.questionReply`，Host 校验动作与内容类型后写回 ACP 结果。

哪些 Harness 会用到提问卡片取决于它自己的 ACP 适配器：

- **Codex ACP**（`@agentclientprotocol/codex-acp` ≥ 2.17）：把 app-server 的 `request_user_input` 映射为 ACP form elicitation（`oneOf` 选项 + 备注字段），客户端声明 `clientCapabilities.elicitation.form` 后才会提问。
- **Claude Agent ACP**（`@agentclientprotocol/claude-agent-acp` ≥ 0.119）：把 `AskUserQuestion`、MCP 表单 elicitation 与拒绝回退确认映射为 ACP form elicitation；未声明 form 能力时会禁用 `AskUserQuestion`。
- **DSH**（`dsh --profile acp`，0.3.0-rc.4）：该配置目前不发送 ACP elicitation，也不把 `ask_user_question` 暴露给模型（只有 `session/request_permission` 审批），所以暂时看不到 DSH 的选择题卡片；需要等 DSH ACP 侧支持 elicitation 或在 DSH 组合里挂载相应的答题插件。
- **其它自定义 Harness**：只要在 `initialize` 中按 ACP schema 发 form elicitation，且客户端声明了 `elicitation.form`，就会显示卡片。`url` 模式的 elicitation 暂不支持，Host 会回 `-32602` 让 Harness 降级。

能力协商：客户端的 `hello` 带 `clientCapabilities.elicitation.form: true`；Host 仅在此声明时向 Harness 的 `initialize` 传递 `elicitation: { form: {} }`。旧客户端不会收到 `session.question`，Harness 自行降级（Codex/Claude 返回空答案或跳过提问）。回合结束、失败、取消或 Harness 退出时，Host 会取消该回合残留的审批/提问并通知客户端收起卡片；Harness 用 `$/cancel_request` 收回请求时同样通过 `session.interactionClosed` 收起卡片。局域网共享会话里，提问卡片与审批卡片一样显示给访问方，回答权限受被访问方那台电脑的「对方可审批工具」设置控制。

## 局域网对等协同（附近电脑）

除“电脑 A ↔ 服务器 B”这条纵向主线外，本分支还支持同一局域网内两台电脑的**对等协同 MVP**，并且是**对称双工**的：每台电脑都可以共享本机的工作区与会话来让别人访问，也可以访问对方共享的工作区与会话——查看历史、接收实时事件、在授权范围内继续发消息与审批。配对一次，同一对电脑之间可以同时存在两个方向（`A→B` 与 `B→A`），各自有独立的 TCP 连接、握手、会话密钥、断开与审批策略；会话仍在被访问的那台电脑（或其连接的服务器 B）上执行，**不复制文件、记录归被访问方**，访问方不接触对方的 SSH 密钥与 API Key；Host 协议仍为 v2、不因对等协同改变。完整说明见 **[docs/peer-collaboration.md](docs/peer-collaboration.md)**。

- **发现与配对**：默认不监听、不广播；每台要“被访问/被扫描到”的电脑在「附近电脑与共享」里显式开启“允许配对与连接”（要被扫描到还需“允许被发现”）。任一方都可扫描局域网（UDP `45871`）或手动输入地址/端口；配对用被配对方屏幕上的 6 位一次性配对码 + 双方确认；之后用 Ed25519 设备身份 + 配对换取的 token + X25519/HKDF/AES-256-GCM 加密连接（独立协议 `peerProtocol: 1`，TCP `45872`）。**双方都开启监听时，配对完成即两个方向自动连接并自动同步对方共享的工作区与会话历史**，不需要再点“连接”或逐个手动同步；只有一方监听时只有“监听方被访问”这一个方向能建立。
- **共享模式（每台电脑自己的设置）**：打开“允许配对与连接”即共享（默认`可继续`，开关与模式点选即保存）；也可切到`只读`（对方只能看工作区清单、会话历史与实时事件，不能发消息/取消/改配置，也不能浏览文件）或`可继续`（对方可附着、发消息、取消回合、改模型选项、在本机授权时审批工具、在本机共享工作区新建会话）；只读等限制由被访问方校验并返回 `EPERM`，不只是界面禁用。这些设置只约束“别人访问我”，不影响“我访问别人”。
- **审批（每方向独立）**：每台电脑默认由本机确认“对方访问我”的工具审批；可在该电脑的“对方访问我”区块把某台已配对电脑改为“对方可审批工具”，只影响对方访问本机这个方向，可随时改回；本机访问对方时的审批权由对方决定（“我访问对方”区块只读显示“本机可审批工具 / 审批由对方确认”）。
- **按方向断开 / 重连 / 取消配对**：“断开”只切断对应方向并暂停该方向的自动回连，点对应方向“重新连接”或重启应用恢复；任一侧“取消配对”都会清理双方的记录、连接与共享镜像（对方完全离线时其旧记录会在重连时被拒绝）。`断开` 不是撤销——不再信任时请取消配对。
- **共享工作区镜像**：侧边栏分“我的工作区”和“共享工作区”（来自“我访问对方”方向，按对方 + 工作区归组，带只读/可继续/离线标识）；共享会话不能在本机删除；记录留在被访问方，镜像只在内存、不写入本机 `state.json`。对等连接独立于各自与服务器的连接。
- **第一版不做**：移交/接管、离线队列、文件同步/复制/浏览、按工作区/会话的授权、多 active peer、公网中继、mDNS、TLS 证书。任一侧切服务器、退出或断网时，**该侧被访问**的共享就断开，另一方向不受影响；双工需要两台电脑都监听并放行入站端口（防火墙放行见 [docs/windows.md](docs/windows.md) 第八节）。真机记录：旧单向设计与双工版本（Linux↔Windows 各一台）见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4；两台物理 Windows 机器等未覆盖项见该节末尾。

## 架构

```
个人电脑 A（Electron 桌面）                        服务器 B（SSH 可登录）
┌───────────────────────────────┐               ┌──────────────────────────┐
│ React UI (src/)               │               │ ~/.acp-remote/host.mjs   │
│   ↕ IPC (preload.cjs)         │               │   Node 零依赖 Host       │
│ Controller (electron/lib/)    │  ssh stdio    │   ↕ JSON-RPC over stdio  │
│  - HostAgent ─────────────────┼──────────────▶│ ACP child process        │
│  - HostAgent (-R 反向端口) ───┼─ ssh 转发 ───▶│  sshfs 挂载 A 的目录     │
│  - ssh.mjs (OpenSSH)          │               │ ~/.acp-remote/workspaces │
└───────────────────────────────┘               └──────────────────────────┘
```

协议只有一条明确主线：

1. 客户端通过 `ssh <host> 'node ~/.acp-remote/host.mjs'` 启动 Host，Host 的标准输入/输出是换行分隔的 JSON-RPC。
2. `hello` / `harness.list` 让服务器返回它能启动的 Harness 实例（内置 + 自定义）。
3. `session.create` 启动 `dsh --profile acp`，并转发标准 ACP 的 `initialize`、`session/new`、`session/prompt`、`session/update`、`session/request_permission`、`elicitation/create`（form）、`session/cancel`，以及 `$/cancel_request`。
4. 文件在 A 时，客户端通过 SSH `-R` 把 B 的临时端口转发到 A 的 sshd，Host 在 B 上 `sshfs` 挂载 A 的工作区；文件不在 A 时不挂载。

> 本分支把协议升级到 **v2**：`hello` 结果新增 `protocol: 2` 和 `capabilities`（`localExec`、`clientBridge`、`processTreeKill`、`mount`），客户端在 `hello` 里发送 `clientCapabilities`；旧 Host（无这些字段）按 legacy 兼容处理。完整的消息格式、方法清单、能力字段与兼容规则见 [docs/protocol.md](docs/protocol.md)。

上面这条纵向主线之外，还有局域网对等协同 MVP（见上一节与 [docs/peer-collaboration.md](docs/peer-collaboration.md)）；但**没有公网中继、多主机 fabric、会话移交/接管、文件同步、mDNS 或 TLS 证书**，对等协同支持对称双工但只按单对 peer 场景设计（真机验证记录与未覆盖项见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4）。除此之外，没有自研 FUSE、没有数据库、没有插件系统。

## 文件

| 路径 | 作用 |
| --- | --- |
| `host/host.mjs` | 部署到服务器上的零依赖 Host，发现 Harness 并代理 ACP 会话 |
| `electron/lib/ssh.mjs` | OpenSSH 参数构造、SSH 执行/探测 |
| `electron/lib/transport.mjs` | 连接抽象：`OpenSshConnection`（系统 ssh）/ `InProcessConnection`（本机）与 `createConnection` |
| `electron/lib/platform.mjs` | 平台相关纯函数：命令查找（PATH/PATHEXT）、shell 选择、进程树终止、工作区路径边界、客户端能力 |
| `electron/lib/host-client.mjs` | 上传 Host 脚本并通过 SSH stdio 运行它 |
| `electron/lib/sftp-key.mjs` | 生成/授权只允许 SFTP 的专用密钥（A 侧） |
| `electron/lib/controller.mjs` | 连接、对话、回合、权限与提问、挂载的状态机 |
| `electron/lib/peer/` | 局域网对等协同（对称双工）：设备身份/加密帧（`peer-protocol.mjs`）、UDP 发现（`peer-discovery.mjs`）、配对与加密监听（`peer-gateway.mjs`）、连接端（`peer-client.mjs`）、信任与设置存储（`peer-store.mjs`）、请求处理/镜像同步/两方向状态（`peer-controller.mjs`） |
| `scripts/sync-codex-models.mjs` | 在运行 codex-acp 的服务器上从 `/v1/models` 生成 Codex 模型目录 |
| `scripts/peer-demo.mjs` | 局域网对等协同的一键手动演示（两台对称的模拟电脑：两个真实 Controller + 本地 Host + mock Harness + 回环 TCP/UDP，双向自动连接、同步、按方向断开/重连与取消配对） |
| `docs/protocol.md` | 客户端 ↔ Host 协议（v2）：分帧、消息、方法、能力协商与兼容规则 |
| `docs/windows.md` | Windows 客户端安装/使用/限制/排错/验证清单 |
| `docs/peer-collaboration.md` | 局域网对等协同（对称双工）：架构、工作区/会话与两方向视图、配对与发现、`peerProtocol: 1`、权限与安全模型、限制、测试与后续路线 |
| `docs/windows-support-plan.md` | Windows 支持计划与本分支实施状态 |
| `src/` | React 界面（参考 Codeg 风格） |
| `tests/` | 回环 sshd + mock ACP 的纵向集成测试，以及单元测试（含 `platform`、`bridge-windows`、`host-platform`、`transport`） |

## 测试

```sh
pnpm test
```

- `tests/vertical.test.mjs`：用临时 sshd（只监听 `127.0.0.1`，独立 `HOME`，不动个人 SSH 配置）连接、发现 mock Harness、创建会话、发送消息、审批工具权限、流式回复。
- `tests/questions.test.mjs`：ACP form 提问端到端（本机 Host + mock Harness）：`session.question` 转发、提交/跳过/取消、无效内容校验、`$/cancel_request` 收回卡片，以及旧客户端未声明 `elicitation.form` 时不下发提问。
- `tests/mount.test.mjs`：SFTP 专用密钥的生成与幂等授权；通过 `-R` 反向隧道从 B 访问 A 的 sshd。
- `tests/unit.test.mjs`：SSH 参数、`~/.ssh/config` 解析、DSH 配置选项归一化。
- `tests/platform.test.mjs`、`tests/bridge-windows.test.mjs`、`tests/host-platform.test.mjs`、`tests/transport.test.mjs`：Windows 平台语义（命令查找、`cmd.exe` 启动 `.cmd`/`.bat`、PowerShell 桥接、win32 路径边界、进程树终止、协议 v2 握手与共享挂载拦截）。在 Linux 上通过注入平台语义运行；真实 Windows 机器的人工验证清单见 [docs/windows.md](docs/windows.md)。
- `tests/peer.test.mjs`：局域网对等协同端到端（回环 TCP/UDP，两个真实 `Controller` + 本地 Host + mock Harness）——单侧监听形态下的发现、6 位配对码配对、只读共享与历史镜像、可继续 + 审批委托（默认 owner，可切 peer）、离线缓存与取消配对；双方都监听时配对后两个方向自动连接并自动同步、镜像与本地历史一致；以及两方向独立性（只读只影响单方向、审批按方向生效、按方向断开/重连、手动暂停被尊重、任一侧取消配对双向清理）。`tests/peer-unit.test.mjs` 覆盖对等协议的加解密/签名/配对 proof、发现帧/目标选择/回环应答，以及 `PeerStore` 的监听即共享、`listen` 校验与旧 `role` 记录迁移。详见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10。

对等协同演示（无需真实 Harness，零第三方依赖；在临时目录用 mock Harness 模拟两台对称的电脑，覆盖双工自动连接/同步、按方向只读与审批、按方向断开/重连与取消配对）：

```sh
node scripts/peer-demo.mjs
```

手动冒烟（可选，需要本地能跑 `dsh`）：

```sh
# 用本机回环 sshd（独立 HOME）连接并使用真实 DSH 握手
node --test tests/vertical.test.mjs
```

## 发布版本

- 推送到 `master` 或开 Pull Request 时，GitHub Actions 会在 Ubuntu 和 Windows 上运行类型检查、测试和前端构建（`.github/workflows/ci.yml`）。
- 发布流程：把 `package.json` 的 `version` 改成新版本并提交，然后打同名 tag 并推送，例如：

  ```sh
  git tag v0.1.0-beta.1
  git push origin v0.1.0-beta.1
  ```

  推送 tag 会触发 `.github/workflows/release.yml`：校验 tag 与 `package.json` 版本一致、运行测试、在 Windows 和 Linux 上分别构建 NSIS 安装包 / AppImage / deb，并自动创建 GitHub Release，上传安装包、自动更新所需的 `latest.yml` / `latest-linux.yml` 和 `SHA256SUMS.txt`。版本号带 `-`（如 `-beta.1`）的 tag 会自动标记为预发布（prerelease）。
- **自动更新**：应用启动约 4 秒后会自动检查 GitHub Releases。发现新版本时弹窗询问是否下载；下载完成后再次弹窗，可选择立即重启安装，或选“稍后”在下次退出应用时自动安装。当前版本带预发布后缀（如 `-beta.1`）时也会检查预发布版本，正式版只检查正式发布。Windows 安装包和 Linux AppImage 支持自动更新；`.deb` 由系统包管理器升级，不自动更新。设置环境变量 `ACP_REMOTE_DISABLE_UPDATER=1` 可关闭更新检查。
- 当前构建未做 Windows 代码签名。

## 已知边界

- **Windows 客户端**：本版本共享挂载（文件在 A + A+B 共享环境）不可用；“仅 A 环境”目前仅 DSH 支持。已有 Windows 安装包（未做代码签名，但支持应用内自动更新），并已在真实 Windows 机器上做过人工验收（清单见 [docs/windows.md](docs/windows.md)）。
- **服务器 B**：仍需是 Linux（Node.js >= 18）；不支持 Windows 服务器 B。Android/Web 客户端、Rust 重写 Host 不在本期。
- 同一时刻只保持一个服务器连接（局域网对等协同的每个方向连接都独立于这条服务器连接，见 [docs/peer-collaboration.md](docs/peer-collaboration.md)）。
- **局域网对等协同（MVP，对称双工）**：只支持同一局域网直连，没有公网中继/多主机 fabric/移交/离线队列/文件同步/按工作区授权；哪一侧切服务器、退出或断网，该侧被访问的共享就断，另一方向不受影响；审批与回答提问默认由被访问本机确认；双方都监听才双工，且两台都要放行入站端口；手动“断开”仅暂停该方向自动回连、不是撤销；真机记录见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4——旧单向时期的 Windows 同机双实例、Linux↔Windows 跨机与 Windows 真实 DSH 跨机共享，以及双工版本 Linux↔Windows 真机双向自动连接/同步、按方向只读/审批/断开/重连、取消配对、重启重连与旧记录迁移；两台物理 Windows 机器之间的完整流程、真实 DSH 下的工具审批卡片、Codex、睡眠/切网重连、旧/新版本混用待实测。
- **提问卡片**：只支持 ACP `elicitation/create` 的 `form` 模式（不支持 `url` 模式、定时/后台提问或 DSH 的 `ask_user_question`）；Codex ACP 与 Claude Agent ACP 需要客户端声明 form 能力后才会启用；真实 Codex / Claude 账号下的提问链路尚未在真机验证。
- 不支持 SSH 密码认证；只支持密钥或 `ssh-agent`（`BatchMode=yes`）。
- 文件在 A 而 B 要用时需要 A 的 sshd 与 TCP 转发（**仅 Linux 客户端**；Windows 客户端不支持该模式）；服务器不开端口到公网（只绑定 B 的 `127.0.0.1`），但 A 每次连接都会临时授权 B 的 `sshfs` 挂载该目录。取消授权可删除 `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 注释的行。
- SSHFS 是 SFTP 文件系统，对 A 的延迟敏感（每次元数据/读写都经两段 SSH）；大仓库遍历会比本地慢。
- “文件 A · 仅 A 环境”下 DSH 进程的本地工作目录仍是 B 上的占位目录（模型通过 `acp_remote_a` 工具的相对路径定位到 A 的工作区）；只有 DSH 支持该受限模式，Codex 会明确拒绝。
- 对话标题、工作区列表等保持最小化；没有文件浏览器、diff 视图和独立终端面板（需要终端时可让 Harness 调用 `a_shell`）。
- 远程 Harness 进程在 SSH 断开时会由 Host 结束；重新连接后发送消息会尝试用 `session/resume`（或 `session/load`）恢复该服务器上的原生会话，失败则自动新建；原生会话落后于对话日志时，发送时会按上面的规则补发缺失的历史。
- 取消对话只清理本机记录，不删除服务器上的工作区目录。
