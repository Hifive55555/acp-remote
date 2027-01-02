# 局域网对等协同（Peer Collaboration）
> 跨网络访问和 Android 客户端见[远程网关](peer-gateway.md)。本篇中的同一局域网限制适用于直接连接。

> 状态：MVP，对等协议 `peerProtocol: 1`（对称双工），实现位于 `electron/lib/peer/`。Host 协议仍为 v2，不因对等协同改变。
> 相关文档：[README](../README.md) · [客户端 ↔ Host 协议](protocol.md) · [Windows 使用指南](windows.md)

局域网对等协同让同一局域网里的两台电脑直接配合：**每台电脑都可以共享本机的工作区与会话来让别人访问，也可以访问对方共享的工作区与会话**——看工作区与会话记录、收实时事件、继续发消息、按授权审批工具调用。配对关系是对称的：一次配对之后，A→B 与 B→A 两个方向可以同时存在，各自有独立的 TCP 连接、握手、会话密钥、连接状态、断开与审批策略。会话记录、工作区文件和凭据始终留在**被访问的那台电脑**（或其连接的服务器 S）上，访问方只是在线镜像和远端操作入口。

> 术语：本文的 **A / B** 只表示“某条连接”的发起方与监听方，不固定谁共享、谁访问；同一对电脑在两条连接里的角色正好互换。旧单向设计里的“所有者 C / 客人 A”措辞只保留在 §7.1 的迁移说明与 §10.4 的历史记录中。

## 1. 场景与目标

典型场景：同事的电脑 B 上有一个正在进行的 DSH 对话（工作区在 B，或 B 通过 SSH 连到服务器 S、工作区在 S），你在自己的电脑 A 上接着往下做，但不想复制代码，也不想把 B 的 SSH 密钥和 API Key 弄到自己机器上；同时 B 的同事也能访问你 A 上共享的工作区。双方在同一个局域网里，都开启「允许配对与连接」并完成一次配对即可。

第一版目标：

- **双向对等**：每台电脑都可以独立“被访问”（运行 `PeerServer`，共享本机工作区）和“访问对方”（运行 `PeerClient`，镜像对方工作区）。配对一次，两个方向各自独立建立、独立同步、独立断开。
- **记录归被访问方**：被访问电脑的 `state.json` 与 `conversations/<id>.jsonl` 是唯一事实来源；访问方只在内存里保存在线镜像，不落盘。
- **数据不动**：不复制工作区文件；文件只在被访问方电脑（或其连接的服务器 S）。访问方不接触对方的 SSH 密钥、API Key 与 Harness 进程。
- **每方向独立策略**：每台电脑自己的 `shareMode` 与 `approve` 只约束“别人访问我”，不影响“我访问别人”。可以一个方向只读、另一方向照常继续；一个方向的审批委托不影响另一方向。
- **显式、可撤销**：默认不监听、不广播；每台电脑显式开启监听、逐个确认配对；可随时改共享模式或审批方式、按方向断开，或取消配对（任一侧取消都会清理双方的信任、连接与镜像）。
- **照常用自己的服务器**：每台电脑的对等连接独立于它自己与服务器的连接（各自仍只有单 active 服务器），也不占用对方与服务器的连接。
- **平滑升级**：旧 `peers.json` 里带 `role` 的记录在加载时迁移为对称的监听端点记录，不需要重新配对（细节见 §7.1）。

## 2. 非目标（第一版不做）

- **不做移交/接管**：访问方不能把会话所有权搬到自己的电脑；每个方向都是“就地访问”——A 访问 B 时操作在 B（或 B 的服务器）上执行，B 访问 A 时在 A 上执行。被访问方退出、切服务器或断网时，该方向的共享就断开，访问方不能离线继续。
- **不做离线队列**：某方向断线期间不能经该方向发消息；重连后重新拉取目录与历史。
- **不做文件同步/复制/写入**：访问方可以只读浏览与预览对方共享工作区的文件（右侧栏的代码 / Markdown / PDF 预览），但不会复制文件到本机、不能修改或新建文件，也不提供自己的文件给对方 Harness 用。
- **不做按工作区/按会话的授权**：`shareMode` 与 `approve` 是每台电脑对某台已配对电脑的全局策略，不能只共享某个工作区或只允许操作某个会话。
- **局域网直连不做多 active peer / 多跳 mesh / NAT 穿透 / mDNS / TLS 证书**：原局域网通道的发现用 UDP 广播探测 + 单播应答。

## 3. 架构

```
A 的电脑（本机）                                      B 的电脑（对方）
┌────────────────────────────────────────────────┐   ┌────────────────────────────────────────────────┐
│ React UI（「我的工作区」/「共享工作区」/        │   │ React UI（同一套界面）                         │
│   附近电脑：我访问对方 / 对方访问我）           │   │                                                │
│   ↕ IPC (preload.cjs / main.mjs)               │   │   ↕ IPC                                        │
│ Controller (electron/lib/controller)           │   │ Controller                                     │
│   ├─ PeerClient ─── A→B 加密 TCP ──────────────┼───┼──▶ PeerServer（处理 A 的请求）                 │
│   ├─ PeerServer ◀── B→A 加密 TCP ──────────────┼───┼─── PeerClient（访问 A）                        │
│   └─ HostAgent（A 自己的服务器，独立）         │   │   └─ HostAgent（B 自己的服务器，独立）         │
│                                                │   │       ↕ ssh stdio（Host 协议 v2，不改）         │
│                                                │   │       host/host.mjs（零依赖）                  │
│                                                │   │           ↕ ACP / MCP                          │
│                                                │   │       Harness（B 本机或 B 连接的服务器 S）     │
└────────────────────────────────────────────────┘   └────────────────────────────────────────────────┘
```

- **每台电脑都可以同时是服务端和客户端**：`PeerServer`（`peer-gateway.mjs`）负责接受配对与连入、处理对方发来的请求；`PeerClient`（`peer-client.mjs`）负责拨号、配对、发送请求和接收事件。两者共享同一套 `peer-controller.mjs` 处理器与同一份 `PeerStore`（身份、token、设置、已配对记录）。
- **配对最多两条独立连接**：A→B 由 A 的 `PeerClient` 连 B 的 `PeerServer`，B→A 由 B 的 `PeerClient` 连 A 的 `PeerServer`。每条连接各自做 `hello` 握手、各自派生会话密钥与帧序号、各自断开/暂停自动重连。“我访问对方”的共享目录与镜像来自本机 `PeerClient` 这条连接；“对方访问我”的状态来自本机 `PeerServer` 上的入站会话。是否真正双向取决于双方是否都有监听端点（见 §5.2、§9）。
- **请求由被访问方执行**：对方发来的 `session.prompt`/`session.cancel`/`session.permissionReply`/`session.setOption`/`conversation.create` 由被访问方的 `peer-controller` 调用它自己 `Controller` 的对应方法——被访问方本地界面和访问方走同一套权威实现；Host 推来的 `session.event`/`session.permission`/`session.exited` 再由被访问方广播给当前连入的访问方。
- **Host 不改**：`host/host.mjs` 仍是 Host 协议 v2、单客户端，不监听网络端口；对等协同完全在各端客户端进程内完成。
- **桥接 RPC 归被访问方**：`acp_remote` 桥接只按工作区归属执行——工作区在被访问方本机时由被访问方执行，在其连接的服务器 S 上时沿用现有挂载/桥接逻辑；访问方从不执行桥接 RPC，也收不到对方的密钥。
- **链路独立**：每台电脑的 `PeerClient` 连对方的 `PeerServer`，不占用它与自身服务器的 SSH 连接；一台电脑可以同时连着自己的服务器、访问对方、被对方访问。

## 4. 共享工作区、镜像与两方向视图

### 4.1 共享的单位是工作区

每台电脑“共享什么”由它自己的 `peerWorkspaces()` 从本机会话元数据即时归组算出（**不是持久化实体**）：本机会话键为 `local|<workspaceLocal>`（机器显示“本机”）；远程会话键为 `<profileId>|<路径>`（`filesSide=B` 取 `workspaceRemote`，否则取 `workspaceLocal`；机器显示该端连接的主机名）。即**同一台机器上的同一个工作区路径归为一组**，跨机器同名路径不合并。组 id 为 `ws_<sha1(键) 前 10 位>`，名称为路径 basename，带 `conversationCount`。每台电脑自己的侧边栏也按同样的键把对话分成可折叠的工作区组。

每台电脑自己的共享设置（`peers.json` 的 `settings`，只约束“别人访问本机”）：

| 字段 | 含义 |
| --- | --- |
| `enabled` | 是否启动对等监听（允许配对与连接）。默认 `false`；关闭只影响别人连入本机，不影响本机访问其他电脑 |
| `discoverable` | 是否应答局域网 UDP 探测；默认 `false` |
| `shareMode` | `off`（不共享，目录为空）/ `read`（只读）/ `continue`（可继续）；默认 `off`。开启监听（`enabled=true`）时若仍为 `off` 会自动规范为 `continue`，即“打开允许配对与连接”就等于共享，`off` 只表示没有在监听 |
| `port` | 监听 TCP 端口，默认 `45872`；被占用时自动改用临时端口并写回设置 |
| `discoveryPort` | 发现 UDP 端口，默认 `45871`（一般无需改） |
| `name` | 本机显示名，默认主机名 |

共享模式效果（都只作用在“别人访问本机”的连接上，不影响本机访问别人）：`off` 时 `catalog.pull` 返回空、`conversation.history`/`attach`/`workspace.list`/`workspace.read` 返回 `EPERM`、`session.prompt`/`cancel`/`setOption`/`conversation.create` 返回 `EPERM`；`read` 可看工作区清单、会话摘要与历史、收事件、`attach`、只读浏览并预览工作区文件，但 `prompt`/`cancel`/`setOption`/`create`/`permissionReply`/`questionReply` 都被本机以 `EPERM` 拒绝，访问方输入框与相关控件禁用；`continue` 在 `read` 基础上可发消息、取消回合、改选项、在本机授权时审批和回答提问，并可在共享工作区新建会话。所有写操作（`prompt`/`cancel`/`setOption`/`create`/`permissionReply`/`questionReply`）都在监听方处理函数内再校验一次 `shareMode` 与会话存在，不依赖访问方 UI 禁用。
界面上的“允许被发现”“允许配对与连接”“只读/可继续”都是**点选即保存**（无需再点“保存”）；只有显示名需要单独保存。旧版本留下的 `enabled=true` + `shareMode="off"` 状态在加载时会自动升级为 `continue`，避免配对后看到空工作区。关闭“允许配对与连接”会停止监听并断开现有入站连接，但配对记录与 token 保留；重新打开后已配对电脑可再次连入（或由其 `autoConnectPeers`/手动重连）。

> “只读”允许**只读浏览**对方共享工作区的文件：访问方右侧的“文件预览”栏通过 `workspace.list` / `workspace.read` 读取目录与文本/PDF 内容并做代码、Markdown、PDF 预览，但不会复制到本机，也不能写入。路径限制在被访问方的工作区目录内（含符号链接检查），超出范围会被拒绝。

