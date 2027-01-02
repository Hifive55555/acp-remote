# MCP 与多节点网络（Beta14 进阶）

> 状态：Beta14 实验特性，当前完成的是以 Windows 执行节点为主的垂直切片。本文兼顾「现在可以怎么用」与「底层对象模型怎么设计」，所有尚未实现的部分会明确标注，避免把规划当成现有能力。

ACP Remote 正在从「本机 + 远程 Host」演进为 AI Execution Fabric：AI 会话仍可以运行在本机，但每次工具调用由会话绑定和授权策略决定在哪台机器执行。Beta14 的核心变化是：

- 每个会话可注入 `acp_remote` MCP 服务，让本机工具与执行节点工具在同一会话中共存；
- 引入 Node、Capability、Binding、Invocation、Artifact 五个网络对象模型；
- 通过 SSH transport 和短期的签名 Grant，把 AI 的工具调用安全地转发到 Windows 执行节点。

只想按步骤接入 Windows 节点，请看 [Windows 执行节点](./windows-node.md)；想了解附近电脑共享，请看[附近电脑共享](./peer-sharing.md)。

## 当前可用的闭环

```text
本机 Harness 会话（A）
  → acp_remote MCP 工具（name: acp_remote，本机回环 HTTP）
  → Host 把 bridge.nodeList / bridge.nodeInvoke RPC 发回电脑 A
  → Controller 的节点桥接路由
  → NetworkService（会话绑定 / 能力解析 / Grant 签发 / 审计入口）
  → SSH transport（official.ssh-node-transport，按需通过 SSH 启动 Agent）
  → Windows Node Agent（B，NDJSON stdio）
  → PowerShell / 工作区文件读写 / renderer profile
  → 结果沿原路返回；渲染输出留在 B，当前只回传元数据
```

典型例子：

1. 在电脑 A 的本地会话里让 AI 处理一份本机文档；
2. AI 用 `local_read_file` 读取 A 上的文档；
3. 用 `execution_node_write_file` 写入 Windows 节点 B 的工作区；
4. 用 `execution_node_render` 按 B 上配置的 renderer profile 渲染；
5. 当前版本返回渲染命令结果和输出文件的路径、大小、SHA-256 等元数据；自动下载并预览 PDF 的 artifact 数据面在后续切片中。

**当前限制**：执行节点工具只对**本机会话**（`localhost` Host 上的会话）开放，SSH 远程 Host 上的会话不会获得 `execution_node_*` 工具，调用节点能力也会被拒绝。本机会话创建时会自动同时启用本机桥接与节点桥接，客户端目前没有单独的「启用执行节点」开关。

## `acp_remote` MCP 服务

### 服务如何注入会话

Host 在 `session.create` / 恢复会话时，如果会话需要桥接，会在 `127.0.0.1` 上启动本机回环 HTTP 服务，并把以下 MCP 配置放进 ACP 的 `mcpServers` 参数：

```json
{
  "type": "http",
  "name": "acp_remote",
  "url": "http://127.0.0.1:<随机端口>/mcp/<bridgeId>",
  "headers": []
}
```

- `<bridgeId>` 是 `b-<uuid>` 形式的随机 ID，只对应本会话；Host 关闭会话时撤销该 ID，之后请求返回 404，尚未完成的桥接 RPC 立即失败。
- 只接受 `POST`；`GET` 返回 405；`DELETE` 用于终止 MCP Streamable HTTP 会话并撤销 `bridgeId`，返回 200。
- 请求体上限 4 MiB，超出返回 413；JSON 解析失败返回 400 与 JSON-RPC `-32700`；支持 JSON 数组批量请求，通知不返回响应体。
- Host 同时最多有 256 个待处理的客户端桥接 RPC，超过时拒绝新请求；监听失败不会缓存，下次创建会话会重试。
- 服务没有 `resources` 和 `prompts`（返回空列表）；不声明 `tools.listChanged`。

支持的 MCP 方法：`initialize`（回显请求的 `protocolVersion`，缺省 `2025-06-18`）、`ping`、`tools/list`、`resources/list`、`prompts/list`、`logging/setLevel`、`tools/call`。未知方法返回 JSON-RPC `-32601`。

