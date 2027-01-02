# Windows 执行节点（Beta14）

> 状态：Beta14 实验特性。Windows 执行节点目前完成了 PowerShell、工作区文件读写和受控文档渲染的垂直闭环，但 artifact 上传下载、流式进度、取消、健康检查和持久任务队列仍在后续版本中。请只在可信局域网和受控项目中使用。

Windows 执行节点把一台 Windows 电脑作为轻量 **Node（执行节点）** 接入，让运行在电脑 A 上的 AI 会话可以通过 SSH 调用 B 的 PowerShell、读写工作区文件，或按受控 renderer profile 渲染文档。B 不运行 ACP Harness，也不是完整 ACP Remote Host；它不需要安装完整 ACP Remote 客户端。

```text
电脑 A（ACP Remote 客户端 + 本地 Harness 会话）
  → acp_remote MCP（local_* 与 execution_node_* 工具）
  → Controller / NetworkService（会话绑定 + 60 秒短期 Grant）
  → SSH transport（official.ssh-node-transport）
  → 电脑 B 的 Windows Node Agent（%USERPROFILE%\.acp-remote\windows-node-agent.mjs）
  → PowerShell / 工作区文件 / renderer profile
```

节点身份是持久化的 Ed25519 公钥派生 ID（`p_...`），IP 地址只是可轮换的 SSH endpoint；换 IP、DHCP 租约变化不会改变节点身份。完整对象模型和协议边界见 [MCP 与多节点网络](./execution-network.md)。

## B 端前置条件

### 必需