**工具审批与提问归属（每方向独立）**：每台电脑对自己的每个已配对 peer 各存一份 `approve`，只控制“对方访问我”时的互动：默认 `approve:"owner"` 由本机确认；在「附近电脑」里把该 peer 改成“对方可审批工具”（`approve:"peer"`）后，对方访问本机时可直接批准/拒绝本机上的工具请求，并代本机回答 Agent 的提问，分别经 `session.permissionReply` 回到本机的 `replyPermission`、经 `session.questionReply` 回到本机的 `replyQuestion` 再回 Host。本机可随时改回，并始终保留在自己界面取消回合的权利（对方的取消也经本机的 `cancelTurn` 执行）。本机访问对方时的审批/回答权由**对方**的设置决定，本机只能在“我访问对方”区块看到只读徽标（“本机可审批工具 / 审批由对方确认”），不能在本机修改。审批与回答来源**没有**独立审计日志；访问方发的消息在被访问方记录里就是一条普通用户消息（协议不带 actor）。

### 4.2 镜像、侧边栏与两方向视图

每台电脑的 `Controller` 对自己连接的每个 peer（“我访问对方”方向）依次调用 `peer.info`、`catalog.pull`，再对每个会话调用 `conversation.history`，在内存里维护 `sharedConversations`（id 形如 `peer:<peerId>:<对方会话 id>`）。**这份镜像不写入本机 `state.json` 或 jsonl**；重启或重连后重新拉取。`sharedConversations` 只来自“我访问对方”方向，`shared.online` 也反映该方向是否在线；“对方访问我”方向不产生本机镜像（对方看到的镜像在对方机器上）。

侧边栏顶部是「附近电脑」入口，下面依次是「我的工作区」与「共享工作区」（有来自对方的共享会话时才显示）：

- **附近电脑**：显示 `x/y 台已连接`，其中在线按 `online = outgoing.online || incoming.online` 计算——任一方向在线即计入（卡片里两个方向分别显示）。
- **我的工作区**：本机自己的对话，按工作区分组（本机 `local|路径`；远程 `profileId|路径`；组标题为目录名，右侧显示机器标签），可折叠；组内按更新时间倒序。
- **共享工作区**：来自本机所访问的 peer 的共享会话，按 `peerId + workspaceId` 分组；组头显示工作区名、`对方名称 · 共享`、会话数，并带 `只读`/`可继续` 徽标；离线组另显示 `离线`。

共享会话的交互规则：

- **不能在本机删除**：标题栏删除按钮替换为提示图标，`deleteConversation` 对 `peer:` 前缀直接拒绝（“共享会话由对方电脑管理，不能在这里删除”）；对方删除会话后，本机经 `catalog.changed` 刷新时移除镜像。
- **只读**：输入框禁用并提示“该共享工作区为只读模式，不能发送消息继续对话”。
- **离线**：显示“对方电脑（X）当前离线，共享会话暂时无法使用”；已缓存历史仍可看；本机内存 runtime 与待处理权限清空；重连后重新拉取。
- **审批**：默认由对方确认，此时本机权限卡片按钮禁用并提示“等待对方电脑确认工具请求（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）”；对方把本机设为“对方可审批工具”后本机才能操作。
- **运行态**：对方电脑上的会话正在执行回合时，本机镜像同步为 `running:true` / `status:"running"`，输入框禁用；回合结束后恢复。本机改选项、审批等操作若与对方本机的操作竞争，由对方的 `Controller` 权威串行处理（例如重复 prompt 返回 `EBUSY`）。
- 状态由 `publicSharedConversation` 计算（`online`、`readOnly`、`canApprove`），随快照下发界面。

“已配对的电脑”卡片把同一台 peer 拆成两个方向区块：

- **我访问对方**（本机 PeerClient → 对方 PeerServer）：状态 `同步中…` / `在线` / `已断开`（手动断开或对方要求断开后暂停自动重连）/ `离线`；在线时显示对方的共享模式徽标（`只读` / `可继续` / `未共享`）与审批徽标（`本机可审批工具` / `审批由对方确认`）、对方上连的 Host 主机名、可用 Harness 数与 `地址:端口`；失败时显示错误原因；操作有**断开**、**新建共享会话**（仅在线）、**重新连接**（离线/已断开时）；自动重连暂停时显示提示。
- **对方访问我**（对方 PeerClient → 本机 PeerServer）：`在线` / `离线`、对方连入时的来源地址、本机共享模式；**审批切换**按钮（`由我确认工具` ↔ `对方可审批工具`）；在线时**断开**，离线时**重新连接**。
- 底部**取消配对**：结束双方的配对关系，清理两个方向的连接与本机镜像（见 §5.3）。

## 5. 配对与发现

### 5.1 发现（UDP，零依赖）

- 每台要被扫描到的电脑打开“允许配对与连接”后监听 TCP；再打开“允许被发现”后，`PeerResponder` 在 UDP `45871` 上监听并只应答探测。任一已配对或未配对的电脑都可以发起扫描。
- 点“扫描”时 `scanPeers()` 才发探测：向 `255.255.255.255`、`127.0.0.1` 及每块非内部 IPv4 网卡的定向广播地址发 `probe`，**同时**对本机所在的 /24（或更小）IPv4 子网做一次**单播扫描**（跳过自身地址、网络地址、广播地址；/16 及更大网段与 169.254.* 不扫，最多 254 个目标），所有目标在 0 ms 与 350 ms 各一次，收集 1.5 秒内的单播 `announce`，忽略自身 `peerId`；两个实例在同一台电脑上也能经 `127.0.0.1` 互相发现。
  - 单播扫描是兜底：实测在默认启用了有状态防火墙的 Linux 扫描端上，广播探测的单播应答可能被丢弃（应答源地址是对方单播地址，而连接跟踪记录的是广播目标地址）；对每个主机单独发单播探测后应答稳定到达。广播仍保留，兼容不响应单播探测的实现。
  - 探测会按 `planProbeBatches()` 分摊到少量 UDP socket 上（每个最多 64 个探测、最多 8 个 socket）。单个 UDP socket 的默认发送缓冲只有约 208 KiB，发往尚无 ARP 表项的主机的数据报会先排队等 ARP；把整段 /24 × 2 个端口（500+ 探测）从一个 socket 一次发出会把发送队列撑满，排在后面的高地址主机（例如 `10.x.x.214`）的探测会被延迟数秒或被丢弃，表现为“同一 /24 内能 ping 通、单独探测有应答，但扫描总是发现不了”。拆成多个 socket 后每个发送队列都远低于上限，`10.x.x.214` 这类靠后的地址也能稳定发现。
- **默认不监听、不广播**；**手动地址兜底**：发现不到时在“手动配对”填对方的 `地址` + `端口`（默认 `45872`）直接进入配对。配对后记录的 `address` 与 `listen`（对方公告的监听端点）会保存下来，之后重连不再依赖发现。扫描到的公告先对已配对电脑的 `identityPub` 校验 Ed25519 签名；**只有验签通过的公告**才会刷新该记录的地址与监听端点（对方换端口或刚打开共享时不必重新配对，见 §5.3），未验签/伪造的公告只进入界面的“发现的电脑”展示、不落盘。扫描入口有互斥与 3 秒冷却；应答方对每个来源做令牌桶限速（默认每秒 20 个探测、突发 40 个）并丢弃超过 2 KiB 的数据报。

### 5.2 配对流程

1. **双方准备（推荐都开）**：两台电脑各自打开「附近电脑与共享」，打开“允许配对与连接”（要被扫描到还需“允许被发现”）。开启即共享（默认“可继续”；想只读可在“共享模式”里点“只读”），点选即保存。只开一台监听也能配对，但只有“监听方被访问”这一个方向能建立（见 §9）。
2. **一方发起**：在任一台电脑上扫描后点对方的“配对”，或手动填地址+端口点“配对”。发起方连到对方的 TCP 端口发 `pair.begin`，其中带发起方自己的 `listen` 公告；被配对方生成 **6 位配对码**（120 秒有效），显示在“配对请求”里，同时显示发起方名称、地址；它的 `pair.challenge` 带回自己的 `listen` 公告。
3. **被配对方确认**：核对后点**允许**（也可“拒绝”，发起方收 `EREJECTED`）；点允许前提交配对码会得到 `EPAIR_PENDING`。
4. **发起方输入配对码**：输入屏幕上的 6 位码并“确认配对”。被配对方校验通过后保存发起方的信任记录（含随机 token、发起方地址与 `listen`），并在 `pair.accepted` 里把 token 与自身身份用配对密钥加密封装给发起方；发起方解密校验后保存对方记录（含对方 `listen`；旧版对方不带 `listen` 时回退为刚拨通的端口）。配对连接随后关闭。
5. **配对即连接、双方自动建立**：发起方确认配对码后，`confirmPeerPair` 立即用新 token 发起 `hello` 握手（带发起方的 `listen`，见 §6.4）并拉取对方 `peer.info`/`catalog.pull`/`conversation.history`，返回 `{peerId, peerName, connected, connectError}`。对方 `PeerServer` 在 `hello` 成功后登记发起方的 `listen`；若发起方也在监听，对方会**自动回连**（看到对方也在监听就拨回去）。因此：
   - **双方都监听**：一次配对自动建立 A→B 与 B→A 两条连接，双方各自自动同步对方共享的工作区与会话历史到本机的“共享工作区”，**不需要再点“连接”，也不需要逐个手动同步**。
   - **只有被配对方监听（发起方未开监听）**：只建立发起方→对方这一条连接；对方卡片上“我访问对方”离线、“对方访问我”在线。发起方之后打开监听时，对端可由 `peer.endpoint` 公告、再次扫描到它或对方重新连入来补上反向连接。
   - **发起方自动连接失败**（例如对端刚退出或网络抖动）：配对仍有效，返回 `connected:false` 与 `connectError`，界面提示并保留“重新连接”按钮。
   - 应用启动时 `autoConnectPeers()` 会清空暂停状态，并对所有已配对且记录里有可用监听端点（或旧版地址/端口）的 peer 尽力自动重连；每次 `connected` 事件都会触发一次自动同步（`refreshPeer` 会合并并发调用）。启动尝试只做一轮；之后**出站连接意外断开**（非手动断开/非 `detached`/未取消配对）会自动重连，延迟从 2 秒起按指数退避（上限 30 秒），连接成功后清零。`manual`/`detached` 暂停、取消配对或应用退出会取消已排队的重连。自动回连（`maybeAutoReverse`）有 5 秒冷却，避免重复的 `peer.endpoint` 公告引发拨号风暴。

配对码由用户经可信渠道传递；被配对方的“允许”是必要步骤，拒绝或 120 秒超时则失败。监听方待处理配对最多 16 个，同一来源地址最多 4 个；配对码错误累计 5 次会作废该配对请求并关闭配对连接（防暴力枚举 6 位码）。配对连接在超时、取消、校验失败时都会清理定时器、等待者与 socket。

### 5.3 按方向断开、暂停、重新连接与取消配对

