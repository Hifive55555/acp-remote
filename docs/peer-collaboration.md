# 局域网对等协同（Peer Collaboration）

> 状态：MVP，对等协议 `peerProtocol: 1`，实现位于 `electron/lib/peer/`。Host 协议仍为 v2，不因对等协同改变。
> 相关文档：[README](../README.md) · [客户端 ↔ Host 协议](protocol.md) · [Windows 使用指南](windows.md)

局域网对等协同让同一局域网里的两台电脑直接配合：**C 的电脑上跑着 Harness 会话，A 在自己的电脑上经局域网附着过去**——看工作区与会话记录、收实时事件、继续发消息、按授权审批工具调用。会话记录、工作区文件和凭据都留在 C（或其连接的服务器 B），A 只是在线镜像和远端操作入口。

## 1. 场景与目标

典型场景：同事的电脑 C 上有一个正在进行的 DSH 对话（工作区在 C，或 C 通过 SSH 连到服务器 B、工作区在 B），你（A）想接着往下做，但不想复制代码，也不想把 C 的 SSH 密钥和 API Key 弄到自己机器上。

第一版目标：

- **远程附着**：A 看到 C 共享的工作区与会话，能看历史、实时跟随、继续发消息、在 C 授权时审批。
- **记录归所有者**：C 的 `state.json` 与 `conversations/<id>.jsonl` 是唯一事实来源；A 只保存在线镜像，不落盘。
- **数据不动**：不复制工作区文件；文件只在所有者 C（或 C 的服务器 B）。A 不接触 C 的 SSH 密钥、API Key 与 Harness 进程。
- **显式、可撤销**：默认不监听、不广播；C 显式开启共享、逐个确认配对，可随时改授权或取消配对。
- **照常用自己的服务器**：A 的对等连接独立于 A 自己与服务器的连接（A 自身仍只有单 active 服务器）。

## 2. 非目标（第一版不做）

- **不做移交/接管**：A 不能把会话所有权搬到自己的电脑；C 退出、切服务器或断网时共享就断开，A 不能离线继续。
- **不做离线队列**：A 断线期间不能发消息；重连后重新拉取目录与历史。
- **不做文件同步/复制/浏览**：没有 peer 文件 API，A 看不到 C 的文件内容（只能看到会话消息里出现的内容），也不提供 A 的文件给 C 的 Harness 用。
- **不做多 active peer / 公网中继 / 多主机 fabric / mDNS / TLS 证书**：仅限同一局域网，发现用 UDP 广播探测 + 单播应答。

## 3. 架构

```
A 的电脑（附着端）                                C 的电脑（所有者 / 对等网关）
┌────────────────────────────────────────┐      ┌──────────────────────────────────────────────┐
│ React UI（「我的工作区」/「共享工作区」/  │      │ React UI（「附近电脑与共享」：共享开关、       │
│   附近电脑）                             │      │   配对请求、审批方式、共享会话）               │
│   ↕ IPC (preload.cjs / main.mjs)        │      │   ↕ IPC                                      │
│ Controller (electron/lib/controller)    │      │ Controller (electron/lib/controller)          │
│   ├─ PeerClient ─┐                      │ LAN  │   └─ PeerServer / PeerGateway                │
│   │              ├─ 局域网 TCP 加密帧 ───┼──────┼──▶   ├─ 会话目录/历史/附着/事件转发（peer-controller）│
│   └─ HostAgent（A 自己的服务器，独立）   │ TCP  │      └─ HostAgent（C 当前连接的 Host）         │
│                                         │      │           ↕ ssh stdio（Host 协议 v2，不改）    │
│  A 的服务器连接保持不变                  │      │       host/host.mjs（零依赖）                 │
│                                         │      │           ↕ ACP / MCP                           │
│                                         │      │       Harness（C 本机或 C 的服务器 B）         │
└────────────────────────────────────────┘      └──────────────────────────────────────────────┘
```

- **C 的客户端作对等网关**：`PeerServer`（`peer-gateway.mjs`）把 A 的请求交给 `peer-controller.mjs` 的处理器，后者调用 C 自己 `Controller` 的 `sendPrompt`/`cancelTurn`/`replyPermission`/`setOption`/`createConversation` 等方法——C 的本地界面和 A 走同一套权威实现；Host 推来的 `session.event`/`session.permission`/`session.exited` 再由 C 广播给已连接的 peer。
- **Host 不改**：`host/host.mjs` 仍是 Host 协议 v2、单客户端，不监听网络端口；对等协同完全在 C 的客户端进程内完成。
- **桥接 RPC 仍归 C**：`acp_remote_a` 桥接只按工作区归属执行——工作区在 C 时由 C 执行，在 C 的服务器 B 上时沿用现有挂载/桥接逻辑；A 从不执行桥接 RPC，也收不到 C 的密钥。
- **两条链路独立**：A 的 `PeerClient` 连 C 的 `PeerServer`，不占用 A 与自身服务器的 SSH 连接；A 可以一边连着自己的服务器，一边附着 C 的会话。

## 4. 工作区与会话分类

### 4.1 共享的单位是工作区

C 侧“共享什么”由 `peerWorkspaces()` 从 C 自己的会话元数据即时归组算出（**不是持久化实体**）：本机会话键为 `local|<workspaceLocal>`（机器显示“本机”）；远程会话键为 `<profileId>|<路径>`（`filesSide=B` 取 `workspaceRemote`，否则取 `workspaceLocal`；机器显示 C 连接的主机名）。即**同一台机器上的同一个工作区路径归为一组**，跨机器同名路径不合并。组 id 为 `ws_<sha1(键) 前 10 位>`，名称为路径 basename，带 `conversationCount`。C 自己的侧边栏也按同样的键把对话分成可折叠的工作区组。

C 的共享设置（`peers.json` 的 `settings`）：

| 字段 | 含义 |
| --- | --- |
| `enabled` | 是否启动对等监听（允许配对与连接）；默认 `false` |
| `discoverable` | 是否应答局域网 UDP 探测；默认 `false` |
| `shareMode` | `off`（不共享，目录为空）/ `read`（只读）/ `continue`（可继续）；默认 `off`。开启监听（`enabled=true`）时若仍为 `off` 会自动规范为 `continue`，即“打开允许配对与连接”就等于共享，`off` 只表示没有在监听 |
| `port` | 监听 TCP 端口，默认 `45872`；被占用时自动改用临时端口并写回设置 |
| `name` | 本机显示名，默认主机名 |

共享模式效果：`off` 时 `catalog.pull` 返回空、`conversation.history`/`attach` 返回 `EPERM`、`session.prompt`/`cancel`/`setOption`/`conversation.create` 返回 `EPERM`；`read` 可看工作区清单、会话摘要与历史、收事件、`attach`，但 `prompt`/`cancel`/`setOption`/`create` 都被 C 以 `EPERM` 拒绝，A 端输入框与相关控件禁用；`continue` 在 `read` 基础上可发消息、取消回合、改选项、在 C 授权时审批，并可在共享工作区新建会话。
界面上的“允许被发现”“允许配对与连接”“只读/可继续”都是**点选即保存**（无需再点“保存”）；只有显示名需要单独保存。旧版本留下的 `enabled=true` + `shareMode="off"` 状态在加载时会自动升级为 `continue`，避免配对后看到空工作区。