- **Windows OpenSSH Server**：已安装并运行，可从 A 用密钥非交互登录（`BatchMode=yes`）。A 端 SSH 连接要求 `StrictHostKeyChecking=yes`，首次添加前必须先把 B 的主机密钥写入 A 信任的 `known_hosts`。
- **Node.js**：已安装且 `node` 在 Windows OpenSSH 会话/PowerShell 的 PATH 中（部署脚本用 `Get-Command node` 解析）。建议使用受支持的现代 Node.js 版本。
- **可用的 Windows 用户会话**：Agent 以当前 Windows 用户身份运行，需要能在用户目录创建 `%USERPROFILE%\.acp-remote\` 和默认工作区 `%USERPROFILE%\ACP Remote Workspace`。
- **PowerShell**：Agent 通过 `%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe` 执行 `terminal.shell` 和 renderer 命令。
- 磁盘空间和权限：B 用户可写工作区；如需创建登录计划任务、启动项和防火墙规则，当前账号或 Windows 策略需允许（权限不足时可用手动部署方式绕过，见下文）。

### 可选（按能力）

| 能力 | 额外准备 |
| --- | --- |
| `document.render` | 在 B 上安装 Word/LibreOffice/Typst/PDF 等实际渲染工具，并在 Agent 进程环境中配置 `ACP_REMOTE_NODE_RENDERERS`（见[受控文档渲染](#受控文档渲染)）；不配置时 `execution_node_render` 会报「Renderer profile is not configured」 |
| 附近电脑发现 | 允许 Windows 防火墙入站 UDP `45874`；部署脚本会尝试创建规则「ACP Remote Node Discovery」（Profile 为 Any）。发现只用于提示，不是 SSH 连接的前提 |

### B 上生成的文件

部署后 B 上会生成以下默认路径（可在插件表单里修改 workspace，路径支持 `%USERPROFILE%` 等环境变量展开）：

| 路径 | 作用 |
| --- | --- |
| `%USERPROFILE%\.acp-remote\windows-node-agent.mjs` | Windows Node Agent 程序；A 每次经 SSH 启动它（按需 NDJSON 会话） |
| `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json` | 持久化 Ed25519 节点身份（`peerId`、`identityPub`、`identityPriv`、名称、平台、创建时间）；权限 `0600`（受 Windows ACL 语义影响） |
| `%USERPROFILE%\ACP Remote Workspace` | 默认节点工作区；文件工具和渲染工具都限制在此目录内 |

**不要删除 `identity.json`**：删除后 Agent 会生成新的节点身份和节点 ID，A 会将其视为新设备并要求重新确认。旧身份对应的节点配置也会因公钥变化而被拒绝。

## A 端官方插件设置

`official.ssh-node-transport`（显示名 `SSH edge-node transport`）随桌面应用内置并默认启用，源码位于 `official-plugins/official.ssh-node-transport/`；插件权限声明为 `network.transport`，要求 ACP Remote `>=0.1.0-beta.8`。

1. 打开「设置 → 插件 → 已安装」，找到内置官方插件 **SSH edge-node transport**（`official.ssh-node-transport`），点击「设置」。设置贡献标题为 `SSH execution nodes`，打开后页面标题为 `Windows execution nodes`（入门文档中的「SSH execution nodes」即指此页面）。**当前插件界面字段和提示为英文原文**，下表按屏幕原文列出。
2. 页面顶部是提示：`The SSH host is only a route. The node ID and public key are learned from the agent and pinned after the first successful connection. DHCP changes do not create a new node.`
3. 页面包含三个部分：
   - `Registered nodes`：已注册节点列表，每项显示名称、是否已固定身份（`Pinned identity p_...` 或 `Identity will be pinned after the first successful connection`）、`user@host · workspace`，以及行内 `Remove` 按钮。
   - `Nearby computers`：局域网发现到的候选节点（显示名称、`user@host:port`、节点 ID 与能力摘要），行内 `Add` 按钮可预填节点 ID 和公钥快速添加；已注册的节点 ID 会从候选列表中隐藏。发现只产生连接提示，不代表已经信任该电脑。
   - `Add a Windows computer` 表单。

### 表单字段

| 屏幕原文标签 | 中文说明 / 默认值 |
| --- | --- |
| `Display name` | 注册表里的显示名称；默认 `Windows node`；重复添加同一节点时可用新名称覆盖 |
| `SSH host or current IP` | **必填**。当前用于建立 SSH 连接的地址：IP、DNS 主机名或可解析的 SSH 地址。它只是找到机器的路由，不是节点身份 |
| `Fallback hosts` | 同一台机器的备用地址，逗号分隔；用于 DHCP 地址变化或主地址不可达时尝试其他地址 |
| `SSH port` | SSH 端口，默认 `22` |
| `Windows user` | **必填**。Windows 用户名，用于登录 B |
| `SSH private key path` | SSH 私钥路径；留空使用系统 OpenSSH 默认密钥 |
| `Known-hosts file` | 使用的 known_hosts 文件；留空使用 `~/.ssh/known_hosts` |
| `Windows workspace` | 节点工作区根目录；默认 `%USERPROFILE%\ACP Remote Workspace`，由 B 的 Windows 用户环境展开 |

表单提交按钮为 **`Connect and add`**（连接并添加）。页面每 5 秒自动刷新一次（`autoRefreshMs` 为 5000），用于展示附近电脑和注册列表变化。

### 点击 `Connect and add` 之后发生什么

1. 插件把条目保存到自己的 `config` 存储（包含名称、host、user、port、fallback endpoints、私钥/known_hosts 设置、workspace 以及托管默认的 Agent 路径和状态路径），并让 SSH transport 重新加载。
2. transport 先进行约 1.2 秒的局域网 UDP 发现，然后按「局域网发现到的同节点 ID 地址 → 上次成功地址 → 配置的地址」顺序尝试通过 SSH 启动 Agent 的 hello 探测。探测命令使用系统 OpenSSH，参数包含 `-T`、`BatchMode=yes`、`StrictHostKeyChecking=yes` 和 `ConnectTimeout=8`。
3. 已有 Agent 时：读取 Agent 返回的 `node.hello` 节点身份、公钥和能力；如果配置里已经固定了 `nodeId` 或公钥，则校验是否一致，不一致直接报错。
4. Agent 缺失或探测不到时：插件调用核心的 `network.bootstrapNode`，核心以 `ELECTRON_RUN_AS_NODE=1` 运行打包资源中的 `resources/windows-node-agent/deploy-windows-node.mjs`，通过同一条 SSH 凭据上传 Agent 并部署（详见下一节）。部署助手从输出中解析 `nodeId` 和 `publicKey`。
5. 插件把学到的 `nodeId`、`expectedNodeId`、`expectedPublicKey` 写回配置并**锁定**，再次重启 transport；后续每次能力调用都只接受这个节点 ID 和公钥，Grant 也会严格匹配目标节点。
6. 成功后返回类似 `Added <name> and pinned node ID p_...` 的提示，节点出现在 `Registered nodes` 中；之后可在会话里通过 `execution_node_*` 工具使用其能力。
7. 常见失败提示：`SSH connected but the Windows agent was not ready. <原因>`、`SSH connected, but the Windows agent did not return a stable identity. Check the agent installation and try again.`、`SSH node identity changed: expected ..., got ...`、`SSH node public key changed`。

## 手动部署助手与自动上传

A 的发行包把 Agent 和部署助手放在 `resources/windows-node-agent/`（源码仓库中对应 `scripts/windows-node-agent.mjs` 和 `scripts/deploy-windows-node.mjs`）。插件自动上传时会调用同一个助手；也可以手动执行：

```sh
node scripts/deploy-windows-node.mjs \
  --host 10.227.139.205 \
  --user Hifive \
  --known-hosts-file ~/.ssh/known_hosts