- **“我访问对方”断开**（点该方向“断开”，或网络断开）：只结束本机到对方的出站连接，并把该方向的自动重连标为暂停（原因 `manual`）。本机访问对方的共享会话变离线、输入禁用、已缓存历史仍可见；对方“对方访问我”显示离线，但配对与对方访问本机的连接不受影响。点该方向的“重新连接”或重启应用后恢复；暂停期间对方发来的 `peer.reconnect` 不会解除本机的手动暂停（尊重本机用户的选择）。
- **“对方访问我”断开**（点该方向“断开”）：`disconnectIncomingPeer` 只结束对方连入本机的入站会话，先发 `peer.detached` 再关连接；对方收到后把它“我访问对方”的自动重连标为暂停（原因 `detached`），不删除配对与信任。本机访问对方的方向不受影响，配对仍在。对方点自己的“重新连接”即可恢复；本机点“对方访问我”的“重新连接”（`reconnectIncomingPeer`）会先清掉本机出站方向的暂停并确保本机能连到对方，再请对方回连（`peer.reconnect`）；若对方用户曾手动暂停它访问本机的方向（`manual`），则尊重该选择，返回 `connected:false`（界面提示对方尚未连回）；`detached` 暂停可被显式的 `peer.reconnect` 解除。
- **按方向独立**：断开、暂停与重连都只作用于对应方向；配对关系、另一方向连接、两端的监听设置与共享模式都不变。`断开` 也不是撤销——被断开的方向恢复后仍使用同一配对信任（见 §7.4）。
- **取消配对（任一侧）**：删除本机信任记录，关闭两个方向；在仍可达的连接上发送 `peer.revoked`（本机有对方入站会话时由 `kickPeer` 发给对方；本机有到对方的出站连接时在该连接上直接发事件）。对端收到后清掉该 peer 的信任记录、双向连接与共享会话镜像，并提示“对方已取消配对”。若对端当时完全离线（哪条连接都不通），对端的旧记录仍在，之后重连会被 `ENOTRUSTED` 拒绝，需重新配对。取消配对不改双方的“允许配对与连接”设置，也不删除任何本地会话记录。
- **改审批方式**：`setPeerApprove(peerId, approve)` 在任一侧都可用，改的是“对方访问我”方向对这台电脑的审批策略；立即生效并给正在连入本机的对方发 `catalog.changed`，对方刷新后它的 `outgoing.approve`/`canApprove` 更新。另一方向的审批策略不受影响。
- **改共享模式/显示名**：切换共享模式或保存显示名后立即向当前连入的对方广播 `catalog.changed`；对方刷新后目录与只读/可继续状态随之变化。本机访问对方的方向不受影响。
- **监听端点变化**：开启/关闭“允许配对与连接”，或监听端口因占用变成临时端口时，本机向已连接的对方发送 `peer.endpoint` 公告（出站连接上以请求发送，入站会话上以事件发送）；对方更新本机记录的 `listen` 与镜像端口 `port`，并在需要时自动回连。未连接的已配对电脑收不到这次公告，等下次连入、再次扫描到本机或通过 `hello` 握手时更新。

### 5.4 防火墙与 AP 隔离排错

- **双工要求**：每台要被对方连入（或要让双向自动连接）的电脑都需要放行入站 TCP 监听端口（默认 `45872`，以设置里显示的“监听端口”为准；被占用时会换临时端口）与（开启发现时的）入站 UDP `45871`。旧单向设计只需共享方放行；现在**双方都监听时两台都要放行入站**，只访问对方、不被对方访问的一台只需出站。
- **监听方（被访问，可任一侧）**：放行入站 TCP `45872` 与（开启发现时的）入站 UDP `45871`；若 UDP 45871 无法绑定（被占用或被系统保留），响应端会自动改用 UDP 45873，扫描端会同时探测 45871 与 45873。Windows 首次监听会弹防火墙提示，勾选“专用网络”；Linux 用 `ufw`/`firewalld` 等放行对应端口或网段。监听地址是 `0.0.0.0`（所有网卡），目前不能只绑某一块网卡。
- **连接方（访问，可任一侧）**：出站 TCP 到对方监听端口；扫描时向 UDP `45871` 发探测并从临时 UDP 端口收单播应答（出站一般无需额外放行）。如果这台电脑也要被对方访问，还要按上一条放行入站。
- **Windows 实测补充**：若当前 WLAN 被 Windows 识别为“公用网络”，首次弹窗即使允许也可能不生效——实测入站 TCP 被静默丢弃，必须显式加规则（`New-NetFirewallRule -DisplayName "ACP Remote Peer TCP" -Direction Inbound -Protocol TCP -LocalPort 45872 -Profile Any -Action Allow` 与 UDP `45871` 同理）；更稳妥的做法是把该 Wi-Fi 设为“专用网络”。Windows 扫描端需先启用 `SO_BROADCAST` 才能向 `255.255.255.255` 发包（`peer-discovery.mjs` 在 bind 后调用 `setBroadcast(true)`；在 Linux 上该调用必须在 bind 之后，否则报 `EBADF`）。**发现端口被占用/保留**：Windows 上 UDP 45871 可能被系统保留（`bind` 返回 `EACCES`）；此时响应端自动改用 UDP 45873（`discoveryPort + 2`），扫描端会同时探测 45871 与 45873，无需手动改配置。
- **扫不到/连不上**常见原因：对方没打开“允许被发现”或“允许配对与连接”；路由器/AP 开启客户端隔离或两端不在同一子网/VLAN；**任一侧**防火墙拦了 UDP 发现或入站 TCP（双工时两台都要查）；睡眠/切网后地址变化；监听端口被占用后换了临时端口或监听端口被另一实例占用。手动填地址可绕过发现；排错可先用 `127.0.0.1` 在同机双实例验证。已配对记录的地址/监听端口变化时：只要还能收到对方的 `peer.endpoint` 公告、对方重新连入、或再次扫描到对方，记录会自动更新；若这些都做不到（例如对方离线后换了地址/端口，或旧版对端），可重新扫描或用新地址/端口重新配对，或让对端先连入。

## 6. 协议（peerProtocol: 1）

对等协议与 Host 协议完全独立：另一套版本号、独立的 TCP 连接、另一套加密与帧格式；Host 协议仍为 v2（见 [docs/protocol.md](protocol.md) §9）。实现以 `electron/lib/peer/*.mjs` 为准。

对称双工**没有升版本号**：`peerProtocol` 仍为 `1`，新增的 `listen` 字段、`peer.endpoint` / `peer.reconnect` 方法与 `peer.detached` / `peer.endpoint` 事件都是向后兼容的增量。同一对已配对电脑之间可以同时有两条方向相反的独立 TCP 连接（A→B 与 B→A），每条连接各自做下列握手、各自维护密钥/序号/状态。为描述单条连接，本节把**连接发起方**记为 A（客户端），**监听方**记为 B（服务端）；两条连接里 A/B 的角色相反。每条连接里由监听方 B 实现应用层请求处理、向 A 发事件；`peer.revoked` 与 `peer.endpoint` 也可由任一侧在对应连接上发出（见 §6.7）。

### 6.1 传输与分帧

- TCP 默认端口 `45872`（`PEER_DEFAULT_PORT`），发现用 UDP `45871`（`PEER_DISCOVERY_PORT`）；两者存在 `peers.json` 的 `settings.port`/`settings.discoveryPort` 里，界面只读显示实际监听端口，不提供修改端口或发现端口的入口。
- 一帧 = 一行 UTF-8 JSON + `\n`；单帧上限 8 MiB。接收端**先按行拆分再逐行**判断长度（同一块里的多个小帧不会被累计误判），超长的未结束行达到上限即报错断开；解析失败忽略。发送端在组帧前检查大小，加密消息明文上限约 `3/4 × 8 MiB`（留出 base64 与信封开销），超限抛出 `PeerError(ETOOBIG)` 而不会让对端断开；`sendEncrypted`/`request` 失败返回错误、不消耗序号。`peerProtocol: 1`，握手 magic `acp-peer/1`。
- 一条 TCP 连接分两阶段：**明文阶段**只允许 `pair.*` 与 `hello` 握手消息；收到加密后的 `hello.ok` 后切入**加密记录层**。明文阶段收到未知消息直接忽略。
- 连接上可同时有多个未完成请求，靠自增整数 `id` 对应；客户端默认请求超时 30 秒（`session.prompt`、`conversation.create` 等在调用处放宽到 31 分钟/120 秒）。
- 同一对电脑的两条连接（A→B 与 B→A）各自握手、各自派生会话密钥、各自维护 `seq`，互不复用密钥或序号；断开一条不影响另一条。

### 6.2 发现帧（UDP，明文，仅局域网）

| 消息 | 字段 | 说明 |
| --- | --- | --- |
| `probe` | `t:"probe"`, `v:1`, `nonce` | 扫描方（任一侧）向广播地址与 `127.0.0.1` 发送 |
| `announce` | `t:"announce"`, `v:1`, `peerId`, `name`, `hostname`, `platform`, `port`, `nonce`, `expiresAt` | 开启“允许被发现”的电脑仅对探测做单播应答，`nonce` 原样回带；`expiresAt = now + 15000` |

### 6.3 配对（明文 JSON 行）

| 消息 | 方向 | 字段 | 说明 |
| --- | --- | --- | --- |
| `pair.begin` | 发起方→监听方 | `v`, `pairingId`, `identityPub`, `name`, `platform`, `ephPub`, `listen?` | 发起配对；`identityPub` 为发起方的 Ed25519 公钥（SPKI/base64）；`listen` 是发起方的监听端点公告 `{enabled, port}`（未监听时 `enabled:false`） |
| `pair.challenge` | 监听方→发起方 | `v`, `pairingId`, `peerId`, `name`, `platform`, `identityPub`, `ephPub`, `listen?`, `expiresAt` | 监听方生成 6 位配对码并登记待确认请求（120 秒）；`listen` 是监听方自己的监听端点公告 |
| `pair.confirm` | 发起方→监听方 | `pairingId`, `proof` | 发起方输入配对码后提交；`proof = HMAC-SHA256(pairKey, "confirm:<pairingId>:<code>")` |
| `pair.accepted` | 监听方→发起方 | `data` | 用 `pairKey` 以 AES-256-GCM 封装的载荷（AAD `acp-peer/pair-accepted`）：`{token, peerId, name, platform, identityPub, proof}`，其中 `proof = HMAC-SHA256(pairKey, "accepted:<pairingId>:<code>")`；`listen` 已由 `pair.challenge` 带过，不在载荷内 |
| `pair.error` | 双向 | `code`, `message` | 错误码：`EINVAL`/`EBUSY`/`EPAIR_EXPIRED`/`EPAIR_PENDING`/`EBADCODE`/`EREJECTED` |

密钥：`pairKey = HKDF-SHA256(X25519(ephA, ephB), salt=pairingId, info="acp-peer/pair")`（`ephA` 为发起方临时公钥，`ephB` 为监听方临时公钥）。监听方只有在用户点“允许”且 `proof` 正确后才生成 token（32 字节随机，base64url）并保存 peer；发起方校验 `pair.accepted` 的 `proof` 与 `identityPub` 后保存同一 token。

监听端记录发起方的 `listen`（来自 `pair.begin`；旧版发起方不带则存 `{enabled:false, port:0}`），发起方记录监听方的 `listen`（来自 `pair.challenge`；旧版监听方不带则回退为 `{enabled:true, port:<刚拨通的端口>}`）；两边同时把监听端口镜像到记录的 `port` 字段（`address` 仍保存对方地址/连入来源）。配对连接在 `pair.accepted` 发出后关闭，随后各自用新 token 做 §6.4 的握手。

### 6.4 重连握手（明文 → 加密）

