# ACP Remote 插件系统设计与路线

> 状态：设计稿 + Phase 1 最小实现（2026-12-26；同日补充插件面板、侧栏插件位、密钥存储、额度公社插件、SmartRouter 接入插件与静态插件市场）。
> 本文记录插件系统的讨论结论、架构设计、阶段路线，以及"统一供应商管理"（API Key / 额度）方向的调研。
> 最小实现的代码在 `electron/lib/plugins.mjs`、`electron/lib/plugin-host.mjs`、`electron/lib/plugin-protocol.mjs`、`electron/lib/plugin-market.mjs`，对应设计见 §4 与 §11。插件源码和静态市场内容不再放在本仓库，而在独立的 `acp-remote-extensions` 仓库。

## 1. 已确定的方向

- 目标是插件市场和生态，但实现从最小、可靠的版本开始：**设计时锚定长期目标，实现时先做可信代码 + 独立扩展宿主进程**。
- **第三方插件先按可信代码处理**：安装插件意味着用户信任它可以执行本机代码。市场后续再加来源标识、签名和审核；扩展宿主用于隔离崩溃和卡死，不把它当作安全沙箱。
- **UI 插件策略（已决定）**：v1 只支持声明式贡献和由宿主统一渲染的通用界面（例如配置表单、主题变量、插件管理页）；第三方任意页面/组件放到后续阶段，用受控消息桥 + 沙箱页面实现，不直接把第三方 React 代码 import 进渲染进程。
- **不为每个功能强行拆插件**：内核保留会话与消息日志、持久化/迁移、权限审批、状态管理、插件运行时、Host 协议客户端和基础 UI。官方功能（例如主题、自动标题、SSH 连接）可以逐一做成官方插件来验证接口，但顺序是"先有稳定接口、再迁移功能"。
- **最小版本里已经落地的部分**：
  - 独立扩展宿主进程（`plugin-host.mjs`），与主进程用换行分隔 JSON 通信；
  - 插件目录发现：仅用户插件目录（`<stateDir>/plugins/`）；应用不再内置任何插件；
  - `plugin.json` 清单、API 版本校验、宿主版本范围校验、启停状态持久化；
  - 最小 API：事件订阅 `ctx.on`、清理钩子 `ctx.effect`、日志、会话改名动作 `ctx.conversations.rename`；
  - 核心会话/回合/消息事件；
  - 插件面板贡献（用于详情/登录等展示页）与左侧栏插件位（`ctx.sidebar`），均为声明式视图模型，由宿主统一渲染；
  - 插件密钥存储（Electron `safeStorage` 加密，失败时回退 0600 文件）；
  - 指向 `https://extension.hi55555.cn/index.json` 的静态插件市场客户端：拉取索引、校验 SHA-256、下载 tar.gz、安装与更新；
  - 设置页的「插件」分页：已安装插件管理（启用/停用/重新加载、错误展示）与插件市场安装/更新；不在设置页里放插件的展示页。
- 插件由独立仓库（当前为 `acp-remote-extensions`，计划部署在 `extension.hi55555.cn`）维护，目前由项目维护者自行更新；发布者、签名、审核等字段已预留但不启用。官方维护的插件包括 `official.session-title`（会话自动标题）、`official.quota-commons`（额度公社）和 `official.smartrouter`（SmartRouter Key、会话接入与 ACP 适配器，见 [smartrouter.md](smartrouter.md)）。
- 连接方式插件化、主题插件、统一供应商管理都在后续阶段，不在这一版里。

## 2. 可以借鉴的成熟做法

### DeepSeek Harness（DSH）

- 插件是导出 `apply(ctx)` 的模块，通过 `ctx` 注册能力；用 `inject` 声明依赖；卸载时自动清理已注册内容。
- 区分 Host 插件与 Client UI 插件，UI 通过 slot 注册。
- 原则：会话日志是唯一事实来源；插件状态是可重建的缓存；扩展点优先用最弱机制；贡献必须有明确的所属上下文与生命周期。

### Pi Agent Harness

- 插件（扩展）是 TypeScript 模块，默认导出工厂函数，接收 `pi` API；可以监听会话/回合/消息/工具生命周期事件，注册工具、命令、快捷键、UI、模型提供者和 MCP 服务。
- 可从用户目录或项目目录发现，也支持 npm / git 安装；文档明确说明扩展拥有与主进程相同的系统权限，仅加载可信来源。