```

### 参数

| 参数 | 说明 |
| --- | --- |
| `--host <host>` / `--user <user>` | **必填**。B 的 SSH 地址和 Windows 用户名 |
| `--port <port>` | SSH 端口，默认 22 |
| `--identity-file <path>` | SSH 私钥文件 |
| `--known-hosts-file <path>` | 使用的 known_hosts 文件 |
| `--host-key-alias <name>` | SSH `HostKeyAlias` |
| `--agent-file <path>` | 本地 Agent 文件，默认使用脚本同目录的 `windows-node-agent.mjs` |
| `--remote-root <path>` | B 上的安装根目录，默认 `%USERPROFILE%\.acp-remote` |
| `--workspace <path>` | B 上的默认工作区，默认 `%USERPROFILE%\ACP Remote Workspace` |
| `--discovery-port <port>` | 局域网发现 UDP 端口，默认 `45874` |
| `--no-service` | 只上传 Agent，不安装登录计划任务、启动器和防火墙规则，也不立即启动监听 |
| `--dry-run` | 只打印将执行的 SSH/SCP 计划，不改动 B |
| `--no-hello` | 只上传 Agent，不执行 hello 获取身份 |
| `--help` | 显示用法 |

手动执行助手需要 A 上有 `scp`、`ssh` 命令和 Node.js（发行包中可用 Node 执行）。它同样强制 `StrictHostKeyChecking=yes`，因此要先通过系统 `ssh` 或 `ssh-keyscan` 把 B 的主机密钥写入受信任的 `known_hosts`，并自行核对指纹。

### 助手在 B 上做了什么

1. 使用 `scp` 把 Agent 上传到 B 用户目录下的临时文件名，再通过 `powershell -NoProfile -NonInteractive -EncodedCommand` 执行部署脚本。
2. 展开 `%USERPROFILE%` 等环境变量，创建 `%USERPROFILE%\.acp-remote\windows-node-agent\` 和工作区目录。
3. 停止命令行的 `CommandLine` 中包含该 Agent 路径的旧进程（排除当前 PowerShell 进程），然后用新文件覆盖 `windows-node-agent.mjs`。重复部署会复用已有 `identity.json`，不会生成新身份。
4. 默认执行一次 `node <agent> --state <state> --workspace <workspace> --hello`，输出 `nodeId`、`publicKey`、能力列表，并打印一段可直接粘贴到 SSH 节点插件配置的 JSON 片段。
5. 未指定 `--no-service` 时还会：
   - 注册名为 `ACP Remote Windows Node` 的登录触发计划任务，命令为 `node <agent> --state <state> --workspace <workspace> --listen --discovery-port 45874 --ssh-port <SSH 端口>`；
   - 删除旧的 `ACP Remote Node Discovery` 防火墙规则并新建入站 UDP `45874` 允许规则（所有网络配置文件）；
   - 在 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup` 写入 `ACP Remote Windows Node.cmd` 启动器；
   - 立即隐藏启动一份监听进程。