```
发起方 A（访问方）                      监听方 B（被访问方）
│ hello {v, peerId, identityPub, ephPub, nonce, listen?} ──▶ │ 校验已配对且 identityPub 一致
│ ◀── hello.challenge {v, peerId, identityPub, ephPub, nonce, sig} │ sig = Ed25519(transcript)
│ 验证签名/身份，算 sessionKey 与方向密钥            │
│ hello.auth {proof, sig} ─────────────────────────▶ │ proof = HMAC(sessionKey, "auth:<transcript>:<token>")
│                                                    │ sig = Ed25519(transcript)
│ ◀── 加密 hello.ok {v, proof, self, features}       │ proof = HMAC(sessionKey, "ok:<transcript>:<token>")
│ 验证 proof 后进入加密记录层                        │
```

- `transcript = "acp-peer/1|hello|aPeerId|bPeerId|aEphPub|bEphPub|aNonce|bNonce"`（`a` 为连接发起方，`b` 为监听方）。
- `shared = X25519(ephA, ephB)`；`sessionKey = HKDF-SHA256(shared, salt="<aNonce>|<bNonce>", info="acp-peer/session")`；方向密钥 `c2s`/`s2c` 分别由 `HKDF-SHA256(sessionKey, salt="c2s"/"s2c", info="acp-peer/record")` 派生。
- **监听端点随握手更新**：`hello` 携带发起方的 `listen`；监听方在 `hello.auth` 通过后把它写入发起方记录，并据此决定是否**自动回连**（发起方在监听且本机尚未连到发起方时拨回去）；`hello.ok.self` 携带监听方自己的 `listen`（`{peerId, name, platform, listen?}`），发起方收到后刷新对方记录的 `listen`。因此即使一方中途换了端口或刚打开监听，下一次握手/公告就能对齐端点。
- 错误：`hello.error {code, message}`，`EPROTO`（版本不符）、`ENOTRUSTED`（未配对或身份公钥不符）、`EINVAL`、`EAUTH`（proof/签名错误）；发起方在 `hello.challenge` 身份与配对记录不一致时报 `EIDENTITY_CHANGED`。
- `hello.ok.features` 当前为 `["catalog","attach","host-share","duplex","heartbeat"]`；客户端记录这些值。若对方也声明 `heartbeat`，发起方每 15 秒发送加密 `{t:"ping"}`、监听方回 `{t:"pong"}`，超过 45 秒未收到任何入站帧会销毁连接；监听方对声明了 `heartbeat` 的会话同样启用空闲超时。旧端不声明 `heartbeat`，退化为仅靠 SSH/TCP 本身（本协议不经过 SSH，故仅靠 TCP 行为）与用户手动重连，不做主动心跳。
- **旧/新混用**：旧版对端忽略未知字段（`listen`、`self.listen`、`features` 里的 `duplex`），也不会在配对/握手里带 `listen`；它不认识 `peer.endpoint`/`peer.reconnect`（返回 `ENOTFOUND`，新端忽略）与 `peer.detached`/`peer.endpoint` 事件（旧端忽略不认识的 evt）。结果是**退化为旧单向行为**：只有知道对方端点的一侧能拨号，旧端不会自动回连，取消配对也只能单侧清理。升级一侧即可，不需要同时升级两端，也不需要重新配对（旧记录迁移见 §7.1）。同一 `peerId` 在同一方向重连会替换旧连接；相反方向是独立会话，互不替换。

### 6.5 加密记录层

- 每帧为 `{"n": <序号>, "d": "<base64>"}`；`n` 每条连接、每个方向各自从 1 严格递增；`d = base64(nonce12 || AES-256-GCM(ciphertext) || tag16)`，AAD 为 `"<dir>:<seq>"`（`c2s`/`s2c`）。
- 序号不连续、解密失败或帧格式错误会立即销毁连接。
- 内部消息：`{t:"req", id, method, params}` → `{t:"res", id, result}` 或 `{t:"res", id, error:{code,message}}`；`{t:"evt", method, params}`；`{t:"ping"}`/`{t:"pong"}`（心跳，见 §6.4）；`{t:"bye"}`（两端都可发；明文阶段收到 `bye` 也会结束连接）。响应若超过明文上限，监听方改发 `ETOOBIG` 错误响应而不是静默断开。

### 6.6 应用层方法

所有方法由**连接的监听方**（被访问方）实现；未知方法返回 `ENOTFOUND`（新方法在旧对端上即如此，调用方忽略）。错误码：`ENOENT`/`EPERM`/`EINVAL`/`EBUSY`/`EUNSUPPORTED`/`EINTERNAL`/`ENOTRUSTED`（另有传输层 `EDISCONNECTED`/`ETIMEDOUT` 等）。

| 方法 | 参数 | 结果 | 权限与行为 |
| --- | --- | --- | --- |
| `peer.info` | — | `{peerId, name, platform, shareMode, approve, hostName, harnesses, workspaces}` | 监听方的显示名、共享模式、对**当前访问方**的审批策略（`approve`）、当前 Host 的 `hostName`/`harnesses`（id/kind/name/available）、共享工作区列表 |
| `peer.endpoint` | `{listen}` | `{ok:true}` | 访问方公告自己的监听端点 `{enabled, port}`；监听方更新对方记录的 `listen` 与镜像 `port`，若对方在监听且本机尚未连到对方则自动回连；未配对 → `ENOTRUSTED` |
| `peer.reconnect` | — | `{ok:true}` | 访问方请监听方主动连回自己（用于监听方界面“对方访问我 → 重新连接”）；监听方按 `force` 处理自动回连：可解除 `detached` 暂停，但尊重 `manual` 暂停；未配对 → `ENOTRUSTED` |
| `catalog.pull` | — | `{shareMode, approve, hostName, harnesses, workspaces, conversations}` | `off` 时 workspaces/conversations 为空；会话项是摘要（不含 `messages`，补 `workspaceId`、`running`、`blockedReason`、`messageCount`） |
| `conversation.history` | `{conversationId}` | `{conversation, workspace:{id,name,path}, messages, truncated, messageCount}` | `off` → `EPERM`；用于访问方拉取/刷新镜像。消息按时间从最新往前累计，序列化后最多约 5 MiB（`PEER_HISTORY_MAX_BYTES`），更早的消息被丢弃并置 `truncated: true`（`messageCount` 为真实总数）；成功返回同时把访问方登记到该会话的附着集合 |
| `workspace.list` | `{workspaceId, path?}` | `{path, entries:[{name,path,type}]}` | `off` → `EPERM`；`read`/`continue` 可只读列出共享工作区目录（路径相对工作区） |
| `workspace.read` | `{workspaceId, path}` | `{file:{kind,name,path,size,...}}` | `off` → `EPERM`；`read`/`continue` 可只读预览文本/PDF（PDF 返回 base64，二进制仅返回元数据），路径限制在工作区内 |
| `conversation.attach` | `{conversationId}` | `{ok:true, conversationId, shareMode}` | `off` → `EPERM`；在监听方登记访问方 `peerId` 的附着集合，用于事件订阅过滤 |
| `conversation.detach` | `{conversationId}` | `{ok:true}` | 清除附着登记（空集合会删除） |
| `session.prompt` | `{conversationId, text, attachments?}` | `{turnId, stopReason, error}` | 仅 `continue`；`attachments` 与桌面端相同（最多 4 个、总计 2 MiB，文本附件 256 KiB），由监听方按本机 Host 能力校验；调用监听方 `sendPrompt` 并等待回合结束（最长 31 分钟）；监听方忙/运行中 → `EBUSY`；空文本（且无附件）或发送失败 → `EINVAL` |
| `session.cancel` | `{conversationId}` | `{ok:true}` | 仅 `continue`；否则 `EPERM`（“对方以只读方式共享了此工作区，不能操作会话”）；调用监听方 `cancelTurn` |
| `session.permissionReply` | `{conversationId, requestId, optionId}` | `{ok:true}` | 必须同时满足：会话存在且被共享、`shareMode === "continue"`、监听方把当前访问方的 `approve` 设为 `peer`；否则 `ENOENT`/`EPERM`；`optionId` 为 `null` 表示取消 |
| `session.questionReply` | `{conversationId, requestId, action, content?}` | `{ok:true}` | 与 `session.permissionReply` 相同的共享模式与审批权校验；`action` 为 `accept`/`decline`/`cancel`，`accept` 时可带 `content`；调用监听方 `replyQuestion` |
| `session.setOption` | `{conversationId, configId, value}` | `{ok:true, configOptions}` | 仅 `continue`；否则 `EPERM`（“对方以只读方式共享了此工作区，不能修改会话配置”）；调用监听方 `setOption` 并回传最新选项 |
| `conversation.create` | `{workspaceId, harnessId?, title?}` | `{conversationId}` | 仅 `continue`；工作区须属于监听方当前 active 服务器，否则 `EUNSUPPORTED`；在监听方上调用 `createConversation`（本机工作区走本机模式；服务器工作区按同工作区兄弟会话的 `filesSide`/`envAllow` 复用，默认 `filesSide=A`、`envAllow=AB`）；`harnessId` 缺省沿用同工作区已有会话的 Harness |
| `conversation.attachment` | `{conversationId, attachmentId}` | `{ok:true, file:{kind,name,path,size,...}}` | `off` → `EPERM`；`read`/`continue` 可只读读取该共享会话中已发送消息的附件副本（与本地 `message:readAttachment` 返回结构相同），供访问方预览 |

> 表中 `peer.info`/`catalog.pull` 的 `approve` 是监听方对**当前访问者**的策略，`shareMode` 是监听方自己的共享模式：同一监听方可对不同访问者设不同 `approve`，但 `shareMode` 是全局值。
>
> 当前访问方流程：连接后 `peer.info` → `catalog.pull` → 并发拉取（最多 4 个并发）`conversation.history`，之后靠事件刷新，**并不强制调用** `conversation.attach`/`detach`。拉取 `conversation.history` 本身即把访问方登记为该会话的附着者；后续带 `conversationId` 的会话事件（`session.event`/`session.permission`/`session.exited`/`conversation.changed`）只广播给该会话的附着者（`broadcastEvent(method, params, {peerIds})`），未附着或已取消配对的访问方收不到，也不会看到未拉取的本地会话事件。`catalog.changed` 仍广播给所有已连入的访问方（不含会话内容）。
>
> Android 客户端默认按需加载共享历史：`catalog.pull` 只同步会话摘要，打开会话时才请求对应的 `conversation.history`；已加载的会话仍按摘要中的 `updatedAt`/`messageCount` 判断是否需要刷新。这样新建会话或目录变化不会经网关重复下载全部历史而撑断连接。桌面端仍保持连接后预取全部共享历史。

### 6.7 事件

下表“监听方→访问方”指由连接监听方发给该连接发起方的事件；`peer.revoked`/`peer.endpoint` 可由任一侧在对应连接上发送。