> “只读”**不是**文件浏览——第一版没有读取 C 文件内容的接口，A 看到的只是工作区路径/名称元数据与会话消息（含工具调用标题、输入摘要等）。

### 4.2 A 侧：在线镜像与侧边栏

A 的 `Controller` 连上 peer 后依次调用 `peer.info`、`catalog.pull`，再对每个会话调用 `conversation.history`，在内存里维护 `sharedConversations`（id 形如 `peer:<peerId>:<C 的会话 id>`）。**这份镜像不写入 A 的 `state.json` 或 jsonl**；A 重启或重连后重新拉取。

A 的侧边栏分两块：

- **我的工作区**：A 自己的对话，按工作区分组（本机 `local|路径`；远程 `profileId|路径`；组标题为目录名，右侧显示机器标签），可折叠；组内按更新时间倒序。
- **共享工作区**：来自 peer 的共享会话，按 `peerId + workspaceId` 分组；组头显示工作区名、`对方名称 · 共享`、会话数，并带 `只读`/`可继续` 徽标；离线组另显示 `离线`。

共享会话的交互规则：

- **不能在本机删除**：标题栏删除按钮替换为提示图标，`deleteConversation` 对 `peer:` 前缀直接拒绝（“共享会话由对方电脑管理，不能在这里删除”）；C 删除会话后，A 经 `catalog.changed` 刷新时移除镜像。
- **只读**：输入框禁用并提示“该共享工作区为只读模式，不能发送消息继续对话”。
- **离线**：显示“对方电脑（X）当前离线，共享会话暂时无法使用”；已缓存历史仍可看；A 侧内存 runtime 与待处理权限清空；重连后重新拉取。
- **审批**：默认由 C 确认，此时 A 的权限卡片按钮禁用并提示“等待对方电脑确认工具请求（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）”；C 把该 peer 的 `approve` 改为 `peer` 后 A 才能操作。
- **运行态**：C 的会话正在执行回合时，A 的镜像同步为 `running:true` / `status:"running"`，输入框禁用；回合结束后恢复。A 端改选项、审批等操作若与 C 本机的操作竞争，由 C 的 `Controller` 权威串行处理（例如重复 prompt 返回 `EBUSY`）。
- 状态由 `publicSharedConversation` 计算（`online`、`readOnly`、`canApprove`），随快照下发界面。

工具审批归属：默认 `approve:"owner"`，C 在自己的会话里点允许/拒绝，A 只看到待审批状态；C 在已配对项上点“对方可审批工具”后 `approve:"peer"`，A 的审批经 `session.permissionReply` 回到 C 的 `replyPermission` 再回 Host。C 可随时改回，并始终保留在自己界面取消回合的权利（A 的取消也经 C 的 `cancelTurn` 执行）。审批来源**没有**独立审计日志；A 发的消息在 C 的记录里就是一条普通用户消息（协议不带 actor）。

## 5. 配对与发现

### 5.1 发现（UDP，零依赖）

- C 打开“允许配对与连接”后监听 TCP；再打开“允许被发现”后，`PeerResponder` 在 UDP `45871` 上监听并只应答探测。
- A 点“扫描”时 `scanPeers()` 才发探测：向 `255.255.255.255`、`127.0.0.1` 及每块非内部 IPv4 网卡的定向广播地址发 `probe`，**同时**对本机所在的 /24（或更小）IPv4 子网做一次**单播扫描**（跳过自身地址、网络地址、广播地址；/16 及更大网段与 169.254.* 不扫，最多 254 个目标），所有目标在 0 ms 与 350 ms 各一次，收集 1.5 秒内的单播 `announce`，忽略自身 `peerId`；两个实例在同一台电脑上也能经 `127.0.0.1` 互相发现。
  - 单播扫描是兜底：实测在默认启用了有状态防火墙的 Linux 扫描端上，广播探测的单播应答可能被丢弃（应答源地址是对方单播地址，而连接跟踪记录的是广播目标地址）；对每个主机单独发单播探测后应答稳定到达。广播仍保留，兼容不响应单播探测的实现。
  - 探测会按 `planProbeBatches()` 分摊到少量 UDP socket 上（每个最多 64 个探测、最多 8 个 socket）。单个 UDP socket 的默认发送缓冲只有约 208 KiB，发往尚无 ARP 表项的主机的数据报会先排队等 ARP；把整段 /24 × 2 个端口（500+ 探测）从一个 socket 一次发出会把发送队列撑满，排在后面的高地址主机（例如 `10.x.x.214`）的探测会被延迟数秒或被丢弃，表现为“同一 /24 内能 ping 通、单独探测有应答，但扫描总是发现不了”。拆成多个 socket 后每个发送队列都远低于上限，`10.x.x.214` 这类靠后的地址也能稳定发现。
- **默认不监听、不广播**；**手动地址兜底**：发现不到时在“手动配对”填 `地址` + `端口`（默认 `45872`）直接进入配对。已配对记录保存地址与端口，之后重连不再依赖发现。

### 5.2 配对流程

1. **C 准备**：打开「附近电脑与共享」，打开“允许配对与连接”（要被扫描到还需“允许被发现”）。开启即共享（默认“可继续”；想只读可在“共享模式”里点“只读”），点选即保存。
2. **A 发起**：扫描后点某台电脑的“配对”，或手动填地址+端口点“配对”。A 连到 C 的 TCP 端口发 `pair.begin`；C 生成 **6 位配对码**（120 秒有效），显示在 C 的“配对请求”里，同时显示 A 的名称、地址。
3. **C 确认**：C 核对后点**允许**（也可“拒绝”，A 收 `EREJECTED`）；C 点允许前 A 提交配对码会得到 `EPAIR_PENDING`。
4. **A 输入配对码**：A 输入 C 屏幕上的 6 位码并“确认配对”。C 校验通过后保存 A 的信任记录（含随机 token），并在 `pair.accepted` 里把 token 与自身身份用配对密钥加密封装给 A；A 解密校验后保存 C 的记录。配对连接随后关闭。
5. **配对即连接、连接即同步**：A 确认配对码后，`confirmPeerPair` 立即用新 token 发起 `hello` 握手（见 §6.4）并拉取 `peer.info`/`catalog.pull`/`conversation.history`，返回 `{peerId, peerName, connected, connectError}`；A 的侧边栏自动出现“共享工作区”与 C 的全部会话历史，**不需要再点“连接”，也不需要逐个手动同步**。若自动连接失败（例如 C 刚退出或网络抖动），配对仍然有效，返回 `connected:false` 与 `connectError`，界面提示并保留“重新连接”按钮。应用启动时 `autoConnectPeers()` 仍会尽力自动重连已配对且记录中有地址/端口的 peer；每次 `connected` 事件都会触发一次自动同步（`refreshPeer` 会合并并发调用）。