6. 计划任务和启动器都需要在**用户登录会话**中运行；它们依赖 `node` 在该环境中的 PATH 可用。

如果 B 的权限或组策略不允许创建计划任务/防火墙规则，自动部署会失败。此时可以手动运行：
`deploy-windows-node.mjs --host ... --user ... --no-service` 只上传 Agent，然后点击 `Connect and add`（已有 Agent 会通过 SSH 探测成功并固定身份），或由管理员调整权限后重试。没有 `--listen` 监听进程时，节点仍可通过 SSH 按需启动 Agent 执行能力，只是不会出现在「附近电脑」发现列表里。

## Stable Node ID、首次信任与身份锁定

- Agent 首次启动时生成 Ed25519 密钥对，写入 `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`。以后启动复用该文件。
- 节点 ID 不是 IP，也不是 Windows 用户名。Agent 对公钥的 Base64 字符串（SPKI DER 编码）计算 SHA-256，取前 16 个十六进制字符并加 `p_` 前缀，例如 `p_a1088efe4871e19e`，格式为 `p_[0-9a-f]{16}`。
- 只要 `identity.json` 不被删除，换 IP、换 DHCP 租约或改显示名称都不会改变节点 ID；更换 Wi-Fi 时路由器上的 DHCP reservation 只改善可达性，不替代节点身份校验。
- **首次信任**采用「受 SSH host key 保护的首次发现」：A 先用 `StrictHostKeyChecking=yes` 完成 SSH 连接，再把 Agent 返回的公钥固定到节点配置；SSH host key 验证 endpoint，Node 公钥验证应用身份，两者独立保存。
- **身份锁定**：固定后再次连接会拒绝不同的节点 ID 或公钥，错误分别类似 `SSH node identity changed: expected ..., got ...` 和 `SSH node public key changed`。若 B 的 `identity.json` 被删除或更换，需要按新设备处理（移除旧节点后重新添加并确认）。
- **Grant 校验**：每次 `capability.invoke` 由 A 的 `NetworkService` 签发 60 秒有效的 Ed25519 Grant，subject 为 A 的节点 ID，resource 精确匹配 `capability:<B节点ID>/<pluginId>/<kind>/<id>`，actions 必须包含 `capability.invoke`，并限制有效期。A 通过 SSH 启动 Agent 时传入 `--trusted-issuer <A 公钥>` 和 `--trusted-subject <A 节点 ID>`；Agent 校验签发者、主题、资源、动作、签名和过期时间后才执行能力。`--allow-unsigned` 只存在于调试参数，插件固定 `allowUnsigned: false`。

## 多节点注册与去重

- 插件配置维护节点注册表，可添加多台 Windows 节点；每个节点可保存主 `SSH host` 和多个逗号分隔的 `Fallback hosts`（以及 resolved endpoints）。每台节点独立固定身份和公钥。
- 去重规则：
  - 有 `nodeId` / `expectedNodeId` 时按稳定节点 ID 去重；同一节点 ID 的重复条目会合并 endpoints 并更新字段。
  - 没有稳定 ID 时按路由 `username@host:port` 去重，用户名、主机名大小写不敏感。
  - 重复添加同一路由或同一节点 ID 会更新已有注册项（例如新名称、新地址或新工作区），而不是创建第二台节点。
  - 已注册的节点 ID 会从 `Nearby computers` 候选中隐藏。
- 移除节点：在 `Registered nodes` 点击 `Remove`，会从插件配置删除该节点并重新加载 transport；不会删除 B 上的 Agent 或 `identity.json`，也不会自动删除 B 的防火墙规则/计划任务。
- 节点离线时，注册表仍保留该条目；SSH transport 在每次重新加载时探测各节点，只有探测成功并返回 hello 的节点会进入 `execution_node_list` 和当前网络节点目录。