| 事件 | 字段 | 触发与接收方处理 |
| --- | --- | --- |
| `catalog.changed` | `{}` | 监听方有 peer 连上、共享模式/审批方式/名称变化、监听方删除会话、监听方 Host 断开/退出等；访问方 60 ms 防抖后重新 `refreshPeer`。监听方 `setPeerApprove` 时也发给正在连入的访问方 |
| `conversation.changed` | `{conversationId}` | 回合结束/取消、权限回复、监听方删除会话；访问方重新拉取该会话历史 |
| `session.event` | `{conversationId, turnId, update}` | 转发监听方 `applyUpdate` 产生的 ACP `session/update`，访问方对镜像应用同样更新 |
| `session.permission` | `{conversationId, turnId, requestId, toolCall, options}` | 访问方设置待处理权限卡片（能否点击由监听方对该访问方的 `approve` 决定） |
| `session.question` | `{conversationId, turnId, requestId, mode, message, requestedSchema, toolCallId}` | 访问方设置待回答的提问卡片（能否提交同样由监听方对该访问方的 `approve` 决定） |
| `session.interactionClosed` | `{conversationId, requestId}` | 监听方的 Host 撤销了待处理的权限或提问（`$/cancel_request`、回合结束、Harness 退出）；访问方移除对应卡片 |
| `session.exited` | `{conversationId, code, signal}` | 监听方的 Harness 进程退出；访问方清除 runtime 并把会话标为错误/断开 |
| `peer.revoked` | `{}` | 任一侧取消配对时，在仍可达的连接上发送（监听方 `kickPeer` 经入站会话发给访问方；访问方 `unpairPeer` 在出站连接上直接发事件给监听方）；接收方清掉该 peer 的信任记录、双向连接与共享镜像并提示“对方已取消配对” |
| `peer.detached` | `{}` | 监听方点“对方访问我 → 断开”时先发此事件再关入站会话；访问方收到后把“我访问对方”的自动重连暂停（原因 `detached`、清掉错误提示），不删除配对/信任 |
| `peer.endpoint` | `{listen}` | 任一侧监听端点变化（开/关监听、端口变化/换临时端口）时公告：出站连接上作为 `peer.endpoint` 请求发送，入站会话上作为事件发送；接收方更新记录并可能自动回连 |

### 6.8 与 Host 协议的关系

Host 协议仍为 v2（只增不改：新增 `session.question`/`session.interactionClosed` 通知与 `session.questionReply` 方法，见 [docs/protocol.md](protocol.md)）。每条对等连接里，被访问方的 `peer-controller` 只调用它自己 `Controller` 的现有方法，再把 Host 通知转成上表事件；访问方从不直接接触被访问方的 Host。对访问方暴露的是**目的受限的 API**而非 Host 方法透传：`sftp.*`/`mount.*`/`bye`/`session.create`/`session.close` 等不暴露；`conversation.create` 由被访问方校验工作区后转成它自己的 `createConversation`。工作区在被访问方本机或它连接的服务器 S 时，桥接 RPC 仍只发给被访问方的客户端；访问方不执行桥接，也拿不到对方的 SSH 配置、`env`/API Key 或 SFTP 密钥。两个方向各自独立：A 访问 B 时执行在 B 的 Host，B 访问 A 时执行在 A 的 Host。

## 7. 权限与安全模型

### 7.1 设备身份与本地存储

- 每台电脑首次启用对等协同时生成一对 **Ed25519** 身份密钥；`peerId = "p_" + sha256(identityPub).slice(0, 16)`。身份私钥只在本机。
- 状态目录（与 `state.json` 同目录，即 Electron userData 或 `ACP_REMOTE_STATE_DIR`）下：`peer-identity.json`（`peerId`、`identityPub`、`identityPriv`、`name`、`platform`、`createdAt`）与 `peers.json`（`{version:1, settings, peers}`）。
- `peers.json` 的 peer 记录**没有 `role`**：`{id, name, platform, identityPub, token, approve, address, port, listen:{enabled, port}, lastSeenAt?, createdAt}`。`listen` 始终表示**对方**最近公告的监听端点（本机往哪里拨号）；`address` 是对方地址（连入来源、手动配对地址或发现地址），`port` 镜像 `listen` 的有效端口（`listen.enabled ? listen.port : 0`），二者作为旧版兼容字段保留；`approve` 表示本机对这台已配对电脑的审批策略（对方访问我时是否允许对方代批），默认 `"owner"`。
- **旧记录迁移（加载时自动完成，无需重新配对）**：旧版 `role:"guest"`（附着方）记录知道共享方的地址 + 监听端口 → 迁移为 `listen:{enabled:true, port:<保存的端口>}`；旧版 `role:"owner"`（共享方）记录只知道附着方的来源地址、从未得知其监听端口 → 迁移为 `listen:{enabled:false, port:0}`。`role` 字段被删除并写回。迁移后的旧 owner 记录没有对方的监听端点，短期只能由原来的 guest 连入；等对端连入并公告监听端点（`hello.listen` 或 `peer.endpoint`），或再次扫描到对端后，本机才能补上反向连接；旧版对端不会发这些公告，因此旧 owner 侧仍保持单向（见 §9）。
- 两文件以 `0600` 写入（Windows 上 `chmod` 语义不生效，见 [docs/windows.md](windows.md)）；token 与身份私钥均为明文存储，**不是**系统 keychain。

### 7.2 配对码与 token

- 6 位数字配对码由被配对方（监听方）生成（`randomInt(0,1000000)` 补零），与 `pairingId`、当次 X25519 共享密钥绑定，120 秒过期；监听方最多 16 个待处理配对。
- `confirm`/`accepted` 的 HMAC 都用配对码参与；发起方校验 `accepted` 的 `proof` 与身份公钥；监听方校验“已允许”与 `confirm` proof 后才发 token；`pair.accepted` 载荷在配对密钥下加密，避免 token 明文上线。
- 配对成功后双方各存同一个 32 字节随机 token。**一条配对关系的两个方向共用同一对身份与同一个 token**：A→B 与 B→A 两条连接各自做双向 HMAC 证明（监听方：`hello.challenge` 签名 + `hello.ok` proof；发起方：`hello.auth` proof），但用的是同一个 token；没有按方向的独立 token。

### 7.3 加密与身份绑定

每条连接各自生成新的 X25519 临时密钥，ECDH + HKDF-SHA256 得会话密钥，再派生 `c2s`/`s2c` 两个 AES-256-GCM 密钥（12 字节随机 nonce、16 字节 tag）；`transcript` 绑定双方 `peerId`、身份公钥、临时公钥与 nonce，双方各自用 Ed25519 身份私钥对 `transcript` 签名。握手同时校验：监听方的 `identityPub` 与发起方配对记录一致、发起方的 `identityPub` 与监听方信任记录一致、双方 token proof 正确，否则 `EAUTH`/`EIDENTITY_CHANGED`。加密后所有应用层数据（消息、历史、权限、事件、`peer.endpoint` 公告）都在记录层内；发现包、配对消息与握手消息是明文（`pair.*`/`hello` 里的 `listen` 公告也是明文，与发现信息同级）。

### 7.4 授权、审批与撤销

- **对称信任、每方向独立策略**：一条配对关系共享双方身份与 token；每个方向访问权限由**被访问方**的 `shareMode` 和 `approve` 决定。我的共享模式/审批设置只影响“别人访问我”，不授予我访问别人的任何权限。
- **共享粒度**：每台电脑对“别人访问我”只有一个全局 `shareMode`（`off`/`read`/`continue`），不按单个工作区或会话细分；`shareMode != off` 时，访问本机的对方拿到本机当前全部会话目录与历史。
- **能做什么**：`session.prompt`、`session.cancel`、`session.setOption`、`conversation.create` 都受监听方 `shareMode=continue` 约束（只读时监听方返回 `EPERM`，提示只读共享不能操作/修改配置/新建会话）；`session.permissionReply` 与 `session.questionReply` 同时要求 `shareMode=continue` 且监听方对该访问方的 `approve=peer`，只读模式下服务端直接 `EPERM`；`conversation.history`/`attach` 在 `off` 时 `EPERM`；`catalog.pull` 在 `off` 时返回空目录（`peer.info` 仍返回基础信息供访问方显示在线状态与审批方式）。
- **较粗的校验（如实）**：`shareMode` 仍是全局值，不按工作区/会话细分；`conversation.detach` 只清除登记、不按 `shareMode` 拒绝（没有破坏性影响）；`session.permissionReply`/`session.questionReply` 除 `approve=peer` 外还要求 `shareMode === "continue"` 且会话存在/属于共享范围，只读模式下由监听方直接拒绝（不依赖访问方 UI）；`conversation.history` 在 `read` 与 `continue` 下都可读全部会话历史，但历史按 5 MiB 上限截断。`conversation.history` 的返回内容可能含工具调用的输入/输出摘要，仍受共享模式约束；`workspace.list`/`workspace.read` 只校验 `off` 与文件必须位于工作区内，`read`/`continue` 都可只读浏览全部共享工作区文件。
- **审批默认在被访问方**：每台电脑始终保留自己界面上的允许/拒绝与取消权；把某 peer 的 `approve` 改为 `peer` 等于允许对方代批本机上的工具请求，本机可随时改回。`continue` 模式下能发消息的访问方也能取消回合。
- **断开 ≠ 撤销**：`断开`/`peer.detached` 只切断某个方向并暂停该方向的自动回连；配对、token 与身份仍然有效，恢复后（本机点“重新连接”、重启、或对方重新连入）仍按原配对信任放行。要真正收回对方的访问权，必须**取消配对**（或关闭本机监听使新连接无法建立；但关闭监听不会删除配对记录，重新打开后对方仍可连入）。
- **撤销**：取消配对删除本机信任记录、关闭双向连接，并在仍可达的连接上通知对方（`peer.revoked`）；没有“吊销 token 但保留配对”，也没有授权列表/过期时间。对方完全离线时旧记录仍在，重连会被 `ENOTRUSTED` 拒绝（与旧版相同的诚实限制）。
- **没有实现**：审计日志、actor/来源标识、按会话授权、租约/单写者 fencing（并发控制依赖被访问方的 `sendPrompt` 在回合金运行中直接拒绝，访问方也有本地 `running` 标记）。

### 7.5 威胁与限制（如实写）