### 工具平面模式与当前映射

Host 为每个 `bridgeId` 记录一个工具平面模式（`bridge.modes`）：

| 模式 | 暴露的工具 | 说明 |
| --- | --- | --- |
| `local` | `local_shell`、`local_read_file`、`local_write_file`、`local_list_dir` | 工具转发到电脑 A 执行 |
| `execution_node` | `execution_node_list`、`execution_node_shell`、`execution_node_read_file`、`execution_node_write_file`、`execution_node_render` | 只暴露执行节点工具 |
| `both` | 上述两组工具 | 本机工具与执行节点工具在同一会话共存 |

当前控制器创建会话时的实际映射：

- **本机会话**（`localhost` Host）：`clientBridge: true` 且 `nodeBridge: true` → 模式为 `both`，同时暴露 `local_*` 与 `execution_node_*`。
- **SSH 远程会话**：只可能启用客户端桥接（工作区文件在 A 且环境允许 A 工具时）→ 模式为 `local`；不会启用节点桥接。远程会话调用节点会被 Controller 拒绝，并返回「执行节点目前只对本机会话开放」。

工具调用结果由 Host 包装为 MCP `content: [{ type: "text", text }]` 与 `isError`；对象结果会序列化成 JSON 文本。工具是否触发审批由 Harness 的权限模式和工具审批设置决定，`acp_remote` 本身不替代 Harness 的审批界面。

### 工具清单

| 工具 | 主要参数 | 执行位置与行为 |
| --- | --- | --- |
| `local_shell` | `command`，`timeoutMs?` | 在 A 上以会话工作区为当前目录执行 shell（Linux 使用 `bash -lc`，Windows 使用 PowerShell）；默认超时 60 秒，范围 1 秒–600 秒 |
| `local_read_file` | `path`，`offset?`，`limit?` | 读取 A 工作区内的 UTF-8 文本文件；相对路径基于工作区，支持行偏移和行数 |
| `local_write_file` | `path`，`content` | 写入/创建 A 工作区内的 UTF-8 文本文件 |
| `local_list_dir` | `path?` | 列出 A 工作区目录（默认 `.`），返回名称和是否目录 |
| `execution_node_list` | 无 | 列出当前可用的执行节点，返回节点 ID、名称、平台、enabled、能力清单（含 `capability`、`risk`、`artifact`、`streaming` 等字段） |
| `execution_node_shell` | `nodeId`，`command`，`cwd?`，`timeoutMs?` | 以指定节点 workspace 内的 `cwd` 运行 PowerShell 命令（能力 `core.windows-node/terminal/terminal.shell`）；默认超时 60 秒，参数范围 1 秒–600 秒。工作目录受限，但 PowerShell 不是操作系统沙箱，命令仍可访问该 Windows 用户有权限的其他路径 |
| `execution_node_read_file` | `nodeId`，`path` | 读取指定节点 workspace 内的 UTF-8 文件（`core.windows-node/storage/storage.workspace`，上限 2 MiB） |
| `execution_node_write_file` | `nodeId`，`path`，`content` | 写入指定节点 workspace 内的 UTF-8 文件（上限 8 MiB） |
| `execution_node_render` | `nodeId`，`profile?`，`inputPath`，`outputPath?`，`timeoutMs?` | 在指定节点上用 renderer profile 渲染文档（`core.windows-node/render/document.render`）；默认超时 120 秒，参数范围 1 秒–600 秒 |

本机文件工具会检查符号链接解析后的路径，越出工作区会被拒绝；节点侧文件工具同样拒绝解析到节点 workspace 之外的路径。节点侧 `execution_node_shell` 的 `cwd` 也限制在节点 workspace 内。

## 五个核心对象

