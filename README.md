# ACP Remote

一个极简的桌面原型：**工作区留在你的电脑上，Harness（如 DSH）在你自己的服务器上运行。**

个人电脑 A 打开桌面客户端，通过 SSH 连接到服务器 B；在 B 上发现可用的 Harness 实例（DSH、Codex 等），新建会话时选择工作区文件放在哪台机器、以及 Harness 的命令允许在哪台机器上执行，然后像平常一样和它对话。

Harness 自身的原生工具（读文件、跑命令等）在服务器 B 上执行；同时每个会话都会自动附加一组 `acp_remote_a` 工具，让 B 上的 Harness 能在你的电脑 A 上执行命令和读写工作区文件：

| 工具 | 作用 |
| --- | --- |
| `a_shell` | 在电脑 A 上以工作区为当前目录运行 `bash -lc` 命令 |
| `a_read_file` | 读取电脑 A 上的工作区文件（支持行偏移/行数） |
| `a_write_file` | 写入/创建电脑 A 上的工作区文件 |
| `a_list_dir` | 列出电脑 A 上的工作区目录 |

路径被限制在当前对话的本地工作区内（包括符号链接解析后），越界请求会被拒绝。

## 文件与环境：每个会话的两种选择

新建会话时选择两个独立维度：

1. **工作区文件放在哪里**：`我的电脑 A` 或 `服务器 B`。
2. **Harness 允许在哪台机器上执行命令**：`仅 A`、`仅 B`、`A 和 B`（共享）。

| 组合 | 工作区文件 | Harness 可用工具 | 是否同步副本 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | A 的目录，复制到 B 的会话目录 | 仅 B 的原生工具（不挂载 A 桥接） | 每轮 A→B / B→A 增量同步 |
| 文件 B · 仅 B 环境 | B 上的目录（默认 `~/.acp-remote/workspaces/<id>`，也可填已有绝对路径） | 仅 B 的原生工具（不挂载 A 桥接） | 不同步；文件只保存在 B |
| 文件 A · 仅 A 环境 | A 的目录，不复制到 B | 仅 A 的桥接工具；B 原生工具被隐藏（目前仅 DSH 支持） | 不同步 |
| 文件 A · A+B 共享环境 | A 的目录，复制到 B 的会话目录 | B 原生工具 + A 桥接工具 | 每轮双向增量同步 |

“仅 A 环境”的实现：Host 给 DSH 的启动参数追加 `--patch ~/.acp-remote/patches/only-a.yml`，该 overlay 把所有原生工具插件（bash、fs、web、todo 等）设为 `disabled: true`，模型只剩 `acp_remote_a` 的 A 工具。`harness.list` 里的 `supportsOnlyA` 表示该 Harness 是否支持这种受限模式；Codex ACP 目前关不掉 `apply_patch` 等原生工具，因此 `supportsOnlyA=false`，选“仅 A”时会明确报错而不是退化成共享环境。自定义 Harness 可在 `~/.acp-remote/harnesses.json` 里声明 `"supportsOnlyA": true`。

“文件 B · 仅 B 环境”时 `cwd` 是 B 上的目录，Host 会在不存在时创建它（`mkdir -p` 语义）；`workspaceLocal` 为空，客户端不显示“写回本地”，也不会做任何同步。

## 使用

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

第一次打开时会出现「服务器设置」：

1. 选择 **SSH 配置别名**（读取 `~/.ssh/config`，例如 `Host buildbox`），或切换到 **手动连接**，填写服务器地址、端口、用户名和私钥文件。
2. 点击「保存并连接」。应用会通过 SSH 检查服务器、上传 `host/host.mjs` 到服务器 `~/.acp-remote/host.mjs` 并启动它。
3. 连接成功后，主页会列出服务器上可用的 Harness 实例。点击一个实例（如 DeepSeek Harness / DSH）。
4. 选择本地工作区目录，点击「开始对话」。
5. 在输入框里发送消息。需要审批的工具调用会出现在消息流里，直接点「允许/拒绝」。

对“文件 A + B 环境可用”的会话，对话结束后（或点击右上角「写回本地」）会把 B 上的改动增量写回 A。其他组合不做同步。

本机已预置服务器 B（`203.0.113.10`，用户 `root`，密钥 `~/.ssh/id_ed25519_grea_192.168.1.13`）的连接配置；直接 `pnpm start` 会自动连接，无需重新填写。

## 服务器 B 需要什么

- 已配置好的 SSH 登录（**密钥登录、非交互**；不支持密码登录），你可以在 `~/.ssh/config` 里定义一个 `Host` 别名，或直接填写 IP/端口/私钥路径。
- Node.js **>= 18**（服务器上 `command -v node` 能找到）。
- `rsync` 或 `tar`，用于同步工作区（有 `rsync` 时使用增量同步，否则回退到 tar 流）。
- 要使用的 Harness 已安装在服务器上并可直接运行：
  - DSH：`dsh --profile acp`（服务器 PATH 或常见配置目录中能找到 `dsh`）
  - Codex：`codex-acp`（`npm i -g @zed-industries/codex-acp`，或解包后把 `codex-acp` 链接到 PATH）
  - 可选的内置探测：`claude-agent-acp`、`agy acp ...`