- **局域网直连模式**：两台机器必须能直接互访（同子网或路由可达）；不能跨 NAT/公网；没有 TLS 证书/PKI 或 mDNS。
- **发现是明文**：开启“允许被发现”后，局域网内任何人都能通过 UDP 探测得到 `peerId`、显示名、主机名、平台、TCP 端口与源地址，也能向端口发垃圾数据（未配对连接只做基本帧解析，会被忽略或断开）。未开启发现时仍监听 TCP，未配对连接在 `hello` 阶段被 `ENOTRUSTED` 拒绝。
- **配对依赖 6 位码与用户核对**：被配对方必须点“允许”，屏幕上的配对码要由可信渠道告知发起方；监听方对每个配对请求累计错误 5 次即作废该请求（并关闭其连接），限制了在线枚举，但单个配对请求内 5 次机会与 10⁶ 码空间仍意味着主动中间人理论上可在多次重新发起配对时反复尝试（配对通道由 X25519 保护，但中间人可分别与两端协商并枚举 code 推导配对密钥）。因此**应在可信局域网内配对**；配对完成后的连接有 token + 身份签名，不依赖配对码。
- **监听端点公告的边界**：`listen` 只影响“对方向哪里拨号”，不授予访问权。`peer.endpoint` 公告在已认证的加密连接上传输；`pair.begin`/`pair.challenge`/`hello`/`hello.ok.self` 里的 `listen` 在明文阶段与配对阶段传输，与发现信息同级，可被局域网观察者看到。伪造/篡改端点最多让对端连错地址、握手被身份校验拒绝或产生大量失败拨号（DoS），不能冒充受信任的电脑。**扫描/发现应答是明文**：应答可携带 Ed25519 签名（绑定 peerId/port/nonce），新端扫描到已配对电脑时会用其 `identityPub` 验签，**只有验签通过的 `announce` 才会刷新该 peer 记录里的地址/监听端口**；未签名或被篡改的公告只进入界面展示，不落盘。旧版对端不签名，因此扫描不会自动刷新其端点，可用 `peer.endpoint` 公告或手动地址。
- **无前向保密之外的更强保证**：每条连接有临时 X25519（前向保密），两条连接各自独立；身份私钥与 token 是长期静态密钥，泄露后可冒充该设备，直到对方取消配对。
- **token/私钥静态存储**：明文存放在 `0600` 文件里，无 keychain/系统凭据库；能读该用户状态目录的人可冒充设备。
- **访问方被授予的能力不小（两个方向都如此）**：某台电脑被设为 `continue` + `approve=peer` 时，对方可以在它的机器（或它连接的服务器 S）上触发 Harness 工具执行（`local_shell` 只限制 cwd，不限制命令可访问范围）；只应把 `approve` 交给信任的电脑。访问方还能读取该方向共享的全部会话历史，包括消息中出现的代码/密钥片段。由于是双工，双方都要各自评估“我给对方的权限”，不要默认信任对方给出的设置。
- **无审计与来源**：被访问方无法区分某条消息/审批来自访问方还是本地；没有操作日志。取消配对时若对端离线，对端旧记录仍在（需对端自行取消或重连时被拒）；旧版对端不认识双向 `peer.revoked` 时也不会自动清理。
- **可用性**：监听方有连接总数（128）、每来源连接数（32）、每来源连接速率（20/秒，突发 60）、待配对总数（16）与每来源待配对（4）、配对码错误上限（5 次）、每连接消息速率（500/秒，突发 1000）、pre-auth 空闲超时（20 秒，握手阶段 30 秒）等限额；扫描有互斥与 3 秒冷却，应答方有每来源探测限速。发现应答未签名时无法验证来源，仅影响展示，不刷新已配对记录。`shareMode` 每台电脑只有全局值；无多 peer 隔离；某方向断线时正在进行中的回合不会自动取消（由被访问方取消或等回合结束）；访问方无离线队列；两端都监听时同一对电脑维持两条连接（资源与端口占用翻倍）。配对仍不做 TLS、配对码尝试次数只在单个配对请求内计数（重新发起会重置）。
- **数据边界**：不传文件；只有会话元数据与消息（含工具调用标题/输入摘要/输出摘要）经对等连接传输。

## 8. 使用步骤

### 8.1 两台电脑都要做的准备

1. 左下角点“附近电脑”打开「附近电脑与共享」。
2. “共享设置（本机）”：打开“允许配对与连接”（要被扫描到还需“允许被发现”）；开启即共享，默认“可继续”，需要时点“只读”；开关和模式都是点选即保存。可改显示名（点“保存显示名”）。
3. 打开“允许配对与连接”意味着**允许别人连入本机并访问这里共享的工作区与会话**，它不影响本机访问其他电脑；想让对方能访问本机，本机就要开着它。
4. 双工需要**两台都**放行入站 TCP 监听端口（默认 45872）与发现 UDP 端口（如开启发现）；防火墙/Windows 设置见 §5.4 与 [docs/windows.md](windows.md) 第八节。
5. 保持应用运行并保持当前连接的服务器不变（切服务器或退出时本机 Host 随之结束，**别人访问本机**的共享会话会离线/无法继续；本机访问对方不受本机 Host 状态影响）。

### 8.2 配对（任选一台发起）

1. 在任一台电脑上点“扫描”等局域网应答；或“手动配对”填对方 `地址` 与端口（默认 `45872`）。
2. 点对方的“配对”；被配对方在“配对请求”里核对名称、地址与 6 位配对码后点“允许”（不认识的请求点“拒绝”）。
3. 发起方输入对方屏幕上的 6 位配对码并“确认配对”。
4. 双方都监听时，配对成功即自动建立双向连接并同步：**双方**侧边栏都直接出现对方的共享工作区与会话历史，卡片上“我访问对方”和“对方访问我”都显示在线，无需再点“连接”或逐个同步。只有一方监听时只建立“监听方被访问”的方向；另一方向可在对方打开监听后由 `peer.endpoint` 公告/扫描/对端连入补上，或点“重新连接”。

### 8.3 日常使用与按方向管理

1. **访问对方**：在侧边栏“共享工作区”里看对方共享的工作区组；`只读` 只能看历史与实时事件；`可继续` 可在输入框发消息、停止回合；审批按钮是否可点取决于对方是否把本机设为“对方可审批工具”。想在对方的共享工作区新建会话：在“我访问对方”区块点“新建共享会话”→ 选共享工作区、Harness、可选标题 →“创建并打开”（要求对方共享模式为“可继续”，且对方当前连接的就是该工作区所属的服务器）。
2. **被对方访问**：对方能看到什么、能不能继续对话，由本机共享模式决定；本机可在“对方访问我”区块把某台电脑切换为“对方可审批工具 / 由我确认工具”；本机始终可在自己的会话里审批/取消回合。
3. **按方向断开/重连**：想临时不让对方访问本机，点“对方访问我”的“断开”（对方该方向变“已断开”并暂停自动回连，本机访问对方不受影响）；想停止访问对方，点“我访问对方”的“断开”（本机对应共享会话离线、缓存保留；对方访问本机不受影响）。点对应区块的“重新连接”或重启应用可恢复；若对方手动断开了它访问本机的方向，本机点“对方访问我”的“重新连接”会提示对方尚未连回，需要对方点它自己的“重新连接”。
4. **取消配对**：任一侧点“取消配对”都会结束两个方向的连接、清理双方的信任记录/共享镜像（对方完全离线时其旧记录会在重连时被拒绝），双方本地会话与“允许配对与连接”设置不受影响；之后重新配对即可。
5. 用完后可只“断开”，不再信任时“取消配对”。

## 9. 限制与已知问题

- **双方都监听才有双工**：只有一侧开启“允许配对与连接”时退化为单向——只有监听方会被访问，另一侧“我访问对方”离线。想双向自动连接/同步，两台都要开启监听并放行入站端口。
- **被访问方 Host 断则该方向断**：哪台电脑的 Host 随其 active 服务器连接存在，访问它的共享会话就随之离线（只能看已缓存历史，不能发消息）；另一方向是否在线只取决于另一侧的 Host 与监听状态。被访问方创建共享会话也要求工作区属于其当前 active 服务器，否则 `EUNSUPPORTED`。
- **不能离线发送**：没有离线队列；某方向离线期间该方向的输入禁用；访问方重启后镜像不保留，重连后重新拉取。
- **不复制文件、无文件浏览**：文件只在被访问方（或其服务器 S）；访问方看不到文件树/文件内容，只能通过会话消息了解。
- **不做移交/接管**：没有 epoch/lease、没有 `resume`/`load` 迁移；两个方向都是就地访问，不会把会话搬到对方电脑。
- **手动断开即暂停**：某方向断开后不会自动回连，必须在该方向点“重新连接”或重启应用；对方访问本机的方向被本机断开后，对方自己点“重新连接”即可恢复（`detached` 暂停可被 `peer.reconnect` 解除），但对方手动断开自己访问本机的方向后不会被本机的“对方访问我 → 重新连接”绕过。
- **自动连接是尽力而为**：`autoConnectPeers()` 只在启动时尝试一轮；之后出站连接意外断开会自动按指数退避重连（2 秒起、上限 30 秒），`manual`/`detached` 暂停时不会自动重连；断线后也可靠入站连接、`peer.endpoint` 公告或用户点“重新连接”恢复。自动连接失败时只保留配对。
- **旧/新混用**：旧版对等端只支持单向（旧端不带 `listen`、不认识 `peer.endpoint`/`peer.reconnect`/`peer.detached`）。混合时退化为旧单向行为：只有知道对方端点的一侧能拨号、旧端不会自动回连、旧端可能忽略双向 `peer.revoked`。升级一侧即可，无需重新配对；旧记录迁移见 §7.1。
- **多 peer**：实现上可同时存在多个已配对/已连接 peer（每个 peer 最多两个方向），但第一版没有多 peer 的占用/隔离/审计，按单对 peer 场景设计与验证；同一 peer 同一方向重连会替换旧连接，两个方向各自独立。
- **审批可能久等**：默认由被访问方确认，对方不在或没看到时请求会挂着；访问方无法代批（除非被访问方把该 peer 改为 `approve=peer`）；无超时自动拒绝/转交；无审计。
- **授权粒度较粗**：`shareMode` 与 `approve` 都是每台电脑对“别人访问我”的全局设置，不能按工作区/会话细分；只读拦截由监听方服务端执行，覆盖 `prompt`/`cancel`/`setOption`/`create`/`permissionReply`（`history`/`attach` 允许只读），`detach` 不做只读校验。附着集合（拉取历史或显式 `attach`）控制会话事件的广播范围，但不单独授权——能拉取历史的访问方就能收到对应会话事件。访问方界面在只读/离线时也会禁用相应控件。
- **端口/地址变化的跟随仍有边界**：监听端口被占用换临时端口、开关监听时，已连接的对方能收到 `peer.endpoint` 公告并更新记录；再次扫描到对方也会刷新；只是未连接且不在扫描范围时（例如对方离线后换了地址/端口，或旧版对端）不会自动跟随，需重新扫描/手动地址/让对端先连入。监听地址仍是 `0.0.0.0`，不支持只绑单网卡。
- **没有 actor/审计日志**：访问方的消息在被访问方与本地消息无法区分；任一侧离线时取消配对不会自动清掉离线方的旧记录（重连被 `ENOTRUSTED` 拒绝）。
- **配对阶段的安全限制**：见 §7.5（配对码每个请求 5 次错误后作废、发现与握手明文、无 TLS 证书、token/私钥明文落盘、发现应答未签名只用于展示）。
- **Windows**：对等代码平台中立（`node:net`/`node:dgram`/`node:crypto`）。已在真实 Windows 11 上验证：旧单向设计时期的同机双实例、Linux↔Windows 跨机与 Windows 真实 DSH 跨机（历史记录见 §10.4），以及**双工版本与 Linux 真机互为两端**（双向自动连接/同步、按方向只读/审批/断开/重连、取消配对、重启重连、旧记录迁移，见 §10.4）；两台物理 Windows 机器之间的完整 GUI 流程仍未实测；双工要求两台都放行入站端口，`0600` 语义不生效。
- **局域网直连没有 mDNS、多主机 fabric、多跳 mesh**。

## 10. 测试与演示

### 10.1 自动化测试

`tests/peer-unit.test.mjs`（纯单元测试，无需网络/进程）：Ed25519 身份与签名、X25519 ECDH、配对/握手 proof、AES-256-GCM 记录层（方向/序号 AAD、篡改失败）、`pair.accepted` 密封载荷、发现帧编解码、目标选择（广播地址、单播扫描的 /24 限制与自身/网络地址跳过）、回环 `PeerResponder` 应答；`PeerStore` 的“开启监听即共享 / 旧 `enabled=true`+`off` 迁移”、`listen` 公告校验（`normalizeListen`）、旧 `role` 记录迁移（guest→按保存端口监听、owner→不监听、无效端口→禁用、`role` 被移除）、`addPeer`/`updatePeer` 对 `listen` 的规范化与 `role` 清理。