配对码由用户经可信渠道传递；C 的“允许”是必要步骤，拒绝或 120 秒超时则失败。C 端待处理配对最多 16 个。

### 5.3 断开、撤销与权限变更

- **断开**（A 端“断开”或网络断开）：只结束当前连接；A 的共享会话变离线、输入禁用、已缓存历史可见；C 的 Host 会话与记录不受影响；C 侧该 peer 显示离线。
- **C 端取消配对**：`unpairPeer` 先 `kickPeer` 给在线 peer 发 `peer.revoked` 并断开，再删除本机信任记录；A 收到 `peer.revoked` 后会断开、删除本机该 peer 的信任记录、清掉它的共享会话镜像并提示“对方已取消配对”，需重新配对。若 A 当时不在线（收不到通知），A 的旧记录仍在，重连会被 C 以 `ENOTRUSTED` 拒绝。
- **A 端取消配对**：删除 A 的信任记录并断开，清掉该 peer 的共享会话镜像；C 侧记录不会自动删除（C 可自行取消配对）；重新配对会覆盖旧记录与 token。
- **改审批方式**：立即生效并给 A 发 `catalog.changed`，A 重新拉取后更新 `approve`/`canApprove`。
- **改共享模式/显示名**：切换共享模式或保存显示名后 C 立即广播 `catalog.changed`；A 刷新后目录与只读/可继续状态随之变化。

### 5.4 防火墙与 AP 隔离排错

- **C 端**：放行入站 TCP `45872`（以设置里显示的“监听端口”为准，被占用时会换成临时端口）与（开启发现时的）入站 UDP `45871`；若 UDP 45871 无法绑定（被占用或被系统保留），响应端会自动改用 UDP 45873，扫描端会同时探测 45871 与 45873。Windows 首次监听会弹防火墙提示，勾选“专用网络”；Linux 用 `ufw`/`firewalld` 等放行对应端口或网段。监听地址是 `0.0.0.0`（所有网卡），目前不能只绑某一块网卡。
- **A 端**：出站 TCP `45872`；扫描时向 UDP `45871` 发探测并从临时 UDP 端口收单播应答（出站一般无需额外放行）。
- **Windows 实测补充**：若当前 WLAN 被 Windows 识别为“公用网络”，首次弹窗即使允许也可能不生效——实测入站 TCP 被静默丢弃，必须显式加规则（`New-NetFirewallRule -DisplayName "ACP Remote Peer TCP" -Direction Inbound -Protocol TCP -LocalPort 45872 -Profile Any -Action Allow` 与 UDP `45871` 同理）；更稳妥的做法是把该 Wi-Fi 设为“专用网络”。Windows 扫描端需先启用 `SO_BROADCAST` 才能向 `255.255.255.255` 发包（`peer-discovery.mjs` 在 bind 后调用 `setBroadcast(true)`；在 Linux 上该调用必须在 bind 之后，否则报 `EBADF`）。**发现端口被占用/保留**：Windows 上 UDP 45871 可能被系统保留（`bind` 返回 `EACCES`）；此时响应端自动改用 UDP 45873（`discoveryPort + 2`），扫描端会同时探测 45871 与 45873，无需手动改配置。
- **扫不到/连不上**常见原因：C 没打开“允许被发现”或“允许配对与连接”；路由器/AP 开启客户端隔离或两端不在同一子网/VLAN；防火墙拦了 UDP；C 端口被占用后换了端口，A 已配对记录不会自动更新（需用新端口重新配对）；C 睡眠/切网后地址变化（同样不会自动更新）；C 监听端口被另一实例占用。手动填地址可绕过发现；排错可先用 `127.0.0.1` 在同机双实例验证。

## 6. 协议（peerProtocol: 1）

对等协议与 Host 协议完全独立：另一套版本号、另一条 TCP 连接、另一套加密与帧格式；Host 协议仍为 v2（见 [docs/protocol.md](protocol.md) §9）。实现以 `electron/lib/peer/*.mjs` 为准。

### 6.1 传输与分帧

- TCP 默认端口 `45872`（`PEER_DEFAULT_PORT`），发现用 UDP `45871`（`PEER_DISCOVERY_PORT`）；两者存在 `peers.json` 的 `settings.port`/`settings.discoveryPort` 里，界面只读显示实际监听端口，不提供修改端口或发现端口的入口。
- 一帧 = 一行 UTF-8 JSON + `\n`；单帧上限 8 MiB，超限或解析失败断开/忽略；`peerProtocol: 1`，握手 magic `acp-peer/1`。
- 一条 TCP 连接分两阶段：**明文阶段**只允许 `pair.*` 与 `hello` 握手消息；收到加密后的 `hello.ok` 后切入**加密记录层**。明文阶段收到未知消息直接忽略。
- 连接上可同时有多个未完成请求，靠自增整数 `id` 对应；客户端默认请求超时 30 秒（`session.prompt`、`conversation.create` 等在调用处放宽到 31 分钟/120 秒）。

### 6.2 发现帧（UDP，明文，仅局域网）

| 消息 | 字段 | 说明 |
| --- | --- | --- |
| `probe` | `t:"probe"`, `v:1`, `nonce` | A 向广播地址与 `127.0.0.1` 发送 |
| `announce` | `t:"announce"`, `v:1`, `peerId`, `name`, `hostname`, `platform`, `port`, `nonce`, `expiresAt` | C 仅对探测做单播应答，`nonce` 原样回带；`expiresAt = now + 15000` |

### 6.3 配对（明文 JSON 行）

| 消息 | 方向 | 字段 | 说明 |
| --- | --- | --- | --- |
| `pair.begin` | A→C | `v`, `pairingId`, `identityPub`, `name`, `platform`, `ephPub` | 发起配对；`identityPub` 为 A 的 Ed25519 公钥（SPKI/base64） |
| `pair.challenge` | C→A | `v`, `pairingId`, `peerId`, `name`, `platform`, `identityPub`, `ephPub`, `expiresAt` | C 生成 6 位配对码并登记待确认请求（120 秒） |
| `pair.confirm` | A→C | `pairingId`, `proof` | A 输入配对码后提交；`proof = HMAC-SHA256(pairKey, "confirm:<pairingId>:<code>")` |
| `pair.accepted` | C→A | `data` | 用 `pairKey` 以 AES-256-GCM 封装的载荷（AAD `acp-peer/pair-accepted`）：`{token, peerId, name, platform, identityPub, proof}`，其中 `proof = HMAC-SHA256(pairKey, "accepted:<pairingId>:<code>")` |
| `pair.error` | 双向 | `code`, `message` | 错误码：`EINVAL`/`EBUSY`/`EPAIR_EXPIRED`/`EPAIR_PENDING`/`EBADCODE`/`EREJECTED` |

