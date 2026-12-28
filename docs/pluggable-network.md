# 可插拔节点网络与远程共享设计（原型）

本文记录 `feat/pluggable-network` 工作区的研究结论和原型实现。目标不是把现有远程网关硬拆成一个普通插件，而是把「节点网络与协作」抽象成内核原语加插件类别，让简单网关、商户网关、团队共享、中心化多节点协作成为同一套接口上的不同组合。

## 1. 研究结论与边界

### 现有实现的问题

- 现有远程网关把传输通道、Peer 身份签名、`PeerClient/PeerServer` 接入点和设置页 UI 都在主进程内实现（`gateway/native.mjs`、`electron/lib/peer/`、`src/components/GatewaySettings.tsx`）。
- 现有插件 API 提供声明式 UI、事件、会话动作、密钥、存储、Harness 贡献、模型调用，但没有网络传输、Peer 控制、能力调度和授权凭证接口；插件宿主是独立子进程，使用换行 JSON 通信。
- 未来场景需要变化的是拓扑、账号/租户、团队策略、节点角色与会话调度，但稳定的部分始终是：设备身份私钥、端到端信任边界、会话/消息/审批、授权强制点和审计。这些应留在内核。

### 内核与插件分工

| 内核负责 | 插件负责 |
| --- | --- |
| 本机 Ed25519 身份私钥、节点 ID、受限签名 | 传输拓扑、目录发现、网关/Hub/P2P/中继实现 |
| 签名授权凭证（Grant）的验证、撤销、过期和授权强制点 | 账号、租户、团队、角色/等级策略，并把策略翻译成 Grant |
| 会话/消息/审批/会话绑定与审计（原型中为网络层会话绑定） | 会话放置/调度策略（Fabric/Placement） |
| 通用能力经纪：能力注册、调用、取消上下文、授权 | 存储、执行、计算、终端等节点能力实现 |
| 扩展运行时、插件生命周期、核心 API | 插件声明式 UI、配置和节点服务 |

## 2. 核心原语

原型新增 `electron/lib/node-network/`：

### 2.1 `TrustService`（`trust.mjs`）

- 本机身份仍是 `peerStore.identity`（Ed25519）。私钥不暴露给插件。
- 传输认证：插件调用核心 `ctx.network.signTransportChallenge(providerId, challenge)`，核心对 `acp-network-auth:<providerId>:<challenge>` 做域分离签名。网关只验证签名，不接触应用层密钥。
- 授权凭证（Grant）：
  ```json
  {
    "v": 1,
    "id": "g_...",
    "issuer": "p_...",
    "issuerPub": "...",
    "subject": "p_...",
    "resource": "session:s_... / capability:p_.../<plugin>/<kind>/<id> / capacity:*",
    "actions": ["session.read", "session.send"],
    "constraints": { "expiresAt": "ISO", "readOnly": false },
    "issuedAt": "ISO",
    "signature": "ed25519"
  }
  ```
- 固定字段的规范 JSON 参与签名；验证时检查形状、签发者公钥与节点 ID 匹配、签发者是否可信、签名、撤销列表、过期时间、资源/动作通配和 `readOnly` 约束。
- 授权模型默认拒绝：只有本地节点可直接操作本地资源；远端节点必须携带由可信签发者签发的有效 Grant。
- 撤销立即在本地生效；过期/篡改/不受信签发者的 Grant 被拒绝（有单元测试覆盖）。

### 2.2 `NetworkService`（`service.mjs`）

- 传输提供者注册表：绑定 `PluginManager`，从活跃插件收集 `transports`、`capabilities`、`placements` 元数据。
- 节点目录：本地节点描述（含本机能力和公钥）+ 各传输插件上报的远端节点；节点描述包括 `id/name/platform/enabled/capabilities`，传输插件负责从网关目录刷新。
- 通道：插件侧通道通过宿主桥接成内核的 `Duplex` 流；同一套通道上运行轻量的节点 RPC（当前为换行 JSON）：
  - `ping`：验证发现和通道往返；
  - `capability.invoke`：携带能力引用、资源标识、调用上下文和短期 Grant，远端节点校验通道发送者身份、Grant 签名/签发者/资源/动作后调用本地能力插件。