两者共同点：**API 是面向能力的小对象**；**事件是骨架**；**宿主负责生命周期和清理**；**都是可信代码模型**。这也是让 AI 能编写插件的前提：接口要小、常见任务有模板、错误信息清晰。

## 3. 总体架构

```
渲染进程 React UI
        │ IPC (preload 只暴露明确的命令方法)
主进程 Core（Controller）
  ├─ 会话 / 消息日志 / 状态持久化 / 权限审批 / 事件总线
  ├─ Host 协议客户端
  ├─ PluginManager（发现、启停、事件分发、核心 API 处理）
  └─ RPC ── 扩展宿主进程（Node / Electron utilityProcess 预留）
                └─ 用户插件（从插件市场安装）
```

- 插件不运行在主进程，也不运行在渲染进程：插件崩溃或卡死时，核心可以重启宿主，不会拖垮整个应用；同时避免第三方脚本直接拿到 `preload` 暴露的全部能力。
- 目前宿主使用 `child_process.spawn` 启动一个 Node 进程（Electron 下通过 `ELECTRON_RUN_AS_NODE=1` 复用应用自带 Node）。后续可以换成 `utilityProcess`，协议保持不变。
- 插件 API 从第一天按"异步、参数可序列化 JSON、返回可序列化结果"设计，方便以后迁移到更远的进程/沙箱边界，而不需要重写接口。
- 核心事件和动作由核心发出，插件只拿到快照并调用显式动作；不在插件里暴露 `Controller` 或可变的内部对象。

## 4. 最小实现（Phase 1）说明

### 4.1 目录与清单

插件是一个目录，内含 `plugin.json` 和一个 ESM 入口模块（推荐 `.mjs`）：

```json
{
  "id": "official.session-title",
  "name": "会话自动标题",
  "version": "0.1.0",
  "description": "根据第一条用户消息自动生成会话标题。",
  "apiVersion": 1,
  "engines": { "acpRemote": ">=0.1.0-beta.1" },
  "main": "index.mjs",
  "permissions": []
}
```

- 插件目录：`<stateDir>/plugins/<插件目录>/plugin.json`（`stateDir` 是应用数据目录，测试时可用 `ACP_REMOTE_STATE_DIR` 隔离）。应用本体不携带插件；插件从插件市场安装到该目录，或由开发者手工放入后重新加载。
- 清单校验规则：
  - `id` 必填，只允许字母、数字、`.`、`_`、`-`、`@` 等安全字符，不能包含路径分隔符；
  - `apiVersion` 必须是当前宿主支持的整数（目前为 `1`），不兼容时拒绝加载并给出明确错误；
  - `engines.acpRemote` 可选，支持常见比较符（`>=`、`>`、`<=`、`<`、`=`、`^`、`~`，空格表示同时满足）；
  - `main` 必须位于插件目录内部，入口必须存在；
  - 同名 `id` 时先扫描到的插件优先，后面的重复项标记为无效。
- 启用状态保存在 `<stateDir>/plugins.json`（0600 权限）。默认：用户插件停用，需用户显式启用；从插件市场新安装的插件会直接设为启用，更新时保留原来的启用状态。首次启用或用户在设置里点击"重新加载"时，会重启扩展宿主并重新扫描插件目录。

### 4.2 插件入口与 v1 API

入口模块支持三种导出：`export default function(ctx)`、`export function activate(ctx)`、`export function apply(ctx)`。推荐：

```js
export default async function activate(ctx) {
  ctx.on("message.completed", async (event) => {
    if (event.message.role !== "user") return;
    const title = event.message.text.trim().slice(0, 40);
    if (!title) return;
    await ctx.conversations.rename(event.conversation.id, title);
  });
  ctx.logger.info(`plugin ${ctx.plugin.id} ready`);
}
```

`activate` 可以返回一个清理函数，也可以使用 `ctx.effect(() => { ...; return cleanup })`。所有通过 `ctx.on` 注册的监听在停用/卸载时由宿主自动清理。

`ctx` 提供（v1）：