密钥：`pairKey = HKDF-SHA256(X25519(ephA, ephC), salt=pairingId, info="acp-peer/pair")`。C 只有在用户点“允许”且 `proof` 正确后才生成 token（32 字节随机，base64url）并保存 peer；A 校验 `pair.accepted` 的 `proof` 与 `identityPub` 后保存同一 token。

### 6.4 重连握手（明文 → 加密）

```
A                                        C
│ hello {v, peerId, identityPub, ephPub, nonce } ──▶ │ 校验已配对且 identityPub 一致
│ ◀── hello.challenge {v, peerId, identityPub, ephPub, nonce, sig} │ sig = Ed25519(transcript)
│ 验证签名/身份，算 sessionKey 与方向密钥            │
│ hello.auth {proof, sig} ─────────────────────────▶ │ proof = HMAC(sessionKey, "auth:<transcript>:<token>")
│                                                    │ sig = Ed25519(transcript)
│ ◀── 加密 hello.ok {v, proof, self, features}       │ proof = HMAC(sessionKey, "ok:<transcript>:<token>")
│ 验证 proof 后进入加密记录层                        │
```

- `transcript = "acp-peer/1|hello|aPeerId|bPeerId|aEphPub|bEphPub|aNonce|bNonce"`（`a` 为 A，`b` 为 C）。
- `shared = X25519(ephA, ephC)`；`sessionKey = HKDF-SHA256(shared, salt="<aNonce>|<bNonce>", info="acp-peer/session")`；方向密钥 `c2s`/`s2c` 分别由 `HKDF-SHA256(sessionKey, salt="c2s"/"s2c", info="acp-peer/record")` 派生。
- 错误：`hello.error {code, message}`，`EPROTO`（版本不符）、`ENOTRUSTED`（未配对或身份公钥不符）、`EINVAL`、`EAUTH`（proof/签名错误）；A 侧在 `hello.challenge` 身份与配对记录不一致时报 `EIDENTITY_CHANGED`。
- `hello.ok.features` 当前为 `["catalog","attach","host-share"]`；客户端记录但 MVP 不据此做能力门控。同一 `peerId` 重连会替换旧连接。

### 6.5 加密记录层

- 每帧为 `{"n": <序号>, "d": "<base64>"}`；`n` 每条连接、每个方向各自从 1 严格递增；`d = base64(nonce12 || AES-256-GCM(ciphertext) || tag16)`，AAD 为 `"<dir>:<seq>"`（`c2s`/`s2c`）。
- 序号不连续、解密失败或帧格式错误会立即销毁连接。
- 内部消息：`{t:"req", id, method, params}` → `{t:"res", id, result}` 或 `{t:"res", id, error:{code,message}}`；`{t:"evt", method, params}`（C→A 事件）；`{t:"bye"}`。

### 6.6 应用层方法（`peerHandlers()`）

所有方法由 C 侧实现；未知方法返回 `ENOTFOUND`。错误码：`ENOENT`/`EPERM`/`EINVAL`/`EBUSY`/`EUNSUPPORTED`/`EINTERNAL`（另有传输层 `EDISCONNECTED`/`ETIMEDOUT` 等）。

| 方法 | 参数 | 结果 | 权限与行为 |
| --- | --- | --- | --- |
| `peer.info` | — | `{peerId, name, platform, shareMode, approve, hostName, harnesses, workspaces}` | C 的显示名、共享模式、当前 Host 的 `hostName`/`harnesses`（id/kind/name/available）、共享工作区列表 |
| `catalog.pull` | — | `{shareMode, approve, hostName, harnesses, workspaces, conversations}` | `off` 时 workspaces/conversations 为空；会话项是摘要（不含 `messages`，补 `workspaceId`、`running`、`blockedReason`、`messageCount`） |
| `conversation.history` | `{conversationId}` | `{conversation, workspace:{id,name,path}, messages}` | `off` → `EPERM`；用于 A 拉取/刷新镜像 |
| `conversation.attach` | `{conversationId}` | `{ok:true, conversationId, shareMode}` | `off` → `EPERM`；在 C 侧登记 `peerId` 的附着集合（当前仅记录，未参与订阅/租约判定） |
| `conversation.detach` | `{conversationId}` | `{ok:true}` | 清除附着登记 |
| `session.prompt` | `{conversationId, text}` | `{turnId, stopReason, error}` | 仅 `continue`；调用 C 的 `sendPrompt` 并等待回合结束（最长 31 分钟）；C 忙/运行中 → `EBUSY`；空文本或发送失败 → `EINVAL` |
| `session.cancel` | `{conversationId}` | `{ok:true}` | 仅 `continue`；否则 `EPERM`（“对方以只读方式共享了此工作区，不能操作会话”）；调用 C 的 `cancelTurn` |
| `session.permissionReply` | `{conversationId, requestId, optionId}` | `{ok:true}` | 只有 C 把该 peer 的 `approve` 设为 `peer` 才允许，否则 `EPERM`；`optionId` 为 `null` 表示取消 |
| `session.setOption` | `{conversationId, configId, value}` | `{ok:true, configOptions}` | 仅 `continue`；否则 `EPERM`（“对方以只读方式共享了此工作区，不能修改会话配置”）；调用 C 的 `setOption` 并回传最新选项 |
| `conversation.create` | `{workspaceId, harnessId?, title?}` | `{conversationId}` | 仅 `continue`；工作区须属于 C 当前 active 服务器，否则 `EUNSUPPORTED`；在 C 上调用 `createConversation`（本机工作区走本机模式；服务器工作区按同工作区兄弟会话的 `filesSide`/`envAllow` 复用，默认 `filesSide=A`、`envAllow=AB`）；`harnessId` 缺省沿用同工作区已有会话的 Harness |

> 当前 A 端流程：连接后 `peer.info` → `catalog.pull` → 逐个 `conversation.history`，之后靠事件刷新，**并不强制调用** `conversation.attach`/`detach`；C 侧事件广播发给所有已连接 peer（`broadcastEvent`），也未按附着集合过滤。

### 6.7 事件（C→A）

| 事件 | 字段 | 触发与 A 侧处理 |
| --- | --- | --- |
| `catalog.changed` | `{}` | peer 连上、共享模式/名称变化、C 删除会话、C 的 Host 断开/退出等；A 60 ms 防抖后重新 `refreshPeer` |
| `conversation.changed` | `{conversationId}` | 回合结束/取消、权限回复、C 删除会话；A 重新拉取该会话历史 |
| `session.event` | `{conversationId, turnId, update}` | 转发 C 的 `applyUpdate` 产生的 ACP `session/update`，A 对镜像应用同样更新 |
| `session.permission` | `{conversationId, turnId, requestId, toolCall, options}` | A 设置待处理权限卡片（能否点击由 `approve` 决定） |
| `session.exited` | `{conversationId, code, signal}` | C 的 Harness 进程退出；A 清除 runtime 并把会话标为错误/断开 |
| `peer.revoked` | `{}` | C 取消配对时由 `kickPeer` 发送；A 收到后断开并提示“对方已取消配对” |

### 6.8 与 Host 协议的关系