- 会话绑定：原型中 `NetworkService` 有自己的会话记录和绑定文档，一个会话可以给槽位绑定不同节点能力：
  ```json
  {
    "slots": {
      "storage": { "nodeId": "p_...", "pluginId": "official.node-capabilities", "capabilityId": "storage", "kind": "storage.workspace" },
      "compute": { "nodeId": "p_...", "pluginId": "official.node-capabilities", "capabilityId": "compute", "kind": "compute.tool" }
    }
  }
  ```
- 调度：`planBinding` 调用 Placement 插件，插件根据节点目录和槽位需求返回方案；核心校验节点存在、能力匹配、请求者拥有 `session.bind` 权限后落库；`invokeCapability` 每次调用前检查 `session.invoke` 权限。
- 跨节点调用：本地签发 60 秒有效的临时能力 Grant（`capability:<targetNodeId>/<pluginId>/<kind>/<id>`，subject 为当前节点），经传输通道发给目标节点，目标节点校验后执行能力插件并返回结果。

### 2.3 插件宿主与核心 API

`electron/lib/plugin-host.mjs` 新增服务插件上下文（仍为可信代码模型）：

- `ctx.network`：`identity()`、`signTransportChallenge(providerId, challenge)`、`nodes()`、`localNode()`
- `ctx.trust`：`grant()`、`revoke()`、`list()`、`authorize()`、`addIssuer()`
- `ctx.sessions`：`create()`、`get()`、`list()`、`bind()`、`plan()`、`authorize()`、`invokeCapability()`
- `ctx.transports.register(provider)`：`start(env)`、`stop()`、`listNodes()`、`dial(remoteNodeId, options, channel)`；`env` 提供 `localNode`、`setNodes(nodes)`、`accept(remoteNodeId)`。
- `ctx.capabilities.register(capability)`：`id`、`kind`、`invoke(request, context)`。
- `ctx.placements.register(placement)`：`id`、`plan(input)`。
- 新增插件事件：`network.nodes.changed`、`network.session.changed`。

`PluginManager` 新增：

- `listTransports()`、`listCapabilities()`、`listPlacements()`
- `callPluginService()`、`callCapability()`、`callPlacement()`
- `onStream()` / `writeStream()` 通道桥接
- 宿主 READY 结果中保存 `transports`/`capabilities`/`placements` 元数据

`Controller` 已创建 `this.network = new NetworkService(...)` 并挂到现有 `PluginManager`，`handlePluginCall` 把 `network.*` / `trust.*` 核心调用转发给网络服务，保留原有会话、Harness、存储和密钥核心调用。

通道协议现状：插件通道数据在宿主 JSON 行协议上以 base64 帧传输（`{op:"stream", event:"open"/"data"/"close"/"nodes"/"reset"}`）。这是原型实现，生产化应改为独立受监管 worker + 二进制长度前缀多路复用，或带随机令牌的本地 socket，避免 JSON/base64 开销和与普通插件共享宿主生命周期。

## 3. 示例插件与参考网关

`examples/network-plugins/`：

- `official.gateway-transport`：WebSocket 网关传输插件。从 `ctx.storage` 的 `config` 读取 `{ url, tenant?, accountToken?, reconnect? }`，连接网关、签名注册、接收设备目录、建立/接受通道并复用 WebSocket（35 字节帧头：18 字节节点 ID + 16 字节 nonce + 1 字节类型 1/2/3）。同一插件同时支持简单桥接和租户模式。
- `official.node-capabilities`：按 `config.capabilities` 注册 `storage.workspace`、`execution.harness`、`compute.tool`、`terminal.shell` 四种原型能力（内存确定性实现）。
- `official.fabric-scheduler`：Placement 插件，根据槽位需求（`slot`、`kind`、可选 `capabilityId/preferNodeId`）从节点目录选择节点，优先让不同槽位分布到不同节点。
- `official.team-policy`：团队策略插件。`ctx.storage` 的 `team` 保存角色动作映射和成员；设置页动作 `applyPolicy` 为资源（如 `session:s_...`）撤销旧 Grant 并通过 `ctx.trust.grant` 重新签发角色对应的签名 Grant。