- **DSH 的 API 密钥**：Harness 进程继承远程 SSH 会话的环境。如果 `dsh` 在你的服务器上需要 `DEEPSEEK_API_KEY`，把它放到服务器的 `~/.acp-remote/env`（每行 `KEY=VALUE`，支持 `#` 注释和引号），例如：

  ```sh
  DEEPSEEK_API_KEY=sk-...
  ```

  该文件权限应为 `600`，Host 只在启动时加载。

### 在服务器 B（203.0.113.10）上的当前配置

测试时已在这台服务器上准备好以下内容（均为服务器本机环境，不依赖客户端）：

- Node.js v24.12.0（`/usr/local/bin/node`）
- DSH `0.3.0-rc.4` 安装在 `/opt/dsh`，启动器 `/usr/local/bin/dsh`
- `~/.dsh/profiles/acp/cordis.patch.yml`：将 `llm-deepseek` 指向 `https://api.example.com/anthropic`，把 `acp` 会话默认模型设为 `deepseek-flash`（该网关只接受这个模型名）
- `~/.acp-remote/env`（`600`）：`GATEWAY_API_KEY=...`
- `~/.acp-remote/host.mjs`：由客户端自动上传
- `~/.acp-remote/workspaces/`：每个对话对应的服务器工作区副本
- Codex ACP `0.16.0` 安装在 `/opt/codex-acp`，启动器 `/usr/local/bin/codex-acp`；`~/.codex/config.toml` 通过 `https://api.example.com/v1`（Responses API）使用 `gpt-6.3-astra`
- `~/.codex/model-catalog.json`：从网关 `GET /v1/models` 同步得到的 Codex 模型目录（`model_catalog_json` 指过去），所以 Codex 的模型下拉框只列出网关真正支持的模型；模板是 `/root/.codex/model-catalog.template.json`，同步脚本是 `/root/.acp-remote/sync-codex-models.mjs`（仓库中的 `scripts/sync-codex-models.mjs`）：

  ```sh
  node ~/.acp-remote/sync-codex-models.mjs \
    --base-url https://api.example.com/v1 \
    --api-key-env GATEWAY_API_KEY \
    --template ~/.codex/model-catalog.template.json \
    --config ~/.codex/config.toml
  ```

  这里只保留 `/v1/models` 返回且模板里有的非图像模型；网关新增模型时，更新模板后重跑即可。

验证结果：DSH 握手正常，真实模型回复正常（`deepseek-flash`），工作区经 `tar` 流同步往返正常。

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

## 工作区同步

- 只对“文件在 A 且允许 B 环境”的会话做同步（即 文件 A · 仅 B、文件 A · A+B 共享）：创建对话时把本地工作区复制到 B 的 `~/.acp-remote/workspaces/<conversation-id>/`；每轮发送前 A→B 增量同步（追加/更新，不删除文件）；每轮结束后 B→A 增量同步。
- 文件 B · 仅 B 会话完全在 B 上工作，没有本地副本，也没有同步；文件 A · 仅 A 会话没有 B 副本。
- 默认排除：`node_modules`、`target`、`.qc`、`.venv`、`.DS_Store`。
- 删除对话只清理本机的会话记录，不会删除服务器上的目录或本地文件。

## 电脑 A 桥接工具的工作方式

Host 在服务器 B 的 `127.0.0.1` 上启动一个临时的 MCP（Streamable HTTP）端点，每个 ACP 会话注册一个随机路径的端点，并在 `session/new` / `session/resume` 时通过 `mcpServers` 交给 Harness。Harness 调用这些工具时：

1. B 上的 Host 收到 MCP `tools/call`；
2. Host 通过已有的 SSH stdio JSON-RPC 通道向客户端 A 发一个 `{type:"rpc", method, params}` 请求；
3. 客户端 A 在对话的本地工作区中执行命令或读写文件，把结果原样返回；
4. Host 把结果作为 MCP 工具结果返回给 Harness。

整个过程不需要新的端口、反向隧道或 SSH 连接；任一端断开时挂起的桥接请求会被拒绝，Harness 会收到工具错误。Tool 卡片会把它们显示为「在电脑 A 上执行命令 / 读取电脑 A 上的文件」等。

### 模型列表从哪里来

客户端不直接访问模型网关，也不硬编码模型名。它显示的模型和推理强度选项来自 ACP `session/new`（以及运行中的 `config_option_update`）返回的 `configOptions`，也就是每个 Harness 自己报告的选项：