| 对象 | 设计含义 | 当前实现状态 |
| --- | --- | --- |
| **Node** | 具有稳定应用身份的边缘节点：Ed25519 公钥派生 `p_...` ID；网络地址（endpoint）可轮换；记录名称、平台、公钥、endpoints、能力目录和健康状态 | 已实现：Windows Agent 持久化身份，官方 SSH 插件注册多节点、fallback endpoint、节点公钥固定；健康状态目前为空，没有健康检查 |
| **Capability** | 节点提供的带版本能力合同；规划包含输入输出 schema、权限 scope、副作用等级、流式/制品能力和资源限制 | 部分实现：当前为 `id/kind/title/description/version/risk/artifact` 描述符，Windows Agent 注册 PowerShell、工作区存储、文档渲染三项；完整 schema、scope 与授权策略尚未实现 |
| **Binding** | 把会话槽位绑定到节点能力；设计建议使用 `renderer`、`storage`、`terminal` 等稳定槽位名，模型调用稳定工具，不直接理解节点 | 部分实现：会话首次调用节点时自动创建 Network Session 并写入槽位；槽位名为 `node_<节点ID后16位>_<能力id>`（截断 64 字符），当前没有绑定 UI；NetworkService 另有 placement 插件规划能力，但 Windows 垂直切片直接自动绑定 |
| **Invocation** | 记录一次能力调用的主体、会话、回合、工具调用、Grant、目标节点、状态、耗时和输出制品；规划支持排队、进度、取消、重试、幂等键和审计 | 最小实现：每次调用是同步的 `capability.invoke` RPC 请求/响应，带调用上下文和短期 Grant；没有持久化 Invocation 记录、队列、流式进度、取消、重试或审计查询 |
| **Artifact** | 文档和渲染结果不塞进 JSON RPC；控制面只传 artifact 引用，数据面用 SFTP 或分块通道传文件；规划字段有 `artifactId`、`sha256`、`mime`、`size`、`name` | 元数据雏形：渲染结果在响应中返回 `{ path, name, size, sha256 }` 形式的 `artifact`（文件不存在时为 `null`）；没有持久 `artifactId`、上传/下载数据面或自动预览回传 |

补充说明：

- **Node 记录字段**：设计中的节点记录包含 `id`、`name`、`platform`、`publicKey`、`endpoints`（`kind: "ssh"` 的 host/port/user/hostKey）、`capabilities`、`health`。当前 Windows 流程把节点 ID 和公钥保存在 `official.ssh-node-transport` 的插件配置中，SSH host key 由 A 的 OpenSSH `known_hosts` 校验，endpoint fallback 由插件记录；节点目录由 `NetworkService.nodes()` 汇总，并排除本机自己的节点 ID。
- **Capability 风险等级**：Agent 声明 `terminal.shell` 为 `risk: "high"`，`storage.workspace` 为 `risk: "medium"`，`document.render` 带 `artifact: true`。架构目标要求通用 shell 作为高风险能力单独授权，渲染优先走受控 profile，避免模型直接构造任意 PowerShell。
- **Binding 的两种路径**：NetworkService 提供 `planBinding` 调用 Placement 插件并 `applyBinding` 落库；但 Windows 执行节点目前走 Controller 的简化路径：验证目标节点能力后直接用 `applyBinding` 写入单个自动槽位，不依赖 placement 插件，也没有让模型在多个节点间自动选择的调度器。
- **Invocation 边界**：`invokeCapability` 每次签发新 Grant，经 transport 通道发出 `{ type: "capability.invoke", capability, resource, payload, context }`。请求超时由 RPC 层控制（默认 10 秒，Controller 可传 `timeoutMs`，但当前 Host 的节点桥接调用未把工具的超时参数传到 RPC 顶层）；因此虽然工具和 Agent 支持更长 `timeoutMs`，长耗时调用仍可能先收到 `Node RPC timed out`。

## 三层网络结构

