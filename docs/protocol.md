# 客户端 ↔ Host 协议（Protocol v2，Beta12）

> Beta12 是破坏式更新。适用版本为 Beta12 客户端与 Host（`protocol: 2`），不再承诺旧客户端、旧 Host 或旧插件描述符兼容。Host `0.8.0` 在 `0.7.0` 基础上新增引导式认证（`capabilities.harnessAuth`、`harness.auth*` / `harness.authProgress`）、Codex/DSH 共享 Harness 凭据作用域（`capabilities.harnessCredentials`，`session.create` / `harness.auth` 可选 `credentialRef`）与只读 Git 能力 `capabilities.workspaceGit` 与 `workspace.git*` 方法（Beta13 实验，第二阶段补充 `workspaceGitRefs` / `workspaceGitTurns` 能力位与 `workspace.gitRefs` / `workspace.gitTurn*` 方法，多仓库工作区补充 `workspaceGitLocations` 能力位与 `workspace.gitLocations` 方法）；历史字段仍在协议实现中保留，新的 Harness 运行时、Profile 与健康状态字段以当前实现为准。
> 协议以 `host/host.mjs` 的实现为准；本文档把线上格式固定下来，方便以后用 Rust 重写 Host、做独立可执行 Host，或接入 Android / Web 客户端。

客户端（电脑 A）与 Host（服务器 B，或本机 localhost 模式下由客户端拉起的 Host）之间只有一条 stdio 连接，上面跑的就是这份协议。以下所有方法名、通知名和 RPC 名都来自 `host/host.mjs`，未在代码中实现的名字不在本文档中。

## 1. 传输与分帧

- **两条单向管道组成一条全双工连接**：客户端写 Host 的 `stdin`，Host 写客户端 `stdout`；Host 的诊断日志写 `stderr`，不属于协议。
- 两种运行方式使用完全相同的帧格式：
  - **远程模式**：`ssh <目标> 'node ~/.acp-remote/host.mjs'`，即系统 OpenSSH 的 stdio；
  - **本机模式**：客户端把 `host/host.mjs` 作为子进程启动（Electron 下通过 `ELECTRON_RUN_AS_NODE=1` 复用应用自带的 Node）。
- **一帧 = 一行 JSON**：UTF-8 编码，`JSON.stringify(obj) + "\n"`。没有 `Content-Length` 头，也不使用 LSP 式头部分帧。JSON 字符串会转义换行，所以正常消息不会跨行。
- **宽松解析**：空行、无法解析的 JSON、不是对象的行，接收方都忽略且不回复错误（如果被丢弃的是请求，发送方最终会超时）。Host 对 JSON 解析失败会写一条限频 `stderr` 诊断（最多每 5 秒一条），不会让 Host 崩溃。
- **帧长度上限**：Host 对单条客户端输入帧和单个 Harness 输出帧默认限制为 16 MiB（环境变量 `ACP_REMOTE_MAX_FRAME_BYTES` 可调）。超限的输入帧被丢弃并写 `stderr`；超限的 Harness 输出帧会关闭该会话（`EACP_PROTOCOL`）并终止其进程树，其它会话不受影响。
- **背压**：Host 给客户端的输出进入发送队列；当排队数据超过 8 MiB 时暂停读 `stdin` 与 Harness 的 `stdout`，客户端的读取恢复后再继续，避免慢客户端导致 Host 内存无限增长。
- `params` 可以省略（Host 默认按 `{}` 处理）；`hello` 还明确容忍 `params` 缺失或不是对象。其它方法应始终传对象，否则可能得到 `EINTERNAL`。
- 双方都忽略未知字段。未知方法名返回错误 `ENOTFOUND`；未知通知/未知 `id` 的响应被忽略。
- 一条连接上可同时有多个未完成请求，靠 `id` 对应：客户端请求的 `id` 是自增整数；Host 发给客户端的桥接 RPC 使用字符串 `id`（`srv-<n>`）。
- Host 正常退出（`bye`、管道关闭）或收到 SIGTERM/SIGINT 时执行同一套幂等清理：失败仍等待中的桥接 RPC、关闭 MCP 服务、对每个会话清理权限、尽量发 ACP `session/close` 后终止整棵 Harness 进程树、卸载活动挂载；`bye` 的响应会先写完再开始清理。退出码：`bye` / 输入关闭为 `0`，SIGTERM 为 `143`，SIGINT 为 `130`，`stdout` 写失败为 `1`。客户端应拒绝所有未完成请求。
- **Host 端可调参数**（环境变量，默认值）：`ACP_REMOTE_MAX_FRAME_BYTES`（16 MiB）、`ACP_REMOTE_PROMPT_TIMEOUT_MS`（回合空闲超时 30 分钟，收到 Harness 消息或权限/提问回复会重置）、`ACP_REMOTE_PROMPT_CANCEL_GRACE_MS`（30 秒，见 §4.10）。

一帧的流向：

```
客户端 ──{id, method, params}──────────▶ Host      客户端请求
客户端 ◀──{id, result} / {id, error}──── Host      响应
客户端 ◀──{method, params}───────────── Host      通知（无 id，无需回复）
客户端 ◀──{type:"rpc", id, method, params}─ Host  Host 请客户端执行电脑 A 操作
客户端 ──{type:"rpc", id, result|error}─▶ Host     桥接 RPC 的结果
```

## 2. 消息类型

### 2.1 客户端 → Host：请求与响应

```json
{"id":1,"method":"hello","params":{"clientCapabilities":{"platform":"linux","localExec":{"shell":"bash"},"mount":true,"fileService":false,"elicitation":{"form":true},"session":{"compaction":{}}}}}
```

成功：

```json
{"id":1,"result":{...}}
```

失败：

```json
{"id":1,"error":{"code":"ENOENT","message":"会话不存在"}}
```

- `code` 是**字符串**错误码（不是 JSON-RPC 的数字错误码），`message` 是可直接展示的中文说明。
- 客户端请求不要带 `type` 字段；只有 `type: "rpc"` 的消息会被 Host 当作桥接 RPC 的结果处理。
- 错误码：

| 错误码 | 含义 |
| --- | --- |
| `EINVAL` | 参数缺失或格式不对（无效路径、未知 harnessId、空消息、无效的回答动作或内容、`harness.sync` / `harness.install` 校验失败等） |
| `ENOENT` | 会话 / 权限请求 / 提问请求不存在 |
| `EUNSUPPORTED` | 当前环境不支持该操作（Harness 不支持仅 A、Harness 不可用、`harness.install` 时 Host 没有可用的 npm） |
| `EBUSY` | 当前会话已有回合正在运行 |
| `ENOTFOUND` | 未知方法 |
| `EINTERNAL` | 未带错误码的异常兜底、`harness.install` 执行 npm 失败等 |
| `EMOUNT` | `mount.create` 挂载失败（如 sshfs 超时） |
| `EACP` | 转发 ACP 请求失败时的兜底 |
| `EACP_SPAWN` | Harness 进程启动失败 |
| `EACP_DISCONNECTED` | Harness 进程已退出 / 管道已关闭 |
| `EACP_TIMEOUT` | 等 Harness 响应超时 |
| `EACP_BRIDGE` | Harness 自带的 ACP 桥接入口未激活（如 DSH 桥接插件导入失败），Host 已从 stderr 捕获诊断并提前结束挂起请求 |
| `EACP_RPC` | Harness 返回了 JSON-RPC 错误；Host 会保留 `error.message` 并合并可读的 `error.data` 细节（如 codex-acp 放在 `data` 中的凭据失效说明） |
| `EACP_PROTOCOL` | Harness 返回缺少 `sessionId` 等协议错误 |
| `EACP_UNSUPPORTED` | Harness 不支持所请求的 ACP 能力（如恢复会话），或当前会话无法继续上一轮请求 |

- 客户端会合并 `EACP_RPC` 的 `error.message` 与可读 `error.data` 细节（超长截断），并把认证类错误（如 `Authentication required`、未认证、API Key/凭据缺失、登录失效、访问令牌无法刷新、刷新令牌被撤销/过期、`token_revoked` 等）归类为「认证错误」，在错误卡片中给出可读的修正提示（保存 API Key、重新登录或复用 Host 登录/配置）。

客户端侧还有自己的请求超时（不属于 Host 协议，但未来实现可参考）：`hello` 30 秒、`harness.list` 20 秒、`harness.sync` 60 秒、`harness.install` 11 分钟（Host 内部 npm 超时 10 分钟）、`session.create` 120 秒、`session.prompt` / `session.continue` 空闲 31 分钟（随 Host 的 `session.event` / `session.permission` / `session.question` 等会话活动重置；Host 内部回合空闲超时 30 分钟）、`session.cancel` / `session.close` 10 秒、`session.setOption` / `session.permissionReply` / `session.questionReply` 30 秒 / 15 秒 / 15 秒、`mount.create` 70 秒、`mount.remove` / `sftp.installKey` 15 秒、`bye` 3 秒。超时后客户端丢弃该 `id`，之后才到的响应被忽略。

### 2.2 Host → 客户端：通知

没有 `id`，客户端不需要回复：

```json
{"method":"session.event","params":{"sessionId":"...","turnId":"...","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"..."}}}}
```