`prototype/gateway-bridge.mjs` 是参考网关/Hub 服务：

- WebSocket 传输认证（Ed25519 challenge 校验），按节点 ID 去重。
- 维护设备目录；可选 `accounts` 映射校验租户和账号令牌。
- 目录广播和二进制通道转发都限制在同一租户内；不同租户、未注册客户端、错误令牌被拒绝。
- 不解析应用层负载；可作为简单桥接、商户网关和中心 Hub 的原型服务端。

## 4. 场景覆盖情况（原型验收）

| 之前提到的场景 | 原型实现状态 | 测试覆盖 | 尚未实现/生产化缺口 |
| --- | --- | --- | --- |
| 1. 最简单的网关：只做桥梁发现 | **已实现原型**：`official.gateway-transport` 插件连接参考网关完成注册、目录发现、通道拨号/接受，节点 RPC ping 往返成功 | `tests/node-network-plugin.test.mjs` 场景 1 | 尚未替换/接入正式 `gateway/native.mjs`、现有 `PeerClient/PeerServer`、共享工作区/会话 UI；正式内置网关仍保留原实现 |
| 2. 服务商户网关 + 账户隔离 | **已实现原型**：参考网关支持租户账号表，插件携带 `tenant/accountToken`；同租户互相发现和转发，跨租户不可见且不可拨号，错误令牌被拒绝 | 场景 2 | 尚无真实账号系统、注册/登录、计费/配额、租户管理 UI；参考网关内存保存在线表 |
| 3. 团队共享 + 权限等级 | **已实现原型**：核心签名 Grant + 团队策略插件把角色翻译成 Grant；会话读/发/审批/绑定/调用能力按权限强制执行；支持撤销、过期、篡改检测、`readOnly` | 场景 3 + trust 单元测试 | 尚未接入现有会话/Peer 消息与审批 UI、工作区文件操作权限尚未逐个走 Grant 检查；可信签发者目前需显式配置，没有团队邀请/成员同步流程 |
| 4. 团队中心接入点 + 存储/执行/计算/终端边缘节点，同一会话调度不同节点能力 | **已实现原型**：4 个边缘节点经 Hub 网关发现并声明能力，Placement 插件为同一会话的 4 个槽位选择对应节点，核心绑定后通过 Hub 通道向各节点发起带 Grant 的能力调用并返回结果 | 场景 4 | 四种能力均为确定性内存/模拟实现，不是真实工作区存储、Harness 执行节点或 PTY；无流式输出/取消传递、故障重绑、节点健康探测、HA；管理界面与移动端未接入 |

其他已有测试：`network service is wired into the application Controller and plugin host` 验证应用 `Controller` 已把网络服务和插件宿主连接起来（加载能力插件后可从核心看到本机能力）。

## 5. 已知限制与下一步

1. **传输数据面性能**：当前为 JSON 行 + base64；下一步引入节点服务插件独立 worker 和二进制多路复用，设置每通道/每插件配额和背压。
2. **远端撤销传播**：临时能力 Grant 只有 60 秒有效期，远端节点只校验签名/签发者/过期；正式实现需要撤销列表分发或短期票据刷新机制，并把可信签发者绑定到配对/团队信任关系。
3. **真实业务接入**：将现有远程网关迁移为 `official.gateway-transport`（或内核内置 provider），让 `PeerClient/PeerServer` 通过 `NetworkService` 通道连接；把现有会话/消息/审批接入 Grant 授权检查；团队策略插件接入真实设置页；为节点能力提供真实 Storage/Harness/PTY 适配器。
4. **Android**：`nodejs-mobile` 下插件宿主的 worker 启动方式尚未适配；移动端若要依赖节点服务插件，需要先完成这一层验证。
5. **插件权限**：插件清单里的 `permissions` 目前仍为声明式，插件按可信代码处理，不是安全沙箱。

## 6. 复现测试

```sh
node --test --test-concurrency=1 tests/node-network-plugin.test.mjs
```