| 平面 | 职责 | 当前实现组件 |
| --- | --- | --- |
| **Trust and Transport Plane**（信任与传输层） | 提供节点间的设备身份、加密通道、节点目录和传输认证；传输不定义会话业务 | 本机/Peer Ed25519 身份与 `TrustService`；官方 SSH transport 插件（`official.ssh-node-transport`）；独立二进制的 transport worker；局域网发现 UDP `45874`（并探测旧端口 `45871`）；Peer 共享与网关 provider 也属于传输层 |
| **Resource and Capability Plane**（资源与能力层） | 节点能力注册、授权与调用；每次调用校验目标节点、能力合同、主体、资源、scope 和有效期 | `NetworkService`、`TrustService`、`electron/lib/node-network/`、Node Agent 能力清单、`network-sessions.json` 会话绑定、短期 Grant 签发与校验；插件 API 提供 `ctx.network` / `ctx.trust` / `ctx.sessions` / `ctx.transports` / `ctx.capabilities` / `ctx.placements` |
| **Session and Tool Plane**（会话与工具层） | 把真实 ACP 会话绑定到网络会话，通过 MCP 注入会话级节点工具，把工具请求路由回 Controller 再调度到节点 | `host/host.mjs` 的 `acp_remote` MCP 服务、Controller 的 `bridge.nodeList` / `bridge.nodeInvoke` 路由、本地会话的 `nodeBridge` 平面、`mcpServers` 注入 |

内核与插件的分工（Beta10 起的设计）：

| 内核负责 | 插件负责 |
| --- | --- |
| 本机 Ed25519 身份私钥、节点 ID、受限签名；Grant 的验证、撤销、过期和强制点；会话/消息/审批/会话绑定与审计；能力注册与调用 | 传输拓扑、目录发现、网关/Hub/P2P/中继实现；账号、租户、团队策略并翻译成 Grant；会话放置/调度策略；存储、执行、计算、终端等节点能力实现；声明式 UI 与插件配置 |

插件仍是可信代码模型；`permissions` 声明目前只展示，不构成安全沙箱。

## 调用链：从一次工具调用到节点执行

以本机会话调用 `execution_node_write_file` / `execution_node_shell` 为例：

1. **会话注入**：本地会话创建时 Controller 调 Host 的 `session.create`，传入 `clientBridge: true` 和 `nodeBridge: true`。Host 为会话启动 `acp_remote` MCP 端点，模式为 `both`，并在 `session/new` 的 `mcpServers` 中提供回环 URL。
2. **工具发现**：Harness 初始化后调用 MCP `tools/list`，看到 `local_*` 和 `execution_node_*` 共 9 个工具。模型先调用 `execution_node_list`。
3. **列出节点**：Host 的 `runExecutionNodeTool` 通过 `callClient("bridge.nodeList", { bridgeId })` 发回电脑 A。Controller 的 `listExecutionNodes(conversation)` 确认 `conversation.local === true`，从 `this.network.nodes()` 排除本机节点并返回节点 ID、名称、平台、enabled 和能力清单。
4. **发起调用**：模型调用 `execution_node_shell` 等工具时，Host 把参数映射为能力引用（如 `{ pluginId: "core.windows-node", id: "terminal", kind: "terminal.shell" }`）和请求载荷，通过 `bridge.nodeInvoke` 发回 A；Host 侧 `callClient` 的等待时间按工具类型和 `timeoutMs` 设置上限（shell 为工具超时 + 15 秒，render 同理，读/写/列表为 30 秒）。
5. **Controller 校验与绑定**：`invokeNodeCapabilityForConversation` 再次确认会话是本机会话，检查 `nodeId` 和 `capability` 字段、节点存在且不是本机、节点能力清单包含该能力且节点未标记离线。然后获取或惰性创建会话的 `networkSessionId`（`s_<随机 hex>`），把槽位 `node_<节点ID后16位>_<能力id>` 写入 Network Session 绑定（版本递增并持久化），最后调用 `NetworkService.invokeCapability`。
6. **NetworkService 授权**：`invokeCapability` 校验 `session.invoke` 权限（本机节点是本地操作者，直接通过；远端主体必须持有有效 Grant），解析目标节点和能力。目标节点是远程节点时，读取节点能力描述生成资源名 `capability:<节点ID>/<pluginId>/<kind>/<id>`，签发 60 秒有效的 Ed25519 Grant：
   - `subject` 是调用方节点（当前 A 的本机节点 ID）；
   - `resource` 精确到目标节点和能力的 `pluginId/kind/id`；
   - `actions` 仅包含 `capability.invoke`；
   - `constraints` 包含 `expiresAt`（60 秒后）、`sessionId`、`targetNodeId`；
   - Grant 不落盘（`store: false`），发送给目标节点的调用上下文里携带该 Grant。