## 局域网发现：UDP 45874 与旧端口 45871 迁移

执行节点发现和「附近电脑与共享」是两个独立功能，使用不同的发现协议和注册表：

| 项目 | SSH 执行节点 | 附近电脑与共享（Peer） |
| --- | --- | --- |
| 作用 | 找到可通过 SSH 访问的执行节点 | 找到可以配对和共享工作区/会话的 ACP Remote 客户端 |
| 监听程序 | Windows Node Agent（`--listen`） | ACP Remote 客户端的 PeerResponder |
| UDP 端口 | **`45874`**；Beta14 客户端迁移期间也会探测旧端口 **`45871`** | `45871`，端口被占用时可能使用 `45873` |
| 广播数据 | 节点 ID、名称、平台、公钥、Windows 用户名、SSH 端口、能力清单 | Peer ID、显示名称、Peer TCP 端口、配对公告 |
| 信任方式 | SSH host key、节点公钥锁定、短期 Grant | 一次性配对码、Peer 身份、加密连接和共享授权 |
| 结果 | AI 可以调用节点能力 | 两台 ACP Remote 客户端可以共享工作区、会话和历史 |

发现流程：transport 启动时向广播地址、各网卡广播地址以及配置的 endpoint hints 发送 JSON `acp.node.discover`（含随机 nonce 和回复端口 `replyPort`），同时发往 UDP `45874` 和旧端口 `45871`。Agent 的 `--listen` 进程在 `45874`（或 `--discovery-port` 指定值）收到请求后，向请求方地址的 `replyPort` 回复 `acp.node.advertisement`，包含 nonce、节点 ID、公钥、平台、SSH 端口和能力清单。发现报文是**明文 UDP**，只用于展示和候选筛选，不会自动配对或注册；真正添加前必须通过 SSH 连接并验证/固定节点身份和公钥。

端口迁移注意事项：

- Beta14 把执行节点发现端口改为 `45874`，避免与 Peer 共享的 `45871` 冲突；A 端仍探测 `45871` 以兼容尚未重新部署的旧 Agent。
- 旧 Agent 可继续通过 SSH 工作（SSH transport 不依赖监听进程）；**建议尽快让 B 上的 Agent、计划任务、启动器和防火墙规则迁移到 `45874`**。
- 迁移方式：重新运行部署助手（会覆盖 Agent 并重建 `ACP Remote Windows Node` 任务、启动器与 `ACP Remote Node Discovery` 防火墙规则到 `45874`），或移除 B 上的旧 Agent 后由插件的 `Connect and add` 自动上传部署。需要注意：按当前插件实现，如果旧 Agent 仍在 `%USERPROFILE%\.acp-remote\windows-node-agent.mjs` 且能通过 SSH 回答 hello，点击 `Connect and add` 会直接复用并固定现有 Agent，不会触发重新上传；此时请使用部署助手强制更新（不加 `--no-service`）。
- 升级后如发现列表看不到节点，但 SSH 添加仍成功，通常只是旧监听进程仍占用 `45871`；检查 B 的防火墙规则和计划任务参数是否为 `45874`。

## 执行节点能力

当前官方 Agent 注册三项能力（`pluginId` 均为 `core.windows-node`）：

| 能力 | kind | 标题 | 风险/标记 | 行为与限制 |
| --- | --- | --- | --- | --- |
| `terminal` | `terminal.shell` | Windows PowerShell | `risk: high` | 以 PowerShell（`-NoLogo -NoProfile -NonInteractive -Command`）执行命令，**工作目录**限制在节点 workspace 内，返回 `exitCode`、`stdout`、`stderr`；默认超时 60 秒，允许 1 秒–600 秒，超时后用 `taskkill /T /F` 结束进程树。注意 PowerShell 命令本身不是操作系统沙箱，仍可访问当前 Windows 用户有权限的路径 |
| `storage` | `storage.workspace` | Windows workspace | `risk: medium` | 支持 `list`、`read`、`write`；路径必须是 workspace 内路径；读取 UTF-8 文本上限 2 MiB，写入内容上限 8 MiB，写入时自动创建父目录 |
| `render` | `document.render` | Document renderer | `artifact: true` | 只接受 Agent 配置的 renderer profile；输入/输出路径限制在 workspace 内；输出文件存在时返回 `artifact` 元数据（`path`、`name`、`size`、`sha256`） |

