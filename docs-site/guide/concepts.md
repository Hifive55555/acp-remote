# 核心概念

ACP Remote 的设计主线是 **把“运行 AI 助手”和“实际工作环境”分开**。这个页面解释文档与界面里反复出现的一组概念：客户端 A、服务器 B、Host、Harness、Profile、工作区与执行位置、插件市场、执行节点与附近电脑共享，以及 Beta14 的 MCP 与节点能力。

## 一张图看懂整体结构

```text
                         ┌──────────────────────────────────────────┐
                         │              电脑 A（客户端）              │
                         │  界面 UI · 状态/会话记录 · 插件宿主         │
                         │  A 侧桥接工具 local_shell / local_*       │
                         │                                          │
                         │  本机模式：同机启动 localhost Host         │
                         └───────────────┬──────────────────────────┘
                                         │ SSH（密钥登录）
                                         ▼
┌──────────────────────────────┐   ┌────────────────────────────────────┐
│ 服务器 B（远程 Host，Linux）   │   │ 本机 Host（localhost，随客户端启动）  │
│  host/host.mjs              │   │ 工作区与 Harness 都在 A              │
│  ├─ Harness 进程（ACP）      │   └────────────────────────────────────┘
│  ├─ 会话 / 审批 / 文件读取    │
│  ├─ 工作区挂载（SSHFS）       │        ┌─────────────────────────────┐
│  ├─ acp_remote MCP 端点      │◀──SSH──┤ Windows 执行节点（Node Agent）│
│  └─ 隔离 Profile / 凭据作用域 │        │ PowerShell / 文件 / 文档渲染  │
└──────────────┬───────────────┘        └─────────────────────────────┘
               │ 模型 API 调用
               ▼
        模型服务 / Provider / 网关

另一条独立链路：两台 ACP Remote 客户端之间「附近电脑与共享」（Peer）——
配对后共享工作区与会话，不复制文件，不运行对等方的 Harness。
```

## 客户端 A 与服务器 B

| 概念 | 是什么 | 运行位置与职责 |
| --- | --- | --- |
| **电脑 A（客户端 A）** | 你直接操作的桌面客户端，支持 Linux 与 Windows | 显示界面、保存本机会话状态与草稿、运行插件宿主、提供 A 侧桥接工具；本机模式下还运行本机 Host |
| **服务器 B** | 通过 SSH 连接的远程 Linux 主机 | 运行 Host 进程与 Harness 进程、执行命令、读写工作区文件；不是“必须是公网服务器”，任何可用密钥 SSH 登录的 Linux 机器都可以 |
| **本机模式** | A 自己作为自己的 Host（localhost） | 工作区、Harness 进程和 Harness 命令都在同一台电脑上，不需要 SSH、SSHFS 或桥接，也没有“文件 A/B”“仅 A/仅 B”选项 |

补充说明：

- 客户端可以**同时连接多个 Host**（本机 localhost 以及多台 SSH 服务器）。左侧连接栏以一行图标展示各 Host，可单独刷新 Harness 或断开；每个对话固定在一个 Host 上，不会自动换服务器。
- 服务器 B 不能是 Windows；macOS 未作为桌面目标平台验证。
- Android 预览版是移动端客户端：它通过跨网络网关或局域网与电脑配对，访问电脑上共享的工作区与会话，不在手机上运行桌面 Harness 或 Host。详见 [Android 与移动端](./mobile-android.md)。

## Host

Host 是 ACP Remote 的“执行端守护进程”，源文件为 `host/host.mjs`。它负责：

- 按插件同步来的描述符启动和管理 Harness 进程，发起 ACP 会话与回合；
- 把工具审批、表单提问、上下文压缩、配置项等事件转发给客户端；
- 读取工作区文件（文件在 B 时）并通过 SSHFS 挂载工作区（文件在 A 且需要 B 时）；
- 为会话启动 `acp_remote` MCP 端点，把工具调用转发回客户端或执行节点；
- 管理 Host 侧的隔离 Profile 目录与共享凭据作用域。

两种形态：