| 成员 | 说明 |
| --- | --- |
| `ctx.plugin` | `{ id, name, version, dir }` 只读元数据 |
| `ctx.logger` | `info` / `warn` / `error`，转发到扩展宿主日志 |
| `ctx.on(event, handler)` | 订阅核心事件，返回取消订阅函数；事件名必须是已声明的事件 |
| `ctx.effect(fn)` | 立即执行 `fn`（可返回清理函数），清理函数在停用时调用 |
| `ctx.conversations.rename(id, title)` | 显式动作：请求核心修改会话标题，核心负责校验和持久化 |
| `ctx.conversations.list()` | 列出会话的只读摘要（标题、Harness、原生会话 ID、状态等），用于插件查找已关联会话 |
| `ctx.conversations.sync({ harnessId, profileId?, workspace?, sessions })` | 将会话描述批量创建/更新为**关联会话**（本机 Host），可按原生会话 ID 去重、同步标题与导入/刷新历史消息；控制台/界面通过 `conversationId` 打开对应会话 |
| `ctx.panels.register({ id, title, description?, render(input), action(action, input) })` | 注册一个插件面板；`render` 返回声明式视图模型，`action` 处理表单提交 |
| `ctx.sidebar.register({ id, title, description?, render(input), action(action, input) })` | 注册一个左侧栏插件位组件；`render` 返回紧凑视图模型（标题、副标题、指标、进度条、提示、按钮） |
| `ctx.secrets.get(key)` / `set(key, value)` / `delete(key)` | 按插件隔离的密钥读写；由核心加密存储（Electron `safeStorage`，不可用时回退 0600 文件） |

v1 核心事件（payload 都是纯 JSON 快照）：

| 事件 | payload |
| --- | --- |
| `conversation.created` | `{ conversation: { id, title, titleSource } }` |
| `conversation.deleted` | `{ conversationId }` |
| `conversation.renamed` | `{ conversationId, title, titleSource }` |
| `turn.started` | `{ conversationId, turnId, conversation: { id, title, titleSource } }` |
| `turn.completed` | `{ conversationId, turnId, stopReason, conversation: ... }` |
| `turn.failed` | `{ conversationId, turnId, error, conversation: ... }` |
| `turn.cancelled` | `{ conversationId, turnId, stopReason, conversation: ... }` |
| `message.completed` | `{ conversationId, turnId, conversation: ..., message: { id, role, text, at } }` |

说明：v1 的 `message.completed` 只发送用户消息和回合结束后的助手最终文本快照，不发送流式 token 事件；后续如果开放流式事件，会做合并/节流，且只用于显示，不回写消息内容。

### 4.3 会话标题来源（`titleSource`）

为了让"自动标题"类插件不会覆盖用户手动设置的标题，会话新增 `titleSource`：

- `default`：初始标题（工作区目录名等，尚未手动命名）；
- `manual`：用户手动重命名；
- `plugin:<插件 id>`：由某个插件设置。

规则由核心强制执行：

- 用户手动重命名后，插件再调用 `rename` 会被拒绝（除非用户在核心层面显式清除来源）；
- 插件只能修改 `default` 或自己拥有的 `plugin:<自己的 id>` 标题，不能覆盖其他插件或用户的标题；
- 旧版本状态文件里没有 `titleSource` 的会话，加载时按 `manual` 处理，避免升级后突然被插件改名；
- 标题仍由核心校验（非空、最长 120 字符）、保存、同步到界面和对等端。

### 4.4 扩展宿主协议（简版）

主进程与 `plugin-host.mjs` 之间一行一个 JSON 对象，op 区分：

主进程 → 宿主：

- `init`：`{ apiVersion, appVersion, plugins: [{ id, name, version, dir, main }] }`
- `event`：`{ event, payload }`
- `result`：插件发起的核心调用的结果
- `request`：`{ id, method: "panel.render" | "panel.action" | "sidebar.render" | "sidebar.action", payload: { pluginId, panelId? / sidebarId?, input?, action? } }`
- `shutdown`：停用/重启

宿主 → 主进程：

- `ready`：`{ results: [{ id, ok, error?, panels?, sidebar? }] }`
- `call`：`{ id, pluginId, method, params }`
- `log`：`{ pluginId, level, message }`

宿主进程会接管 `process.stdout.write`，把插件里的 `console.log` 也变成 `log` 消息，避免污染协议通道；插件抛错或激活失败只影响自己（激活阶段），事件处理器异常由宿主捕获并记录。宿主异常退出时，主进程会有限次自动重启；短时间内连续崩溃会停止并标记失败。事件在宿主启动/重启期间会短暂排队（有上限），启动完成后补发。