Agent 的 `capabilityList()` 生成上述能力目录。局域网公告中的能力只用于展示和候选筛选；Controller 只会把节点已注册且通过授权校验的能力暴露给 AI，真正执行前还会校验 SSH 通道、节点身份、公钥和 Grant。

## 受控文档渲染

`document.render` 只允许模型选择 **renderer profile**，不能把任意 PowerShell 塞进 renderer 命令模板：

- Agent 从环境变量 `ACP_REMOTE_NODE_RENDERERS` 读取 JSON 对象，键是 profile 名，值形如 `{ "command": "固定 PowerShell 命令模板", "timeoutMs": 120000 }`。`execution_node_render` 未传 `profile` 时使用 `default`。
- 命令模板中的 `{input}` 和 `{output}` 会分别替换为已做单引号转义的 Windows 绝对路径；命令在 workspace 根目录下通过 PowerShell 执行。示例（仅用于验证渲染闭环，不是真实格式转换）：

```json
{
  "default": {
    "command": "Copy-Item -LiteralPath '{input}' -Destination '{output}' -Force",
    "timeoutMs": 30000
  }
}
```

实际使用时，把 `command` 换成 B 上固定安装的 Office、LibreOffice、Typst 或 PDF 工具命令，并确保它在 `{output}` 路径生成结果；`execution_node_render` 的 `inputPath`、`outputPath`（默认 `render-output`）都必须是 workspace 内路径，且 `outputPath` 应与实际输出文件一致，否则返回的 `artifact` 为 `null`。模型不能修改 profile 的命令，只能选择已配置的 profile 名。

配置方式：

- 当前没有 renderer profile 的图形设置界面；需要在 B 上以环境变量配置 Agent 进程。对自动部署的计划任务/启动器，建议把 `ACP_REMOTE_NODE_RENDERERS` 写入 Windows 用户环境变量（JSON 单行或转义后的字符串）后注销重新登录或重启 Agent，确保新进程继承。
- 部署脚本本身不会设置渲染器环境变量；部署后需自行配置。也可以在手动启动 Agent 时设置环境变量做验证。
- 不在 B 上配置任何 profile 时，`document.render` 能力仍会出现在能力列表中，但调用会失败并提示 `Renderer profile is not configured: <profile>`。
- 输入文件可以先通过 `execution_node_write_file` 从 A 写入 B 的 workspace，再调用 `execution_node_render`；渲染结果当前只以元数据形式返回，文件仍留在 B 的 workspace。

## 安全建议