- DSH 的选项来自 DSH 的 provider/model 配置（服务器 B 上 `deepseek-flash` / `deepseek-v4-pro`）。
- Codex 的选项来自 Codex 的模型目录；不配置时是 Codex 内置列表（`gpt-5.5`、`gpt-5.2` 等），可能与你的网关不匹配。因此服务器 B 用上面的脚本把 Codex 的 `model_catalog_json` 切到网关 `/v1/models` 的结果。

模型是否能真正调用由服务器 B 上的 Harness 配置（base URL、密钥、模型名）决定；客户端只负责把 Harness 报告的选项呈现出来并通过 `session/set_config_option` 切换。

## 架构

```
个人电脑 A（Electron 桌面）                        服务器 B（SSH 可登录）
┌───────────────────────────────┐               ┌──────────────────────────┐
│ React UI (src/)               │               │ ~/.acp-remote/host.mjs   │
│   ↕ IPC (preload.cjs)         │               │   Node 零依赖 Host       │
│ Controller (electron/lib/)    │  ssh stdio    │   ↕ JSON-RPC over stdio  │
│  - HostAgent ─────────────────┼──────────────▶│ ACP child process        │
│  - sync.mjs (rsync/tar) ──────┼─ ssh 命令 ───▶│  dsh --profile acp       │
│  - ssh.mjs (OpenSSH)          │               │ ~/.acp-remote/workspaces │
└───────────────────────────────┘               └──────────────────────────┘
```

协议只有一条明确主线：

1. 客户端通过 `ssh <host> 'node ~/.acp-remote/host.mjs'` 启动 Host，Host 的标准输入/输出是换行分隔的 JSON-RPC。
2. `hello` / `harness.list` 让服务器返回它能启动的 Harness 实例（内置 + 自定义）。
3. `session.create` 启动 `dsh --profile acp`，并转发标准 ACP 的 `initialize`、`session/new`、`session/prompt`、`session/update`、`session/request_permission`、`session/cancel`。
4. 工作区通过独立 SSH 命令（rsync/tar）同步，不占用上述 JSON-RPC 通道。

没有多主机 fabric、没有 FUSE、没有数据库、没有插件系统、没有设备配对——这个原型只保留上面这一条纵向场景。

## 文件

| 路径 | 作用 |
| --- | --- |
| `host/host.mjs` | 部署到服务器上的零依赖 Host，发现 Harness 并代理 ACP 会话 |
| `electron/lib/ssh.mjs` | OpenSSH 参数构造、SSH 执行/探测 |
| `electron/lib/host-client.mjs` | 上传 Host 脚本并通过 SSH stdio 运行它 |
| `electron/lib/sync.mjs` | rsync / tar 工作区双向同步 |
| `electron/lib/controller.mjs` | 连接、对话、回合、权限、写回的状态机 |
| `scripts/sync-codex-models.mjs` | 在运行 codex-acp 的服务器上从 `/v1/models` 生成 Codex 模型目录 |
| `src/` | React 界面（参考 Codeg 风格） |
| `tests/` | 回环 sshd + mock ACP 的纵向集成测试，以及单元测试 |

## 测试

```sh
pnpm test
```

- `tests/vertical.test.mjs`：用临时 sshd（只监听 `127.0.0.1`，独立 `HOME`，不动个人 SSH 配置）连接、发现 mock Harness、创建工作区、发送消息、审批工具权限、流式回复、写回本地文件。
- `tests/unit.test.mjs`：SSH 参数、`~/.ssh/config` 解析、DSH 配置选项归一化。

手动冒烟（可选，需要本地能跑 `dsh`）：

```sh
# 用本机回环 sshd（独立 HOME）连接并使用真实 DSH 握手
node --test tests/vertical.test.mjs
```

## 已知边界

- 同一时刻只保持一个服务器连接。
- 不支持 SSH 密码认证；只支持密钥或 `ssh-agent`（`BatchMode=yes`）。
- 同步只做追加/更新，不做删除传播；仅适用于文件在 A 且允许 B 环境的会话。
- “文件 A · B 环境可用”目前仍是副本同步，不是挂载：回合中途在 A 改的文件 B 看不到，B 的改动回写时可能覆盖 A 的改动。
- “文件 A · 仅 A 环境”下 DSH 进程的本地工作目录仍是 B 上的占位目录（模型通过 `acp_remote_a` 工具的相对路径定位到 A 的工作区）；只有 DSH 支持该受限模式，Codex 会明确拒绝。
- 对话标题、工作区列表等保持最小化；没有文件浏览器、diff 视图和独立终端面板（需要终端时可让 Harness 调用 `a_shell`）。
- 远程 Harness 进程在 SSH 断开时会由 Host 结束；重新连接后发送消息会尝试用 DSH 的 `session/resume` 恢复会话，失败则自动新建。
- 取消对话只清理本机记录，不删除服务器上的工作区目录。