- 面板、侧栏与密钥相关协议：
- 宿主 → 主进程：`ready` 的每个插件结果附带 `panels` 与 `sidebar` 元数据（`[{ id, title, description }]`）；`call` 新增 `secrets.get` / `secrets.set` / `secrets.delete`；`response` 返回面板/侧栏请求结果。
- 主进程 → 宿主：`request`：`{ id, method: "panel.render" | "panel.action" | "sidebar.render" | "sidebar.action", payload: { pluginId, panelId? / sidebarId?, input?, action? } }`。
- 面板 `render` 返回的声明式视图模型结构：`{ title?, description?, controls?, actions?, sections }`。`sections` 支持 `metrics`、`rows`、`bars`、`table`、`notice`、`form`、`list`（可带点击动作的条目）七种，`actions` 是面板顶部的操作按钮；宿主负责渲染，插件不直接接触 DOM 或 React。面板/侧栏动作返回 `{ ok: true, conversationId }` 时，客户端会选中对应会话。
- 侧栏 `render` 返回：`{ title?, subtitle?, metrics?, bars?, notice?, action? }`，其中 `action` 可选 `openPanel` 指向插件的面板 id（宿主打开详情/登录弹窗）。

### 4.5 设置页

「设置 → 插件」是插件的**设置与管理**页，不放插件的展示页：列出已安装插件的名称、版本、来源、状态、错误信息、启用/停用与重新加载按钮。下方提供「插件市场」区域，从 `extension.hi55555.cn` 拉取索引并安装/更新插件。插件自己的展示页通过左侧栏插件位或弹窗呈现。

### 4.6 插件市场上维护的示例插件：`official.session-title`

规则：收到用户消息的 `message.completed` 后，如果会话 `titleSource` 为 `default`，取消息第一行、压缩空白、截断到 40 个字符，调用核心的 `conversations.rename`。不调用模型，不联网；失败时记录日志但不影响会话。

这同时回答了之前关于"自动命名是否需要调用模型"的问题：**这个最小示例不需要模型**，只是本地规则截断；如果将来要"用模型总结标题"，需要一个受控的模型调用能力（见 §7 与 §10），插件自己不应持有 API Key 或直接访问供应商。

### 4.7 插件面板、左侧栏插件位与密钥存储

为了让插件能提供可见页面和保存敏感凭据，在最小 API 上增加了两组能力：

- **面板**：插件在 `activate` 中调用 `ctx.panels.register(...)`，用于详情、登录等展示页；主进程通过扩展宿主请求 `panel.render(input)`，把返回的声明式视图模型交给渲染进程的通用 `PluginPanelView` 渲染。表单提交走 `panel.action`，插件处理完由宿主重新拉取视图。当前面板不直接出现在设置页，而是由左侧栏组件的 `action.openPanel` 打开为弹窗。
  - 视图模型字段全部是可序列化 JSON，渲染层不认识插件内部逻辑；未来要限制 UI 插件权限或换到沙箱页面时，插件侧接口不用重写。
  - 面板输入（例如时间范围 tabs）由渲染层保存在 `input` 对象中并在重新渲染时原样传回。
- **左侧栏插件位**：插件在 `activate` 中调用 `ctx.sidebar.register(...)`。渲染进程的 `SidebarPluginWidgets` 把已启用插件的侧栏组件渲染在左侧栏底部（设置按钮上方），支持指标、进度条、提示和单个操作按钮；`action.openPanel` 会打开对应面板弹窗。侧栏视图通常只展示摘要，不调用复杂表单。
- **密钥**：`ctx.secrets` 按插件 id 隔离，存于 `<stateDir>/plugin-secrets.json`。主进程可用时用 Electron `safeStorage` 加密；不可用时以 0600 权限明文保存并在文档中说明。密钥只传回所属插件，不进入 `state.json`、会话日志、事件 payload 或状态快照。

### 4.8 插件市场上的额度公社插件：`official.quota-commons`

该插件由独立市场仓库维护（源在 `acp-remote-extensions/plugins/official-quota-commons`），对接额度公社网关 `https://gateway.hi55555.cn`（Quota Commons，接口为 `/user/login`、`/user/login/totp` 与 `GET /api/member/summary?range=today|7d|30d`），用当前用户账号登录后以只读方式展示：

左侧栏（摘要，位于左侧栏底部）：