7. **SSH transport**：`rpcCall(node.id, message)` 打开 `kind: "node-rpc"` 的传输通道，`official.ssh-node-transport` 按节点注册信息（节点 ID 对应上次成功 endpoint，或按 fallback 顺序）启动系统 `ssh`，在 B 上执行 `node <agentPath> --state <statePath> --workspace <workspace> --trusted-issuer <A公钥> --trusted-subject <A节点ID>`；SSH stdio 与 Agent 的 NDJSON 协议双向转发。目标节点可用局域网发现和 resolved endpoint 记忆来更新候选地址，但不会改变已绑定的节点身份。
8. **Agent 校验并执行**：Agent 读取/生成持久化身份，收到 `capability.invoke` 后确认：
   - 能力引用存在于自身 `capabilityList()`；
   - `resource` 与自身节点 ID 和该能力完全匹配；
   - Grant 的 `issuerPub` 等于 `--trusted-issuer`（A 的公钥）；
   - Grant 的 `subject` 等于 `--trusted-subject`（A 的节点 ID）；
   - Grant 的 `actions` 包含 `capability.invoke`，`issuedAt` 合法，`expiresAt` 未过期，Ed25519 签名在规范化 JSON 上有效。
   校验通过后在 workspace 内执行 PowerShell/文件/渲染操作，并把结果作为 `result` 行写回 stdout。
9. **结果返回**：Host 的 `rpcCall` 读取一行 NDJSON 结果，Controller 把结果返回给 Host，Host 包装成 MCP `content: [{ type: "text", text }]` 返回给模型，`isError` 表示失败；失败信息沿原通道以文字返回。
10. **生命周期**：会话关闭、Host 退出或删除对话时，Host 撤销对应 `bridgeId` 并让挂起 RPC 失败；Network Session 与绑定保留在 A 的应用状态中供后续继续使用。SSH transport 的按需子进程随通道关闭而退出。

### 信任与授权模型

- **默认拒绝**：只有本地节点可以直接操作本地资源；远端节点必须携带由可信签发者签发的有效 Grant。`TrustService` 维护受信签发者、已签发 Grant 与撤销列表；节点 ID 必须与公钥派生值匹配。
- **本地身份**：应用的本机节点身份来自 `peerStore.identity`（Ed25519），私钥不暴露给插件；传输认证可通过 `ctx.network.signTransportChallenge()` 请求核心做域分离签名，插件不接触私钥。
- **短期 Grant 而非长期凭证**：执行节点调用每次签发 60 秒 Grant，不持久化；即使泄露，有效窗口也很短。当前远端 Agent 只校验签名、签发者、主题、资源、动作和过期时间，**不接收撤销列表**；撤销/刷新机制与持久 Grant 仍是后续工作。
- **Peer 共享也复用同一套信任路径**：`NetworkService.authorizePeerAction()` 把配对关系里的 `shareMode` 与 `approve` 策略临时翻译为签名 Grant（资源 `peer-share:<peerId>`，动作如 `conversation.read/write`、`workspace.read`、`session.approve` 等），经 `TrustService.authorize()` 校验；对用户而言仍是原有的配对与共享设置，不暴露团队/角色管理。
- **信任状态存储**：`TrustService` 状态保存在应用状态目录的 `network-trust.json`，Network Session 绑定保存在 `network-sessions.json`（权限 `0600`）。

## 节点发现与 Peer 共享的区别

执行节点发现与「附近电脑与共享」是两个独立系统，使用不同的协议、端口、信任方式和注册表：