| 形态 | 启动方式 | 数据位置 |
| --- | --- | --- |
| 本机 Host（localhost） | 应用启动时用自带 Node.js 运行时拉起 `host/host.mjs` | 本机 A；Host 数据在当前用户 `~/.acp-remote/` |
| 远程 Host | 客户端通过 SSH 把 `host/host.mjs` 上传到服务器 `~/.acp-remote/host.mjs` 并启动 | 服务器 B；Host 数据在 B 上该 SSH 用户的 `~/.acp-remote/` |

首次连接远程服务器时不要求服务器 `PATH` 中已有 Node.js：客户端会按固定版本下载并校验 ACP Remote 托管 Node.js 到 `~/.acp-remote/runtimes/node/`；如果网络策略阻止下载，需要预先提供 Node.js >= 18。旧版 Host 可能缺少新能力（例如 Git 视图、登录任务、共享凭据作用域），界面会提示重新连接以更新 Host。

## Harness

Harness 是真正运行 AI 助手、调用模型、执行工具并管理对话的 ACP Agent。官方支持的 16 个 Harness（DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid）全部由**插件市场里的官方 Harness 插件**提供：

- Host 本身不内置任何 Harness，也不读取旧的 `~/.acp-remote/harnesses.json`。
- 官方 Harness 分为“命令型”（启动 Host 上的 CLI，如 `codex-acp`、`claude-agent-acp`）与“适配器型”（随插件携带 ACP 适配器文件，例如 `official.harness-dsh` 通过增强桥启动 `dsh --profile acp`）。
- 模型和推理强度选项来自 Harness 通过 ACP `session/new` 报告的 `configOptions`，客户端只负责呈现与切换；真正调用哪个模型服务由 Host 上的 Harness 配置、密钥和网关决定。

完整列表、安装与登录方法见 [Harness 与登录](./harnesses.md)。

## Profile 与隔离 Profile

**Profile** 是客户端核心维护的一组“这个 Harness 在这台 Host 上如何运行”的配置，范围是 **Host + 插件 + Harness + 供应商/模型路由**。它包含稳定 Profile ID、provider 与 model 路由、ACP 配置选项选择、运行时版本指纹、凭据引用 `credentialRef` 和 revision。

- **创建时机**：第一次在会话中选择供应商与模型时自动创建；Harness 设置页会显示 Profile 列表，可切换“用于新会话”的 Profile，并编辑 Profile 名称与 `credentialRef`。
- **隔离目录**：Host 为每个 Profile 创建 `~/.acp-remote/profiles/<digest>` 隔离配置目录；Codex 使用独立 `CODEX_HOME`，DSH 使用独立 `DSH_HOME`，其他 Harness 通过 `ACP_REMOTE_PROFILE_DIR` 等变量获得统一 Profile 上下文。
- **配置播种**：创建新 Profile 时，Host 会从已有用户配置播种非凭据配置（Codex 从 `~/.codex/config.toml`，DSH 从 `profiles/acp/cordis.patch.yml`），不覆盖已有文件，因此自托管 provider 配置无需手工复制。
- **会话绑定**：每个会话记录创建或切换时的 `harnessProfileId` 与 `harnessProfileRevision`；修改 Profile 后新会话用新 revision，已有原生线程保持原绑定。
- **凭据不随 Profile 复制**：Profile 只保存 `credentialRef` 标签，不保存密钥。同一 Host、插件和 Harness 下的不同模型路由 Profile 默认共享同一个凭据作用域 `~/.acp-remote/credentials/<digest>/`；Codex 的 `auth.json`、DSH 的 `.credentials.yaml` 作为 canonical 文件，由各 Profile 以符号链接（无法创建时回退独立副本）使用。登录或保存 API Key 后会同步到同作用域的所有 Profile，登出或令牌失效会清空同作用域凭据；新建会话或切换模型通常不需要重新登录。显式设置 `CODEX_HOME`/`DSH_HOME` 时保持权威，不参与共享凭据管理。

## 工作区与四种执行位置

会话总有一个**工作区目录**，Harness 在该目录下工作。本机模式下工作区就在本机，文件与命令统一。远程会话要分别选择两个独立维度：

1. **工作区文件放在哪里**：`我的电脑 A` 或 `服务器 B`。
2. **Harness 允许在哪台机器上执行命令**：`仅 A`、`仅 B`、`A 和 B`。