- 未登录时显示「请登录」按钮，点击打开登录/详情面板；
- 登录后显示今日「我的费用」「请求数」等指标、最多两条个人限额进度条，以及「详情」按钮。

详情面板：

- 全局费用、请求数、总 Tokens、活跃成员；
- 我的费用、请求数、Tokens、额度当量及费用占比；
- 各渠道的个人限额进度（上限/已用/剩余/释放时间）、API 余额与订阅额度窗口；
- 各渠道模型用量表。

实现要点：

- 登录名、密码和服务地址保存在插件自己的密钥存储；会话 token 只缓存在扩展宿主进程内存中，不落盘。
- 登录失败、需要 TOTP 两步验证、网络错误都转成侧栏或面板内的提示；TOTP 验证码只在当次登录使用，不保存。
- 服务地址可在面板表单里修改，默认网关地址也可用环境变量 `ACP_QUOTA_COMMONS_URL` 覆盖（测试用）。
- 错误信息和日志不包含密码或 token。

### 4.9 插件市场上的 SmartRouter 插件：`official.smartrouter`

该插件由独立市场仓库维护（源在 `acp-remote-extensions/plugins/official-smartrouter`），把 SmartRouter（本地参考版本 2.5.0，AGPL-3.0）作为另一种 Harness 接入 ACP Remote：

- 面板表单保存并校验 `cf2.` Key（`GET /v1/me`），Key 存在插件密钥存储中；
- 激活/保存时把 `client.mjs`、`adapter.mjs` 复制到 `~/.acp-remote/smartrouter/`，写入 0600 的 `config.json`，并在 `~/.acp-remote/harnesses.json` 注册 `kind: smartrouter` 的自定义 Harness；
- **只配置 Key**：表单不要求选择 Harness/对话类型，也不填写项目 ID 和本机文件夹；项目、会话、可用对话类型与额度都自动拉取；
- 左侧栏插件位展示连接状态、会话数、运行/排队与额度，并提供「新建会话」「详情/配置」；面板提供可点击的会话列表和「新建 SmartRouter 会话」按钮。插件通过 `ctx.conversations.list/sync` 把 SmartRouter 会话自动镜像为 ACP Remote 关联会话（客户端侧栏可见、可点击进入），新建会话自动选择最近的 SmartRouter 项目和可用的对话类型；打开时返回 `conversationId` 由客户端选中；
- Host 启动 Harness 时运行 `adapter.mjs`（独立 ACP 进程，不是插件宿主内代码），适配器用 `?client=mobile` 连接 SmartRouter 网关，翻译 ACP 的 `session/new`、`session/resume`、`session/load`、`session/prompt`、`session/cancel`、`session/request_permission`、`session/set_config_option` 到网关 REST `/v1/*` 与 WS 帧。

关联会话不会立即启动 Harness，首次发送消息时才按需恢复 SmartRouter 原生会话；插件同步时会导入/刷新历史与标题。限制（仅本机 Host、外部新消息按刷新周期同步、协议版本依赖、`supportsOnlyA: false` 等）与验收步骤见 [smartrouter.md](smartrouter.md)。

## 5. 插件类型与内核边界

| 类型 | 例子 | 形态 | 阶段 |
| --- | --- | --- | --- |
| 会话/事件插件 | 自动标题、通知、摘要、归档 | 事件订阅 + 核心动作/贡献点 | Phase 1（示例已有） |
| 主题插件 | 配色、字体、圆角 | 声明式 token | 后续 |
| 工具插件 | A 侧工具通过桥接 MCP 暴露给 Harness | 工具注册 | 后续 |
| Connection Provider | SSH、本机、其他接入方式 | 配置 Schema + 代码提供者 | Phase 2 |
| Workspace Provider | A 侧文件挂载、B 侧文件、同步 | 能力声明 + 代码提供者 | Phase 2 |
| 统一供应商管理 | API Key、供应商、额度 | 高权限服务 + 各 Harness 适配器 | 单独阶段，见 §7 |
| UI 插件 | 左侧栏插件位、详情面板、消息渲染 | 先声明式；后续沙箱页面 | Phase 1 已有侧栏与面板，Phase 3 再做任意页面 |

内核不插件化：会话/消息日志与恢复、持久化与迁移、权限审批规则、状态同步、Host 协议客户端、插件运行时与信任管理、基础 UI 外壳。审批边界尤其不能交给插件直接改写。