Host 协议 v2 完全不变（见 [docs/protocol.md](protocol.md) §9）；`peer-controller` 只调用 C 自身 `Controller` 的现有方法，再把 Host 通知转成上表事件。对 A 暴露的是**目的受限的 API**而非 Host 方法透传：`sftp.*`/`mount.*`/`bye`/`session.create`/`session.close` 等不暴露；`conversation.create` 由 C 校验工作区后转成 C 自己的 `createConversation`。工作区在 C 或 C 的服务器 B 时，桥接 RPC 仍只发给 C 的客户端；A 不执行桥接，也拿不到 C 的 SSH 配置、`env`/API Key 或 SFTP 密钥。

## 7. 权限与安全模型

### 7.1 设备身份与本地存储

- 每台电脑首次启用对等协同生成一对 **Ed25519** 身份密钥；`peerId = "p_" + sha256(identityPub).slice(0, 16)`。身份私钥只在本机。
- 状态目录（与 `state.json` 同目录，即 Electron userData 或 `ACP_REMOTE_STATE_DIR`）下：`peer-identity.json`（`peerId`、`identityPub`、`identityPriv`、`name`、`platform`、`createdAt`）与 `peers.json`（`{version:1, settings, peers}`；peer 记录含 `id`、`name`、`platform`、`identityPub`、`token`、`approve`、`address`、`port?`、`role`、`lastSeenAt`、`createdAt`）。
- 两文件以 `0600` 写入（Windows 上 `chmod` 语义不生效，见 [docs/windows.md](windows.md)）；token 与身份私钥均为明文存储，**不是**系统 keychain。

### 7.2 配对码与 token

- 6 位数字配对码由 C 生成（`randomInt(0,1000000)` 补零），与 `pairingId`、当次 X25519 共享密钥绑定，120 秒过期；最多 16 个待处理配对。
- `confirm`/`accepted` 的 HMAC 都用配对码参与；A 校验 `accepted` 的 `proof` 与身份公钥；C 校验 `approved` 与 `confirm` proof 后才发 token；`pair.accepted` 载荷在配对密钥下加密，避免 token 明文上线。
- 配对成功后双方各存同一个 32 字节随机 token；后续每次重连都用它做双向 HMAC 证明（C：`hello.challenge` 签名 + `hello.ok` proof；A：`hello.auth` proof）。

### 7.3 加密与身份绑定

每次连接生成新的 X25519 临时密钥，ECDH + HKDF-SHA256 得会话密钥，再派生 `c2s`/`s2c` 两个 AES-256-GCM 密钥（12 字节随机 nonce、16 字节 tag）；`transcript` 绑定双方 `peerId`、身份公钥、临时公钥与 nonce，双方各自用 Ed25519 身份私钥对 `transcript` 签名。握手同时校验：C 的 `identityPub` 与配对记录一致、A 的 `identityPub` 与 C 的信任记录一致、双方 token proof 正确，否则 `EAUTH`/`EIDENTITY_CHANGED`。加密后所有应用层数据（消息、历史、权限、事件）都在记录层内；发现包、配对消息与握手消息是明文（配对载荷已说明）。

### 7.4 授权、审批与撤销

- **共享粒度**：C 侧全局 `shareMode`（`off`/`read`/`continue`），不按单个工作区或会话细分；`shareMode != off` 时 A 拿到 C 当前全部会话目录与历史。
- **能做什么**：`session.prompt`、`session.cancel`、`session.setOption`、`conversation.create` 都受 `shareMode=continue` 约束（只读时 C 端返回 `EPERM`，提示只读共享不能操作/修改配置/新建会话）；`conversation.history`/`attach` 在 `off` 时 `EPERM`；`catalog.pull` 在 `off` 时返回空目录（`peer.info` 仍返回基础信息供 A 显示在线状态与审批方式）；`session.permissionReply` 单独只校验 C 对该 peer 的 `approve=peer`（不再看 `shareMode`；只读/离线时 A 的界面会禁用审批按钮）。
- **较粗的校验（如实）**：`conversation.detach` 只校验/清除登记，未按 `shareMode` 拒绝；`session.permissionReply` 只校验 `approve=peer`，不再区分会话或 `shareMode`（所有会话共用 C 的全局 `approve`；只读/离线时靠 A 的 UI 禁用审批按钮）；`conversation.history` 只校验 `off`（`read` 与 `continue` 都可读全部会话历史）。
- **审批默认在所有者**：C 始终保留自己界面上的允许/拒绝与取消权；`approve=peer` 等于把“批准 C 机器上执行工具”的能力委托给 A，C 可随时改回。可继续模式下能发消息的 A 也能取消回合。
- **撤销**：取消配对删除本机信任记录并断开（C 端会发 `peer.revoked`）；没有“吊销 token 但保留配对”，也没有授权列表/过期时间。
- **没有实现**：审计日志、actor/来源标识、按会话授权、租约/单写者 fencing（并发控制依赖 C 的 `sendPrompt` 在回合金运行中直接拒绝，A 端也有本地 `running` 标记）。

### 7.5 威胁与限制（如实写）

- **仅局域网、无中继**：两台机器必须能直接互访（同子网或路由可达）；不能跨 NAT/公网；没有 TLS 证书/PKI 或 mDNS。
- **发现是明文**：开启“允许被发现”后，局域网内任何人都能通过 UDP 探测得到 `peerId`、显示名、主机名、平台、TCP 端口与源地址，也能向端口发垃圾数据（未配对连接只做基本帧解析，会被忽略或断开）。未开启发现时仍监听 TCP，未配对连接在 `hello` 阶段被 `ENOTRUSTED` 拒绝。
- **配对依赖 6 位码与用户核对**：C 必须点“允许”，C 屏幕上的配对码要由可信渠道告知 A；但 6 位码空间只有 10⁶ 且配对尝试没有速率限制，能主动中间人的局域网攻击者理论上可在 120 秒内枚举配对码（配对通道由 X25519 保护，但中间人可分别与两端协商并枚举 code 推导配对密钥）。因此**应在可信局域网内配对**；配对完成后的连接有 token + 身份签名，不依赖配对码。
- **无前向保密之外的更强保证**：每次连接有临时 X25519（前向保密）；身份私钥与 token 是长期静态密钥，泄露后可冒充该设备，直到对方取消配对。
- **token/私钥静态存储**：明文存放在 `0600` 文件里，无 keychain/系统凭据库；能读该用户状态目录的人可冒充设备。
- **A 被授予的能力不小**：`continue` + `approve=peer` 时，A 可以在 C 的机器（或 C 的服务器 B）上触发 Harness 工具执行（`a_shell` 只限制 cwd，不限制命令可访问范围）；只应把 `approve` 交给信任的电脑。A 还能读取共享的全部会话历史，包括消息中出现的代码/密钥片段。
- **无审计与来源**：C 无法区分某条消息/审批来自 A 还是本地；没有操作日志。A 取消配对后 C 侧旧记录仍在（需 C 自行取消）；A 侧对 C 取消配对后的旧记录也不会自动清除。
- **可用性**：无速率限制/连接上限；`shareMode` 一次只支持一个全局值；无多 peer 隔离；A 断线时正在跑的回合不会自动取消（由 C 取消或等回合结束）；A 端无离线队列。
- **数据边界**：不传文件；只有会话元数据与消息（含工具调用标题/输入摘要/输出摘要）经对等连接传输。