`tests/peer-robustness.test.mjs`（新增，纯单元/回环）：帧上限与拆行（先拆行再按行限长、`ETOOBIG` 发包错误）、历史 5 MiB 截断（`truncated`）、发现公告签名/过期钳制/字段校验、应答方每来源探测限速、`PeerServer.stop()` 立即销毁未认证连接、配对码 5 次错误作废、只读/owner 的 `permissionReply` 等服务端拒绝、拉取历史登记附着并按附着过滤广播、被替换连接的迟到 `close` 不覆盖新状态且 `disconnect` 只发一次事件、损坏的 `peers.json`/`peer-identity.json` 备份为 `.corrupt-*` 且加载时不覆盖。

`tests/peer.test.mjs`：

用两个真实 `Controller`（同一进程，各自独立的 state 目录与 `HOME`、各自的本地 Host + mock Harness）通过**真实**对等网关/客户端在回环 TCP/UDP 上通信；工作区为临时目录，Harness 是 `tests/helpers.mjs` 的 `writeMockHarness` 写出的 mock（场景 `basic`、`permission`）；TCP 与 UDP 端口用 `freePort()` 动态分配。覆盖：

- **单侧监听 / 单向兼容形态**：配对后只建立发起方→监听方一条连接，检查快照结构（无 `role` 与顶层旧字段、`outgoing`/`incoming` 分开、`online = outgoing.online || incoming.online`），以及只读共享、历史镜像、可继续 + 审批委托、离线缓存与取消配对等原有行为。
- **双工配对**：双方都开启监听并配对后，**不调用 `connectPeer`** 两个方向就都自动在线；两侧自动同步出对方的共享工作区与会话历史（镜像 transcript 与被访问方本地历史一致）；双向互发消息并各自在被访问方本地记录里落盘、不在访问方产生 `peer:` 会话。
- **监听端点的补建**：配对时只有一方监听（先只有单向）；未监听的一方之后打开“允许配对与连接”时，通过 `peer.endpoint` 公告自己的监听端点，已连上的对方据此自动回连并同步出新方向的工作区与会话，全程不必调用 `connectPeer`。
- **两方向独立**：一侧只读只阻断“访问该侧”的方向，反向仍可继续；`setPeerApprove` 只影响对应方向；`disconnectPeer`/`connectPeer` 只影响本机出站方向并暂停/恢复自动回连；`disconnectIncomingPeer` 只切断对方连入并让对方暂停回连；`reconnectIncomingPeer` 恢复入站，并在对方手动暂停其出站方向时返回 `connected:false`（尊重手动暂停）；任一侧取消配对会清空双方的记录与共享镜像、保留监听设置与本机记录。

```sh
node --test tests/peer.test.mjs
# 或全量
pnpm test
```

### 10.2 演示脚本：`scripts/peer-demo.mjs`

零第三方依赖的手动演示：同一进程里用两个真实 `Controller` 模拟两台对称的电脑，双方都监听并各自拥有一个本地工作区会话；`HOME`/state/工作区都在系统临时目录，端口随机，不碰真实用户数据。覆盖完整的双工流程：发现 → 配对 → 两个方向自动连接并自动同步对方的工作区与会话历史 → 只读只影响被访问方向、另一方向仍可继续 → 改共享模式与审批委托 → 双向互发消息与远程审批（记录仍落在被访问方、镜像 transcript 一致）→ 按方向 `disconnectPeer`/`connectPeer` 与 `disconnectIncomingPeer`/`reconnectIncomingPeer` → 取消配对后双方清理记录与共享镜像、各自本地历史保留。任一步失败即以非零码退出并打印错误；成功时最后打印“演示完成”。完整流程与断言以脚本本身为准。

```sh
node scripts/peer-demo.mjs
```

### 10.3 手动验证建议（两端真机）

1. 两台同局域网电脑（或同一台机器的两个 state 目录/两个用户），分别启动应用；**两台都**打开“允许配对与连接”（要被扫描到加“允许被发现”），并按 §5.4 在**两台**上检查入站 TCP（与发现 UDP）防火墙规则。
2. 任选一台发起扫描/手动配对并完成配对（选择 6 位码、允许、确认）。确认无需再点“连接”：双方卡片“我访问对方 / 对方访问我”都显示在线，**双方**侧边栏都自动出现对方共享的工作区、会话历史且与对方本地一致；各自确认本机 `conversations` 未增加对方的共享会话（记录留在被访问方）。
3. 双向对话：A 在 B 的共享会话里发消息、B 在 A 的共享会话里发消息；检查实时跟随、回合运行中的状态、审批卡片与记录落点。若用需要确认的工具（如命令执行），验证默认由被访问方确认，以及把该访问方设为“对方可审批工具”后由访问方审批。
4. 每方向只读/审批独立：B 切只读 → 只影响 A 访问 B（A 不能发消息，B 仍可访问 A 并继续对话）；B 切回可继续。B 把 A 设为“对方可审批工具” → 只影响 A 访问 B 的审批（B 访问 A 仍由 A 确认，A 的“对方访问我”审批策略不变）；反向同理。
5. 按方向断开与重连：A 点“我访问对方”的断开 → 只断 A→B，A 访问 B 的共享会话离线、缓存仍在、B 访问 A 仍在线；A 点“重新连接”恢复。A 点“对方访问我”的断开 → 只断 B→A，B 的“我访问对方”进入“已断开（暂停）”；A 点“对方访问我”的重新连接可恢复（返回已连回）。再测 B 手动断开它访问 A 的方向后，A 点“对方访问我”的重新连接应提示对方尚未连回，B 点自己的“重新连接”后恢复。重启一侧后确认已配对且监听的一侧会自动重连。
6. 取消配对：A 取消配对 → 双方记录、两个方向的连接与共享镜像都清空，双方本地会话与历史保留、“允许配对与连接”设置不变；重新配对可恢复。另测 B 取消配对（反向），以及一方完全离线时取消配对后的旧记录行为（重连被 `ENOTRUSTED` 拒绝，需重新配对）。
7. 再用 [docs/windows.md](windows.md) 第八节验证 Windows 防火墙、发现与双工（Windows 作为任意一侧或同时作为两侧）。
8. 以上清单已按下方 §10.4 的“双工真机复测”逐项验证（Windows/Linux 各一台）；未覆盖项见 §9。

### 10.4 真机验证记录

**历史验证（旧单向设计，保留作历史）**：以下记录都来自旧单向设计（共享方 C / 附着方 A）时期，只用于保留单向行为与 Windows/发现问题的历史依据，**不能当作双工已验证**。

**同机双实例（Windows 11，10.0.26300，Node v24.16.0，两个 Electron 窗口）**：

- C 开共享（`continue`，显示名「Windows-主人」），A 扫描到 C → 配对请求在 C 界面显示 6 位码 → C 点允许 → A 输入配对码 → 连接成功；A 侧边栏出现共享工作区 `ws-owner` 与 C 的会话历史。
- A 发消息：C 界面出现待审批卡片，A 的权限卡片按钮禁用并显示“等待对方电脑确认工具请求”；C 点“允许一次”后，双方都看到同一轮新回复，A 的 `conversations` 仍为空（记录归 C）；A 的共享会话在 C 回合运行期间为 `running`。

**跨机（Linux 192.168.1.10 ↔ Windows 192.168.1.11，Controller 级、回环以外真实局域网）**：

- Linux 作为 A 扫描到 Windows 的 C（广播被丢弃时由单播扫描兜底）→ 配对码在 Windows 端脚本批准 → 连接 → 拉取共享工作区/历史 → 发消息 → 默认 owner 拒绝 A 审批 → C 改 `approve=peer` → A 转发审批 → 双方消息与块类型完全一致、A 本地无会话记录。
- 反向：Windows 作为 A 手动连接 Linux 的 C（Linux 侧防火墙未放行 UDP 发现，故用手动地址）→ 配对、连接、拉取历史、发消息、审批委托、消息一致，全部通过。

**Windows 作为 C 的入站发现与连接**：加防火墙规则前 Linux→Windows 的 TCP 被丢弃；加规则后 TCP 45872 可连、UDP 发现可用。Linux 扫描端对 Windows 广播探测的应答曾收不到，加入单播扫描后稳定发现。

**复测时发现并修复的扫描问题（Linux 扫描端 → Windows C，192.168.1.10 → 192.168.1.11）**：应用内点“扫描”始终发现不了已开启发现/共享的 Windows 主机，但手工向 `192.168.1.11:45871` 单独发探测能立即收到应答。原因是单播扫描把 /24 的 253 个主机 × 2 个端口（506 个探测）从同一个 UDP socket 一次发出；发往没有 ARP 表项的主机的数据报占住 socket 发送缓冲（Linux 默认约 208 KiB，约 220 个数据报），Node 发送队列里剩下的约 280 个探测要等 ARP 失败（约 3 秒）才能发出，排在约第 426 位的 `.214` 探测因此在 1.5 秒扫描超时内根本没发出去；顺序倒过来（先探测高地址）或只扫单端口时都能发现。修复为按 `planProbeBatches()` 把探测分摊到最多 8 个 socket（每个 ≤64 个探测），并把 45871/45873 两个端口的探测分散到不同 socket；同一网络环境下连续 5 次扫描均稳定发现 `win-pc 192.168.1.11:45872`，应用界面（Electron「附近电脑与共享」→「扫描」）能显示 `win-pc · Windows · 192.168.1.11:45872`。

**尚未验证（单向时期）**：两台物理 Windows 机器之间的完整 GUI 流程（本环境只有一台 Windows 主机）、Windows 上的 Codex（真实 DSH 在下面的 Windows-PC 记录中已跑通）、Windows 睡眠/切网后的重连。

**配对即连接 / 自动同步改造后的回归（2026-12-25，旧单向设计）**：Linux 本地 `tests/peer.test.mjs`（3 个 e2e，不再调用 `connectPeer`，断言 `confirmPeerPair.connected===true` 且共享会话自动出现）、`tests/peer-unit.test.mjs`（含 `PeerStore` 开启监听即共享与旧状态迁移）、`scripts/peer-demo.mjs`、`pnpm typecheck`/`pnpm build` 全部通过；同一套 peer 测试在 Windows 主机（当时 192.168.1.11）上也全部通过。原 `.214` 主机已下线。

**新 Windows 主机真机复测（2026-12-25，Linux 192.168.1.10 ↔ Windows 11 192.168.1.12「Windows-PC」，Node v24.20.0，真实 DSH 0.2.0-rc.2）**：