## 6. 连接方式插件化（后续设计）

当前实现里"连接"混了三件不同的事：

1. **传输**：怎么连到运行 Agent 的机器（SSH、本机、未来容器/云主机）；
2. **工作区**：文件在哪、怎么让 Agent 访问（A 侧文件 + sshfs、B 侧文件、A 侧桥接工具）；
3. **协作共享**：如何让别人参与会话（局域网对等协同）。

现在这些逻辑耦合在 `Controller.connectProfile`、`createConversation` 和对等协同的广播逻辑里。插件化的方向是拆成提供者，并用**能力声明**代替写死的组合判断：

- Connection Provider 声明：运行时位置、支持的 Harness、是否支持桥接工具、是否支持挂载等；
- Workspace Provider 声明：文件在哪一侧、如何挂载/读写；
- 新建会话界面根据提供者能力列出组合，而不是硬编码"文件在 A/B、环境在 A/B"的判断。

实施顺序建议：先把 SSH 接入从 `Controller` 提取成官方 Connection Provider 插件，用这一个真实例子敲定接口，再迁移工作区提供者和对等协同。对等协同耦合深，不应作为第一个连接插件。连接插件需要启动进程、访问网络和配置文件，属于高权限插件，安装/启用时要明确提示。

## 7. 统一供应商管理（API Key 与额度）讨论

### 7.1 目标与 Quota Commons 的对应

用户设想的插件叫「统一供应商管理」，方向与 **Quota Commons** 项目对应。Quota Commons 是一个模拟：三个消费者共用一个 API Key，展示 RPM/TPM 限额如何在消费者之间被消耗和归因（429、重试风暴、批处理任务等），本质是**多个请求方共享同一个凭据和额度池**。

映射到 ACP Remote：一个用户可能有多个会话、多个 Harness、多个服务器上的 ACP 进程，每个 ACP 服务端（Harness）自己管理供应商和 API Key。如果希望"统一供应商管理"，就需要一个应用层服务统一持有供应商配置和凭据，并让各会话/各 Harness 使用它；这与 ACP 协议本身无关。

### 7.2 ACP 协议是否支持供应商/API Key 动态覆盖？

结论：**不支持，这不是 ACP 标准能力。**

- ACP 的核心是 Agent 与 Client 之间的会话协议：`initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/request_permission`、会话事件、文件系统/终端等。
- ACP 有 `session/set_config_option`（以及 `config_option_update` 通知），但配置项由各 Agent 自己声明（常见如 model、reasoning effort），不是标准化的供应商/API Key 管理接口，也不是标准凭据协议。ACP Remote 目前只是把这些配置项透传到界面。
- 各个 Harness 的供应商和 Key 通常由自己的环境变量或配置文件管理：
  - Host 当前在启动时加载 `~/.acp-remote/env`（只补未设置的变量）；
  - 每个 Harness 实例可在 `~/.acp-remote/harnesses.json` 中配置 `env`；
  - Harness 进程启动时环境变量是 `{ ...Host环境, ...harness.env }`，进程启动后环境不可变；
  - 因此"动态覆盖运行中的 Harness 的供应商/Key"没有一个通用方式。重启 Harness 并恢复会话（`session/resume` / `session/load`）是唯一相对通用的办法，而且是否支持恢复取决于 Harness。
- 所以如果做"统一供应商管理"，需要我们自己定义**应用层协议/贡献点**（ACP Remote 的 Host 协议扩展 + 插件 API + 各 Harness 适配器），不是对接某个现成的 ACP 能力。

### 7.3 可行的形态与限制

"覆盖所有会话及对应 Harness 的供应商和 API Key"在实现上分层看：

| 层次 | 可行性 | 说明 |
| --- | --- | --- |
| 新会话（启动时） | 可行 | 在 `session.create` 时由核心/插件提供凭据与环境覆盖，Host 注入到 Harness 进程；按 Harness 类型做适配器（环境变量名、配置 patch 等） |
| 已有会话（运行中） | 不能通用热更新 | Harness 进程环境启动后不可变；ACP 无凭据协议。只能关闭并按新配置重启会话，再用 resume/load 恢复，失败则需新会话；不同 Harness 能力不同 |
| 通过 ACP config options | 仅个别 Harness 支持 | 不是标准凭据接口，不能依赖；也不应把明文 Key 暴露在 config options |
| 通过本地代理/网关 | 可行但工作量大 | 统一凭据由代理持有，Harness 只需把 base URL 指向代理；适合后续做真实额度和配额归因（Quota Commons 式），但要求 Harness 支持自定义 base URL/供应商配置 |
| 用户手动配置每个 Harness | 现状 | Host 的 `~/.acp-remote/env` 与 `harnesses.json.env` 已支持，但分散、无法统一管理 |