| 通知 | params | 说明 |
| --- | --- | --- |
| `session.event` | `{sessionId, turnId, update}` | Harness 的 ACP 会话事件。`sessionId` 是 `session.create` 返回的 Host 会话 id；`turnId` 是当前回合 id，回合外可能为 `null`；`update` 是 ACP `session/update` 的载荷。客户端已处理的 `sessionUpdate`：`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`usage_update`、`config_option_update`、`current_mode_update`、`available_commands_update`、`compaction_update`、`compaction_summary_chunk`；另会把 `quota/status_update`、`auth/status_update` 作为 `{sessionUpdate:"quota/status_update", ...}` 透传。`agent_message_chunk` 的 `content` 除文本外还支持 `{type:"image", mimeType, data}` 以及内嵌图片资源 `{type:"resource", resource:{mimeType:"image/...", blob}}`（PNG/JPEG/GIF/WebP，解码后单张最多 5 MiB）；Host 和客户端都会丢弃非法或超限图片。客户端把合法图片存入本机会话附件目录，消息日志与渲染层事件只携带附件引用。`agent_message_chunk` 可附带 `_meta["acp-remote.compaction"]`（见下文），标准 ACP 压缩约定则使用 `compaction_update` / `compaction_summary_chunk`；两者都显示为压缩提示卡片。不认识的 `sessionUpdate` 客户端忽略。 |
| `session.permission` | `{sessionId, turnId, requestId, toolCall, options}` | Harness 通过 ACP `session/request_permission` 请求工具审批。`requestId` 是 Host 生成的 UUID，客户端回复 `session.permissionReply` 时使用。`toolCall` 为 `{toolCallId, title, kind, status, rawInput}`（`rawInput` 是截断到 4000 字符的 JSON 字符串或 `null`；缺省 `title: "请求权限"`、`kind: "other"`）；`options` 为 `[{optionId, name, kind}]`，只保留带字符串 `optionId` 的项。 |
| `session.question` | `{sessionId, turnId, requestId, mode, message, requestedSchema, toolCallId}` | Harness 通过 ACP `elicitation/create`（`mode: "form"`）请求用户填写/选择答案。`requestId` 是 Host 生成的 UUID，客户端回复 `session.questionReply` 时使用；`requestedSchema` 是校验过的 ACP `ElicitationSchema`（`type: "object"` 且带 `properties`，JSON 长度上限 256 KB）；`toolCallId` 可关联到工具调用。仅当客户端在 `hello` 里声明 `elicitation.form` 时才发给 Harness（见 §3.5）。 |
| `session.interactionClosed` | `{sessionId, requestId}` | 一个尚未回复的 `session.permission` 或 `session.question` 被撤销：Harness 用 `$/cancel_request` 收回请求、回合结束/失败时 Host 清理，或 Harness 退出。客户端应移除对应卡片；之后再用同一 `requestId` 回复会得到 `ENOENT`。 |
| `session.exited` | `{sessionId, code, signal}` | Harness 进程退出。此后该会话的未完成请求以 `EACP_DISCONNECTED` 结束；客户端把会话标记为断开/错误。 |
| `harness.authProgress` | `{loginId, pluginId, harnessId, methodId, phase, chunk?, error?, exitCode?, signal?}` | 引导式 Harness 登录任务（`harness.auth`）的输出与状态。`phase` 为 `running` / `succeeded` / `failed` / `cancelled`；`running` 时 `chunk` 为去 ANSI/控制字符并已对密钥变量值脱敏的输出片段；终态可带 `error`、`exitCode` 与 `signal`。属于瞬态事件，不写入状态文件。 |

**上下文压缩元数据（`_meta["acp-remote.compaction"]`）**

- 位置：通常放在 `sessionUpdate: "agent_message_chunk"` 的 `update._meta` 上；`content.text` 仍携带兼容旧客户端的可读文本（例如 `Compacted 12 history items (~3000 tokens).`）。
- 结构：`{status, trigger?, items?, tokens?, summary?, error?, id?}`。`status` 为 `"running" | "done" | "failed"`（缺省按 `"done"`）；`trigger` 为 `"manual" | "auto"`；`items` 是压缩的历史条目数，`tokens` 是压缩前被替换内容的估算 token 数；`summary` 是可选的压缩摘要 Markdown；`error` 是可选失败原因；`id` 用于同一压缩通知的原地更新。
- 处理：Host 与客户端都会校验字段、丢弃未知字段并截断文本（摘要最多 50000 字符、错误最多 4000 字符、`id` 最多 200 字符）。客户端把它存为助手消息中的 `{type:"compaction", ...}` 块，前端渲染为独立的压缩提示卡片（可展开查看摘要）；旧客户端不认识该字段时仍把 `content.text` 显示为普通助手消息。`session/load` 重放历史时也可以发这类更新；客户端在非运行/断开状态收到回放更新时按现有规则忽略。

**ACP 标准压缩更新（`compaction_update` / `compaction_summary_chunk`）**

- 仅当客户端在 `hello` 声明 `clientCapabilities.session.compaction: {}` 时，Host 才在 ACP `initialize` 中向 Harness 声明 `session.compaction: {}`。旧客户端不声明时，支持该约定的 Harness（如 Claude Agent ACP）继续使用自己的旧式工具卡/文本表示。
- `compaction_update`：`{compactionId, status, summary?, error?, _meta?}`，`status` 为 `in_progress` / `completed` / `failed` / `cancelled`（缺失或 `null` 按补丁语义处理）。`summary` 是 `ContentBlock[]` 或 `null`，按补丁语义：省略保留已流式累积的摘要，`null` 或 `[]` 清空，具体数组替换；`error` 同样按补丁语义处理。
- `compaction_summary_chunk`：`{compactionId, content}`，按接收顺序把摘要文本追加到同一 `compactionId` 下；首次见到 ID 时创建进行中的压缩块。
- 客户端按 `compactionId` 合并这些更新并映射为 `running` / `done` / `failed` / `cancelled` 的 `compaction` 块（摘要文本合并后最多 50000 字符）；旧内容块类型忽略。`session/load` 重放历史时也可以收到这些更新。

### 2.3 Host → 客户端：桥接 RPC（在电脑 A 上执行操作）

Host 上的 `acp_remote` MCP 工具把实际操作转发给客户端：

```json
{"type":"rpc","id":"srv-3","method":"bridge.shell","params":{"bridgeId":"b-...","command":"Get-Location","timeoutMs":60000}}
```

客户端必须这样回复（注意带 `type: "rpc"`）：

```json
{"type":"rpc","id":"srv-3","result":{"text":"exit: 0\n--- stdout ---\n...","isError":false}}
{"type":"rpc","id":"srv-3","error":{"message":"路径超出工作区范围: ../x"}}
```

- RPC 的 `error` 只有 `message`，没有 `code`。
- `bridgeId` 来自 `session.create` 的 `bridge.id`（形如 `b-<uuid>`），客户端把它映射到该会话的本地工作区；找不到（会话已关闭/未知 id）时回复错误。
- Host 对每个 RPC 有等待超时（`bridge.shell` 为 `timeoutMs + 10 秒`，其余 30 秒）；超时、连接断开或客户端回复 `error` 时，对应 MCP 工具调用返回错误文本（`isError: true`），不会让 Host 崩溃。
- 一个会话可以同时有多个未完成的桥接 RPC；按 `id` 对应，互不阻塞。

| RPC 方法 | params | 客户端结果 | 说明 |
| --- | --- | --- | --- |
| `bridge.shell` | `{bridgeId, command, timeoutMs}` | `{text, isError}` | 在客户端工作区执行 shell 命令。Linux 用 `bash -lc`，Windows 用 `powershell.exe -NoLogo -NoProfile -NonInteractive -Command`。`timeoutMs` 被夹在 1000–600000；超时后杀进程树（Windows 用 `taskkill /pid <pid> /T /F`）。 |
| `bridge.readFile` | `{bridgeId, path, offset?, limit?}` | `{text, isError}` | 读取工作区内 UTF-8 文本文件（最大 2 MB），返回带行号的文本；`offset` 为 1-based 起始行，`limit` 为最多行数。 |
| `bridge.writeFile` | `{bridgeId, path, content}` | `{text, isError}` | 写入/创建工作区内 UTF-8 文件（自动建父目录）。 |
| `bridge.listDir` | `{bridgeId, path?}` | `{text, isError}` | 列出工作区内目录项，每行 `dir <name>` 或 `file <name>`，按名称排序。 |

文件类 RPC 的路径都限制在会话工作区内：拒绝 `..`、工作区外的绝对路径、跨盘符路径，以及解析后指向工作区外的符号链接/junction；越界时回复 `error.message`（如 `路径超出工作区范围: ../outside.txt`）。

## 3. 握手：hello 与能力协商

### 3.1 流程

1. 客户端启动 Host 进程（SSH 或本机子进程）。
2. 客户端发送 `hello`（带上 `clientCapabilities`）。
3. Host 返回环境信息、`protocol: 2`、`capabilities` 和 Harness 列表。
4. 客户端可以再发 `harness.list` 刷新；之后按需 `session.create` → `session.prompt`；断开时发 `bye`（或直接关闭管道）。

`hello` 是唯一必须调用的方法；`bye` 建议在正常断开时调用，让 Host 清理挂载与 Harness。

### 3.2 `hello` 请求

```json
{
  "id": 1,
  "method": "hello",
  "params": {
    "harnessScope": "connection",
    "clientCapabilities": {
      "platform": "win32",
      "localExec": { "shell": "powershell" },
      "mount": false,
      "fileService": false,
      "elicitation": { "form": true }
    }
  }
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `platform` | string | 客户端平台，取 Node `process.platform` 的值：`linux`、`win32`（未来可能有 `darwin`、`android` 等）。 |
| `localExec.shell` | string | 客户端本机默认 shell：`bash` 或 `powershell`。 |
| `mount` | boolean | 客户端这一侧是否支持“共享挂载”（工作区文件在 A、B 通过挂载访问）。Windows 上固定为 `false`；Linux 上当前为 `true`（不代表已确认服务端能挂载）。 |
| `fileService` | boolean | 预留：客户端是否能提供本地 SFTP 文件服务（阶段 3）。本版本固定 `false`。 |
| `elicitation.form` | boolean | 客户端是否能渲染 ACP 表单式提问（`elicitation/create` 的 `form` 模式）。本桌面客户端为 `true`；缺省或 `false` 时 Host 不向 Harness 声明该能力，因此不会有提问卡片。 |
| `session.compaction` | object | 客户端是否支持 ACP 标准上下文压缩通知（`compaction_update` / `compaction_summary_chunk`）。本桌面客户端发送 `{}`；缺省或非对象时 Host 不向 Harness 声明该能力，Harness 会退回旧式工具卡/文本表示（旧客户端仍能显示）。 |

- 桌面客户端在 `hello.params` 中发送 `harnessScope: "connection"`。Host 为这条 stdio 连接分配独立的部署目录，首次握手返回空列表。控制器随后执行 `harness.sync`。重复握手沿用已有目录。省略该选项的旧客户端仍使用共享注册表，旧 Host 会忽略该选项。
- `clientCapabilities` 可以省略；也可以带未知字段。Host 对缺失/非对象（`null`、数组、字符串等）只写一条 `stderr` 诊断并忽略，不报错。
- Host 当前读取 `elicitation.form` 与 `session.compaction`：前者存在且非空时在转发给 Harness 的 ACP `initialize` 里声明 `clientCapabilities.elicitation.form: {}` 并接受其 `elicitation/create` 请求；后者为对象时声明 `clientCapabilities.session.compaction: {}`，让支持 ACP 压缩约定的 Harness（如 Claude Agent ACP 0.119+）发送结构化压缩更新。其余字段（`platform`、`mount`、`localExec`、`fileService`）仍是声明性信息；是否提供共享挂载由客户端根据自身平台 + Host 的 `capabilities.mount` 决定。

### 3.3 `hello` 响应

```json
{
  "id": 1,
  "result": {
    "hostId": "remote",
    "hostname": "buildbox",
    "platform": "linux",
    "arch": "x64",
    "node": "v24.12.0",
    "home": "/root",
    "hostVersion": "0.8.0",
    "protocol": 2,
    "nodeRuntime": {
      "environment": "auto",
      "source": "managed",
      "available": true,
      "version": "22.14.0"
    },
    "capabilities": {
      "localExec": { "shell": "bash" },
      "clientBridge": true,
      "promptAttachments": true,
      "harnessInstall": true,
      "harnessAuth": true,
      "harnessCredentials": true,
      "sessionContinue": true,
      "processTreeKill": true,
      "mount": true,
      "workspaceGit": true,
      "workspaceGitRefs": true,
      "workspaceGitTurns": true,
      "workspaceGitLocations": true
    },
    "harnesses": [
      {
        "id": "codex",
        "kind": "codex",
        "name": "Codex ACP",
        "source": "plugin",
        "pluginId": "official.harness-codex",
        "command": "/usr/local/bin/codex-acp",
        "args": [],
        "available": true,
        "version": "2.17.0",
        "supportsOnlyA": false
      },
      {
        "id": "dsh",
        "kind": "dsh",
        "name": "DeepSeek Harness",
        "source": "plugin",
        "pluginId": "official.harness-dsh",
        "command": "/usr/local/bin/dsh",
        "args": ["--profile", "acp"],
        "available": true,
        "version": "0.3.0-rc.4",
        "supportsOnlyA": true,
        "onlyA": { "args": ["--patch", "$HOME/.acp-remote/patches/only-a.yml"] }
      }
    ],
    "warnings": []
  }
}
```

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `hostId` | string | `process.env.HOSTNAME`，没有则 `"remote"`（仅展示用）。 |
| `hostname` | string | Host 机器主机名。 |
| `platform` / `arch` / `node` | string | Host 的运行平台、架构、Node 版本（如 `linux` / `x64` / `v24.12.0`）。 |
| `home` | string | Host 用户主目录，客户端据此拼 `~/.acp-remote/workspaces/<会话id>`。 |
| `hostVersion` | string | Host 版本；本版本为 `"0.8.0"`。 |
| `protocol` | integer | 协议版本；本版本为 `2`。0.3.0 之前的 Host 没有这个字段。 |
| `capabilities` | object | Host 能力；0.3.0 之前的 Host 没有这个字段。0.4.0 的 Host 还带有已废弃的 `harnessSync`，0.5.0 已移除；0.6.0 增加 `harnessInstall`，0.7.0 增加 `sessionContinue`，0.8.0 增加 `harnessAuth`、`harnessCredentials`、`workspaceGit`、`workspaceGitRefs`、`workspaceGitTurns` 与 `workspaceGitLocations`（Beta13 实验）。字段见 3.4。 |
| `nodeRuntime` | object | Host 当前可用的 Node/npm 运行时。`source` 为 `system` 或 `managed`，`available: false` 表示安装阶段会按需准备托管运行时。 |
| `harnesses` | array | 发现的 Harness 实例，字段同 `harness.list`。Host 0.5.0 起所有条目都是插件贡献的 `source: "plugin"`。 |
| `warnings` | array | 非致命提示（例如插件 Harness 注册表解析失败、条目无效或冲突被跳过）。 |

### 3.4 Host `capabilities` 字段

| 字段 | 类型 | 本版本取值 / 含义 |
| --- | --- | --- |
| `localExec.shell` | string | Host 本机默认 shell 名：`bash`（非 Windows）或 `powershell`（Windows）。目前仅声明，不代表 Host 会代客户端执行命令。 |
| `clientBridge` | boolean | Host 是否支持 `acp_remote` 桥接工具（向客户端发 `bridge.*` RPC）。本版本恒为 `true`。 |
| `promptAttachments` | boolean | 仅当 Host 明确返回 `true`，客户端才能发送 `session.prompt.attachments`。可用的附件类型还取决于会话所用的 Harness（见 §4.10）。 |
| `harnessInstall` | boolean | Host 是否支持 `harness.install`（把 Harness 的 npm 包安装到托管目录）。Host 0.6.0 起恒为 `true`；0.5.0 及更早没有该字段，客户端应按“不支持”处理。 |
| `harnessAuth` | boolean | Host 是否支持 `harness.auth` / `harness.authInput` / `harness.authCancel`（引导式 Harness 登录任务）。Host 0.8.0 起恒为 `true`；0.7.0 及更早没有该字段，客户端隐藏登录按钮并提示重新连接以更新 Host。 |
| `harnessCredentials` | boolean | Host 是否支持共享 Harness 凭据作用域与 `session.create` / `harness.auth` 的可选 `credentialRef` 参数（Codex `auth.json`、DSH `.credentials.yaml` 的 canonical 凭据与 Profile 链接）。Host 0.8.0 起恒为 `true`；缺失或非 `true` 时客户端仍可发送该可选字段（旧 Host 按未知字段忽略），但不依赖共享凭据行为，沿用旧 Host 的隔离 Profile 播种规则。 |
| `sessionContinue` | boolean | Host 是否支持 `session.continue`（请求 Harness 上游重试上一轮、不新增用户消息）。Host 0.7.0 起恒为 `true`；0.6.0 及更早没有该字段，客户端按“不支持”处理并退回发送简短的“继续”提示。 |
| `workspaceGit` | boolean | Host 是否支持只读 `workspace.git*` 方法（Beta13 实验）。Host 0.8.0 起恒为 `true`；0.7.0 及更早没有该字段，客户端按“不支持”处理并提示重新连接以更新 Host，不发送 RPC。 |
| `workspaceGitRefs` | boolean | Host 是否支持 `workspace.gitRefs` 与 `workspace.gitLog` 的 `ref` 过滤（Beta13 实验第二阶段）。缺失或 `false` 时客户端隐藏引用过滤入口并返回 `refs: []`，带 `ref` 的日志请求报错。 |
| `workspaceGitTurns` | boolean | Host 是否支持 `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard`（Beta13 实验第二阶段的本轮改动快照）。缺失或 `false` 时客户端跳过本轮改动记录，不显示「查看本轮改动」。 |
| `workspaceGitLocations` | boolean | Host 是否支持 `workspace.gitLocations`（Beta13 实验第二阶段的多仓库/链接工作树发现）。缺失或 `false`（例如只有 `workspaceGit` 的旧 Host）时客户端不发送发现 RPC，回退为工作区根的单仓库位置 `{id: ".", relativePath: "", root, kind: "repo"}`，单仓库流程保持可用。 |
| `processTreeKill` | boolean | Host 是否能结束整棵进程树。本版本恒为 `true`：POSIX 上 Harness 以独立进程组启动，先对进程组发 `SIGTERM`、宽限期后 `SIGKILL`；Windows 上用 `taskkill /pid <pid> /T /F`（异步执行，不阻塞事件循环）。 |
| `mount` | boolean | Host 是否能作为 B 端挂载 A 的工作区。**只有 `platform === "linux"` 且 `PATH` 上找到 `sshfs` 时为 `true`**；Windows / macOS 或缺少 `sshfs` 的 Linux 主机为 `false`。 |

规范要求（v2 Host，0.8.0）：`hello` 结果必须带 `protocol: 2` 和完整的 `capabilities` 对象（布尔字段为真正的布尔值）。`harnessSync` 已在 0.5.0 移除：插件 Harness 同步不再由能力位门控，控制器在 `hello` 后总是调用 `harness.sync`（见 §3.5）。`harnessInstall` 在 0.6.0 新增，用于门控 `harness.install`（见 §3.5、§4.4）；`sessionContinue` 在 0.7.0 新增，与 Harness 自身的 ACP 能力一起门控 `session.continue`；`harnessAuth` 在 0.8.0 新增，用于门控引导式登录（见 §4.4.1）；`harnessCredentials` 在 0.8.0 新增，用于门控共享凭据作用域与 `credentialRef` 参数（见 §3.5、§4.4.1、§4.9）；`workspaceGit` 在 0.8.0 新增，门控 Beta13 实验性的只读 Git 视图，`workspaceGitRefs`、`workspaceGitTurns` 与 `workspaceGitLocations` 分别门控该视图的引用过滤、本轮改动快照与多仓库位置发现（见 §4.5.1）。客户端对缺失/异常字段按兼容规则降级处理（见 §5）。

### 3.5 能力协商当前如何生效

当前真正用于开关功能的有十一处：**共享挂载（`mount`）**、**Harness 托管安装（`harnessInstall`）**、**引导式 Harness 登录（`harnessAuth`）**、**共享 Harness 凭据作用域（`harnessCredentials`）**、**上游继续（`sessionContinue`）**、**只读 Git 视图（`workspaceGit`，Beta13 实验）**、**Git 引用过滤（`workspaceGitRefs`）**、**本轮改动快照（`workspaceGitTurns`）**、**多仓库 Git 位置发现（`workspaceGitLocations`，Beta13 实验）**、**ACP 表单提问转发**（Host 按 `hello` 的 `clientCapabilities.elicitation.form` 决定是否向 Harness 声明该能力），以及 **ACP 标准压缩通知转发**（Host 按 `hello` 的 `clientCapabilities.session.compaction` 决定是否向 Harness 声明 `session.compaction`）。**插件 Harness 同步（`harness.sync`）不再由能力位门控**：控制器在 `hello` 成功后总是调用它。

**共享挂载（`mount`）**

- 触发条件：非 localhost 会话，工作区文件在 A（`filesSide: "A"`），且环境包含 B（`envAllow` 为 `"AB"` 或 `"B"`）。
- 禁用条件（任一）：
  1. 客户端平台是 `win32`（客户端自己的 `mount: false`）；
  2. Host 的 `capabilities.mount === false`（明确报告不支持）。
- 旧 Host（没有 `capabilities`）：非 Windows 客户端保持历史行为——照常尝试挂载，失败时由 `sftp.installKey` / `mount.create` 给出原有错误；Windows 客户端仍会被自己的平台条件拦截。
- 界面会把“A 和 B”选项置灰并显示原因；控制器在创建/继续/迁移会话时也会按当前界面语言拒绝（具体文案见 `docs/windows.md`）。
**插件 Harness 同步（`harness.sync`）**

- 触发时机：插件启用/停用/重新加载/安装/更新后，以及客户端连接 Host 的 `hello` 成功之后；控制器把当前所有已启用插件的 Harness 贡献（含空列表，用于清理）全量发送给已连接的 Host。
- 不再门控：Host 0.5.0 移除了 `capabilities.harnessSync`，控制器在 `hello` 后总是发送 `harness.sync`；旧 Host（不支持该方法的 0.3.0 及更早版本，或仍按旧内置/自定义规则校验的 0.4.0）不是兼容目标。对旧 Host 的调用会失败（如 `ENOTFOUND` 或 `EINVAL`），错误记录在连接的 `harnessSyncError` 中；连接本身不会因此失败，但该 Host 上不会出现插件 Harness。
- 同步成功后控制器再调用 `harness.list` 刷新列表；同步失败不会导致连接失败，错误记录在连接的 `harnessSyncError` 中，供界面或排查使用（连接流程会等本次同步尝试结束再返回）。

**Harness 托管安装（`harness.install`）**

- 触发条件：Host 在 `hello` 中明确返回 `capabilities.harnessInstall === true`（Host 0.6.0 及更新）。控制器据此决定是否展示/启用“一键安装”；旧 Host（0.5.0 及更早）没有该能力位，视为不支持，不发送 `harness.install`（直接调用会得到 `ENOTFOUND`）。
- 安装目标为 Host 用户主目录下的托管工具目录 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/`；调用参数与行为见 §4.4。安装成功后 Host 会前插托管 `.bin` 到自身 PATH 并清空发现/探测缓存；控制器随后调用 `harness.list` 刷新 Harness 列表即可看到新命令。
- `harness.install` 只安装 npm 包，不修改 `harness.sync` 的注册表或适配器文件；命令型 Harness 的 `command` 仍需与安装出的可执行文件名匹配（或由用户在设置中填写对应命令/路径，见 §4.2 的 HOME 展开）。

**引导式 Harness 登录（`harness.auth`）**

- 触发条件：Host 在 `hello` 中明确返回 `capabilities.harnessAuth === true`（Host 0.8.0 及更新）。控制器据此在 Harness 设置页显示插件 `setup.auth` 声明的登录按钮；旧 Host（0.7.0 及更早）没有该能力位，登录按钮返回“不支持登录命令”的提示，API Key 表单与复用 Host 配置仍可用。
- `harness.auth` 在 Host 上以独立进程组启动插件声明的登录命令（不经 shell），环境与真实会话一致：合并 Host 环境、插件 `env`、启动覆盖与客户端解析的密钥环境变量，并对 `codex`/`dsh` 使用与 `session.create` 相同的隔离 Profile 目录、非凭据配置播种（`CODEX_HOME`/`DSH_HOME`）与 `credentialRef` 共享凭据作用域。Host 0.8.0 下登录命令通过 Profile 的凭据链接读写共享 canonical 文件，并在成功/退出后同步同作用域所有 Profile；显式 `CODEX_HOME`/`DSH_HOME` 时凭据留在用户指定目录，不参与共享凭据管理。
- 输出经 ANSI/控制字符清理与密钥变量值脱敏后通过 `harness.authProgress` 流式发送；客户端可用 `harness.authInput` 回填验证码或确认文本，用 `harness.authCancel` 取消任务。每个 Host 最多同时运行 4 个登录任务，超时 15 分钟（可用 `ACP_REMOTE_AUTH_TIMEOUT_MS` 调整）；连接断开或 Host 退出时清理所有子进程并把运行中的任务标记为失败。
- 登录任务只存在于 Host 进程与控制器内存中，不写入 `state.json`/会话日志；输出上限约 16000 字符，单个分片上限 8000 字符。

**共享 Harness 凭据作用域（`harnessCredentials`）**

- 触发条件：Host 在 `hello` 中明确返回 `capabilities.harnessCredentials === true`（Host 0.8.0 及更新）。控制器随 `session.create` 与 `harness.auth` 发送 Profile 的稳定 `credentialRef`（同一 Host、插件和 Harness 默认相同，可显式覆盖；旧 Profile 迁移补默认值）；该字段只是作用域引用，不含密钥值。
- Host 以 `credentialRef`（省略时按该 Harness 作用域的默认引用）确定共享凭据作用域目录 `~/.acp-remote/credentials/<digest>/`（0700）：Codex canonical 文件为 `auth.json`，DSH canonical 文件为 `.credentials.yaml`（0600）。每个隔离 Profile 的凭据路径链接到 canonical（符号链接优先，无法创建时回退独立 copy；不使用硬链接，因为 Codex 的原子凭据替换会拒绝硬链接 auth 文件），Profile 目录继续按 Host、插件、Harness 与模型路由隔离保存 `config.toml`、DSH provider patch 与会话状态；凭据不再按 Profile 各自复制出可漂移副本。
- 首次播种与迁移按 mtime 取已有 canonical、Host 用户 `~/.codex/auth.json` / `~/.dsh/.credentials.yaml` 与旧 Profile 普通凭据文件中最新的内容写入 canonical（mtime 相同保留已有 canonical，内容相同不重写）；canonical 更新时原子替换并重链同作用域所有 Profile。已初始化的作用域在登出清空后不会从旧 Host 文件复活，直到重新登录或重新 provision。
- 登录或 API Key provision 成功后同步回 canonical 并链接同作用域所有 Profile；登出（`harness.auth` 退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）清空 canonical 并移除同作用域所有 Profile 凭据。显式 `CODEX_HOME`/`DSH_HOME` 保持权威、不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。
- 旧 Host（0.7.0 及更早，或未声明该能力位）没有共享凭据作用域：控制器仍会发送该可选字段但旧 Host 按未知字段忽略，也不依赖该能力位；各 Profile 仍按旧 Host 的隔离 Profile 播种规则各自复制凭据文件，不会在 Profile 间同步登录或登出状态。详情见 §4.4.1、§4.9。

**上游继续（`session.continue`）**

- 语义：`session.continue` 是“继续模型被打断的工作”，不是从用户消息重新开始一轮（重试）。控制器不会重放上一轮原始用户提示词或附件。
- 触发条件：Host 明确声明 `capabilities.sessionContinue === true`（Host 0.7.0+）。控制器首次继续时随请求附带一条简短的继续指令 `text`（本地化文本“继续”，英文为“Continue”）；若远程原生会话在恢复时不得不新建，`text` 会先带上此前需要的上下文前缀。连续中断时同一中断链只发送一次继续指令：后续继续请求不再附带 `text`，只尝试原生继续（空 `prompt: []`）；非原生 Harness 无法再次继续时保持在中断状态，不会重复追加“继续”消息。
- 原生继续：若 Harness 在 `initialize` 返回 `agentCapabilities._meta["acp-remote.continuation"] === true`（官方 `official.harness-dsh` 0.5.0+ 增强桥），Host 先发送空的 ACP `session/prompt`（`prompt: []`）。DSH 桥按自身规则重试上一轮失败的模型请求（`RATE_LIMIT`、`SERVER`、`TIMEOUT`、`TRANSPORT`、`EMPTY_RESPONSE`、`STREAM_CLOSED`、`INVALID_TOOL_ARGUMENTS`）或继续被连接中断的回合，不新增用户消息，模型在中断处继续。
- 通用继续：其他 Harness（以及原生继续被 Harness 以 `-32010` 拒绝的会话）由 Host 把 `text` 作为新的 ACP `session/prompt` 发送在中断历史之后。由于标准 ACP v1 没有通用的“继续上一轮”原语，这是让这些 Harness 的模型从停下的位置继续工作的方式；它不会重新发送原始用户提示词或附件，控制器也不在本地消息记录里新增用户消息。
- 无法继续：旧 Host 没有 `sessionContinue` 时控制器不调用该方法；缺少 `text`、或原生继续不可用且没有 `text` 时 Host 返回 `EACP_UNSUPPORTED`。控制器在尚未发送过隐藏继续指令时退回旧行为，发送一条可见的简短“继续”提示；已经发送过指令的中断链保持在中断状态，不再重复追加“继续”消息。当前会话仍在运行或已有待处理输入时返回 `EBUSY`。

**多仓库 Git 位置发现（`workspaceGitLocations`）**

- 触发条件：Host 明确声明 `capabilities.workspaceGitLocations === true`（Host 0.8.0+）且工作区根不是 Git 仓库时，控制器调用 `workspace.gitLocations {root}` 发现工作区内的仓库与链接工作树，结果按「工作区来源 + 工作区根」缓存约 30 秒，`fresh: true` 时重新发现并更新缓存。工作区根自身位于 Git 工作树（仓库根、子目录或链接工作树）时 Host 只返回单个位置 `id: "."`，不会向下扫描。
- 旧 Host 只有 `capabilities.workspaceGit` 而缺少 `workspaceGitLocations` 时，控制器不发送发现 RPC，按兼容回退返回工作区根单仓库位置 `{id: ".", name, relativePath: "", root, kind: "repo"}`；所有状态/日志/引用/提交/diff/回合快照继续以工作区根为查询根，单仓库流程保持可用。旧 Host 连 `workspaceGit` 都没有时仍提示重新连接以更新 Host。
- 多仓库回合在开始/完成时由控制器逐个位置调用 `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard`（最多 16 个位置、并发 4）；单个位置失败或超时只跳过该位置。旧 Host 缺少 `workspaceGitTurns` 时跳过本轮改动记录。

`localExec`、`clientBridge`、`processTreeKill` 目前是声明性信息，不参与开关判断；`protocol` 目前只做版本标记，不触发拒绝（见 §5.5）。

**ACP 表单提问转发**

- 旧客户端（不发 `elicitation.form`）连接到新 Host 时，Host 不会向 Harness 声明 elicitation，Harness 自行降级（Codex/Claude 适配器会跳过提问工具或返回空答案），不会出现客户端无法渲染的卡片。旧 Host 连接新客户端时新能力自然缺席，客户端界面照常工作。
- 提问支持只在 **form** 模式：Host 对 `mode: "url"` 及其它未知模式回 JSON-RPC `-32602`（`unsupported elicitation mode`）；客户端不宣称 url 能力。

## 4. 方法清单

`host/host.mjs` 的 `handleRequest` 共实现 30 个方法：

| 方法 | 作用 | 常用客户端超时 |
| --- | --- | --- |
| `hello` | 握手，返回环境、协议/能力、Harness 列表 | 30 s |
| `harness.list` | 重新发现 Harness（绕过缓存；用于客户端“刷新 Harness”） | 20 s |
| `harness.sync` | 全量同步插件贡献的 Harness 与适配器文件（控制器在 `hello` 后总是调用，不再按能力位跳过） | 60 s |
| `harness.install` | 用 npm 把指定 Harness 的包安装到 Host 托管目录，并让新命令可被 PATH 发现（需 `capabilities.harnessInstall`） | 11 min |
| `harness.auth` | 启动引导式 Harness 登录命令并流式回传输出（需 `capabilities.harnessAuth`） | 15 s（仅启动） |
| `harness.authInput` | 向运行中的登录任务 stdin 写入一行验证码/确认文本 | 10 s |
| `harness.authCancel` | 结束运行中的登录任务进程树 | 10 s |
| `workspace.list` | 只读列出工作区目录（右侧栏文件预览用） | 30 s |
| `workspace.read` | 只读读取工作区文件（文本 / PDF / 二进制元数据） | 30 s |
| `workspace.gitLocations` | 只读发现工作区内的 Git 仓库与链接工作树（有界扫描，Beta13 实验，需 `capabilities.workspaceGitLocations`） | 30 s |
| `workspace.gitStatus` | 只读查询工作区 Git 分支与更改状态（Beta13 实验，需 `capabilities.workspaceGit`） | 30 s |
| `workspace.gitLog` | 只读查询结构化提交历史（分页，Beta13 实验） | 30 s |
| `workspace.gitShow` | 只读查询单个提交的元数据、变更文件与补丁（Beta13 实验） | 30 s |
| `workspace.gitDiff` | 只读查询工作区/暂存区/未跟踪/冲突/提交 diff（Beta13 实验） | 30 s |
| `workspace.gitRefs` | 只读列出分支、远程分支与标签（Beta13 实验第二阶段，需 `capabilities.workspaceGitRefs`） | 30 s |
| `workspace.gitTurnBegin` | 捕获回合开始前的工作区树快照（Beta13 实验第二阶段，需 `capabilities.workspaceGitTurns`） | 30 s |
| `workspace.gitTurnFinish` | 对比当前工作区与回合基线快照并返回本轮改动（Beta13 实验第二阶段） | 30 s |
| `workspace.gitTurnDiscard` | 丢弃未完成的本轮改动快照（Beta13 实验第二阶段） | 30 s |
| `sftp.installKey` | 把受限 SFTP 私钥写到 B 的 `~/.acp-remote/sftp_key`，并探测 sshfs/fusermount | 15 s |
| `mount.create` | 在 B 上用 sshfs 挂载 A 的目录（经反向隧道） | 70 s |
| `mount.remove` | 卸载 B 上的挂载点 | 15 s |
| `session.create` | 启动 Harness、创建或恢复 ACP 会话、按需开启桥接（同一 Host 最多 64 个会话） | 120 s |
| `session.prompt` | 发送用户消息并等待本轮结束 | 31 min |
| `session.continue` | 让 Harness 上游重试上一轮（不新增用户消息）并等待本轮结束 | 31 min |
| `session.cancel` | 取消当前回合（转发 ACP `session/cancel`） | 10 s |
| `session.permissionReply` | 回复 `session.permission` 权限请求 | 15 s |
| `session.questionReply` | 回复 `session.question` 提问请求 | 15 s |
| `session.setOption` | 切换 Harness 配置项（模型/推理强度等） | 30 s |
| `session.close` | 关闭会话并结束 Harness | 10 s |
| `bye` | 清理并退出 Host | 3 s |

未列出的方法一律返回 `ENOTFOUND: unknown method: <method>`。

### 4.1 `hello`

见 §3。

### 4.2 `harness.list`

- **params**：`{}`（无参数）。
- **result**：`{harnesses, warnings}`，与 `hello` 中的同名字段一致。
- **缓存**：Host 缓存 Harness 探测结果（PATH 查找 + `--version`，TTL 60 秒）和 `sshfs`/`fusermount` 探测。`hello` 与 `session.create` 复用缓存；`harness.list` 总是先刷新托管工具 PATH、清空工具探测缓存再重新探测，因此客户端点击“刷新 Harness”能看到新安装或修改过的 Harness、刚通过 `harness.sync` 部署的插件 Harness，以及 `harness.install` 刚装进托管目录的 CLI。`harness.sync` 成功后会直接清空 Harness 发现缓存；`harness.install` 成功后会刷新托管 PATH 并清空 Harness 发现缓存与工具探测缓存。
- **托管工具 PATH**：Host 启动时、`harness.sync` / `harness.install` 成功后以及 `harness.list` 刷新前，都会扫描 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/node_modules/.bin`，但**只前插当前 `plugin-harnesses.json` 注册表中仍存在的 Harness 对应的目录**（`harness.install` 成功时也会临时包含本次目标）；这些目录去重后前插到 Host 自身的 `PATH`（Windows 用 `;` 并兼容 `Path`/`PATH` 键；旧的托管项会先移除）。Harness 进程（`session.create`）继承 Host 的 `process.env`，因此安装出的命令能被发现、探测版本并启动。插件停用/卸载后对应目录不再进入 `PATH`，但磁盘文件保留。托管目录的规则见 §4.4。
- **数量上限与容错**：
  - 旧客户端的插件 Harness 注册表（`~/.acp-remote/plugin-harnesses.json`）最多读取 32 项；解析失败、条目无效、与注册表中已有条目的 `id`/`kind` 冲突、适配器入口文件缺失或缺少命令的项会被跳过并写入 `warnings`。Host 0.5.0 不再读取 `~/.acp-remote/harnesses.json`，也没有内置 Harness。
- **发现顺序**：只读取插件 Harness 注册表，按注册表顺序返回；同一注册表内出现重复 `id` 或 `kind` 时，后出现的项被跳过并告警。
- **harness 项字段**：

| 字段 | 说明 |
| --- | --- |
| `id` | 实例唯一 id（使用插件描述符声明的 `id`；Host 0.5.0 不再有内置或自定义 Harness）。 |
| `kind` | Harness 类型（插件描述符声明的 kind，例如官方 `official.harness-dsh` 的 `dsh`、`official.harness-codex` 的 `codex`）。 |
| `name` | 显示名。 |
| `source` | `"plugin"`（由 `harness.sync` 部署的插件 Harness；Host 0.5.0 起所有 Harness 都是该来源，不再有 `"builtin"` / `"custom"`）。 |
| `command` | 找到时的可执行路径；找不到时为展开 HOME 后的命令名（Windows 上可能是 `dsh.cmd` 的完整路径）。命令型 Harness 的 `command` 在查找前会把 `$HOME`、`${HOME}` 与前导 `~/`（或 `~\`）展开为 Host 用户主目录（纯字符串替换，不经过 shell，其它变量/通配符/命令替换不展开）；适配器型 Harness 的 `command` 不受此影响，始终是 Host 解析到的 Node 可执行文件。启动命令与参数已解析到 `command`/`args`。 |
| `environment` | 命令型 Harness 的解析模式。`auto` 先查 Host 连接建立时的系统 PATH，再查 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/node_modules/.bin`；`system` 只查系统 PATH；`managed` 只查 ACP Remote 托管目录。缺省值为 `auto`。 |
| `args` | 启动参数数组。适配器型插件 Harness 为 `[适配器入口绝对路径, ...描述符 args]`。 |
| `available` | 是否找到可执行文件/适配器入口可用；`false` 时 `error` 给出原因（如 `未找到命令 dsh`、`命令是目录，不是可执行文件`、`命令没有执行权限`）。命令型 Harness 只接受普通可执行文件（POSIX 需有执行位）；目录、无执行权限文件或驱动路径不会被当作可用。插件适配器入口缺失时该项在发现阶段被跳过，而不是以 `available: false` 出现。 |
| `version` | 版本字符串，可能为 `null`。插件 Harness 声明 `version` 时优先使用；适配器型未声明时用 `node <入口> ...versionArgs` 探测（没有 `versionArgs` 则为 `null`）；命令型用 `versionArgs`（默认 `["--version"]`）探测，`--version` 不可用时回退读取已安装包的 `package.json` 版本。 |
| `env` | 插件 Harness 可能带：附加环境变量。键必须是标识符形式（`[A-Za-z_][A-Za-z0-9_]*`），值只接受字符串/数字/布尔并统一转成字符串；其它条目被忽略，最多 100 项。插件 Harness 写入注册表的 `env` 为明文，不应包含密钥。 |
| `supportsOnlyA` | 是否支持“仅 A 环境”（隐藏 B 原生工具）。插件 Harness 取 `onlyA` 策略是否存在（`Boolean(onlyA)`，官方 `official.harness-dsh` 为 `true`，其余官方 Harness 插件均为 `false`）。 |
| `creatable` | 仅当插件声明 `creatable: false` 时出现；表示该 Harness 只能由插件自己的“新对话”来源创建会话，客户端不把它列进通用“新对话”的 Harness 选择器。旧客户端忽略该字段。 |
| `onlyA` | 仅插件 Harness 可能带：`{ args: string[], env?: object }`；仅当 `session.create` 的 `envAllow === "A"` 时由 Host **先展开 `args` 中的 `$HOME` / `${HOME}`** 再追加，并合并 `env`。插件 Harness 声明 `supportsOnlyA: true` 时必须提供非空 `onlyA.args` 或 `onlyA.env`。 |
| `secrets` | 仅插件 Harness 可能带：`{ ENV名: 插件密钥key }` 映射。Host 只保存映射名，不含密钥值；客户端在 `session.create` 前解析为 `env` 发送。旧客户端忽略该字段，不会注入对应环境变量。 |
| `pluginId` | 仅插件 Harness：贡献该 Harness 的插件 id。 |
| `pluginConnectionId` | 仅插件 Harness 可能带：插件自定义的连接/作用域 id（≤200 字符，不含控制字符）。由 `harness.sync` 的 `harness.pluginConnectionId` 原样保留；客户端创建会话时把它写入对话的 `pluginConnectionId`，用于插件连接范围筛选。旧客户端忽略该字段。 |
| `versionArgs` | 仅插件 Harness：用于版本探测的参数数组（适配器型为描述符声明的值，可能为空；命令型默认 `["--version"]`）。 |
| `adapterPath` | 仅适配器型插件 Harness：已部署入口文件在 Host 上的绝对路径（调试用；启动所需的 `command`/`args` 已解析）。 |

### 4.3 `harness.sync`

客户端把当前所有已启用插件的 Harness 贡献**全量**同步到 Host，由 Host 部署适配器文件与注册表。控制器在 `hello` 成功后总是发送该请求（不再检查能力位，见 §3.5）；旧 Host 不支持该约定时不是兼容目标。

- **params**：`{ harnesses: [ { pluginId, pluginVersion?, harness, files } ] }`。
  - `harnesses`：必填数组，最多 **32** 项（所有已启用插件合计）；缺失或非数组返回 `EINVAL`。
  - `pluginId`：贡献该 Harness 的插件 id，匹配 `^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$`。
  - `pluginVersion`：可选字符串（≤200 字符），写入注册表；省略或 `null` 时记作 `null`。
  - `harness`：公开归一化描述符：
    - 必填 `id`、`kind`（均匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`）、`name`（非空字符串，≤120 字符）。
    - 可选 `description`（字符串）、`supportsOnlyA`（布尔）、`creatable`（布尔）、`env`（≤100 项；键匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，值为字符串/数字/布尔并统一转成字符串）、`onlyA`（`{ args?: string[], env?: object }`）、`secrets`（`{ ENV名: 密钥名 }`，≤100 项；密钥名 1–200 字符，不含 NUL/CR/LF）、`version`（非空字符串，≤200 字符）、`versionArgs`（字符串数组）、`pluginConnectionId`（非空字符串，≤200 字符，不含 NUL/CR/LF/控制字符）。
    - `args`、`versionArgs`、`onlyA.args`：字符串数组，最多 64 项、每项 ≤1000 字符。
    - `command`：不带 `adapter` 时必填的非空字符串；带 `adapter` 时禁止出现（`EINVAL`）。
    - `adapter`：`{ entry, files? }`；`entry` 与 `files` 内的路径必须是安全相对路径（见下）；适配器型 Harness 的 `files` 必须包含 `entry`；若 `adapter.files` 给出，其中的每一项都必须出现在请求的 `files` 中。控制器实际只发送 `{ entry }`。
    - `onlyA`：声明 `supportsOnlyA: true` 时必须提供非空 `onlyA.args` 或 `onlyA.env`，否则 `EINVAL`；Host 注册表中记录的 `supportsOnlyA` 实际按 `Boolean(onlyA)` 计算（没有非空策略时即 `false`）。
    - `id`/`kind` 只需在本次请求内唯一，所有 `id` 与 `kind` 都不能重复；Host 不再有内置 Harness，也不再读取 `~/.acp-remote/harnesses.json`，因此没有内置/自定义保留冲突（例如插件可以声明 `id`/`kind = dsh`，官方插件 `official.harness-dsh` 即如此）。
  - `files`：适配器文件数组，元素为 `{ path, content, sha256 }`；`path` 是安全相对路径，`content` 是 UTF-8 字符串，`sha256` 是 `content` 的 UTF-8 字节的 SHA-256 十六进制摘要（64 个十六进制字符）。适配器型 Harness 必须提供并包含 `adapter.entry`；非适配器 Harness 可省略（视为空）。
- **限制**（Host 与控制器一致）：`harnesses` ≤**32** 项；每个 Harness 的 `files` ≤**16** 个；单文件 UTF-8 字节数 ≤**1 MiB**；单个 Harness 的文件合计 ≤**8 MiB**；同一 Harness 内 `path` 不能重复。
- **安全相对路径**：非空字符串、≤200 字符、只用 `/` 分隔、不含 `\`、NUL/CR/LF、不能是绝对路径或带盘符、不能有 `.`/`..` 段、不能有前导/结尾斜杠或空段。
- **result**：`{ ok: true, harnesses: [id, ...] }`，`harnesses` 为本次同步后注册表中的 Harness id 列表（与请求顺序一致）。
- **副作用**：
  - 在连接模式下，部署目录为 `~/.acp-remote/harness-connections/host-<随机串>/`。Host 退出时尝试清理本连接的目录。旧模式沿用 `~/.acp-remote/`。
  - 部署目录下的 `plugin-harnesses/<pluginId>/<相对路径>` 存放适配器文件（尽量 `0600`），注册表为 `plugin-harnesses.json`（`0600`），内容为 `{ version: 1, harnesses: [{ pluginId, pluginVersion, harness }] }`，只保存描述符，不含文件内容与密钥值。
  - 全量替换：旧文件、旧插件目录和不再属于期望集合的条目会被移除；`harnesses: []` 会删除注册表并清空 `plugin-harnesses/` 目录内容（目录本身可能保留为空）。
  - 不触碰托管工具目录 `~/.acp-remote/harness-tools/`（由 `harness.install` 管理），同步后按本连接的注册表刷新托管 PATH。
  - 在连接模式下，Host 保留最近一次同步成功的描述符和文件。发现 Harness 时先核对部署文件，再使用缓存。注册表、适配器入口或依赖文件丢失或内容改变时，Host 从内存恢复，恢复失败返回错误。空同步同时清除内存副本。
  - 成功后清空 Host 的 Harness 发现缓存，后续 `hello`/`harness.list`/`session.create` 立即看到新集合。
- **原子性与失败**：先校验全部输入再写盘；部署时先把文件写入 staging 目录与临时注册表，再交换目录与注册表，任一步失败会回滚并保留同步前的状态。校验失败返回 `EINVAL`（中文 `message`，不修改任何文件）；部署阶段失败返回 `EINTERNAL`（保留旧状态）。
- **错误**：`EINVAL`（参数缺失/形状不对/超限/路径不安全/哈希不一致/本次请求内 `id`/`kind` 重复/`onlyA` 策略缺失/`adapter` 与 `command` 并存等）、`EINTERNAL`（部署失败）。未知字段被忽略（向后兼容）。
- **注意**：`harness.sync` 的请求、注册表和响应都不包含插件密钥值；但描述符里的 `env`（插件默认值与按 Host 的启动覆盖）会明文写入 Host 注册表，并通过 `hello`/`harness.list` 返回（见 §4.2），因此不能放 API Key 等密钥（密钥仍应使用插件的 `secrets` 映射，或放 Host 的 `~/.acp-remote/env`）。同步只替换注册表和适配器文件，不会终止或迁移正在运行的会话。

### 4.4 `harness.install`

把指定插件 Harness 的 npm 包安装到 Host 的托管工具目录，并让安装出的命令可被后续 Harness 发现与会话启动使用。需要 Host 声明 `capabilities.harnessInstall === true`（Host 0.6.0 起）。

- **params**：`{ pluginId, harnessId, packages }`。
  - `pluginId`：必填字符串，匹配 `^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$`；`harnessId`：必填字符串，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`。两者直接作为托管目录的路径段，校验不通过返回 `EINVAL`。
  - `packages`：必填数组，**1–8** 项，每项为长度 ≤**200** 字符的 npm 包 spec。接受 `pkg`、`@scope/pkg`、`pkg@version`、`@scope/pkg@version`、`pkg@latest` 等（版本部分可含常见 semver 范围字符，如 `^`、`~`、`<`、`>`、`=`、`*`）。拒绝：空数组或超过 8 项、非字符串项、空字符串、超长项、含空白或控制字符、shell 元字符、路径（如 `../x`、`file:./x`、`/abs`）、URL、以 `-` 开头的参数（如 `--prefix`），以及含多个 `/` 或非法包名的 spec。
- **result**：`{ ok: true, dir, packages }`。`dir` 为本次安装的托管目录绝对路径；`packages` 为请求中的包 spec 数组（原样返回）。
- **托管目录**：`~/.acp-remote/harness-tools/<pluginId>/<harnessId>/`（由 `os.homedir()` 解析）。安装使用 npm 本地前缀，等价于在 `dir` 下执行：

  ```
  npm install --prefix <dir> --no-audit --no-fund --loglevel=error <packages...>
  ```

  npm 由 Host 在自身 `PATH` 中查找（Windows 上通过 PATHEXT 解析 `npm.cmd`），通过 `buildSpawnSpec` 直接启动且不经过 shell；设置 10 分钟超时与输出上限（每个输出流保留尾部约 1 MiB 字符）。npm 子进程使用**最小化环境**：只转发 `PATH`、`HOME`/`USERPROFILE`、临时目录、平台基础变量、代理/CA 设置、`NODE_*` 证书/选项、`NIX_*`/`NVM_*`/`XDG_*` 与 `npm_config_*` 等必要项；`~/.acp-remote/env` 中只有名称属于这些允许项的变量会按白名单转发，其余变量（如 API Key）不会传入。Host 只回传 npm 输出的末尾片段，并在截断前按 env 文件值与常见密钥变量值（名称含 key/token/secret/password/auth 等）做脱敏（替换为 `[redacted]`）。
- **副作用与发现**：
  - 成功后刷新托管 PATH（见 §4.2），清空 Harness 发现缓存与工具探测缓存，使后续 `harness.list` 能发现新命令、`session.create` 能启动之。控制器在安装成功后应调用 `harness.list` 刷新界面。
  - 命令型 Harness 的 `command` 必须与安装出的可执行文件名一致（例如 `@deepseek-ai/dsh` 提供 `dsh`）；也可以使用 `$HOME`/`~` 路径指向 `~/.local/bin` 等非托管位置（见 §4.2）。
  - 安装本身不改动 `harness.sync` 的注册表、适配器文件或已有会话；`harness.sync` 也不会清理托管目录。
  - 若安装前托管目录不存在，失败时 Host 会删除本次新建的目录（避免部分 `node_modules/.bin` 被 PATH 发现）；若目录已存在（之前成功安装/更新），则不会清除已有安装，npm 可能已部分更新，错误信息会带上目标路径。重新安装到同一目录是覆盖/增量更新，不是原子替换。
- **错误**：
  - `EINVAL`：参数形状/正则/包 spec 校验失败（在创建目录或调用 npm 之前返回，不产生文件）。
  - `EUNSUPPORTED`：Host 的 `PATH` 上找不到 npm（例如未安装 Node.js/npm）；提示先在 Host 安装。能力位 `harnessInstall` 只表示方法存在，不表示 npm 已安装。
  - `EINTERNAL`：创建目录或执行 npm 失败（非零退出、信号、超时或无法启动 npm）。`message` 包含 `dir` 与去 ANSI、脱敏、截断到约 2000 字符的 npm 输出尾部；不会主动输出 `~/.acp-remote/env` 或常见密钥变量，但仍应只安装信任的包（包内安装脚本可以读取允许转发的环境与 `~/.npmrc`）。

### 4.4.1 `harness.auth` / `harness.authInput` / `harness.authCancel`（Host 0.8.0）

Beta13 的引导式认证：插件在客户端 `setup.auth.methods` 中声明登录命令，控制器把命令交给 Host 在当前 Profile 环境中运行，并把输出流式显示在 Harness 设置页。需要 `capabilities.harnessAuth === true`；共享凭据同步与可选 `credentialRef` 还需要 `capabilities.harnessCredentials === true`（见 §3.5）。

- **`harness.auth` params**：`{ pluginId, harnessId, methodId, command, args?, env?, profileId?, profileRevision?, credentialRef?, loginId?, stdin?, wait?, timeoutMs? }`。
  - `pluginId` / `harnessId` / `methodId`：分别匹配插件 id、Harness id 与登录方法 id（`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`）。`harnessId` 必须存在于当前发现的 Harness 列表，否则返回 `ENOENT`。
  - `command`：非空可执行命令名或绝对/相对路径（≤1000 字符，不含 NUL/CR/LF）；`args` 最多 64 项、每项 ≤1000 字符且不含 NUL/CR/LF。Host 用 `buildSpawnSpec` 直接启动，不经过 shell；`command` 先按登录会话的 `PATH`（含托管 `.bin`）解析，找不到时再尝试该 Harness 的托管 `.bin`。找不到命令返回 `EINVAL`。
  - `env`：可选非密环境变量对象（与插件 `env`、会话密钥环境合并，客户端已在 `session.create` 同款路径中解析插件密钥）。Host 另外会注入 `ACP_REMOTE_PROFILE_DIR`/`ACP_REMOTE_PROFILE_REVISION`，并在未显式设置 `CODEX_HOME`/`DSH_HOME` 时为 `codex`/`dsh` 隔离 Profile 播种非凭据配置（Codex 复制 `config.toml`，DSH 替换空的默认 `cordis.patch.yml`），并按 `credentialRef` 把 Profile 凭据路径链接到共享凭据作用域 canonical（见 §3.5、§4.9）。显式 `CODEX_HOME`/`DSH_HOME` 保持权威，不参与共享凭据管理。
  - `loginId`：可选客户端预分配的任务 id（≤80 字符，不含控制字符）；省略时 Host 生成 UUID。控制器提前用该 id 登记任务以避免响应/通知竞态。
  - `stdin`：可选字符串（非空、≤20000 字符、不含 NUL）；Host 在启动后立即写入登录进程 stdin（补一个换行）并关闭 stdin，用于 `codex login --with-api-key` 等非交互式密钥写入；其值也会加入脱敏列表。
  - `wait`：可选布尔值。为 `true` 时不发送 `harness.authProgress` 通知，而是等待命令结束并直接返回 `{ ok, loginId, phase, error?, exitCode, output }`（`ok` 仅在退出码为 0 时为 `true`；`output` 为脱敏后的输出尾部，≤16000 字符）。用于保存/移除 API Key 时的 `provision`/`deprovision`。
  - `timeoutMs`：可选超时（1000–900000 ms，缺省 15 分钟）；超时后终止进程树并上报 `failed`。
  - `profileId`/`profileRevision`/`credentialRef`：与 `session.create` 相同的隔离 Profile 与共享凭据作用域绑定；登录命令的 `cwd` 为该 Profile 目录（没有时为主目录）。
  - `credentialRef`：可选字符串（trim 后 1–200 字符，不含密钥值，不含 NUL/CR/LF），共享凭据作用域引用；显式 `CODEX_HOME`/`DSH_HOME` 时不参与共享凭据管理，缺省时按该 Harness 作用域的默认引用处理，非法值返回 `EINVAL`。
  - **共享凭据同步**：登录命令成功（含 `wait` 模式的 `provision` 写入凭据）后，Host 将该 Profile 的 Codex `auth.json` / DSH `.credentials.yaml` 同步回共享凭据作用域 canonical（原子替换并重链同作用域所有 Profile）；退出命令或 `deprovision` 清空凭据后，Host 清空 canonical 并移除同作用域所有 Profile 的凭据。
- **result**：`{ ok: true, loginId }`。响应发出后 Host 才开始投递该任务的 `harness.authProgress` 通知（响应前产生的输出会缓冲到响应之后）。
- **`harness.authProgress` 通知**：`{ loginId, pluginId, harnessId, methodId, phase, chunk?, error?, exitCode?, signal? }`。`phase: "running"` 的 `chunk` 是清理 ANSI/控制字符并替换敏感环境变量值（`[redacted]`）后的输出；终态为 `succeeded`（退出码 0）、`failed`（非零退出/信号/启动失败/超时）或 `cancelled`。
- **`harness.authInput` params**：`{ loginId, input }`。`input` 非空、≤4000 字符、不含 NUL/CR/LF；Host 向登录进程 stdin 写入 `input + "\n"`。任务不存在或已结束返回 `ENOENT`。
- **`harness.authCancel` params**：`{ loginId }`。Host 以整个进程树发送终止信号（POSIX 进程组 SIGTERM→SIGKILL，Windows `taskkill /T /F`），任务最终发送 `phase: "cancelled"`；任务不存在或已结束返回 `ENOENT`。
- **限制与安全**：每个 Host 同时最多 4 个登录任务（超出返回 `EBUSY`）；超时默认 15 分钟，超时后终止进程树并上报 `failed`；输出累计与单次分片都有上限；登录任务不持久化。Host 退出/连接断开时会清理所有登录进程。登录命令由受信任的插件元数据提供，控制器与 Host 都会校验字段；`credentialRef` 只是作用域引用，不包含密钥值；Host 仅通过 `harness.authProgress` 回传脱敏后的输出，不会把环境变量或凭据文件内容写回客户端。

### 4.5 `workspace.list` / `workspace.read`

`workspace.list` 的 params 为 `{root, path?}`，result 为 `{path, entries:[{name, path, type}]}`；
`workspace.read` 的 params 为 `{root, path}`，result 为 `{file}`（`kind` 为 `text`/`pdf`/`binary`）。
两个方法都只允许 `root` 内的路径（含符号链接检查），拒绝目录穿越与越界路径；文本上限 4 MB，PDF 上限 25 MB。

### 4.5.1 `workspace.gitLocations` / `workspace.gitStatus` / `workspace.gitLog` / `workspace.gitShow` / `workspace.gitDiff` / `workspace.gitRefs` / `workspace.gitTurn*`（Beta13 实验）

Git 查询类方法要求 Host 声明 `capabilities.workspaceGit === true`（Host 0.8.0+）；引用过滤方法还要求 `workspaceGitRefs === true`，本轮改动快照方法还要求 `workspaceGitTurns === true`，多仓库位置发现方法还要求 `workspaceGitLocations === true`。这些方法不执行仓库写操作或网络操作；`host/host.mjs` 与 `electron/lib/git.mjs` 各自以固定 argv 直接启动系统 `git`（不经过 shell），设置 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_LITERAL_PATHSPECS=1`，并禁用 `core.fsmonitor`、外部 diff、textconv、颜色与分页器。本地/远程 Git 上下文（仓库根、子目录范围、浅克隆、真实对象目录）按路径缓存 5 秒并合并并发解析请求；控制器另按「来源 + 路径」缓存状态/日志（5 秒）与引用列表（15 秒），按「来源 + 工作区根」缓存位置发现结果（约 30 秒），状态/日志/引用的缓存路径在多仓库时使用解析后的有效位置根；客户端刷新时通过 IPC `fresh: true` 绕过并更新缓存（`fresh` 不是 Host RPC 参数）。

- `workspace.gitLocations`：params `{root}`；result 为 `{locations, truncated}`，有界发现工作区内的 Git 仓库与链接工作树。工作区根自身位于 Git 工作树（仓库根、仓库子目录或链接工作树）时只返回单元素 `locations`（`id: "."`、`relativePath: ""`、`root` 为工作区真实路径、`repoRoot` 为 `--show-toplevel`、`kind` 为 `"worktree"` 或 `"repo"`，链接工作树可带 `mainRepoRoot`），不向下扫描；工作区根不是仓库时最多扫描深度 3 层、约 32 个位置、约 2000 个目录与约 5 秒截止时间，命中任一预算提前结束并置 `truncated: true`。扫描跳过隐藏目录与 `node_modules` / `dist` / `build` / `out` / `target` / `vendor` / `coverage` / `__pycache__` 等重型目录，不进入已发现仓库（嵌套仓库与子模块不单列），符号链接仅在真实路径仍位于真实工作区根内时跟随并去重防环；`locations` 按 `relativePath` 排序。每项字段为 `{id, name, relativePath, root, kind: "repo"|"worktree", mainRepoRoot?, repoRoot?}`；`id` 为 `"."`（单工作区根位置）或相对工作区根的 POSIX 路径（最多 3 段）。工作区根为裸仓库、无仓库普通目录或空目录时返回 `{locations: [], truncated: false}`，但非法工作区路径、缺少 `git` 等真实错误仍按可读错误返回。

- `workspace.gitStatus`：params `{root}`；result 为 `{branch, detached, head, upstream, ahead, behind, dirty, shallow, changes}`。`changes` 来自 `git status --porcelain=v2 --branch -z`，每项为 `{path, oldPath?, indexStatus, worktreeStatus, untracked, conflicted}`；工作区是仓库子目录时只列出该子目录的更改。不是仓库、裸仓库、缺少 `git` 或路径越界会返回可读错误（`EINVAL` / `ENOENT` / `EIO`）。
- `workspace.gitLog`：params `{root, skip?, limit?, ref?}`（`skip` 0–1000000 默认 0，`limit` 1–100 默认 50；`ref` 可选，必须是 `refs/heads/*`、`refs/remotes/*` 或 `refs/tags/*` 且通过 Git 引用字符校验）；result 为 `{commits, hasMore, nextSkip}`。未指定 `ref` 时按 `--topo-order` 从本地分支、远程分支、标签与 `HEAD` 枚举提交；指定 `ref` 时只枚举该引用可达的提交并保持分页在引用内，引用不存在返回 `ENOENT`。每项字段为 `hash`、`shortHash`、`parents[]`、`author {name, email}`、`date`（ISO 8601）、`refs [{name, type: "head"|"branch"|"tag"|"remote"|"other", current?}]`、`subject`、`body`。空仓库返回空数组。
- `workspace.gitShow`：params `{root, hash}`（7–64 位十六进制）；result 为提交字段加 `files[]`（`{path, oldPath?, status, similarity?}`）、`fileCount`、`filesTruncated`、`patch`、`patchTruncated`。合并提交按第一父提交比较，根提交用 `--root` 展开；最多返回前 1000 个文件，补丁上限 512 KiB。
- `workspace.gitDiff`：params `{root, scope, path, oldPath?, hash?}`；`scope` 为 `working`（未暂存）、`staged`、`untracked`、`conflict` 或 `commit`（此时 `hash` 必填）。`path`/`oldPath` 必须是仓库相对路径且不含空段、`.`、`..`；重命名同时传入新旧路径。result 为 `{scope, path, oldPath?, hash?, text, truncated, binary}`；未跟踪文件由 Host 读取工作区文件生成统一 diff（同时检查真实路径留在工作区内），二进制文件返回 `binary: true` 与空 `text`，超过 512 KiB 截断并置 `truncated: true`。
- `workspace.gitRefs`：params `{root}`；result 为 `{refs: [{name, fullName, type: "branch"|"remote"|"tag", current?}]}`，来自 `git for-each-ref`，跳过符号引用（如 `origin/HEAD`），按本地分支（当前分支优先）、远程分支、标签排序。
- `workspace.gitTurnBegin`：params `{root}`；result 为 `{token, tree}`。在系统临时目录创建独立对象库与临时索引（`GIT_INDEX_FILE` / `GIT_OBJECT_DIRECTORY` / `GIT_ALTERNATE_OBJECT_DIRECTORIES`），执行 `git add -A -- .` 与 `git write-tree` 捕获当前工作区（含已跟踪与未忽略的未跟踪文件已存在的修改），不写入真实 `.git/index` 或 `.git/objects`。快照 token 保存在 Host 内存中，TTL 30 分钟，最多 64 个活动快照；Host 退出时清理临时目录。
- `workspace.gitTurnFinish`：params `{root, token}`；再次捕获当前工作区树并与基线树做 `git diff`（`--name-status -z -M`、`--numstat -z -M` 与受限补丁输出），result 为 `{files, fileCount, filesTruncated, additions, deletions, patch, patchTruncated}`；无变化时返回空文件列表与零统计。完成后清理临时目录并删除 token；token 不存在/过期/工作区不匹配返回 `ENOENT`。
- `workspace.gitTurnDiscard`：params `{token}`（可附带 `root`，Host 忽略且按 token 清理）；result 为 `{ok: true, discarded}`，丢弃活动快照并清理临时目录。用于取消/失败回合或客户端清理。
- **多仓库与位置选择**：Host 的既有 Git 方法仍以 `root` 为查询根；多仓库时控制器只在已发现的 `locations` 中解析渲染进程传入的 `locationId`（`"."` 或相对工作区根的路径），绝不把任意路径当作 `root` 传给 Host，未知/过期 id 返回明确错误；省略 `locationId` 时保持以工作区根为查询根。多仓库工作区每轮由控制器对最多 16 个位置（并发 4）分别调用 `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard`，单个位置失败或超时只跳过该位置；回合完成时若发生过变化的只有单个位置则保持旧的扁平 `GitTurnDiff` 结构，多位置时聚合顶层 `files`/`fileCount`/`filesTruncated`/`additions`/`deletions`/`patch`/`patchTruncated` 并附加仅包含有变化位置的 `locations` 明细数组。客户端持久化的本轮改动 sidecar 在多仓库回合写 `version: 2`（带 `locations`），单仓库回合继续写 `version: 1` 扁平格式，旧版 `version: 1`（无 `locations`）仍可读取。
- **兼容性**：旧 Host 没有 `capabilities.workspaceGit` 时，客户端不调用这些方法并提示「此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host」；缺少 `workspaceGitRefs` 时客户端隐藏过滤入口、`workspace.gitRefs` 返回 `refs: []`，带 `ref` 的日志请求返回明确错误；缺少 `workspaceGitTurns` 时客户端跳过本轮改动快照，不发送 `workspace.gitTurn*`；缺少 `workspaceGitLocations` 时不发送 `workspace.gitLocations`，回退为工作区根单仓库位置 `{id: ".", relativePath: "", root, kind: "repo"}`，既有的单仓库状态/日志/引用/提交/diff/回合快照流程保持可用。对等共享工作区在客户端直接提示暂不支持，不发送 RPC。旧客户端不认识新能力位与新方法，会忽略它们。

### 4.6 `sftp.installKey`

当前 Linux 共享挂载路径的一部分：客户端把一把只允许 SFTP 的私钥写给 B，后续 `mount.create` 让 B 上的 `sshfs` 用它连回 A 的 sshd。

- **params**：`{key}`，`key` 必须是 OpenSSH 私钥文本（以 `-----BEGIN OPENSSH PRIVATE KEY-----` 开头）。
- **result**：`{ok: true, sshfs, fusermount}`，后两者是 B 上探测到的路径或 `null`。
- **副作用**：写入 B 的 `~/.acp-remote/sftp_key`（权限 `0600`）。
- **错误**：`EINVAL`（无效私钥：缺少私钥头、缺少 `-----END OPENSSH PRIVATE KEY-----` 结尾，或超过 64 KiB）。

### 4.7 `mount.create`

- **params**：`{mountPoint, user, path, port}`。
  - `mountPoint`：B 上的挂载目录，必须是绝对路径，且位于 `~/.acp-remote/workspaces/` 之内（Host 会按需创建）。
  - `user`：A 上的 SFTP 用户名，须匹配 `^[A-Za-z0-9._-]{1,64}$`。
  - `path`：A 上的工作区绝对路径，不能含 NUL/CR/LF。
  - `port`：A 侧反向隧道在 B 的 `127.0.0.1` 上分配的端口，整数 1–65535。
- **前置条件**：B 上有 `sshfs`；B 的 `~/.acp-remote/sftp_key` 已由 `sftp.installKey` 写入。
- **result**：`{ok: true, mountPoint}`。
- **说明**：同一个挂载点上的 `mount.create` / `mount.remove` / 关闭清理按挂载点串行执行。若该挂载点已记录为相同源路径和隧道端口且当前仍挂载，直接复用（幂等）。否则先卸载同路径已有挂载（失败则返回 `EMOUNT`，不会继续叠加挂载），再执行 `sshfs <user>@127.0.0.1:<path> <mountPoint> -p <port>`（`BatchMode=yes`、`StrictHostKeyChecking=no`、`reconnect` 等）。挂载探测异步轮询 `/proc/mounts`，最多等 20 秒；sshfs 以退出码 0 退出（已 daemon 化）时继续轮询到截止时间，非 0 退出会再宽限约 1 秒确认。超时/失败会终止 sshfs 并尝试卸载残留挂载；成功后记录在 Host 的活动挂载表里，`bye` / 断开时自动卸载。
- **错误**：`EINVAL`（参数/路径/端口非法）、`EUNSUPPORTED`（B 上没有 sshfs 或未安装私钥）、`EMOUNT`（挂载超时、sshfs 报错或挂载点已有无法卸载的挂载，`message` 附 stderr 尾部）。

### 4.8 `mount.remove`

- **params**：`{mountPoint}`（必须在 `~/.acp-remote/workspaces/` 内）。
- **result**：`{ok: true}`。
- **说明**：按 `fusermount3 -u/-uz`、`fusermount -u`、`umount`、`umount -l` 依次异步尝试卸载（每条命令超时 4 秒），直到 `/proc/mounts` 中消失；不依赖也不重建挂载目录。
- **错误**：`EINVAL`（挂载点非法）、`EMOUNT`（所有卸载方式尝试后仍挂载）。

### 4.9 `session.create`

- **params**：
  - `harnessId`（必填）：`hello`/`harness.list` 中的实例 id（全部由插件贡献；Host 0.5.0 不再有内置或自定义 Harness），必须 `available`。
  - `cwd`（必填）：Harness 的工作目录；不存在时按 `mkdir -p` 创建。
  - `resumeNativeId`（可选）：要恢复的 ACP 原会话 id。Host 根据 Harness 的 ACP 能力选择调用 `session/resume` 或 `session/load`；Harness 不支持恢复时返回 `EACP_UNSUPPORTED`（客户端会退回新建会话并提示用户）。
  - **`$HOME` 展开**：`harness.args` 与 `harness.onlyA.args` 里每个字符串中的 `$HOME` / `${HOME}` 会在启动前替换为 Host 用户主目录（`os.homedir()`）。只做这两个变量的字面替换，不经过 shell，也不展开其它变量/通配符/命令替换。
  - `envAllow`（可选）：`"A"`、`"B"`、`"AB"`。Host 只在 `"A"` 时强制“仅 A”：要求 `supportsOnlyA` 为真，否则 `EUNSUPPORTED`；启动前确保 `~/.acp-remote/patches/only-a.yml` 存在；若 Harness 带 `onlyA` 策略，则先展开 `onlyA.args` 中的 `$HOME` / `${HOME}` 再追加，并合并 `onlyA.env`（仅在此分支生效）。Host 不再按 `kind` 特判，也不会自动追加 `--patch`：官方 `official.harness-dsh` 插件在 `onlyA.args` 中显式声明 `--patch $HOME/.acp-remote/patches/only-a.yml`。其它值不会阻止 Harness 使用 B 的原生工具——是否启用桥接由客户端通过 `clientBridge` 决定。
  - `env`（可选）：会话级环境变量对象（用于注入插件 `secrets` 解析结果）。非对象返回 `EINVAL`；键必须匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，值为字符串/数字/布尔并统一转成字符串，最多 100 项；无效或超额条目被忽略。Host 不记录这些值。
  - `profileId` / `profileRevision` / `credentialRef`（可选）：客户端管理的 Harness Profile 标识、内容修订与共享凭据作用域引用。Host 为每个 Profile 建立隔离的 `~/.acp-remote/profiles/` 配置目录，并通过 `ACP_REMOTE_PROFILE_DIR`、`ACP_REMOTE_PROFILE_REVISION` 传给 Harness；Codex 和 DSH 还会分别在未显式指定时得到 `CODEX_HOME`、`DSH_HOME`。同一 Host、插件和 Harness 之外的 Profile 不共享目录；Codex/DSH 的隔离 Profile 默认仍按 Host、插件和 Harness 共享同一凭据作用域（同一 `credentialRef`），而不是各自保存独立凭据副本。`credentialRef` 是 trim 后 1–200 字符的稳定引用（不含密钥值，不含 NUL/CR/LF），缺省时按该 Harness 作用域的默认引用处理；非法值返回 `EINVAL`；仅当 Host 声明 `capabilities.harnessCredentials === true` 时启用共享凭据作用域。
  - `clientBridge`（可选，默认 `true`）：是否为本会话启动 `acp_remote` 桥接。传 `false` 时（本机会话）不启动 MCP 端点、不发桥接 RPC。
- **result**：

```json
{
  "sessionId": "host 生成的会话 id",
  "nativeSessionId": "ACP 会话 id",
  "agentInfo": { "...": "ACP initialize 返回的 agentInfo" },
  "capabilities": { "...": "ACP initialize 返回的 agentCapabilities" },
  "availableCommands": [{ "name": "review", "description": "审查代码", "input": { "hint": "文件路径" } }],
  "availableCommandsVersion": 0,
  "configOptions": [{ "id": "model", "name": "模型", "type": "select", "currentValue": "...", "choices": [] }],
  "profile": { "id": "profile-...", "revision": "a1b2c3d4...", "directory": "/home/user/.acp-remote/profiles/..." },
  "initResult": { "...": "ACP initialize 原始结果" },
  "bridge": { "id": "b-<uuid>", "tools": ["local_shell", "local_read_file", "local_write_file", "local_list_dir"] }
}
```

- `bridge` 在 `clientBridge: false` 或 MCP 端点启动失败时为 `null`；MCP 端点启动失败不会留下无效 URL，下次 `session.create` 会重试监听。
- `configOptions` 已由 Host 归一化：`id/name/type/category?/description?/recommendedValue?/currentValue/choices[{value,name,description?,group?}]`，分组选项会展平成 `组名 · 项名`。选项或 choice 上的 `_meta` 若提供 `inputModalities`/`modalities`（字符串数组，如 `["text","image"]`）或 `promptCapabilities`（`image`/`audio`/`embeddedContext` 布尔值），Host 会归一化为同名的 `inputModalities`/`promptCapabilities` 字段（支持 `_meta["acp-remote"]` 命名空间）；`recommendedValue` 支持通用 `_meta.recommendedValue` 与 JetBrains AIR 的 `_meta.jetbrains.air.recommendedValue`。其它未知 `_meta` 字段不转发。
- `availableCommands` 是新建或恢复会话时收到的最后一份命令列表。若尚无通知，使用建会响应中的同名字段。两者都没有时省略该字段，显式空数组表示清空命令。Host 最多按 4 个原生会话 id 暂存命令，只返回与当前会话匹配的列表。每份列表最多 256 条，按名称去重。名称不可为空或含空白、控制字符，最多 128 字符。描述和可选的 `input.hint` 分别截取前 512 和 256 字符。
- 会话建立后，Host 通过 `session.event` 转发 `{sessionUpdate:"available_commands_update", availableCommands, availableCommandsVersion}`。版本号从创建结果的 0 开始，每次更新加 1，仅在同一 Host 会话内比较。即使 `turnId` 为 `null`，也应按新版本替换整个列表，空列表即清空。
- **环境变量合并**（低 → 高）：Host 进程环境（含启动时加载的 `~/.acp-remote/env`） < Harness 的 `env` < `onlyA.env`（仅 `envAllow === "A"`） < 本次请求的 `env`。Harness 进程启动后环境不可变；Host 不把这些值写入日志或落盘。
- **Profile 环境与共享凭据作用域**：`profileId` 对应的目录由 Host 创建并限制为用户私有权限（0700），保存路由相关配置（Codex `config.toml`、DSH `profiles/acp/cordis.patch.yml` 等）与会话状态；Profile 内容由客户端状态管理，Host 只接收标识、修订与 `credentialRef`，不保存模型 API key；插件的 `secrets` 仍通过现有会话环境注入流程处理。Codex `auth.json` 与 DSH `.credentials.yaml` 归 Host 共享凭据作用域管理：作用域目录为 `~/.acp-remote/credentials/<digest>/`（0700），canonical 文件权限为 0600，每个隔离 Profile 的凭据路径链接到 canonical（符号链接优先，无法创建时回退独立 copy；不使用硬链接，因为 Codex 的原子凭据替换会拒绝硬链接 auth 文件）；同一 Host、插件和 Harness 的 Profile 默认使用同一 `credentialRef`，也可显式覆盖，旧 Profile 迁移补默认值。首次播种与迁移按 mtime 从已有 canonical、Host 用户 `~/.codex/auth.json` / `~/.dsh/.credentials.yaml` 与旧 Profile 普通凭据文件中取最新一份写入 canonical；mtime 相同保留已有 canonical，内容相同不重写；canonical 更新后原子替换并重链同作用域所有 Profile。已初始化的作用域在登出清空后不会从旧 Host 文件复活，直到重新登录或重新 provision。登录或 API Key provision 成功后同步回 canonical 并链接同作用域所有 Profile；登出（`harness.auth` 退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）清空 canonical 并移除同作用域所有 Profile 凭据。Codex `config.toml` 与 DSH 自定义 provider patch 仍按 Profile 隔离并从 Host 用户配置播种，不参与共享凭据作用域；显式 `CODEX_HOME`/`DSH_HOME` 保持权威、不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。
- **only-A patch 副作用**：每次 `envAllow === "A"` 的会话启动前，Host 都会创建/刷新 `~/.acp-remote/patches/only-a.yml`（禁用 DSH 原生工具插件的 profile overlay）；该文件由 Host 维护，不随插件同步，也不写入插件目录。Host 不按 Harness `kind` 判断，也不会自动向 Harness 参数追加 `--patch`；需要该 overlay 的 Harness 应在 `onlyA.args` 中用 `$HOME` 引用它（官方 `official.harness-dsh` 即如此）。
- **错误**：`EINVAL`（缺参数、cwd 无法创建、`env` 非对象、无效的 Profile 标识或 `credentialRef`）、`EUNSUPPORTED`（Harness 不可用或不支持仅 A）、`EBUSY`（会话数达到上限 64）、`EACP_*`（子进程、握手、会话创建失败）。

### 4.10 `session.prompt`

- **params** 为 `{sessionId, text?, attachments?, turnId?}`。至少提供一段非空白文本或一个附件。省略 `turnId` 时由 Host 生成 UUID。
- **附件**为 `{name, mimeType, data}[]`。仅传文件名，最长 255 字符，禁止路径分隔符、控制字符和 `.`、`..`。所有文件的 `data` 均为非空标准 base64，包含必要的尾部填充。每次最多 4 个文件，解码后合计不超过 2 MiB，其中文本合计不超过 256 KiB。
- **ACP 内容块**按正文、附件的顺序发送。正文非空时，原样放在第一个 `text` 块，保留斜杠命令。Host 根据 `session.create` 结果里的 `capabilities.promptCapabilities` 与当前模型 choice 的 `inputModalities`/`promptCapabilities` 元数据（无元数据时仅用前者）计算有效能力后选择附件块，只有布尔值 `true` 表示支持；模型级元数据只能收窄、不能扩大会话级能力。
  - `text/plain` 必须为 UTF-8 且无 NUL。支持 `embeddedContext` 时发送 `resource.text`，否则将文件名、正文及结束标记放在单独的 `text` 块。
  - `application/pdf` 需要 `embeddedContext`，发送 `resource.blob`。内嵌资源使用 `acp-attachment://<uuid>/<编码后的文件名>`，Host 不在工作区写入附件。
  - PNG、JPEG、GIF、WebP 图片需要 `image` 能力。WAV、MPEG、Ogg、MP4 音频需要 `audio` 能力。图片和音频块均携带 `mimeType` 和 `data`。
- **result**：`{turnId, stopReason, usage?}`；`stopReason` 来自 ACP 回合结果（如 `end_turn`、`cancelled`），可能为 `null`。Harness 在 ACP `PromptResponse.usage` 里上报本轮 token 消耗时，`usage` 会带上归一化后的有限非负整数字段：`totalTokens`、`inputTokens`、`outputTokens`、`thoughtTokens`、`cachedReadTokens`、`cachedWriteTokens`（没有上报时省略该字段；旧 Host 不返回它，客户端照常工作）。
- **行为**：同一会话同时只允许一个回合，重复发送得 `EBUSY`；Host 向 Harness 发 ACP `session/prompt`，期间把事件以 `session.event` 通知给客户端，回合结束时（成功、失败或取消）把该回合残留的权限与提问请求以 `cancelled` 回复给 Harness，并给客户端发 `session.interactionClosed`。Host 等 ACP 结果设空闲上限 30 分钟（`ACP_REMOTE_PROMPT_TIMEOUT_MS`）：收到 Harness 的任意消息（如 `session/update`、权限/提问请求）或收到客户端的权限/提问回复都会重置计时，因此持续执行的长回合不会被中断。空闲超时后先向 Harness 发 ACP `session/cancel`，再最多等 30 秒（`ACP_REMOTE_PROMPT_CANCEL_GRACE_MS`）让 Harness 回复；Harness 未在宽限期内回复返回 `EACP_TIMEOUT`，但该会话保持占用（返回 `EBUSY`）直到 Harness 真正回复或进程退出，避免旧回合与新回合重叠。Harness 中途退出返回 `EACP_DISCONNECTED`。
- **错误**包括 `ENOENT`（会话不存在）、`EINVAL`（消息为空或附件无效、超限）、`EUNSUPPORTED`（Harness 未声明所需能力）、`EBUSY`、`EACP_TIMEOUT`、`EACP_DISCONNECTED`、`EACP_RPC`、`EACP`。

### 4.10.1 `session.continue`

- **params**：`{sessionId, turnId?, text?}`。省略 `turnId` 时由 Host 生成 UUID；`text` 是非原生继续时使用的继续指令（本地化文本“继续”，不是要重试的原始用户消息），Harness 支持原生继续时 Host 忽略该字段，优先发送空提示词。同一中断链只有首次继续会携带 `text`，后续连续中断的继续请求不携带该字段。
- **result**：`{turnId, stopReason, usage?}`，与 `session.prompt` 相同；Harness 上报 `PromptResponse.usage` 时同样返回归一化后的 token 计数。
- **前提**：Host 声明 `capabilities.sessionContinue === true`；Harness 声明 `agentCapabilities._meta["acp-remote.continuation"] === true`，或请求提供非空 `text` 继续指令。否则返回 `EACP_UNSUPPORTED`。
- **行为**：同一会话同时只允许一个回合，重复发送得 `EBUSY`。Harness 声明原生继续时，Host 先向它发送 `prompt: []` 的空 ACP `session/prompt`；原生继续被 Harness 以 `-32010` 拒绝且提供了 `text` 时，Host 再把 `text` 作为普通 ACP `session/prompt` 发送。Harness 未声明原生继续时，Host 直接用 `text` 发送 `session/prompt`。事件转发、30 分钟空闲超时（随会话活动重置）、取消与交互清理、`EACP_*` 错误语义均与 `session.prompt` 一致；成功时只产生新的助手输出，客户端不新增用户消息。
- **Harness 扩展约定**：Harness 收到空 `prompt` 但当前会话不满足原生继续条件时返回 JSON-RPC 错误码 `-32010`（如 `official.harness-dsh` 0.5.0 增强桥）；Host 在提供了 `text` 时自动改用普通提示词继续，否则映射为 `EACP_UNSUPPORTED`。其他错误码按普通 `EACP_RPC` 处理。
- **错误**：`ENOENT`、`EBUSY`、`EACP_UNSUPPORTED`、`EACP_TIMEOUT`、`EACP_DISCONNECTED`、`EACP_RPC`、`EACP`。

### 4.11 `session.cancel`

- **params**：`{sessionId}`。
- **result**：`{ok: true}`。
- **行为**：向 Harness 发 ACP `session/cancel` 通知（不等待回合结束；回合以 `session.prompt` 的 `stopReason: "cancelled"` 或 `session.event` 结束）。会话已断开时返回 `EACP_DISCONNECTED`。
- **错误**：`ENOENT`、`EACP_DISCONNECTED`。

### 4.12 `session.permissionReply`

- **params**：`{sessionId, requestId, optionId?}`。`requestId` 来自 `session.permission` 通知；`optionId` 为所选项，省略/空值表示取消。
- **result**：`{ok: true}`。
- **行为**：向 Harness 回 ACP `session/request_permission` 的结果：`{outcome:{outcome:"selected", optionId}}` 或 `{outcome:{outcome:"cancelled"}}`。请求不存在（已回复、已取消、会话关闭）时返回 `ENOENT`。每个会话同时挂起的权限请求最多 128 个，超出时 Harness 的该请求直接收到 JSON-RPC 错误而不是新增挂起项。
- **错误**：`ENOENT`。

### 4.13 `session.setOption`

- **params**：`{sessionId, configId, value}`。`configId` 来自 `configOptions` 的 `id`；`value` 为字符串或布尔值（布尔值时 Host 给 ACP 载荷加 `type: "boolean"`）。
- **result**：`{configOptions}`，为更新后的归一化选项列表。
- **行为**：转发 ACP `session/set_config_option`（30 秒超时）；Harness 返回的新 `configOptions` 会替换本地缓存。运行中 Harness 也可能通过 `session.event` 的 `config_option_update` 主动更新。
- **错误**：`ENOENT`、`EINVAL`（缺 `configId`）、`EACP_TIMEOUT`、`EACP_*`。

### 4.14 `session.close`

- **params**：`{sessionId}`。
- **result**：`{ok: true}`。
- **行为**：从 Host 会话表移除该会话，撤销桥接 id 并拒绝该会话仍挂起的桥接 RPC，把挂起的权限请求以 `cancelled` 回复，尽量向 Harness 发 ACP `session/close`（3 秒超时，等待其响应），然后终止整棵 Harness 进程树并等待退出：**Windows 上执行 `taskkill /pid <pid> /T /F`**；POSIX 上 Harness 以独立进程组启动，先对进程组发 `SIGTERM`，宽限 1.5 秒后 `SIGKILL`。关闭中的会话不会重复执行关闭逻辑。Host 整体退出时（`bye`、管道关闭、信号）复用同一套关闭逻辑，并额外卸载活动挂载、关闭 MCP 服务和清空发送队列。
- **错误**：`ENOENT`。

### 4.15 `bye`

- **params**：`{}`（无参数）。
- **result**：`{ok: true}`。
- **行为**：Host 先写出并把响应刷到管道，再开始清理：拒绝挂起桥接 RPC、关闭 MCP HTTP 服务、逐个关闭所有会话（ACP `session/close` + 终止进程树）、卸载所有活动挂载、刷完剩余输出，最后以退出码 0 退出。客户端发完 `bye` 后即可关闭连接，不依赖 Host 后续再发消息。

### 4.16 `session.questionReply`

- **params**：`{sessionId, requestId, action, content?}`。`requestId` 来自 `session.question`；`action` 为 `"accept"`、`"decline"` 或 `"cancel"`；`content` 仅在 `accept` 时使用，是 `{字段名: string | number | boolean | string[]}` 对象（键对应 `requestedSchema.properties`，可缺省）。
- **result**：`{ok: true}`。
- **行为**：向 Harness 回 ACP `elicitation/create` 的结果：`action: "accept"` 时 `{action:"accept", content}`，`decline`/`cancel` 时 `{action}`。Host 校验 `action` 与 `content` 的值类型（null/undefined 成员被忽略，不支持对象/嵌套数组等值，字符串与数组有上限），校验失败返回 `EINVAL` 且请求保持待答复；请求不存在（已回复、已被 `$/cancel_request` 撤销、回合已结束）时返回 `ENOENT`。
- **错误**：`ENOENT`、`EINVAL`、`EACP_*`。

## 5. 兼容性规则

### 5.1 版本对应

| Host 版本 | `hello.protocol` | 说明 |
| --- | --- | --- |
| `0.2.0` 及更早 | 无此字段 | **legacy Host**：没有协议版本号，也没有 `capabilities`。 |
| `0.3.0` | `2` | 有 `protocol` 与 `capabilities`（`localExec`、`clientBridge`、`processTreeKill`、`mount`），没有 `harnessSync` 与 `harness.sync`。 |
| `0.4.0` | `2` | 在 0.3.0 基础上增加 `capabilities.harnessSync` 与 `harness.sync`；Host 仍有内置与 `harnesses.json` 自定义 Harness（历史行为）。 |
| `0.5.0` | `2` | 移除 `capabilities.harnessSync`、内置 Harness 与 `harnesses.json` 自定义入口，所有 Harness 只来自插件贡献（`source: "plugin"`）；保留 `harness.sync`，但不再由能力位门控。方法、通知与载荷只增不改。 |
| `0.6.0` | `2` | 在 0.5.0 基础上增加 `capabilities.harnessInstall` 与 `harness.install`，新增托管工具目录 `~/.acp-remote/harness-tools/` 及 PATH 前插，命令型 Harness 的 `command` 支持 `$HOME`/`${HOME}`/前导 `~/` 展开。`protocol` 仍为 2，方法、通知与既有字段只增不改。 |
| `0.7.0` | `2` | 在 0.6.0 基础上增加 `capabilities.sessionContinue` 与 `session.continue`（Harness 上游继续上一轮，不新增用户消息）；`protocol` 仍为 2，方法、通知与既有字段只增不改。 |
| `0.8.0` | `2` | 在 0.7.0 基础上增加 `capabilities.harnessAuth` 与 `harness.auth` / `harness.authInput` / `harness.authCancel`、`harness.authProgress` 通知；增加 `capabilities.harnessCredentials`、`session.create` / `harness.auth` 的可选 `credentialRef`，以及 Codex `auth.json` / DSH `.credentials.yaml` 的 Host 共享凭据作用域 `~/.acp-remote/credentials/<digest>/`（canonical 凭据、Profile 链接与回退、按 mtime 首次播种/迁移、原子替换重链、登录/provision/登出同步），并为 Codex/DSH 隔离 Profile 播种非凭据配置；同时增加 `capabilities.workspaceGit`、`workspaceGitRefs`、`workspaceGitTurns`、`workspaceGitLocations` 与只读 `workspace.gitLocations` / `workspace.gitStatus` / `workspace.gitLog` / `workspace.gitShow` / `workspace.gitDiff` / `workspace.gitRefs` / `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard`（Beta13 实验性 Git 图、第二阶段与多仓库工作区发现）；`protocol` 仍为 2，方法、通知与既有字段只增不改。 |

协议版本 2 是第一个在 `hello` 中显式带版本号的版本；此前的线上格式与 v2 的方法/通知基本一致，只是没有 `protocol`、`capabilities` 和 `clientCapabilities`。Host `0.5.0`、`0.6.0`、`0.7.0` 与 `0.8.0` 都保持 `protocol: 2`；Harness 同步不再通过 `capabilities.harnessSync` 门控，控制器在 `hello` 后总是调用 `harness.sync`（见 §3.5、§5.5）；`harness.install` 则由 `capabilities.harnessInstall` 门控，`harness.auth*` 由 `capabilities.harnessAuth` 门控，共享凭据作用域与 `credentialRef` 由 `capabilities.harnessCredentials` 门控，`session.continue` 由 `capabilities.sessionContinue` 与 Harness 能力共同门控，只读 Git 视图由 `capabilities.workspaceGit` 门控，其引用过滤、本轮改动快照与多仓库位置发现再分别由 `workspaceGitRefs`、`workspaceGitTurns` 与 `workspaceGitLocations` 门控（Beta13 实验，见 §4.5.1）。

### 5.2 新客户端 + 旧 Host（0.3.0 及更早 / legacy）

- 客户端把缺失的 `protocol`、`capabilities` 归一化为 `null`，按 legacy 处理。
- 方法名、参数、通知、桥接 RPC 与 0.2.0 完全兼容：所有会话/桥接功能照旧。
- 能力相关功能保持历史行为：
  - 非 Windows 客户端在“文件在 A + 环境含 B”时仍会照常尝试共享挂载；B 没有 sshfs 时在 `sftp.installKey` / `mount.create` 阶段报原有错误。
  - Windows 客户端仍然不允许共享挂载（由客户端平台判断，不依赖 Host 的 `capabilities`）。
- Harness 托管安装不可用：旧 Host 没有 `capabilities.harnessInstall`，控制器不展示/不调用一键安装；手动安装命令或填写自定义命令路径仍可使用（旧 Host 不展开命令里的 `$HOME`/`~/`，需填绝对路径或依赖 PATH）。直接向 0.5.0 及更早 Host 调用 `harness.install` 会得到 `ENOTFOUND`。
- 旧 Host（0.4.0 及更早）不是 Harness 同步的兼容目标：客户端在 `hello` 后仍会调用 `harness.sync`，0.4.0 会按旧规则校验（可能因旧内置/自定义约定返回 `EINVAL`），0.3.0 及更早会返回 `ENOTFOUND`；同步失败记录到连接的 `harnessSyncError`，不导致连接失败，但该 Host 上不会得到插件 Harness。连接、已有会话、挂载与桥接照旧；插件的面板、侧栏与密钥存储仍在电脑 A 本地工作。客户端重连时会按现有 Host 上传逻辑把 `~/.acp-remote/host.mjs` 更新到当前版本。
- 上游继续不可用：旧 Host 没有 `capabilities.sessionContinue`，控制器不调用 `session.continue`，点「继续」时仍发送简短的“继续”用户消息。旧版 Harness 适配器未声明 `agentCapabilities._meta["acp-remote.continuation"]` 时，新 Host 仍会把客户端随 `session.continue` 发来的继续指令发送到中断历史之后；旧 Host 不认识 `session.continue` 的 `text` 字段时仍退回发送“继续”。
- 引导式登录不可用：旧 Host（0.7.0 及更早）没有 `capabilities.harnessAuth`，控制器隐藏登录按钮或在点击时提示重新连接以更新 Host；API Key 加密保存、启动环境注入与复用 Host 已有登录（Claude 等不使用隔离 `CODEX_HOME`/`DSH_HOME` 的 Harness 天然共享 Host 配置）仍可用。旧客户端不认识 `harness.auth*`，不会调用它们。
- 共享凭据作用域不可用：旧 Host（没有 `capabilities.harnessCredentials`）会忽略未知的可选 `credentialRef` 参数；控制器不依赖该能力位，各隔离 Profile 仍按旧 Host 的播种规则各自复制凭据文件，登录/登出不会在 Profile 间同步，既有会话创建与登录命令仍可使用。
- 只读 Git 视图不可用：旧 Host 没有 `capabilities.workspaceGit`，控制器不调用 `workspace.git*`，右侧 Git 标签页显示「此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host」；A 侧本地工作区的 Git 视图不受影响。旧 Host 只有 `workspaceGit` 而缺少 `workspaceGitRefs` / `workspaceGitTurns` / `workspaceGitLocations` 时，只读总览与 diff 仍可用，引用过滤隐藏、本轮改动不记录，工作区位置回退为工作区根单仓库位置 `id: "."`。
- 旧 Host 的 `hello` 不返回 `protocol`/`capabilities`，客户端界面按 legacy 处理（不因能力字段缺失而额外禁用功能）。

### 5.3 旧客户端 + 新 Host

- 旧客户端（0.2.0 及更早）发 `hello` 时不带 `clientCapabilities`，Host 容忍并正常响应；响应里多出的 `protocol`、`capabilities` 等字段被旧客户端忽略（按旧字段/方法未变推导，分支内未用 0.2.0 客户端端到端实测）。
- 0.4.0 客户端只认识旧的 `capabilities.harnessSync` 能力位；Host 0.5.0 不再返回该字段，因此它不会调用 `harness.sync`。0.3.0 客户端不认识 `harness.sync` 或 `session.create.env`，同样不会调用同步；连接新 Host 时行为与连接旧 Host 相同，只是忽略新字段。
- 旧客户端不认识 `capabilities.harnessInstall`、`harness.install`、`capabilities.sessionContinue` 与 `session.continue`，不会调用托管安装或上游继续；Host 0.6.0 的托管 PATH 只影响 Host 自身启动的 Harness 进程，不改变旧客户端已有方法的行为。`session.continue` 的 `text` 字段是可选增量，旧客户端不会发送，Host 只返回 `EACP_UNSUPPORTED`。
- 旧客户端不发送 `credentialRef` 参数，也不识别 `capabilities.harnessCredentials`；Host 对省略 `credentialRef` 的请求按该 Harness 作用域的默认凭据引用处理，既有调用方式与结果字段保持兼容。
- 旧方法的名字与载荷均未变（`harness.sync` 与 `harness.install` 是新增方法，旧客户端不会调用）；新增的 `session.questionReply`、`session.question`、`session.interactionClosed` 只有在新客户端声明 `elicitation.form` 后才会出现，旧客户端连接新 Host 应仍可用。
- 如果 Host 上已有其他客户端通过 `harness.sync` 部署的插件 Harness，旧客户端会在 `hello`/`harness.list` 里看到 `source: "plugin"` 的项；它忽略 `pluginId`、`secrets`、`onlyA`、`versionArgs`、`adapterPath` 等未知字段，`secrets` 映射的环境变量不会被注入（因为没有 `session.create.env`），但 Harness 描述符里的 `env` 与 `onlyA` 策略仍由 Host 正常应用。
- 旧客户端（0.2.0）不会根据 `capabilities.mount: false` 提前禁用界面选项，但真正挂载时仍会得到原有错误（`EUNSUPPORTED` 等）。

### 5.4 字段缺失或格式异常

- **客户端 → Host 的 `clientCapabilities`**：缺失、`null`、数组或非对象 → Host 忽略（`null`/数组/非对象会写一条 stderr 诊断），`hello` 仍成功；对象中的未知字段被静默忽略；Host 读取 `elicitation.form`（缺失/非对象按不支持提问处理）与 `session.compaction`（对象按支持 ACP 压缩更新处理）。
- **Host → 客户端的 `protocol`**：缺失或不是整数 → 视为 `null`（按 legacy 处理）；任何整数（包括 `0`、`1`、`>2`）都原样保留，不报错。
- **Host → 客户端的 `capabilities`**：缺失、`null`、数组或非对象 → 视为 `null`（legacy/未知）；对象里缺失或类型不对的字段不会导致崩溃，缺失附件能力时只能发送文本。`host-client.mjs` 导出的 `normalizeHostCapabilities` 把 `protocol` 归一化为整数或 `null`、把 `capabilities` 归一化为 `localExec`、`clientBridge`、`processTreeKill`、`mount`、`promptAttachments`、`harnessInstall`、`harnessAuth`、`harnessCredentials`、`sessionContinue`、`workspaceGit`、`workspaceGitRefs`、`workspaceGitTurns`、`workspaceGitLocations` 十三个字段（布尔值只认严格的 `true`），供测试与后续使用；控制器当前对外暴露原始 `protocol`/`capabilities`（缺失即 `null`）。缺少 `workspaceGitLocations` 或值不为 `true` 时，多仓库发现按不支持处理并回退为工作区根单仓库位置。
- **功能判定**：共享挂载以“明确否定”为准——只有 Host 明确返回 `capabilities.mount === false` 且平台不是 legacy 时，才禁用 Linux 客户端的共享挂载，字段缺失不会新增限制（Windows 客户端的共享挂载禁用始终生效）。插件 Harness 同步不再看能力字段：控制器在 `hello` 后总是调用 `harness.sync`（见 §3.5）。Harness 托管安装以“明确声明支持”为准：只有 `capabilities.harnessInstall === true` 才提供一键安装，字段缺失或非 `true` 按不支持处理。
- **Harness 项的新增字段**：`source: "plugin"`、`pluginId`、`secrets`、`onlyA`、`versionArgs`、`adapterPath` 等对旧客户端是未知字段，按未知字段忽略（`onlyA` 由 Host 应用，不依赖客户端理解）；`secrets` 只有新客户端会解析并转为 `session.create.env`。
- **`harness.sync` 的输入**：`params.harnesses` 缺失、非数组、超过 32 项，或任一条目/字段不合法 → 整次请求返回 `EINVAL`，Host 不修改任何文件；注册表本身损坏或某条注册表项无效时，发现阶段跳过该项并写入 `warnings`，不会导致 `hello`/`harness.list` 失败。
- **`harness.install` 的输入与失败**：`pluginId`/`harnessId` 不合法、`packages` 不是 1–8 项合法包 spec → 返回 `EINVAL`，Host 不创建目录也不调用 npm；Host 找不到 npm → `EUNSUPPORTED`；npm 执行失败/超时 → `EINTERNAL`，错误信息包含目标目录与去 ANSI、脱敏、截断约 2000 字符的输出尾部。若安装前托管目录不存在，失败时会删除本次新建的目录；若目录已存在（之前成功安装/更新），则保留原目录，不会清掉此前成功安装的文件（但 npm 可能已部分更新）。
- **未知方法/通知/字段**：未知方法返回 `ENOTFOUND`；未知通知被客户端忽略；未知字段双方都忽略（向前兼容）。

### 5.5 协议版本不匹配

- 本版本**没有硬性拒绝分支**：客户端不会因为 `protocol` 不等于 2 而拒绝连接；缺失/非整数按 legacy 处理，大整数原样接受。`mount`、`harnessInstall`、`harnessAuth`、`harnessCredentials` 等能力仍通过 `capabilities` 字段判断；插件 Harness 同步不再看能力字段，而是每次 `hello` 后直接调用 `harness.sync`。
- Host `0.4.0`、`0.5.0`、`0.6.0`、`0.7.0` 与 `0.8.0` 都保持 `protocol: 2`：0.4.0 增加的 `capabilities.harnessSync` 与 `harness.sync` 是历史增量；0.5.0 移除 `harnessSync`、把 Harness 来源统一为插件并保留 `harness.sync`；0.6.0 增加 `capabilities.harnessInstall`、`harness.install` 与托管工具目录/PATH/命令 HOME 展开；0.7.0 增加 `capabilities.sessionContinue` 与 `session.continue`（原生继续或通用继续指令）；0.8.0 增加 `capabilities.harnessAuth`、`harness.auth*` / `harness.authProgress`、`capabilities.harnessCredentials`、`session.create` / `harness.auth` 的可选 `credentialRef` 与 Codex/DSH 共享凭据作用域（canonical 凭据、Profile 链接、迁移与登录/登出同步）、非凭据配置播种，以及 `capabilities.workspaceGit` / `workspaceGitRefs` / `workspaceGitTurns` / `workspaceGitLocations` 与只读 `workspace.git*` / 快照方法（Beta13 实验性 Git 图、第二阶段及多仓库工作区发现），既有字段含义不变。不支持新 Harness 约定的旧 Host 不属于同步兼容目标；不支持 `harness.install` 的旧 Host 仍可手动安装。
- 因此：新 Host 连旧客户端、旧 Host 连新客户端都能完成 `hello` 与既有流程；两端有差异时，`capabilities` 描述的能力以“是否明确声明支持”为准，不支持的功能在操作时返回明确错误；Harness 同步是例外——旧 Host 不是兼容目标，同步失败会记录到 `harnessSyncError`，不会阻塞连接。
- 给未来实现者的建议：如果未来协议 3 要改帧格式、删方法或改语义，必须提升 `protocol` 并保证 v2 端要么继续兼容、要么在 `hello` 阶段明确返回错误，而不是让旧端在后续方法上静默失败。

### 5.6 插件 Harness 同步的兼容矩阵

| 客户端 | Host | 行为 |
| --- | --- | --- |
| ACP Remote `0.1.0-beta.5` | `0.5.0` 及更新 | `hello` 后与插件变更时总是调用 `harness.sync`，随后刷新 `harness.list`；插件 Harness 出现在列表中，`creatable: false` 的条目不参与通用会话创建，`secrets` 映射在创建/恢复会话时解析为 `env`。 |
| 新客户端 | `0.4.0` | `hello` 后仍调用 `harness.sync`，但 0.4.0 按旧规则（内置/自定义冲突）校验，可能返回 `EINVAL`；失败记录到 `harnessSyncError`，不阻塞连接。客户端重连时会自动上传新版 `host.mjs`。 |
| 新客户端 | `0.3.0` 及更早（无 `harness.sync`） | 调用 `harness.sync` 得到 `ENOTFOUND`/失败并记录到 `harnessSyncError`；连接、已有会话、挂载与桥接照旧；插件 Harness 不可用。旧 Host 不再是 Harness 同步兼容目标。 |
| 旧客户端（0.4.0 及更早） | `0.5.0` 及更新 | 不会调用 `harness.sync`（0.4.0 因 Host 不再返回旧的 `harnessSync` 能力位而跳过；0.3.0/0.2.0 不认识该方法）；若 Host 上已有其他客户端部署的插件 Harness，会作为普通 Harness 项列出，但不注入 `secrets` 对应的 `env`；`env` 与 `onlyA` 策略仍生效。 |

> 说明：离线 Host 收不到同步，会保留上一次部署的插件 Harness；重新连接后的首次同步会把它修正为当前期望状态。旧 Host 不支持新的 Harness 约定，同步失败记录在 `harnessSyncError`，不视为连接错误，但也不再保证插件 Harness 可用。

**Harness 托管安装（`harness.install`）的兼容性**：

| 客户端 | Host | 行为 |
| --- | --- | --- |
| ACP Remote `0.1.0-beta.5` | `0.6.0` 及更新 | `hello` 返回 `capabilities.harnessInstall: true`；用户可对声明了 `setup.install[].packages` 的 Harness 一键安装，成功后可调用 `harness.list` 看到新命令。 |
| ACP Remote `0.1.0-beta.5` | `0.5.0` 及更早 | 没有 `capabilities.harnessInstall`，不展示/不调用一键安装；手动安装与填写命令路径仍可用；直接调用 `harness.install` 得到 `ENOTFOUND`。 |
| 未实现托管安装的旧客户端 | `0.6.0` 及更新 | 不认识 `capabilities.harnessInstall` 与 `harness.install`，不会调用托管安装；既有方法、会话与挂载行为不变。 |

## 6. Host 内部相关协议（不经过客户端链路）

下面两部分发生在 Host 与本机 Harness / 本机回环 HTTP 之间，不属于客户端↔Host 协议，但 `host/host.mjs` 里同样实现了它们，列出来避免未来重写 Host 时遗漏。

### 6.1 Host ↔ Harness（ACP，JSON-RPC over stdio）

Host 以子进程方式启动 Harness，通过 stdin/stdout 说 ACP（`jsonrpc: "2.0"` 的一行一个 JSON；Host 的读取器会跳过 `Content-Length:` 行，但不支持真正的头部分帧）。单个输出帧上限 16 MiB（`ACP_REMOTE_MAX_FRAME_BYTES`），超过时 Host 记录日志、以 `EACP_PROTOCOL` 结束该会话的挂起请求并终止 Harness 进程树；无法解析的行被丢弃并限频写 `stderr`，不会让 Host 崩溃。

- Host 发起的 ACP 请求：
  - `initialize`：`protocolVersion: 1`，`clientCapabilities: {fs:{readTextFile:false,writeTextFile:false}, terminal:false, session:{configOptions:{boolean:{}}, compaction?:{}}, elicitation?:{form:{}}}`（`elicitation` 仅在客户端于 `hello` 声明 `elicitation.form` 时带；`session.compaction` 仅在客户端于 `hello` 声明 `session.compaction` 时带），`clientInfo: {name:"acp-remote", version:"0.8.0"}`；
  - `session/new`：`{cwd, mcpServers}`（`mcpServers` 里是本会话的 `acp_remote` HTTP 端点）；
  - `session/resume` 或 `session/load`（按 Harness 在 `agentCapabilities` 里声明的能力选择）。Host 在发请求前就设置 ACP 会话 id，`session/load` 在响应前重放的 `session/update` 历史事件会正常转发为 `session.event`；
  - `session/prompt` 发送 `{sessionId, prompt:[...]}`，内容块见 §4.10；响应里的 `usage` 会按 §4.10 归一化后随 `session.prompt` result 返回给客户端。
  - `session.continue` 对声明了 `agentCapabilities._meta["acp-remote.continuation"]` 的 Harness 先发送空 `prompt: []`（见 §4.10.1），不能原生继续时返回 JSON-RPC 错误 `-32010`；未声明原生继续或原生继续不可用时，Host 把客户端提供的继续指令 `text` 构造为普通 `prompt` 发送。
  - `session/set_config_option`：`{sessionId, configId, value, type?}`；
  - `session/close`（关闭会话时发送并等待响应，3 秒超时；超时后继续终止进程树）。
- Host 发出的 ACP 通知：`session/cancel`。
- Harness 发来的通知：`session/update` → 转成 `session.event`；`quota/status_update`、`auth/status_update` → 转成 `session.event`；`$/cancel_request` 撤销对应的待处理权限/提问请求并给客户端发 `session.interactionClosed`；其余忽略。
- Harness 发来的请求：`session/request_permission` → 转成 `session.permission` 并等待 `session.permissionReply`；`elicitation/create`（`mode: "form"` 且 schema 合法、大小在上限内）→ 转成 `session.question` 并等待 `session.questionReply`；其余 elicitation 模式或非法 schema 回 JSON-RPC `-32602`；其它服务器请求一律回 JSON-RPC `-32601`（`unsupported: <method>`）。
- Harness 的 `stderr` 只保留末尾 8000 字符；进程异常退出时附在 `EACP_DISCONNECTED` 的错误消息里（最多 400 字符）。若 stderr 显示 ACP 桥接入口导入或激活失败（例如 DSH 的 `acp-remote-bridge`），Host 立即以 `EACP_BRIDGE` 结束挂起请求并在错误消息中附带精简诊断与处理建议，不再等待完整的 `initialize` 超时；普通请求超时也会在 stderr 存在错误行时附带一条精简诊断。

### 6.2 Host 的 `acp_remote` MCP 端点（本机回环 HTTP）

- 仅当会话 `clientBridge !== false` 时启用；监听 `127.0.0.1` 的随机端口，路径 `/mcp/<bridgeId>`（`bridgeId` 为 `b-<uuid>`），只接受 `POST`；`GET` 返回 405，请求体上限 4 MiB（按字节计，超出返回 413），无效/未知 `bridgeId` 返回 404；JSON 解析失败返回 400 与 JSON-RPC `-32700`；支持 JSON 数组批量请求（结果按请求顺序返回数组），全是通知时返回 202。`DELETE` 撤销该 `bridgeId` 并拒绝该会话仍挂起的桥接 RPC，返回 200；此后该 URL 返回 404。HTTP 服务设置 30 秒头部超时与 35 分钟请求超时；监听失败时 Host 不会缓存失败状态，下次 `session.create` 会重新尝试监听。
- Host 发往客户端的桥接 RPC 同时挂起数量上限为 256；会话关闭/进程退出/`DELETE` 时该 `bridgeId` 对应的挂起 RPC 立即以错误结束。
- MCP 方法：`initialize`、`ping`、`tools/list`、`resources/list`、`prompts/list`、`logging/setLevel`、`tools/call`；未知方法返回 JSON-RPC `-32601`。通知（无 `id`）不返回响应体。
- 工具：`local_shell`（`command`、`timeoutMs?`）、`local_read_file`（`path`、`offset?`、`limit?`）、`local_write_file`（`path`、`content`）、`local_list_dir`（`path?`）；每个工具通过 `bridge.*` RPC 转发给客户端执行，结果包装成 MCP `content: [{type:"text", text}]` + `isError`。

## 7. 给未来实现者

- **Rust / 独立可执行 Host**：只要通过 stdio 实现 §1 的分帧、§3 的 `hello`（`protocol: 2` + 完整 `capabilities`）、§4 的 30 个方法和 §2 的通知/RPC，客户端无需改动。其中 `harness.sync` 需要按 §4.3 实现严格校验、全量替换与 `~/.acp-remote/plugin-harnesses*` 落盘（含失败回滚），`hello`/`harness.list` 需合并插件注册表中的 Harness；`harness.install` 需要按 §4.4 实现包 spec 校验、无 shell 的 npm 本地前缀安装、托管目录 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/`、PATH 前插与截断错误输出；`harness.auth` 需要按 §4.4.1 实现登录命令启动、流式脱敏输出、stdin 回填、进程树取消与超时清理，并与 `session.create` 共享隔离 Profile 环境、`credentialRef` 共享凭据作用域（`~/.acp-remote/credentials/<digest>/` 的 canonical 凭据、Profile 链接/回退/重链、按 mtime 首次播种与迁移、登录/provision 同步及登出清理）、非凭据配置播种与显式 `CODEX_HOME`/`DSH_HOME` 优先语义；`configOptions` 归一化需保留模型 choice 的 `inputModalities`/`promptCapabilities` 元数据，并在 `session.prompt` 与 `session.continue` 中按当前模型收窄有效附件能力；命令型 Harness 的 `command` 还需支持 `$HOME`/`${HOME}`/前导 `~/` 展开；`session.continue` 需要把空 `prompt: []` 转发给声明原生继续的 Harness（`-32010` 时按是否有继续指令 `text` 处理），否则把客户端提供的 `text` 继续指令构造为普通 `prompt` 发送，两者都没有时返回 `EACP_UNSUPPORTED`；客户端声明 `session.compaction` 时还需在 `initialize` 中转发该能力并透传/截断 `compaction_update`、`compaction_summary_chunk` 与 `_meta["acp-remote.compaction"]`；`workspace.gitLocations` / `workspace.gitStatus` / `workspace.gitLog` / `workspace.gitShow` / `workspace.gitDiff` / `workspace.gitRefs` / `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard` 需要按 §4.5.1 实现只读、固定 argv、无 shell 的 Git 查询、多仓库有界发现、引用校验、输出上限以及临时目录隔离的回合快照。`host/host.mjs` 保持零依赖单文件，是协议行为的参考实现；它导出的测试/复用辅助函数有 `HOST_PROTOCOL`、`HOST_VERSION`、`hostCapabilities`、`resolveCommandOnPath`、`buildSpawnSpec`、`killProcessTree`、`refreshManagedHarnessPath`、`supportsFormElicitation`、`supportsCompactionUpdates`、`normalizeElicitationContent`、`stripTerminalControl`、`seedHarnessProfileEnvironment`、`applyHarnessProfileEnvironment`、`effectivePromptCapabilities`、`hostGitLocationsRpc`、`hostGitStatusRpc`、`hostGitLogRpc`、`hostGitCommitRpc`、`hostGitDiffRpc`、`hostGitRefsRpc`、`hostGitTurnBeginRpc`、`hostGitTurnFinishRpc`、`hostGitTurnDiscardRpc`，以及原有的 `discoverHarnesses`、`normalizeConfigOptions`、`HOST_WORKSPACE_ROOT`。
- **客户端传输替换**：`electron/lib/transport.mjs` 定义了 `OpenSshConnection`（系统 `ssh`）和 `InProcessConnection`（本机子进程），`createConnection(profile, options)` 按 profile 选择；`HostAgent` 通过该连接启动 Host。换成 SSH 库或网关时，从这两个实现入手。注意：目前的服务器探测、Host 上传（`electron/lib/host-client.mjs` 的 `ensureHostScript`）和 `electron/lib/ssh.mjs` 的 `probeServer` 仍直接使用系统 `ssh`，接 Android/Web 时还需要把这些路径收进连接接口。
- **Android / Web 客户端**：`clientCapabilities` 的 `platform` 可填新平台名；`mount` 按该平台是否有能力提供文件访问填 `true/false`；本版本 `fileService` 固定 `false`，阶段 3 的客户端 SFTP 服务上线后才可能为 `true`。Web 网关可以在浏览器与 Host 之间转发同一份换行 JSON 帧。
- **阶段 3 的 `fileService`**：计划用客户端自带的 SFTP 服务（只监听 `127.0.0.1`）经现有 SSH 反向隧道给 B 的 `sshfs` 使用，替代 `sftp.installKey` + A 的 sshd；届时可新增能力字段/方法（需要升 `protocol`），不要改现有字段含义。

## 8. 白话解释

**连接和分帧**：客户端和 Host 之间没有 HTTP、没有端口，只有一根“管子”（SSH 的输入输出，或本机子进程的输入输出）。双方往管子里一行一行写 JSON，每行一个完整消息，结尾换行。因为只认换行，所以写起来简单，任何语言都能实现。

**三种消息**：客户端问一句、Host 答一句，是请求和响应；Host 主动报告“模型输出了新文字”“工具要审批”“Harness 退出了”，是通知；Host 需要“在用户电脑上跑命令/读文件”时，会反过来请客户端做，这是桥接 RPC。请求和响应靠 `id` 配对，所以可以同时有好几个请求在路上。

**hello 和 capabilities**：见面先互相报一下“我是谁、我会什么”。Host 报 `protocol: 2` 和自己的能力，尤其是 `mount`（能不能挂载电脑 A 的目录）；客户端报自己的平台和是否支持挂载。界面和控制器只做双方都支持的事，做不到的就明确说明原因，而不是等操作到一半才失败。插件 Harness 同步不看能力位：连上后总是同步。

**插件 Harness 同步（harness.sync）**：插件在电脑 A 上贡献 Harness 与自包含的适配器文件；客户端把当前所有已启用插件的完整清单发给每台已连接的 Host（`hello` 成功后总是发，不再检查旧的能力位）。Host 校验后把适配器文件放到当前连接的 `plugin-harnesses/`，并用一份只含描述符（不含文件内容和密钥值）的注册表记住它们，之后 `hello`/`harness.list` 就会列出这些 `source: "plugin"` 的 Harness（Host 0.5.0 起不再有内置 Harness，也不再读 `harnesses.json`）。创建会话时，客户端才按 `secrets` 映射把插件密钥解析成环境变量，随 `session.create.env` 发过去；密钥值不会写进 Host 的注册表或文件。旧 Host 不支持这个约定，不是兼容目标：同步失败会记录在该连接的 `harnessSyncError` 里，连接本身不受影响，但不会出现插件 Harness。

**Harness 托管安装（harness.install）**：有些 Harness 是 npm 上的命令行工具，装在电脑 A 上没用，必须装在真正运行 Harness 的 Host 上。Host 0.6.0 在 `hello` 里声明 `capabilities.harnessInstall: true`，客户端就可以请它在 Host 上执行 `npm install --prefix <托管目录> ...`，把包装进 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/`；Host 会把该目录的 `node_modules/.bin` 前插到自己的 `PATH`，所以下一次发现 Harness 或启动会话时，新命令就像手装在机器上一样可用。安装包名会被严格校验，npm 直接启动、不经过 shell；失败时只把 npm 输出末尾的一小段告诉客户端，方便排查又不会刷屏。旧 Host 没有这个能力位，界面就退回手动安装指引。

**Harness 共享凭据（harnessCredentials）**：Codex 和 DSH 的登录凭据不再跟着每个模型路由 Profile 各存一份，而是放在 Host 上按 `credentialRef` 划分的共享凭据目录 `~/.acp-remote/credentials/<digest>/` 里；每个隔离 Profile 只是链接到 canonical 文件。登录或保存 API Key 会把最新凭据写回共享文件并同步到同一作用域的所有 Profile，登出或令牌失效会自动清空 canonical 并一起移除同作用域 Profile 的凭据，避免切换模型后用到过期副本，也避免登出后又被旧文件“复活”。显式 `CODEX_HOME`/`DSH_HOME` 仍完全由用户控制，不参与这套共享管理。

**为什么先发 `clientCapabilities`**：当前版本真正拍板的是客户端（它知道自己是 Windows 还是 Linux），所以 Host 暂时只需要声明自己的能力并接受客户端的声明。把字段先定下来，以后 Android/Web 或新 Host 就能直接使用，不用重改协议。

**legacy 兼容**：0.3.0 之前的 Host 没有版本号和能力字段。协议把它当作“旧版”：老功能照旧，能力相关的新限制不生效（Windows 客户端自己的限制除外）；反过来，旧客户端连新 Host 也只是忽略多出来的字段。这样升级任何一端都不需要同时升级另一端。

**协议文档的用途**：现在 Host 是 Node 写的单文件，未来如果换成 Rust、独立可执行文件，或者 Android 自带一个 Host、Web 通过网关说话，只要照着这份文档收发同样的 JSON 行，上层对话逻辑就不用重写。

## 9. 对等协同协议（独立文档）

局域网对等协同（同一局域网内两台电脑互相访问对方共享的工作区与会话）**不是**本文档描述的客户端 ↔ Host 协议的一部分，而是另一条独立链路，有自己的版本号 `peerProtocol: 1`、端口、发现机制、握手与加密帧格式，详见 **[docs/peer-collaboration.md](peer-collaboration.md)**。

- **Host 协议仍为 v2，不因此变化**：`host/host.mjs` 不新增方法、不改分帧、不改 `hello`/`capabilities`、不监听任何网络端口；`peerProtocol` 与 Host 的 `protocol` 是两个独立的版本号，互不约束。
- **对等链路是对称双工的**：每台参与的客户端既可运行 `PeerServer`（被对方连入、共享本机工作区）也可运行 `PeerClient`（访问对方）；同一对配对电脑之间可同时存在两条方向相反的独立 TCP 连接（A→B 与 B→A），每条各自握手、派生会话密钥、维护帧序号与断开/暂停状态。每条连接里由**被访问方**（该连接的监听方）接收请求，再转成它与自身 Host 的现有 v2 调用（`session.prompt`、`session.cancel`、`session.permissionReply`、`session.create` 等），并把 Host 推来的 `session.event`、`session.permission` 等通知转发给访问方；访问方不直接接触对方的 Host。对等连接与各端的客户端 ↔ Host stdio 连接相互独立。
- **Host 无需感知对等协同**：没有 peer 连入时，客户端与 Host 的行为与原来完全一致；旧版 Host（v2 或 legacy）照常可用，对等协议不要求 Host 升级。
- **旧版对等端仍可互通但退化为单向**：旧版只支持“共享方 C 被附着方 A 访问”，不带监听端点公告，也不认识新方法/新事件（未知字段被忽略，未知请求返回 `ENOTFOUND` 被调用方忽略）；升级一侧即可，无需同时升级两端。对等协议本身仍为 `peerProtocol: 1`。
- 如果你在找“访问方直接连被访问方的 Host”或“Host 多租户/多客户端”的设计，那属于后续路线（P2/P3），当前 MVP 没有实现，也未写入本文档。