## 8. 使用步骤

### 8.1 C（共享方）

1. 左下角点“附近电脑”打开「附近电脑与共享」。
2. “共享设置”：打开“允许配对与连接”（要被扫描到还需“允许被发现”）；开启即共享，默认“可继续”，需要时点“只读”；开关和模式都是点选即保存。可改显示名（点“保存显示名”）。
3. 对方发起配对后，“配对请求”出现对方名称、地址与 6 位配对码；核对后点“允许”，并把配对码告诉 A；不认识的请求点“拒绝”。
4. 在“已配对的电脑”里管理：在线/离线、Host 主机名、可用 Harness；可切换“由我确认工具 / 对方可审批工具”，可“断开”或“取消配对”。
5. 保持应用运行并保持当前连接的服务器不变（切服务器或退出时 Host 随之结束，A 的共享会话会离线/无法继续）。
6. 工具审批默认在 C 自己的会话里点允许/拒绝；C 任何时候都可以停止/取消回合。

### 8.2 A（附着方）

1. 打开「附近电脑与共享」→“扫描”等局域网应答；或“手动配对”填 C 的 `地址` 与端口（默认 `45872`）。
2. 点某台电脑的“配对”；等 C 点“允许”后，输入 C 屏幕上的 6 位配对码并“确认配对”。
3. 配对成功即自动连接并自动同步：侧边栏直接出现 C 的共享工作区与会话历史，无需再点“连接”或逐个同步。应用启动时会自动尝试重连已配对的 peer（尽力而为）；对方稍后上线、断线或自动连接失败时，可点“重新连接”。
4. 侧边栏“共享工作区”出现 C 共享的工作区组：`只读` 只能看历史与实时事件；`可继续` 可在输入框发消息、停止回合；审批按钮是否可点取决于 C 是否把本机设为“对方可审批工具”。
5. 想在 C 的共享工作区新建会话：在“已配对的电脑”里点该电脑的“共享会话”→ 选共享工作区、Harness、可选标题 →“创建并打开”。要求 C 的共享模式为“可继续”，且 C 当前连接的就是该工作区所属的服务器。
6. 用完后可“断开”；不再信任时“取消配对”（共享会话镜像随之移除）。

## 9. 限制与已知问题

- **C 切服务器/退出/断网共享即断**：C 的 Host 随 active 服务器连接存在；A 侧共享会话变离线，只能看已缓存历史，不能发消息；重连后重新拉取。C 端创建共享会话也要求工作区属于当前 active 服务器，否则 `EUNSUPPORTED`。
- **A 不能离线发送**：没有离线队列；离线期间输入禁用；A 重启后镜像不保留，重连后重新拉取。
- **不复制文件、无文件浏览**：文件只在 C（或 C 的服务器 B）；A 看不到文件树/文件内容，只能通过会话消息了解。
- **不做移交/接管**：没有 epoch/lease、没有 `resume`/`load` 迁移；A 永远是附着端。
- **多 peer**：连接与广播在实现上可同时存在多个已连接 peer，但第一版没有多 peer 的占用/隔离/审计，按单 peer 场景设计与验证；同一 peer 重连会替换旧连接。
- **审批可能久等**：默认由 C 确认，C 不在或没看到时请求会挂着；A 无法代批（除非 C 改 `approve=peer`）；无超时自动拒绝/转交；无审计。
- **授权粒度较粗**：`shareMode` 与 `approve` 都是 C 的全局设置，不能按工作区/会话细分；只读拦截覆盖 `prompt`/`cancel`/`setOption`/`create`/`history`/`attach`，但 `detach` 不做只读校验；`attach`/`detach` 只做登记，不参与事件过滤。A 界面在只读/离线时也会禁用相应控件。
- **端口/地址变化不自动跟随**：C 端口被占用时换临时端口、睡眠/切网后地址变化，A 已配对记录里的地址/端口不会自动更新（发现结果也不回写已配对记录）；需用新地址/端口重新配对，或让 C 用固定端口并留在同一局域网。C 监听 `0.0.0.0`，不支持只绑单网卡。
- **没有 actor/审计日志**：A 的消息在 C 侧与本地消息无法区分；C 取消配对不会自动清掉 A 的旧记录（反之亦然）。
- **配对阶段的安全限制**：见 §7.5（6 位码无速率限制、发现明文、无 TLS 证书、token/私钥明文落盘）。
- **自动重连**：配对成功即自动连接、连接成功即自动同步工作区与会话；`autoConnectPeers()` 在启动时尽力重连已配对 peer。除此以外不做断线后台重连，失败或对方离线后需手动点“重新连接”。
- **Windows**：对等代码平台中立（`node:net`/`node:dgram`/`node:crypto`）。已在真实 Windows 11 上验证：同一台 Windows 上两个实例（两个独立 state 目录的 Electron 界面）完整走通发现→配对→连接→共享会话→继续对话→审批；以及 Linux 与 Windows 之间的跨机发现/配对/继续（两个方向，Controller 级）。**两台物理 Windows 机器之间**的完整 GUI 流程尚未实测（见 §10.3 与 [docs/windows.md](windows.md) 第八节）；防火墙需放行监听端口，`0600` 语义不生效。
- 没有 mDNS、公网中继、多主机 fabric。

## 10. 测试与演示

### 10.1 自动化测试

`tests/peer-unit.test.mjs`（纯单元测试，无需网络/进程）：Ed25519 身份与签名、X25519 ECDH、配对/握手 proof、AES-256-GCM 记录层（方向/序号 AAD、篡改失败）、`pair.accepted` 密封载荷、发现帧编解码、目标选择（广播地址、单播扫描的 /24 限制与自身/网络地址跳过）、回环 `PeerResponder` 应答。

`tests/peer.test.mjs`：

用两个真实 `Controller`（同一进程，各自独立的 state 目录与 `HOME`、各自的本地 Host + mock Harness）通过**真实**对等网关/客户端在回环 TCP/UDP 上通信，覆盖“发现 → 配对 → 目录/历史 → 只读/可继续 → 审批委托 → 断开/取消配对”主线；工作区为临时目录，Harness 是 `tests/helpers.mjs` 的 `writeMockHarness` 写出的 mock（场景 `basic`、`permission`）；TCP 与 UDP 端口用 `freePort()` 动态分配。

```sh
node --test tests/peer.test.mjs
# 或全量
pnpm test
```

三个用例：