因此第一步最现实的实现是：**"新会话生效 + 切换时可选重启旧会话"**，并且必须按 Harness 做适配器。不能对外声称是 ACP 标准能力。

需要新增的扩展点（后续设计，不在本版实现）：

- 核心的 Provider/Credential 服务（或插件 API 的高权限命名空间）：保存供应商列表和密钥，操作注册表与错误信息；密钥使用系统安全存储（Electron `safeStorage`/keychain）或至少 0600 文件并明确警告，绝不写入 `state.json`、会话日志或事件 payload。
- Host 协议增量：`session.create` / `session.resume` 增加可选的每一会话凭据/环境覆盖字段（或由 Host 侧插件执行），以及"应用后重启会话"的控制命令；未知字段保持向后兼容。
- Harness 适配器：声明某类 Harness 需要哪些环境变量/配置覆盖项（例如某 Harness 的 `DEEPSEEK_API_KEY`、base URL、模型配置，另一个 Harness 的配置文件格式）。适配器本身应是可插件的贡献点，而不是把供应商逻辑写死在核心。
- 动态切换策略：切换供应商/Key 时默认只影响新会话；提供显式动作"立即应用到运行中的会话"（逐个重启/恢复并报告失败）；绝不静默中断正在运行的回合，除非用户确认。
- 与 Quota Commons 的对应：后续若做额度管理，需要从未知供应商 API 获取用量或通过代理转发来统计；第一步最多记录本地估算/用量事件，不应假装有准确额度。

### 7.4 需要继续确认的问题

1. 要支持哪些 Harness（DSH、Codex、Claude、其他）以及哪些供应商？（决定适配器工作量和是否需要 base URL 覆盖）
2. "覆盖"的范围：只覆盖 API Key，还是也覆盖供应商/base URL/默认模型？是否每个服务器 Host 分别配置，还是所有 Host 共用一份？
3. 密钥保存在哪里、是否允许从 A 电脑传到 B 服务器？如果允许，如何避免被保存到 B 的普通文件、日志或进程参数里？
4. 切换时对运行中的会话如何处理：只影响新会话、提示后重启、还是自动重启并恢复？
5. 额度管理期望到什么程度：仅本地统计/展示、供应商 API 查询，还是做统一代理网关？这决定是否需要 Quota Commons 式的共享额度池和归因机制。
6. 是否要求插件自身可知 ACP 之外的 provider 概念，还是核心提供统一的 Provider/Credential API 供多个插件（标题生成、额度面板等）复用？

### 7.5 建议

不要把统一供应商管理硬塞进 ACP 或第一阶段的最小插件框架里。先确认上面的问题，再立项为"高权限官方插件 + 核心 Provider 服务 + Host 协议增量"；第一阶段先做"新会话按统一配置注入环境变量，凭据安全存储，运行中会话显式重启/恢复"，之后再考虑代理网关和额度归因。

## 8. 阶段路线

- **Phase 0（前置整理，未做）**：把 `Controller` 对 Host 的调用抽象成会话后端接口；整理统一事件；把连接能力声明从硬编码中抽出。
- **Phase 1（本版已做最小版）**：独立扩展宿主、清单/版本/生命周期、事件 + 显式动作、插件面板与侧栏插件位、密钥存储、插件设置页、启停与重载、静态插件市场客户端、测试。应用不再内置插件。
- **Phase 2**：连接提供者（先 SSH 官方插件）、主题、工具、配置 Schema 表单、声明式 UI 贡献。
- **Phase 3**：插件市场发布/发布者/签名/审核/权限分级（索引与下载已完成，见 §11）、沙箱 UI 页面、AI 编写插件的模板与校验工具。
- **独立线**：统一供应商管理（按 §7 确认后立项）。

## 9. 如何写一个最小插件（给 AI 和人类）