| 界面组合 | 工作区文件 | Harness 可用工具 | 文件共享方式与要求 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | A 的目录 | 仅 B 的原生工具，不挂载 A 桥接 | B 通过 SSHFS（经反向隧道）挂载 A 的目录；仅 Linux 客户端，A 需 sshd、B 需 sshfs 与 `/dev/fuse` |
| 文件 B · 仅 B 环境 | B 上的目录（默认 `~/.acp-remote/workspaces/<会话 id>`，也可填已有绝对路径） | 仅 B 的原生工具 | 文件只保存在 B，不保留本地副本 |
| 文件 A · 仅 A 环境 | A 的目录，不复制到 B | 仅 A 的桥接工具（`local_*`）；B 原生工具被隐藏 | 需要 Harness 插件支持 `onlyA` 策略；DSH（`official.harness-dsh`）支持，Codex 明确拒绝，其余官方 Harness 未声明支持 |
| 文件 A · A+B 共享环境 | A 的目录 | B 原生工具 + A 桥接工具 | B 通过 SSHFS 挂载 A 的目录；仅 Linux 客户端 |

> 共享挂载在 Windows 客户端上暂不支持；服务器 B 缺少挂载能力时也不能选择共享模式。详细原理、授权与排错见[工作区与执行位置](./workspaces.md)。

## 插件与插件市场

**插件**是运行在独立扩展宿主进程中的可信本地代码，可以贡献 Harness 描述符与适配器、新对话表单、主题配色、侧栏卡片与面板、密钥存储和设置页等。Host 协议的核心保持稳定，功能主要通过插件扩展。

- **插件来源**：随应用打包的官方插件目录（只读，默认启用）与用户插件目录（`<stateDir>/plugins/`）。从插件市场安装的插件会下载 `.tar.gz`，校验 SHA-256 与大小、安全解压、校验 `plugin.json` 与版本兼容后原子替换，并默认启用。
- **插件市场**：入口在「设置 → 插件 → 插件市场」，按分类（Harness、集成、主题外观、效率、其他）、标签和搜索词筛选；已安装插件列表支持更新、停用/启用和移除。市场插件列表只显示尚未安装的插件，兼容的新版可在「已安装的插件」中更新。
- **常见插件**：16 个官方 Harness 插件、SmartRouter（独立的新对话来源与模型路由）、`official.session-title`（自动标题与首轮标签）、主题插件、桌宠、定时任务、额度公社（Quota Commons）、随应用内置并默认启用的 `official.ssh-node-transport`（SSH 执行节点传输）等。
- **信任边界**：插件以当前账号权限运行，声明的权限无法限制其对操作系统的访问；启用或一键安装前请确认来源可信。插件管理详见[插件市场与常用插件](./plugins.md)，开发方法见[插件开发与 AI 工作区](./plugin-development.md)。

## 执行节点与附近电脑共享的区别

这是两套**完全独立**的系统，发现端口、注册表和信任方式都不同：

| 项目 | SSH 执行节点（SSH execution node） | 附近电脑与共享（Peer） |
| --- | --- | --- |
| 作用 | 找到可通过 SSH 访问的执行节点，让 AI 调用节点能力 | 找到可配对和共享工作区/会话的 ACP Remote 客户端 |
| 对端程序 | Windows Node Agent（轻量、不运行 ACP Harness） | ACP Remote 客户端的 PeerResponder |
| 典型用途 | 在 Windows 上执行 PowerShell、读写节点工作区、受控文档渲染 | 两台电脑之间查看/继续会话、共享工作区；对称双工 |
| 发现端口 | UDP `45874`（Beta14 迁移期间也探测旧端口 `45871`） | UDP `45871`，端口被占用时可能使用 `45873` |
| 数据 | 节点 ID、公钥、SSH 端口、能力清单 | Peer ID、显示名称、Peer TCP 端口、配对公告 |
| 信任方式 | SSH host key 校验、固定节点 ID 与公钥、短期 Grant | 6 位一次性配对码、Ed25519 设备身份、加密连接与共享授权 |
| 结果 | AI 可以把工具调用调度到节点能力 | 两台客户端共享工作区、会话历史与实时事件；会话仍在被访问方执行 |