- **保护 `identity.json`**：它包含节点私钥。不要复制、提交或通过不安全渠道传输；删除后节点身份会变化，需要重新确认。
- **核对 SSH 主机密钥**：首次添加前用可信渠道核对 B 的主机密钥指纹，并写入受信任的 `known_hosts`。插件连接强制 `StrictHostKeyChecking=yes`，不要为了省事关闭校验或全局接受未知主机密钥。
- **只在可信局域网使用**：发现使用明文 UDP，节点注册和 Grant 校验保护能力调用，但网络层仍可能被嗅探或干扰；不要把 Windows OpenSSH 无防护地暴露到公网，使用强密钥、限制来源地址和最小权限账户。
- **固定 renderer profile**：只把固定、可信的转换命令写进 `ACP_REMOTE_NODE_RENDERERS`，不要在模板中使用来自模型或环境的未转义输入；模型只能选择 profile 名，这是有意设计的边界。
- **最小工作区权限**：给节点配置独立工作区，不要指向包含凭据或系统文件的敏感目录；任务完成后可清理工作区输出。`terminal.shell` 风险为 high，其工作目录虽限制在 workspace 内，但 PowerShell 本身仍以当前 Windows 用户权限运行、可访问工作区外文件，不能把节点工作区当作操作系统沙箱；建议使用低权限 Windows 账户，不需要时从插件移除节点注册并停止 B 上的 Agent 进程/计划任务；更细的能力级授权属于后续计划（当前默认三项能力均注册）。
- **保持 `allowUnsigned: false`**：不要使用 `--allow-unsigned` 或在配置中开启未签名调用；它只用于调试。
- **防火墙范围**：部署脚本创建的 UDP `45874` 规则允许所有网络配置文件（域/专用/公用）；如条件允许，手动收窄为仅专用网络或指定远端地址。仅通过 SSH 使用节点时可以禁用发现监听。
- **更新与移除**：移除插件节点不会清理 B 上的 Agent 文件、计划任务、启动器或防火墙规则；不再使用时请在 B 上手动删除这些内容并移除对应 SSH 授权。
- **检查授权范围**：当前 `terminal.shell`、`storage.workspace`、`document.render` 能力会对通过身份校验的可信本地会话开放；不要在不受信任的 Harness/会话中启用执行节点。

## 故障排查

| 现象 | 可能原因与处理 |
| --- | --- |
| `Connect and add` 报 SSH 错误 / `Host key verification failed` | B 的主机密钥不在 A 的 known_hosts，或主机密钥变化。先在 A 上核对并写入 `known_hosts`（使用系统 `ssh` 或 `ssh-keyscan`），确认 `Known-hosts file` 指向正确文件；不要关闭主机密钥校验 |
| 提示 SSH 连接成功但 Windows Agent 未就绪 | B 上没有 Node.js、`node` 不在 OpenSSH 会话的 PATH 中、默认 shell 限制命令，或 `%USERPROFILE%\.acp-remote\windows-node-agent.mjs` 不存在/不可执行。先手动运行部署助手并加 `--dry-run` 检查路径；或在 B 上直接执行 `node <agent> --hello` 排查 |
| 自动部署失败（权限/计划任务/防火墙） | B 账号无权限创建计划任务或防火墙规则。使用管理员会话或调整策略后重试；也可手动运行 `deploy-windows-node.mjs ... --no-service` 只上传 Agent，再点击 `Connect and add` 探测已有 Agent。发现监听需要另行手动启动 `node <agent> --listen --discovery-port 45874`（或配置登录启动） |
| `SSH node identity changed: expected ..., got ...` 或 `SSH node public key changed` | B 的 `identity.json` 被删除/替换，或 host 指向了另一台机器。确认 B 是否为预期设备：若确实重装了节点，在 `Registered nodes` 移除旧条目后重新添加并确认；若不是，检查 SSH 地址和是否有其他人改动身份文件 |
| 保存后显示 `Identity will be pinned after the first successful connection` | 首次添加时 transport 未发现有效 Agent 或未拿到稳定身份。重试 `Connect and add`，并检查上面的 SSH/Node 日志；成功后应显示 `Pinned identity p_...` |
| `execution_node_render` 报 `Renderer profile is not configured: ...` | B 的 Agent 进程没有继承 `ACP_REMOTE_NODE_RENDERERS`，或 profile 名不匹配（默认是 `default`）。在 B 的用户环境变量中设置后重启 Agent/重新登录；检查 JSON 语法；`ACP_REMOTE_NODE_RENDERERS` JSON 无效时 Agent 会在 stderr 记录 `Ignoring invalid ACP_REMOTE_NODE_RENDERERS JSON` |
| 文件读写报 `Path is outside the node workspace` 或 `The workspace root is not a file` | 请求路径解析后越出配置的 workspace 根目录，或试图把根目录当文件。使用相对路径并确认 `Windows workspace` 路径正确；默认工作区是 `%USERPROFILE%\ACP Remote Workspace` |
| 文件读写报 `File is too large to read/write` | 读取 UTF-8 文件超过 2 MiB 或写入内容超过 8 MiB。拆分文件或改用其他传输方式（当前原型没有二进制/大文件传输） |
| PowerShell 命令超时或报 `Node RPC timed out` | Agent 侧命令受 `timeoutMs` 限制（默认 60 秒，最长 600 秒），超时会强杀进程树；当前 NetworkService 的 Node RPC 默认响应超时为 10 秒，长耗时命令可能在 RPC 层先超时并断开本次调用，请在当前 Beta14 中避免长时间任务或拆分执行 |
| 附近电脑列表看不到节点 | 确认 B 的 Agent 以 `--listen` 运行且监听 UDP `45874`；检查 Windows 防火墙是否允许入站 UDP `45874`；确认 A、B 在同一可广播局域网（某些企业 Wi-Fi/AP 隔离会阻止广播）。发现失败不影响通过 SSH 手动添加，只要 SSH host 可达即可 |
| 节点已在注册表但 `execution_node_list` 不包含它 | transport 当前未探测成功（SSH 不通、Node 缺失、公钥不匹配等）。检查 A 的插件日志或传输日志中的 `SSH node <name> unavailable: ...`，确认网络与 B 上 Agent 可用后重新加载/添加节点 |
| 重复添加产生困惑 | 同一节点 ID 或同一 `用户名@主机:端口`（大小写不敏感）会更新既有条目；如确实要更换身份，请先移除旧条目再重新添加。 |