1. 在用户插件目录创建应用数据目录下的 `plugins/<id>/plugin.json` 和 `index.mjs`（开发时可在独立市场仓库 `acp-remote-extensions/plugins/` 放插件源码并构建）。
2. 入口导出 `activate(ctx)`（或 `default` 函数），只使用 `ctx` 提供的 API；不要假设能 import 应用内部模块，不要直接改文件状态。
3. 用 `ctx.on(event, handler)` 观察事件；需要修改会话时调用 `ctx.conversations.rename` 这类显式动作，由核心校验与持久化。
4. 在设置 → 插件中启用/重新加载，查看错误。第三方插件是受信代码，拥有扩展宿主进程的本机权限。

## 10. 未决问题

- 连接提供者和工作区提供者的具体接口形态。
- 主题 token 的标准集合与透明覆盖方式。
- 模型调用服务（供自动标题等插件使用）的权限和成本控制。
- 插件市场发布者、身份/签名、权限分级、更新与回滚策略（基础索引/下载/更新已实现，见 §11）。
- 插件日志的持久化与界面展示。

## 11. 插件市场是怎么运作的

插件市场不是运行时的一部分，而是一层"发现 → 分发 → 安装 → 校验 → 更新"的外围设施；应用内核只负责加载本地已安装的插件。

### 11.1 当前实现

- **地址**：默认索引 `https://extension.hi55555.cn/index.json`，可通过环境变量 `ACP_REMOTE_PLUGIN_MARKET_URL` 覆盖（测试/本地开发用）。
- **索引格式**（v1）：

```json
{
  "version": 1,
  "updatedAt": "2026-12-26T05:31:42.293Z",
  "plugins": [
    {
      "id": "official.quota-commons",
      "name": "额度公社",
      "version": "0.1.1",
      "description": "...",
      "apiVersion": 1,
      "engines": { "acpRemote": ">=0.1.0-beta.1" },
      "main": "index.mjs",
      "permissions": ["network"],
      "publisher": { "id": "acp-remote", "name": "ACP Remote", "url": "..." },
      "download": {
        "url": "packages/official.quota-commons-0.1.1.tar.gz",
        "sha256": "...",
        "size": 6115
      }
    }
  ]
}
```

- **下载与安装**：主进程拉取索引 → 在设置页/管理接口展示 → 用户点「安装」→ 下载相对地址解析后的 tar.gz → 校验 **SHA-256 和大小** → 安全解压（拒绝绝对路径、`..`、符号链接等）→ 校验包内 `plugin.json` 的 `id`、`version`、`apiVersion`、`engines` → 原子替换到 `<stateDir>/plugins/<id>/`（失败恢复旧版本）→ 重新扫描并重启扩展宿主。
- **更新**：比较已安装版本与索引版本，较旧时显示「更新」并用同一流程原地更新，保留原来的启用状态；新安装的插件默认启用。更新失败保留旧版本。
- **兼容性**：检查 `apiVersion` 和 `engines.acpRemote`；不兼容的插件在列表中禁用并显示原因，安装前也会拒绝。
- **信任**：当前所有插件仍是**可信代码**，安装意味着信任它可以执行本机代码。索引里的 `publisher` 只作展示和预留，尚未做签名验证、审核或权限强制；SHA-256 只保证从索引到下载包的一致性，前提是索引本身通过 HTTPS 获取。
- **应用不打包插件**：`electron-builder.yml` 不再包含 `plugins/`，`main.mjs` 也不提供内置插件目录；插件源码和静态市场内容在独立的 `acp-remote-extensions` 仓库（构建脚本会把 `plugins/*` 打成 `public/packages/*.tar.gz` 并生成 `public/index.json`）。部署到 `extension.hi55555.cn` 时把 `public/` 放到静态目录并配置 HTTPS。
- **手动本地插件**：开发者仍可直接把插件目录放到 `<stateDir>/plugins/` 后点「重新加载」；这些插件默认停用。
- **发布者字段**：`market.config.json` / `plugin.json` 的 `publisher` 已写入索引，后续可在此扩展发布者身份、签名、审核状态、权限分级和更新回滚策略。

### 11.2 尚未做

- 发布者认证、签名校验、审核流程、权限强制与恶意插件防护；
- 插件图标、详情页、README/更新日志展示；
- 多版本目录与回滚 UI（目前索引每个插件只提供一个最新版本）；
- 自动检查更新（当前在设置页手动刷新并点击更新）；
- 第三方任意 UI 页面的沙箱方案。