只想让 AI 使用另一台 Windows 电脑的 PowerShell、文件或文档渲染时，使用 SSH 执行节点，不需要开启 Peer 共享。两套发现协议不会互相注册，也不会自动配对。详见 [Windows 执行节点](./windows-node.md) 与 [附近电脑共享](./peer-sharing.md)。

## MCP 与节点能力（Beta14）

> **实验边界**：以下能力属于 Beta14 的 AI Execution Fabric / Windows 执行节点原型，仍在快速演进中。节点能力、artifact 上传下载、流式进度、取消和健康检查等有部分尚未完成，具体以 [Windows 执行节点](./windows-node.md) 和 [MCP 与多节点网络](./execution-network.md) 的边界说明为准。

### `acp_remote` MCP 服务

Host 为会话在 `127.0.0.1` 的随机端口启动一个本地 MCP 端点（`acp_remote`），并通过 ACP `session/new` 的 `mcpServers` 交给 Harness。Harness 看到的工具：

| 工具 | 在新会话中的可见性 | 作用 |
| --- | --- | --- |
| `local_shell` | 文件在 A 且命令允许在 A 时 | 在电脑 A 上以工作区为当前目录执行命令（Linux `bash -lc`，Windows PowerShell） |
| `local_read_file` / `local_write_file` / `local_list_dir` | 同上 | 读取、写入、列出电脑 A 工作区内的文件（仅 UTF-8 文本，路径限制在工作区内） |
| `execution_node_list` | 本机会话（Beta14） | 列出受信任的执行节点（稳定 ID、平台、能力清单） |
| `execution_node_shell` | 本机会话（Beta14） | 在选定的 Windows 节点上执行 PowerShell 命令（限制在节点工作区） |
| `execution_node_read_file` / `execution_node_write_file` | 本机会话（Beta14） | 读写选定节点工作区内的 UTF-8 文件 |
| `execution_node_render` | 本机会话（Beta14） | 使用节点上允许的 renderer profile 渲染文档（例如输出 PDF） |

- 本机会话默认同时暴露本机工具与执行节点工具；远程会话当前只使用 A 侧桥接工具，执行节点仅对本机会话开放。
- 例如 AI 可以先用 `local_read_file` 读取本机文档，再用 `execution_node_write_file` 上传到 Windows 节点工作区，最后用 `execution_node_render` 生成 PDF。

### 节点身份、能力与授权

- **节点身份**：Windows 节点首次启动 Node Agent 时生成持久化 Ed25519 身份，写入 `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`；节点 ID 形如 `p_a1088efe4871e19e`，由公钥指纹派生，与 IP、用户名无关。丢失 `identity.json` 会被识别为新设备，需要重新确认信任。
- **连接与发现**：节点通过 SSH 通道接入（首次添加会校验 SSH host key 并固定节点 ID 与公钥），局域网发现只是连接提示，不会自动配对；SSH 地址、fallback hosts 和端口都是可轮换的 endpoint。Windows 侧需要 OpenSSH Server、Node.js 与可用的用户会话；不需要安装完整客户端。
- **能力清单**：当前官方 Node Agent 注册三项能力：
  - `terminal.shell`（PowerShell 命令，风险较高）；
  - `storage.workspace`（节点工作区内的文件读写与列目录）；
  - `document.render`（只接受预配置的 renderer profile，模型不能拼接任意 PowerShell）。
- **调用授权**：Controller 把节点调用放入当前会话的 Network Session，为目标节点能力绑定稳定槽位并签发 60 秒短期 Grant；Agent 校验签名主体、目标资源、能力与过期时间后才执行。除 `document.render` 外，其他能力与 artifact 流程仍在完善中。

## 相关文档

- [新用户入门](./getting-started.md)
- [Harness 与登录](./harnesses.md)
- [工作区与执行位置](./workspaces.md)
- [插件市场与常用插件](./plugins.md)
- [SSH 远程服务器](./remote-ssh.md)
- [Windows 执行节点](./windows-node.md)
- [MCP 与多节点网络](./execution-network.md)
- [安全与权限](./security.md)