1. **配对即连接、自动同步、只读共享与历史镜像**（`basic`）：默认双方 `peerSettings` 均为 `enabled:false`/`discoverable:false`/`shareMode:"off"`/`port:45872`；C 设 `enabled/discoverable/read` 并在指定端口监听；A 回环 `scanPeers` 发现 C → `beginPeerPair` → C 的 `pendingPeerPairings` 出现 6 位码 → C `approvePeerPairing` → A `confirmPeerPair`。测试**不再调用 `connectPeer`**：断言 `confirmPeerPair` 返回 `connected:true`、`connectError:null`，A 的 `peers[0].online` 立即为 `true`，且 `sharedConversations` 已自动出现并带 C 的完整历史（配对后自动连接 + 自动同步，无需逐个手动同步）。A 侧 `peers` 仅 1 台、`role:"guest"`、`online:true`、`approve:"owner"`，A 自己的 `peerSettings.enabled` 仍为 `false`；A 的共享会话带 `workspaceName`/`workspacePath`、`mode:"read"`、`readOnly:true`、`online:true`、`canApprove:false`、`blockedReason` 含“只读”，`messages` 与 C 完整历史一致；只读下 `sendPrompt` 失败（错误含“只读”）且镜像消息数/状态不变；A 的 `conversations` 不含任何 `peer:` 会话，C 的 `conversations` 仍只有自己那条且消息数不变。
2. **可继续 + 审批委托**（`permission`）：C 配对后切 `shareMode:"continue"`，A 经 `catalog.changed` 刷新为 `readOnly:false`、`blockedReason:null`；A `sendPrompt` 成功返回，回合在 C 运行；mock 触发审批时 A 与 C 看到同一 `requestId` 与选项；默认 `approve:"owner"` 下 A 的 `replyPermission` 被 A 的控制器直接拒绝（错误含“对方电脑确认”），C 待审批不变；C `setPeerApprove(peerId,"peer")` 后 A 的 `peers[0].approve==="peer"`、`shared.canApprove===true`，A 的 `replyPermission` 经 `session.permissionReply` 转到 C 的 `replyPermission`，回合完成；结束后双方消息角色序列/assistant 块类型/文本一致，C 本地记录写着 A 发的用户消息，A 本地 `conversations` 仍为空、C 仍 1 条。
3. **断开保留离线缓存、取消配对清理两侧**（`basic`）：A 断开后共享会话 `online:false`、`readOnly:true`、`canApprove:false`、`blockedReason` 含“离线”，缓存历史仍在，`peers[0].online:false`，`sendPrompt` 失败（错误含“未连接”）；A `unpairPeer` 后 A 的 `peers`/`sharedConversations` 清空，C 的已配对列表仍保留这条记录（不会因 A 单方面取消而悄悄删除）；C `unpairPeer` 后 C 的 `peers` 也清空、两侧 `sharedConversations` 为空，且**不会**关掉 C 的共享开关（`peerSettings.enabled` 仍为 `true`）。

未覆盖（需手测或后续补）：回环发现失败时的手动地址配对、`conversation.create` 新建共享会话、`session.cancel`、`session.setOption`、只读下 `cancel`/`setOption` 的 `EPERM` 断言、`conversation.attach/detach`、`session.exited`、`peer.revoked` 的在线通知、真实 DSH/Codex、Windows 双机。`tests/peer-unit.test.mjs` 另覆盖发现分片（`planProbeBatches` & 高地址目标）、`PeerResponder` 回环应答，以及 `PeerStore` 的“开启监听即共享 / 旧 `enabled=true`+`off` 迁移”。

### 10.2 演示脚本：`scripts/peer-demo.mjs`

零第三方依赖的手动演示：同一进程里用两个真实 `Controller` 模拟 C（所有者）与 A（客人），走完整条链路并打印关键状态；`HOME`/state/工作区都在系统临时目录，端口随机，不碰真实用户数据。

```sh
node scripts/peer-demo.mjs
```

13 步（任一步失败即以非零码退出并打印错误；成功时最后打印“演示完成”）：0. 双方各连本机真实 Host + mock Harness；1. C 建临时工作区并完成一轮本机对话（mock `permission` 场景触发审批，C 本机批准）；2. C 开启共享（`read`、发现、指定端口、名称“C电脑”）；3. A 扫描发现 C；4. A 发起配对，C 看到 6 位码并批准，A 确认配对（配对即自动连接，脚本断言 `connected:true`）；5. 自动同步共享工作区与历史（不调用 `connectPeer`）；6. 只读下 A 发消息被拒；7. C 改 `continue`，A 自动刷新；8. A 发消息（立即返回，回合在 C 执行）；9. A/C 看到同一 `requestId`，默认 owner 下 A 审批被拒；10. C 改 `approve=peer`，A 审批转发到 C 完成回合；11. 比较两端 transcript 一致，A 本地 `conversations` 为空；12. A 断开，变离线、缓存仍在、离线发送报“对方电脑未连接，无法发送消息”；13. 双方 `unpairPeer` 清理，C 的本地会话与历史保留。

### 10.3 手动验证建议（两端真机）

1. 两台同局域网电脑（或同一台机器的两个 state 目录/两个用户），分别启动应用。C 打开“允许配对与连接 + 允许被发现”，A 扫描（扫不到改手动地址 + 端口）。
2. 按 §5.2 完成配对（配对即自动连接并同步）；确认无需再点“连接”，侧边栏自动出现“共享工作区”、历史与 C 一致、C 发消息时 A 实时跟随、C 审批时 A 只读提示、切 `continue` 后 A 可发消息、C 切 `approve=peer` 后 A 可审批。
3. 断开/重连/取消配对/切共享模式，核对离线缓存、镜像清空与 C 本地记录不变；再按 [docs/windows.md](windows.md) 第八节验证 Windows 防火墙与发现。

### 10.4 真机验证记录

**同机双实例（Windows 11，10.0.26300，Node v24.16.0，两个 Electron 窗口）**：

- C 开共享（`continue`，显示名「Windows-主人」），A 扫描到 C → 配对请求在 C 界面显示 6 位码 → C 点允许 → A 输入配对码 → 连接成功；A 侧边栏出现共享工作区 `ws-owner` 与 C 的会话历史。
- A 发消息：C 界面出现待审批卡片，A 的权限卡片按钮禁用并显示“等待对方电脑确认工具请求”；C 点“允许一次”后，双方都看到同一轮新回复，A 的 `conversations` 仍为空（记录归 C）；A 的共享会话在 C 回合运行期间为 `running`。

**跨机（Linux 192.168.1.10 ↔ Windows 192.168.1.11，Controller 级、回环以外真实局域网）**：

- Linux 作为 A 扫描到 Windows 的 C（广播被丢弃时由单播扫描兜底）→ 配对码在 Windows 端脚本批准 → 连接 → 拉取共享工作区/历史 → 发消息 → 默认 owner 拒绝 A 审批 → C 改 `approve=peer` → A 转发审批 → 双方消息与块类型完全一致、A 本地无会话记录。
- 反向：Windows 作为 A 手动连接 Linux 的 C（Linux 侧防火墙未放行 UDP 发现，故用手动地址）→ 配对、连接、拉取历史、发消息、审批委托、消息一致，全部通过。