| 维度 | SSH 执行节点 | 附近电脑与共享（Peer） |
| --- | --- | --- |
| 目的 | 找到可通过 SSH 访问的执行节点，让 AI 调用节点能力 | 找到可配对和共享工作区/会话的另一台 ACP Remote 客户端 |
| 发现与端口 | Windows Node Agent 监听 UDP `45874`；Beta14 A 同时探测旧端口 `45871` | 客户端 PeerResponder 监听 UDP `45871`（占用时可能使用 `45873`） |
| 信任 | SSH host key、节点公钥锁定、每次调用的短期 Grant | 一次性配对码、Peer 身份、加密连接和按方向的共享授权 |
| 数据与操作 | 节点 ID、公钥、能力清单；PowerShell/文件/渲染 | Peer ID、显示名、共享工作区、会话与历史 |
| 自动配对 | 不自动配对；发现只产生候选，添加时仍需 SSH 验证 | 需要用户输入/确认一次性配对码 |
| 结果 | AI 在会话中调用 `execution_node_*` 工具 | 两台客户端共享工作区、会话与消息 |

两套发现协议使用不同端口，避免同一台电脑同时运行 Node Agent 和 ACP Remote 客户端时互相抢占端口；执行节点发现不会把另一台 ACP Remote 注册为 SSH 节点，Peer 共享也不会把对方加入执行节点目录。详见 [Windows 执行节点](./windows-node.md)与[附近电脑共享](./peer-sharing.md)。

## 当前实现边界

### 已实现

- `acp_remote` 本机回环 MCP 服务及 `local_*` / `execution_node_*` 工具；工具平面 `local` / `execution_node` / `both` 模式；本机会话自动同时启用两个平面。
- Controller 的 `bridge.nodeList` / `bridge.nodeInvoke` 路由、会话 `networkSessionId` 与槽位自动绑定、Network Session/绑定的持久化。
- `TrustService` 的节点身份、Grant 签发/验证/撤销、传输挑战签名；NetworkService 的节点目录、能力目录、通道与 `capability.invoke`。
- 官方 SSH 节点插件：多节点注册、Stable Node ID 与公钥固定、SSH host key 校验、fallback endpoint、局域网发现与旧端口探测、自动上传 Agent 与部署助手。
- Windows Node Agent 的 PowerShell、工作区文件读写和受控渲染（Grant 校验、workspace 路径约束、输入输出限制）。
- 独立二进制 transport worker（4 字节长度前缀 + 二进制通道帧），内置网关 provider 与 Peer 共享接入复用 NetworkService 通道。

### 尚未实现或仅原型

| 方向 | 当前缺口 |
| --- | --- |
| 会话范围 | 执行节点只开放给本机会话；SSH 远程 Host 会话不能调用；没有 UI 开关（本机会话自动启用） |
| 节点管理与调度 | 没有节点管理页、健康检查、指标、会话 binding UI、自动 placement 选择多节点；Windows 流程单节点手动指定 `nodeId` |
| Artifact 数据面 | 没有 artifact 上传/下载、持久 `artifactId`、SFTP/分块传输、自动回传预览；渲染结果文件留在 B |
| 异步与可观测性 | 没有任务排队、流式进度、取消、重试、幂等键、持久 Invocation 记录和审计查询；同步 RPC 在当前实现下有默认 10 秒超时 |
| 能力类型 | 只有 Windows 的 PowerShell/存储/渲染三项；架构中的 Linux 编译节点、GPU 推理节点、云端存储节点、`compute.tool` 等仍是设计或内存原型，未接入真实执行 |
| 授权与安全 | 没有细粒度 scope/副作用授权 UI、团队/角色/租户管理、撤销列表向远端节点分发、持久 Grant、插件签名/审核；`permissions` 仍是声明式，传输和节点插件属于可信代码；遗留的普通插件 `ctx.transports` 兼容路径仍走 JSON/base64 |
| Renderer 管理 | renderer profile 只能通过 B 上的 `ACP_REMOTE_NODE_RENDERERS` 环境变量配置，没有设置页或部署时注入 |
| 其他平台 | Android 的 transport worker 分支尚需真机验证网关/二进制帧/前后台切换；Web/Android 的 SSH 与桥接路径仍在演进 |