- **部署**：Windows 主机（管理员账号 `User`，用户目录 `C:\Users\user`）上 `C:\Users\user\acp-remote-peer` 为最新代码；WLAN 被识别为“公用网络”，但入站规则 `ACP Remote Peer TCP`（TCP 45872）与 `ACP Remote Peer UDP`（UDP 45871）为 `Profile=Any`，实测可被 Linux 发现并连接。
- **Windows 本机真实 DSH**：新建本机会话 `Windows 实测`（工作区 `C:\Users\user\peer-workspace`，`dsh --profile acp`），发送中文提示后回复正常。期间发现并修复一个真实问题：npm 全局安装的 `dsh` 同时生成无扩展名 sh 脚本 `dsh` 和 `dsh.cmd`，旧解析逻辑先命中无扩展名的 `dsh`，导致 `spawn ...\npm\dsh ENOENT`；改为 Windows 上优先按 `PATHEXT` 匹配（`host/host.mjs` 的 `resolveCommandOnPath` 与 `electron/lib/platform.mjs` 的 `resolveCommand`），并补充单测。修复后 Harness 显示 `C:\Users\user\AppData\Roaming\npm\dsh.CMD`、版本 `0.2.0-rc.2`（原 `.214` 主机为 mock Harness，本次是首次在 Windows 上用真实 DSH 跑通）。
- **发现 → 配对 → 自动连接 → 自动同步（Linux ↔ Windows 跨机真机）**：Linux 端在「附近电脑与共享」点“扫描”，列表出现 `Windows-PC · Windows · 192.168.1.12:45872`（此前 Linux 单 socket 扫描队列溢出问题已修复；连续多次扫描稳定）；点“配对” → Windows 端「配对请求」显示 6 位码 `139895` → Windows 点“允许” → Linux 输入配对码并“确认配对”。**Linux 端没有点“连接”**：确认配对后 Windows-PC 立即变为“在线”，并自动同步出共享工作区 `peer-workspace`（`C:\Users\user\peer-workspace`）与会话 `Windows 实测`（含 Windows 上的真实 DSH 历史）；侧边栏出现“共享工作区 → peer-workspace → Windows 实测（可继续）”，无需手动逐个同步。
- **A（Linux）→ C（Windows）继续对话**：Linux 在该共享会话发消息“你好，我是 Linux A，通过局域网共享会话发来消息…”→ 在 Windows 的真实 DSH 上执行并回复“来自 Linux 的问候已收到”；随后再让 DSH 读取 `hello.txt`（回复 `hello from Windows-PC Windows host`）并写入 `approval-test.txt`（内容 `approved-from-dsh`，Windows 磁盘上确认文件存在）。双方 transcript 的角色、块类型与文本完全一致（各 8 条消息），记录保存在 Windows 的 `state.json`，Linux 本地 `conversations` 不增加共享会话。
- **审批**：当前 DSH 会话对工作区内 read/write 工具自动放行，未触发工具审批卡片；默认由 C 审批 / 委托给 A 的审批流程仍由 `tests/peer.test.mjs` + `scripts/peer-demo.mjs` 的 mock `permission` 场景覆盖，真实 DSH 下的审批卡片待后续用需要确认的工具（如命令执行/越权写入）补测。

**双工真机复测（2026-12-25，Linux 192.168.1.10「Linux-PC」↔ Windows 11 192.168.1.12「Windows-PC」，Node v26.15.0 / v24.20.0，真实 DSH 0.3.0-rc.4 / 0.2.0-rc.2）**

- **环境与端口**：Windows 端仍为 `C:\Users\user\acp-remote-peer`（真实用户状态 `%APPDATA%\ACP Remote`，显示名 `Windows-PC`，监听 `45872`，WLAN 公用网络但 `ACP Remote Peer TCP`/`UDP` 规则为 `Profile=Any`）。Linux 端 NixOS 防火墙只放行入站 TCP `8931–8940`（`45872` 从 Windows 测试超时、`8932` 可达），所以 Linux 侧的监听端口设为 `8932`。只在 Linux 上开共享时，配对后 Windows 端会自动回连；两台都监听才能双工。
- **配对 → 双向自动连接 → 双向自动同步（GUI + CDP 驱动真实应用）**：Linux 手动填 `192.168.1.12:45872` 发起配对 → Windows 端「配对请求」显示 6 位码（如 `627630`）→ Windows 点“允许” → Linux 输入配对码“确认配对”，返回 `{ok:true, connected:true}`。**之后没有点任何“连接”**：两侧卡片“我访问对方 / 对方访问我”都显示在线（Linux：`outgoing.online=true`、`incoming.online=true`、`outgoing.port=45872`；Windows：`outgoing.online=true`、`incoming.online=true`、`outgoing.port=8932`，`listen` 记录由 Linux 的 hello 自动更新）。Linux 侧栏自动出现 Windows 的共享工作区 `peer-workspace` 与会话 `Windows 实测`/`test 1`；Windows 侧栏自动出现 Linux 的共享工作区 `acp-duplex-ws-linux` 与会话 `Linux 实测`。
- **Windows → Linux（真实 DSH 在 Linux 执行）**：Windows 在共享会话 `Linux 实测` 发消息，Linux 真实 DSH 执行并读取 `linux-hello.txt`、写入 `win-to-linux.txt`（内容 `hello from Linux-Test workspace`）；Linux 本地会话与 Windows 镜像各 2 条消息，角色/块类型/文本逐条一致。
- **Linux → Windows（真实 DSH 在 Windows 执行）**：Linux 在共享会话 `Windows 实测` 发消息，Windows 真实 DSH 执行并读取 `hello.txt`、写入 `duplex-from-linux.txt`（内容 `hello from Windows-PC Windows host`，已在 Windows 磁盘确认）；Windows 本地会话与 Linux 镜像各 12 条消息完全一致，记录留在 Windows。
- **按方向独立（同一对连接）**：
  - 只读：Windows 把共享模式切为“只读” → 只有 Linux 访问 Windows 的镜像变 `readOnly:true`、`blockedReason` 含“只读”，Linux 发消息被拒（“对方以只读方式共享了此工作区，不能发送消息”）；Windows 访问 Linux 的方向仍为“可继续”，不受影响。切回后恢复。
  - 审批：Windows 把 `Windows-PC` 对 Linux 的审批改为 `peer` → Linux 侧 `outgoing.approve=peer`、Windows 侧 `incoming.approve=peer` 且 `outgoing.approve` 仍为 `owner`；只有 Linux 访问 Windows 的会话 `canApprove:true`，Windows 访问 Linux 的会话仍 `canApprove:false`。改回 `owner` 后两边恢复。
  - 断开/重连：Linux 点“我访问对方 → 断开” → 只断 Linux→Windows：Linux `outgoing.online=false, paused=true, incoming.online=true`；Windows `incoming.online=false, outgoing.online=true`（Windows→Linux 反向连接保留）；Linux 访问 Windows 的镜像离线+只读、缓存仍在，Windows 访问 Linux 的会话仍在线。点“重新连接”后双向在线且 `paused=false`。
  - Linux 点“对方访问我 → 断开” → 只断 Windows→Linux：Linux `incoming.online=false, outgoing.online=true`；Windows `outgoing.online=false, paused=true`（`peer.detached`），`incoming.online=true`；Windows 访问 Linux 的镜像离线，Linux 访问 Windows 的会话仍在线。Linux 点“对方访问我 → 重新连接”，`reconnectIncomingPeer` 返回 `{ok:true, connected:true}`，双向恢复。
  - 取消配对：Windows 取消配对 → 两侧 `peers` 与 `sharedConversations` 清空、两个方向都断、各自本地会话保留、双方监听设置不变；Linux 离线时取消配对的旧记录边界见 §9。
- **重启自动重连（双工）**：两侧都监听时重启 Linux 应用，启动后自动连上 Windows；Windows 收到 Linux hello 中的 `listen` 后自动回连，两个方向都恢复在线并重新同步镜像。
- **真实状态迁移与现网启用**：测试用的隔离 Linux 实例（state 在 `/tmp`，显示名 `Linux-Test`）完成上述验证并在 Windows 侧取消配对、清理临时 state 后，恢复用户真实 Linux 状态里原有的 `Linux-PC ↔ Windows-PC` 旧配对：两侧 `peers.json` 自动迁移（去掉 `role`；旧 guest 记录得到 `listen:{enabled:true,port:45872}`，旧 owner 记录得到 `listen:{enabled:false,port:0}`，**无需重新配对**）；把 Linux 真实应用监听端口设为 `8932`、打开共享后，Windows 立即自动回连并同步出 Linux 的 4 个会话，Windows 上确认两条方向相反的已建立连接（`45872←192.168.1.10:34416` 与 `56313→192.168.1.10:8932`）。
- **复测中发现并修复的问题**：
  1. **启动顺序导致的双工缺一边**：应用启动时 `autoConnectPeers()` 可能早于本机监听器绑定就拨号，`hello` 里通报 `listen:{enabled:false}`，对端因此不回连；重启后只剩单方向。修复为 `afterPeerLoad()` 记录 `peerServerReady`、`autoConnectPeers()` 先等监听器就绪，且每次连接建立后（`onPeerConnected`）再补发一次 `peer.endpoint` 公告；修复后重启即双向在线。
  2. **取消配对后镜像“复活”**：取消配对时若恰有目录刷新在途/已排队，`applyPeerCatalog()` 在删除信任后仍把会话写回 `sharedConversations`。修复为 `unpairPeer`/`dropPeerTrust` 调用 `forgetPeerState()` 清掉待触发定时器、在途刷新、镜像与 runtime，且 `applyPeerCatalog()`/`refreshSharedConversation()` 在已无信任记录时直接返回；修复后等待 1.2s 两侧镜像仍为 0。
  3. **地址公告**：`peer.endpoint` 现在同时写入连接来源/拨号地址（`applyPeerListen(peerId, listen, address)`），配合扫描到已配对电脑时刷新端点，减少换网后拨错地址。
- **真实 DSH 审批卡片仍未触发**：DSH 对工作区内 read/write 自动放行；默认由被访问方审批 / 委托给访问方的流程仍由 `tests/peer.test.mjs`、`tests/peer-unit.test.mjs` 与 `scripts/peer-demo.mjs` 的 mock `permission` 场景覆盖。
- **仍未验证**：两台物理 Windows 机器之间的完整 GUI 双工流程、真实 DSH 的工具审批卡片、Codex、睡眠/切网后的重连、旧/新版本混用、Windows 扫描 Linux（Linux 侧未开放 UDP 真实发现，双工测试使用 Linux 手动填 Windows 地址 + Windows 自动回连）。

## 11. 后续路线

- **P2（共享 Harness / 多 peer）**：当前已有对称双工、`conversation.create`、按方向断开/重连、任一侧取消配对与 `peer.endpoint` 公告；下一步是被访问方显式共享 Harness 白名单/工作区根白名单、多 peer 同时访问的占用与审计、按 peer 的会话级授权、更可靠的后台自动重连与地址漂移跟随。
- **P3（移交）**：`epoch`/`lease` + `resume`/`load`，把会话所有权从被访问方迁到访问方；需要单写者 fencing、旧连接降级、工作区在新执行者可见（同路径/同 Harness）与失败回滚。
- **文件能力**：只读文件树/按需拉取、显式复制（仍以被访问方为事实来源），以及把自己的文件提供给对方 Harness（需要新的文件服务抽象）。
- **发现与安全增强**：mDNS 发现、系统 keychain 保存身份与 token、TLS 证书/指纹钉扎、配对尝试速率限制与配对码增强、审计日志与 actor 标识、更细的授权（按工作区/会话、可撤销列表、审批超时策略）。

## 跨网络共享

测试版的手机访问、网关部署和权限边界见[跨网络共享](peer-gateway.md)。