**Windows 作为 C 的入站发现与连接**：加防火墙规则前 Linux→Windows 的 TCP 被丢弃；加规则后 TCP 45872 可连、UDP 发现可用。Linux 扫描端对 Windows 广播探测的应答曾收不到，加入单播扫描后稳定发现。

**复测时发现并修复的扫描问题（Linux 扫描端 → Windows C，192.168.1.10 → 192.168.1.11）**：应用内点“扫描”始终发现不了已开启发现/共享的 Windows 主机，但手工向 `192.168.1.11:45871` 单独发探测能立即收到应答。原因是单播扫描把 /24 的 253 个主机 × 2 个端口（506 个探测）从同一个 UDP socket 一次发出；发往没有 ARP 表项的主机的数据报占住 socket 发送缓冲（Linux 默认约 208 KiB，约 220 个数据报），Node 发送队列里剩下的约 280 个探测要等 ARP 失败（约 3 秒）才能发出，排在约第 426 位的 `.214` 探测因此在 1.5 秒扫描超时内根本没发出去；顺序倒过来（先探测高地址）或只扫单端口时都能发现。修复为按 `planProbeBatches()` 把探测分摊到最多 8 个 socket（每个 ≤64 个探测），并把 45871/45873 两个端口的探测分散到不同 socket；同一网络环境下连续 5 次扫描均稳定发现 `win-pc 192.168.1.11:45872`，应用界面（Electron「附近电脑与共享」→「扫描」）能显示 `win-pc · Windows · 192.168.1.11:45872`。

**尚未验证**：两台物理 Windows 机器之间的完整 GUI 流程（本环境只有一台 Windows 主机）、Windows 上的真实 DSH/Codex、Windows 睡眠/切网后的重连。

**配对即连接 / 自动同步改造后的回归（2026-12-25）**：Linux 本地 `tests/peer.test.mjs`（3 个 e2e，不再调用 `connectPeer`，断言 `confirmPeerPair.connected===true` 且共享会话自动出现）、`tests/peer-unit.test.mjs`（含 `PeerStore` 开启监听即共享与旧状态迁移）、`scripts/peer-demo.mjs`、`pnpm typecheck`/`pnpm build` 全部通过；同一套 peer 测试在 Windows 主机（当时 192.168.1.11）上也全部通过。原 `.214` 主机已下线。

**新 Windows 主机真机复测（2026-12-25，Linux 192.168.1.10 ↔ Windows 11 192.168.1.12「Windows-PC」，Node v24.20.0，真实 DSH 0.2.0-rc.2）**：

- **部署**：Windows 主机（管理员账号 `User`，用户目录 `C:\Users\user`）上 `C:\Users\user\acp-remote-peer` 为最新代码；WLAN 被识别为“公用网络”，但入站规则 `ACP Remote Peer TCP`（TCP 45872）与 `ACP Remote Peer UDP`（UDP 45871）为 `Profile=Any`，实测可被 Linux 发现并连接。
- **Windows 本机真实 DSH**：新建本机会话 `Windows 实测`（工作区 `C:\Users\user\peer-workspace`，`dsh --profile acp`），发送中文提示后回复正常。期间发现并修复一个真实问题：npm 全局安装的 `dsh` 同时生成无扩展名 sh 脚本 `dsh` 和 `dsh.cmd`，旧解析逻辑先命中无扩展名的 `dsh`，导致 `spawn ...\npm\dsh ENOENT`；改为 Windows 上优先按 `PATHEXT` 匹配（`host/host.mjs` 的 `resolveCommandOnPath` 与 `electron/lib/platform.mjs` 的 `resolveCommand`），并补充单测。修复后 Harness 显示 `C:\Users\user\AppData\Roaming\npm\dsh.CMD`、版本 `0.2.0-rc.2`（原 `.214` 主机为 mock Harness，本次是首次在 Windows 上用真实 DSH 跑通）。
- **发现 → 配对 → 自动连接 → 自动同步（Linux ↔ Windows 跨机真机）**：Linux 端在「附近电脑与共享」点“扫描”，列表出现 `Windows-PC · Windows · 192.168.1.12:45872`（此前 Linux 单 socket 扫描队列溢出问题已修复；连续多次扫描稳定）；点“配对” → Windows 端「配对请求」显示 6 位码 `139895` → Windows 点“允许” → Linux 输入配对码并“确认配对”。**Linux 端没有点“连接”**：确认配对后 Windows-PC 立即变为“在线”，并自动同步出共享工作区 `peer-workspace`（`C:\Users\user\peer-workspace`）与会话 `Windows 实测`（含 Windows 上的真实 DSH 历史）；侧边栏出现“共享工作区 → peer-workspace → Windows 实测（可继续）”，无需手动逐个同步。
- **A（Linux）→ C（Windows）继续对话**：Linux 在该共享会话发消息“你好，我是 Linux A，通过局域网共享会话发来消息…”→ 在 Windows 的真实 DSH 上执行并回复“来自 Linux 的问候已收到”；随后再让 DSH 读取 `hello.txt`（回复 `hello from Windows-PC Windows host`）并写入 `approval-test.txt`（内容 `approved-from-dsh`，Windows 磁盘上确认文件存在）。双方 transcript 的角色、块类型与文本完全一致（各 8 条消息），记录保存在 Windows 的 `state.json`，Linux 本地 `conversations` 不增加共享会话。
- **审批**：当前 DSH 会话对工作区内 read/write 工具自动放行，未触发工具审批卡片；默认由 C 审批 / 委托给 A 的审批流程仍由 `tests/peer.test.mjs` + `scripts/peer-demo.mjs` 的 mock `permission` 场景覆盖，真实 DSH 下的审批卡片待后续用需要确认的工具（如命令执行/越权写入）补测。
- 真机截图：`assets/screenshot-peer-user-win-pairing.png`（Windows 端配对请求与 6 位码）、`assets/screenshot-peer-user-win-conversation.png`（Windows 端真实 DSH 对话）、`assets/screenshot-peer-user-linux-shared.png`（Linux 端配对后自动在线并同步出的共享工作区）。

## 11. 后续路线

- **P2（共享 Harness / 多 peer）**：当前已有 `conversation.create`，可在 C 的共享工作区新建会话；下一步是 C 显式共享 Harness 白名单/工作区根白名单、多 peer 同时附着的占用与审计、按 peer 的会话级授权、在线/离线自动重连。
- **P3（移交）**：`epoch`/`lease` + `resume`/`load`，把会话所有权从 C 迁到 A；需要单写者 fencing、旧连接降级、工作区在新执行者可见（同路径/同 Harness）与失败回滚。
- **文件能力**：只读文件树/按需拉取、显式复制（仍以 C 为事实来源），以及 A 的文件提供给 C 的 Harness（需要新的文件服务抽象）。
- **发现与安全增强**：mDNS 发现、系统 keychain 保存身份与 token、TLS 证书/指纹钉扎、配对尝试速率限制与配对码增强、审计日志与 actor 标识、更细的授权（按工作区/会话、可撤销列表、审批超时策略）。