### 后续演进路线

结合节点网络架构与可插拔网络设计文档，下一步按垂直切片推进：

1. 完善 SSH Node transport 与 endpoint registry（多节点、fallback、稳定身份已在 Beta14 落地，继续补齐部署与运维体验）。
2. 完成 A 到 B 的 artifact 上传/下载数据面与持久 `artifactId`，让渲染结果可回到 A 预览。
3. 在 B 上落地真实 Office/LibreOffice/Typst 等 renderer profile 配置与验证。
4. 增加任务状态、流式输出、取消、重试与持久审计；把 Invocation 记录化。
5. 增加 Node 管理页、健康状态、会话 binding UI 和可选的自动调度/placement。
6. 设计 Agent SDK、能力输入输出 schema、插件签名、更细粒度权限和远程 Grant 撤销/刷新机制。
7. 扩展更多节点类型（Linux 编译、GPU 推理、云端存储等）与团队/租户网关场景。

## 实用检查清单与排查

- [ ] **确认会话类型**：只有本机会话会暴露 `execution_node_*`；SSH 远程会话里看不到这些工具是当前设计边界，不是故障。
- [ ] **确认节点已注册且在线**：在「设置 → 插件 → 已安装 → SSH edge-node transport → 设置」检查 `Registered nodes` 是否显示 `Pinned identity p_...`；离线或探测失败的节点不会出现在 `execution_node_list`。
- [ ] **确认节点工作区与 renderer profile**：节点文件工具只能访问配置的 workspace；渲染前确认 B 上已安装实际转换工具并正确设置 `ACP_REMOTE_NODE_RENDERERS`。
- [ ] **不要超时硬等**：长耗时 PowerShell/渲染在当前原型中可能触发 RPC 层超时；先拆小任务或缩短命令验证链路。
- [ ] **核对身份变化**：出现 `SSH node identity changed` 或 `SSH node public key changed` 时，先确认 B 的 `identity.json` 是否被删除、替换，或 SSH 地址是否指向了另一台机器；不要盲目重试或关闭校验。
- [ ] **检查 Grant/信任错误**：若返回 `Capability grant issuer is not trusted`、`Capability grant has expired`、`Capability grant signature is invalid` 等，通常是系统时间偏差、SSH 启动参数未带上正确的 A 公钥/节点 ID，或节点身份与 A 注册表不一致；检查两端时间同步与节点配置，必要时移除节点重新添加。
- [ ] **安全边界**：执行节点会以当前 Windows 用户权限运行 PowerShell，`document.render` 也执行固定的 renderer 命令；只在自己的可信局域网、可信 Harness 会话和受控 workspace 中使用。完整安全建议见[安全与权限](./security.md)。

常见错误含义：

| 错误信息 | 含义 |
| --- | --- |
| `Execution nodes are available to local conversations only` | 会话不是本机会话，当前不开放执行节点 |
| `Execution node not found` / `Execution node is offline` | 节点不在当前节点目录、被标记离线，或未通过 SSH 探测 |
| `Capability is not served by this execution node` | 目标节点能力清单不包含请求的 `pluginId/id/kind` |
| `Node bridge is not enabled` | 会话没有启用节点桥接（或宿主为旧版本/远程 Host） |
| `Renderer profile is not configured: <name>` | B 上未配置对应 renderer profile |
| `Path is outside the node workspace` | 文件输入/输出或 shell 工作目录越出节点 workspace |
| `Node RPC timed out: <nodeId>` | 节点 RPC 超时（当前默认 10 秒，或调用指定的 RPC 超时） |
| `SSH node is not discovered: <nodeId>` / `Target node is unreachable` | SSH transport 当前没有该节点的可用探测结果 |

相关页面：[Windows 执行节点](./windows-node.md) · [SSH 远程服务器](./remote-ssh.md) · [插件市场与常用插件](./plugins.md) · [附近电脑共享](./peer-sharing.md) · [核心概念](./concepts.md) · [安全与权限](./security.md) · [升级到 Beta14](./upgrading.md) · [故障排查](./troubleshooting.md)
