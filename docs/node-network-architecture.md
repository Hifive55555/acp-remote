# 节点网络架构演进

ACP Remote 的远程 Host 负责运行 Harness。节点网络负责提供可调度的资源能力。两者是不同的运行角色。

## 目标

本项目逐步演进为一个 AI Execution Fabric。

```text
本机 AI 会话
    │
    ├─ 本机 Harness 工具
    ├─ 本机工作区
    └─ 远程节点能力
           │
           ├─ Windows 文档渲染节点
           ├─ Linux 编译节点
           ├─ GPU 推理节点
           └─ 云端存储节点
```

AI 仍然可以在本机运行。某个工具调用的实际执行位置由会话绑定和调度策略决定。

## 五个核心对象

### Node

Node 是具有稳定应用身份的边缘节点。节点身份由持久化 Ed25519 公钥生成 `p_...` ID。网络地址只是节点的 endpoint，地址变化不会改变节点身份。

节点记录需要逐步包含以下内容。

```json
{
  "id": "p_...",
  "name": "Hifive-ASUS",
  "platform": "win32",
  "publicKey": "...",
  "endpoints": [
    {
      "kind": "ssh",
      "host": "10.227.139.205",
      "port": 22,
      "user": "Hifive",
      "hostKey": "SHA256:..."
    }
  ],
  "capabilities": [],
  "health": {}
}
```

SSH 主机密钥用于验证 endpoint。它不取代 Node 的应用身份。

### Capability

Capability 是节点提供的带版本的能力合同。能力清单应从只有 `id/kind/title` 的原型扩展为输入输出 schema、权限 scope、副作用等级、流式能力、制品能力和资源限制。

首批真实能力包括：

- `storage.workspace`
- `terminal.shell`
- `document.render`
- `document.convert`
- `document.inspect`

通用 shell 应作为高风险能力单独授权。文档渲染应优先通过受控 renderer profile 调用，避免模型直接构造任意 PowerShell。

### Binding

Binding 将会话槽位绑定到节点能力。建议使用稳定槽位名，例如 `renderer`、`storage` 和 `terminal`。

```json
{
  "conversationId": "...",
  "slots": {
    "renderer": {
      "nodeId": "p_...",
      "capability": "document.render"
    }
  }
}
```

模型看到的是 `b_render_document` 这类稳定工具。模型不需要选择任意节点，也不需要理解 SSH。

### Invocation

Invocation 记录一次能力调用的主体、会话、回合、工具调用、Grant、目标节点、状态、耗时和输出制品。后续要支持排队、进度、取消、重试、幂等键和审计。

### Artifact

文档和渲染结果不应塞进单次 JSON RPC。控制面只传 artifact 引用，数据面使用 SFTP 或分块通道传输。

```json
{
  "artifactId": "a_...",
  "sha256": "...",
  "mime": "application/pdf",
  "size": 123456,
  "name": "output.pdf"
}
```

## 三层网络结构

### Trust and Transport Plane

`peer`、LAN discovery、网关和 SSH 都属于传输层。它们提供节点之间的加密通道和节点目录，不直接定义会话业务。

### Resource and Capability Plane

`NetworkService`、Node Agent、Capability Registry 和 Grant 负责节点能力。每次调用都要校验目标节点、能力合同、主体、资源、scope 和有效期。

### Session and Tool Plane

Controller 把真实 ACP conversation 绑定到 network session。Host 通过 MCP 注入会话级节点工具，工具请求回到 Controller，再由 NetworkService 调度到远程节点。

```text
Harness（A）
  → acp_remote MCP
  → Controller Remote Capability Broker
  → NetworkService binding / Grant / audit
  → SSH transport
  → Windows Node Agent（B）
  → PowerShell / Office / renderer
  → Artifact
```

## Windows 节点垂直切片

Windows 节点不是完整 ACP Host。它是通过 SSH 启动的轻量 Node Agent，使用 NDJSON stdio 协议。

Agent 首次启动时持久化 Ed25519 应用身份，返回 `node.hello`。后续每次 `capability.invoke` 都带有 A 签发的短期 Grant。Agent 负责验证 issuer、subject、resource、签名和过期时间。

首个验证闭环是：

1. A 上的本地 AI 看到 `execution_node_list` 和 `execution_node_render`
2. MCP 请求进入 Controller
3. Controller 为当前 conversation 建立 Network Session，并把目标节点能力写入稳定槽位
4. NetworkService 生成短期 Grant
5. SSH transport 启动或复用 B Agent
6. Agent 在 Windows 上运行受控 PowerShell renderer
7. 输出通过 artifact 数据面回到 A
8. 现有预览组件显示 PDF 或图片

## 动态 IP

Node ID、SSH host key 和 endpoint 必须分别保存。

默认策略是路由器 DHCP reservation。应用层随后可以增加 DHCP DNS、mDNS 和签名 UDP discovery。发现公告只能更新 endpoint，不能改变已配对的 Node identity。

执行节点的 UDP discovery 默认使用 `45874`。附近电脑共享使用独立的 Peer discovery 端口 `45871`，两套协议不互相配对，也不共享节点注册表。

## 当前实现与后续工作

已有实现：

- `electron/lib/peer/` 的 LAN peer 身份、发现、配对和会话共享
- `electron/lib/node-network/` 的 NetworkService、transport、capability、placement 和 TrustService
- `host/host.mjs` 的 MCP bridge
- `scripts/windows-node-agent.mjs` 的 Windows Node Agent 原型
- `official-plugins/official.ssh-node-transport/` 的内置 SSH transport、身份固定和 endpoint fallback
- 本地 conversation 的 `nodeBridge` 会话平面，以及 `bridge.nodeList` / `bridge.nodeInvoke` Controller 路由

接下来应按垂直切片推进：

1. SSH Node transport 和 endpoint registry
2. 本地 Harness 的 `acp_remote` MCP bridge
3. A 到 B 的 artifact 上传和下载
4. `document.render` 的真实 Office/渲染器 profile
5. 任务状态、流式输出、取消和审计
6. Node 管理页、健康状态和会话 binding UI
7. Agent SDK、能力 schema、插件签名和更细粒度权限