## 当前边界与后续计划

Beta14 已完成并验证的闭环：

- A 上本地 Harness 通过 `acp_remote` MCP 看到 `execution_node_*` 语义化工具，并与 `local_*` 工具共存；
- 官方 SSH 节点插件支持多节点注册、稳定 Node ID/公钥锁定、SSH host key 校验、fallback endpoint、局域网 UDP 发现（45874 + 旧端口 45871 探测）和自动上传 Agent；
- Windows Node Agent 支持 PowerShell、工作区文件读写和受控 renderer profile，A 侧校验 Grant，B 侧执行并返回结果。

当前未完成 / 已知限制：

- **仅本地会话可用**：执行节点目前只对本机会话（`localhost` Host 的会话）开放；SSH 远程 Host 上的会话不能调用执行节点，会提示「Execution nodes are available to local conversations only」。
- **Artifact 数据面**：渲染结果只返回路径、大小、SHA-256 等元数据；尚不支持 artifact 上传下载、持久 `artifactId`、二进制文件读写或自动把结果拉回 A 的预览组件。渲染输出留在 B 上。
- **异步任务与进度**：没有流式进度、取消、排队、重试、幂等键、任务状态查询和持久审计；调用是同步 RPC，当前 RPC 默认超时为 10 秒。
- **健康检查**：没有节点健康探测、负载/资源指标或自动重连恢复 UI；节点可用性依赖每次 transport 重新加载时的 SSH 探测。
- **renderer profile 管理**：只能通过环境变量 `ACP_REMOTE_NODE_RENDERERS` 配置，没有设置界面，也不支持在添加节点时由 UI 填写。
- **Node 类型**：当前官方实现针对 Windows 执行节点；架构中的 Linux 编译节点、GPU 推理节点、云端存储节点、通用 placement 调度和节点管理页尚未落地。
- **安全模型**：插件是可信代码，`permissions` 仅展示；没有插件签名/审核、细粒度能力授权 UI 或按节点 scope 的策略；当前三项能力默认全部注册，`terminal.shell` 为高风险能力。完整讨论见 [MCP 与多节点网络](./execution-network.md)与[安全与权限](./security.md)。

相关页面：[新用户入门](./getting-started.md) · [SSH 远程服务器](./remote-ssh.md) · [附近电脑共享](./peer-sharing.md) · [插件市场与常用插件](./plugins.md) · [升级到 Beta14](./upgrading.md) · [故障排查](./troubleshooting.md) · [常见问题](./faq.md)
