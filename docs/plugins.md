# ACP Remote 插件系统设计与路线（Beta12）

> Beta12 是破坏式更新，客户端、Host 与插件市场按同一版本线发布，不再承诺旧版本兼容。Host 0.5.0 起所有 Harness 均由插件提供。Host 0.6.0 新增 `harness.install`，Host 0.7.0 新增 `session.continue` 上游继续与压缩通知转发，Host 0.8.0 新增引导式认证（`harness.auth*`）、Codex/DSH 共享凭据作用域（`capabilities.harnessCredentials`）与只读 `workspace.git*` 能力（Beta13 实验性 Git 图，非插件能力；见 [git-graph.md](git-graph.md)）。本版还支持表单型新对话来源、列表条目的行内目录选择动作、统一字段的插件设置表单、按 Host 配置启动参数（§4.12）、主题插件（§4.13）、桌宠插件（§4.14）和定时任务插件（§4.15）；首次连接本机 Host 时增加 Harness 自动检测、官方插件自动安装与缺失 ACP 适配器自动安装，并由客户端托管 Node、Harness CLI、ACP 适配器和 Profile。
> 本文记录插件系统的讨论结论、架构设计、阶段路线，以及"统一供应商管理"（API Key / 额度）方向的调研。
> 最小实现的代码在 `electron/lib/plugins.mjs`、`electron/lib/plugin-host.mjs`、`electron/lib/plugin-protocol.mjs`、`electron/lib/theme-protocol.mjs`、`electron/lib/plugin-market.mjs`；插件贡献 Harness 的 Host 侧部署在 `host/host.mjs` 的 `harness.sync`，控制器侧在 `electron/lib/controller.mjs`；主题的渲染层实现在 `src/lib/themes.ts` 与 `src/styles.css`。对应设计见 §4 与 §11。插件源码和静态市场内容不再放在本仓库，而在独立的 `acp-remote-extensions` 仓库。
>
> 可插拔节点网络（传输/信任 Grant/能力调度）的扩展 API 见[可插拔节点网络](pluggable-network.md)。

Beta10 的远程表单、会话操作及安卓平台声明见[跨设备会话能力](peer-capabilities.md)。

## 1. 已确定的方向

- 目标是插件市场和生态，但实现从最小、可靠的版本开始：**设计时锚定长期目标，实现时先做可信代码 + 独立扩展宿主进程**。
- **第三方插件先按可信代码处理**：安装插件意味着用户信任它可以执行本机代码。市场后续再加来源标识、签名和审核；扩展宿主用于隔离崩溃和卡死，不把它当作安全沙箱。
- **UI 插件策略（已决定）**：v1 只支持声明式贡献和由宿主统一渲染的通用界面（例如配置表单、主题变量、插件管理页）；第三方任意页面/组件放到后续阶段，用受控消息桥 + 沙箱页面实现，不直接把第三方 React 代码 import 进渲染进程。
- **不为每个功能强行拆插件**：内核保留会话与消息日志、持久化/迁移、权限审批、状态管理、插件运行时、Host 协议客户端和基础 UI。官方功能（例如主题、自动标题、SSH 连接）可以逐一做成官方插件来验证接口，但顺序是"先有稳定接口、再迁移功能"。
- **最小版本里已经落地的部分**：
  - 独立扩展宿主进程（`plugin-host.mjs`），与主进程用换行分隔 JSON 通信；
  - 插件目录发现：先扫描随应用发布的官方插件目录，再扫描用户插件目录（`<stateDir>/plugins/`）；
  - `plugin.json` 清单、API 版本校验、宿主版本范围校验、启停状态持久化；
  - 最小 API：事件订阅 `ctx.on`、清理钩子 `ctx.effect`、日志、会话改名动作 `ctx.conversations.rename`；
  - 核心会话/回合/消息事件；
  - 插件设置页贡献（在 ACP 设置 → 插件中进入）、插件面板贡献（用于详情等展示页）与左侧栏插件位（`ctx.sidebar`），均为声明式视图模型，由宿主统一渲染；
  - 插件密钥存储（Electron `safeStorage` 加密，失败时回退 0600 文件）；
  - 指向 `https://extension.hi55555.cn/index.json` 的静态插件市场客户端：拉取索引、校验 SHA-256、下载 tar.gz、安装与更新；
  - 插件贡献 Harness 与 ACP 适配器包：通过 `ctx.harnesses.register` 声明 Harness 描述符与自包含 Node 适配器文件，核心把已启用插件的贡献全量同步到所有已连接的 Host（本机或 SSH）——`hello` 后总是调用 `harness.sync`，不再按能力位跳过；Host 按连接部署到独立目录 并以 `source: "plugin"` 暴露；插件密钥只保存映射，创建会话时注入环境变量（见 §4.9）。Host 不再内置任何 Harness，也不读取 `harnesses.json`；DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid 共 16 个 Harness 均由官方 Harness 插件贡献（见 §4.11）；
  - Harness 安装引导、启动设置与 Beta13 引导式认证（Host 0.6.0 / 认证任务需 Host 0.8.0，见 §4.12）：命令型 Harness 插件，以及声明了 `setup` 的适配器型 Harness 插件，可在 `ctx.harnesses.register` 中提供可选的 `setup` 元数据（安装文档、CLI/ACP 适配器安装组件、npm 包或官方安装命令，以及 `setup.auth` 认证方式）。市场安装后，核心会对在线 Host 自动执行必装组件安装。 「设置 → 插件 → 该插件 → Harness 设置」由核心统一渲染：显示目标 Host 的检测状态（命令、版本、错误）、安装说明与一键安装按钮、认证方式（API Key 加密保存、在 Host 上运行厂商 CLI 的订阅/账号登录、复用 Host 登录/自托管配置）与登录输出。npm 包会安装到 `~/.acp-remote/harness-tools/`，脚本安装器会在 Host 上执行并保留其官方安装位置。界面允许按 Host 选择运行环境、覆盖启动命令、附加参数与环境变量（适配器型不提供命令路径覆盖）。自动环境优先使用 ACP Remote 托管目录，系统 PATH 作为回退；Codex/DSH 的隔离 Profile 使用 Host 共享凭据作用域保存 canonical 凭据并链接到各路由 Profile，登录/登出会同步到同一作用域的所有 Profile（Host 0.8.0 `harnessCredentials`，见 §4.11、§4.12）；`setup` 只留在客户端，不随 `harness.sync` 发送；
  - 主题插件：通过 `ctx.themes.register` 声明主题包，每个主题包可包含浅色/深色主题，渲染层按当前外观模式选择并只应用白名单设计变量（见 §4.13）；
  - 桌宠插件：通过 `ctx.pets.register` 声明可拖动的悬浮桌宠，渲染层按回合状态刷新表情与气泡（见 §4.14）；
  - 定时任务插件：插件通过 `ctx.storage` 持久化任务，并用 `ctx.conversations.create/send` 按计划创建会话或发送指令；面板表单支持 `select`（见 §4.15）；
- 模型调用：插件通过 `ctx.models.complete` 跑一次临时模型调用（默认跟随会话所用 Harness 与默认模型，也可指定 Harness 与模型），不向原会话追加消息（见 §4.16）；
  - 设置页的「插件」分页：已安装插件管理（启用/停用/重新加载、错误展示）、进入每个插件的设置页与插件市场安装/更新；插件面板（展示页）仍通过侧栏或弹窗打开。
- 独立仓库 `acp-remote-extensions` 维护 26 个官方插件，包括会话自动标题（`official.session-title`）、额度公社（`official.quota-commons`）、SmartRouter（`official.smartrouter`，见 §4.10）、16 个 Harness 插件（§4.11）、主题插件（§4.13）、桌宠（§4.14）和定时任务（§4.15）。市场发布者、签名、审核等字段已预留但未启用。
- 连接方式插件化和统一供应商管理（凭据与额度）仍在规划中。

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
  "locales": {
    "en": {
      "name": "Automatic session titles",
      "description": "Generate the title from the first user message."
    }
  },
  "apiVersion": 1,
  "engines": { "acpRemote": ">=0.1.0-beta.1" },
  "main": "index.mjs",
  "permissions": []
}
```

- 插件目录：官方插件位于只读的 `resources/official-plugins/`，用户插件位于 `<stateDir>/plugins/<插件目录>/plugin.json`（`stateDir` 是应用数据目录，测试时可用 `ACP_REMOTE_STATE_DIR` 隔离）。官方插件随应用默认启用，用户插件从插件市场安装到用户目录，或由开发者手工放入后重新加载。
- 本地开发时，在「设置 → 插件 → 打开插件目录」选择安装目录以外的项目。也可以用桌面程序的 `--preview-plugin=/绝对路径` 参数请求预览，包括应用已经运行时。确认信任后会打开设置页并监听源文件，保存约 300 毫秒后重启共享插件宿主，其他启用的插件也会重载。可暂停监听、查看最近 100 条内存日志或停止调试。退出应用后目录授权失效，源码不会被删除。开发期间按 ID 存储的数据仍会保留。
- 不想手动准备工具包时，在「设置 → 插件 → 开发者 → 让 AI 帮我做插件」一键开始：应用从安装包内置的 `resources/plugin-kit/acp-plugin-kit.tar.gz`（与 `acp-remote-extensions` 的开发工具包同源，`pnpm kit:sync` 更新）解压出工具包到 `~/ACP Remote Plugins/`，写入 `AGENTS.md` 和 `acp-remote-plugin` / `acp-remote-plugin.cmd` 包装脚本，并打开预选了该工作区、输入框已预填提示词的新对话草稿。包装脚本优先使用 Host 的 ACP Remote 托管 Node.js 运行时，未找到时回退系统 `node`；`open` 命令默认指向当前安装的桌面可执行程序（Linux AppImage/deb、Windows 安装目录或 `ACP_REMOTE_APP`），桌面端仍会弹出原生信任确认。可设置 `ACP_REMOTE_PLUGIN_KIT` / `ACP_REMOTE_PLUGIN_WORKSPACE` 覆盖工具包与工作区路径（测试用）。重复打开会刷新工具包和包装脚本，保留工作区里已有的插件源码。
- 在「安装插件包」中选择工具包生成的 tar.gz 可持久安装。安装前先停止同 ID 的目录调试。已安装的同名插件不会被覆盖。
- 从市场或插件包安装的插件可以在「设置 → 插件」的卡片上「移除」：先确认，再停止扩展宿主并删除 `<stateDir>/plugins/<插件目录>`，同时移除启用状态、触发 Harness 重新同步。开发目录只能「停止调试」，不会删除源目录。移除时保留该插件按 ID 存储的数据和密钥，之后重新安装可以继续使用。
- 清单校验规则：
  - `id` 必填，只允许字母、数字、`.`、`_`、`-`、`@` 等安全字符，不能包含路径分隔符；
  - `apiVersion` 必须是当前宿主支持的整数（目前为 `1`），不兼容时拒绝加载并给出明确错误；
  - `engines.acpRemote` 可选，支持常见比较符（`>=`、`>`、`<=`、`<`、`=`、`^`、`~`，空格表示同时满足）；
  - `platforms` 可选，字符串数组，取值 `desktop` 或 `android`；省略或为空表示仅桌面端，声明 `android` 后安卓端插件宿主和管理页面才会发现并允许安装该插件。安卓端只展示声明 `android` 且来自官方市场的插件，无法运行依赖桌面 CLI、SSH 或独立 Host 子进程的插件；
  - `main` 必须位于插件目录内部，入口必须存在；
  - 传输类插件可选声明 `transportMain`（相对插件目录的入口文件）：该入口在独立的二进制 transport worker 中加载，用于注册 `ctx.transports` 传输提供者，不占用普通扩展宿主的事件循环和 JSON 行通道；详见[可插拔节点网络](pluggable-network.md)；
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
| `ctx.locale` | 当前界面语言与插件文案解析：`current` 为 `en` 或 `zh-CN`；`text(value, vars)` / `t(value, vars)` 接受字符串或 `{ en: "...", "zh-CN": "..." }` 语言映射并支持 `{name}` 占位符。宿主重启或语言切换后以新语言重新激活插件 |
| `ctx.logger` | `info` / `warn` / `error`，转发到扩展宿主日志 |
| `ctx.on(event, handler)` | 订阅核心事件，返回取消订阅函数；事件名必须是已声明的事件 |
| `ctx.effect(fn)` | 立即执行 `fn`（可返回清理函数），清理函数在停用时调用 |
| `ctx.conversations.rename(id, title)` | 显式动作：请求核心修改会话标题，核心负责校验和持久化 |
| `ctx.conversations.list()` | 列出会话的只读摘要（标题、Harness、原生会话 ID、宿主、工作区、插件作用域 `pluginId`/`pluginConnectionId`、是否固定工作区 `pluginWorkspacePinned`、状态等），用于插件查找已关联会话 |
| `ctx.conversations.sync({ harnessId, profileId?, workspace?, connectionId?, sessions })` | 将会话描述批量创建/更新为**关联会话**（本机 Host），可按原生会话 ID 去重、同步标题、连接作用域（`connectionId`）、模型/思考强度等会话选项（`configOptions`）、可选的侧栏标记（`marker: { icon?, badge? }`，仅接受核心内置图标/角标键，如 `{ icon: "codex", badge: "smartrouter" }`）并导入/刷新历史消息；`sessions[]` 传入 `titleSource: "default"` 可把插件生成的占位/新会话标题标记为初始标题，使自动标题插件可以接管（用户手动标题不会被覆盖）；控制台/界面通过 `conversationId` 打开对应会话 |
| `ctx.conversations.remove(id)` | 显式动作：移除本插件自动创建的关联会话（例如删除外部会话后清掉被并发同步重新创建的镜像）。用户创建/固定工作区的会话和正在运行的会话不能由插件移除 |
| `ctx.conversations.create({ templateConversationId, title? })` | 按现有会话的 Host、Harness、工作区与文件/环境设置创建一个新会话，走正常创建校验并启动 Harness；返回 `{ ok, conversationId?, error? }`，用于定时任务等自动化场景 |
| `ctx.conversations.send(conversationId, text)` | 通过正常的发送流程向已有会话发送一条用户指令；等待会话启动完成并受理提示后返回 `{ ok, turnId?, error? }`，不等待整个回合结束（回合结果仍通过插件事件观察） |
| `ctx.models.complete({ conversationId, prompt, model?, harnessId? })` | 跑一次临时模型调用并返回文本（不向原会话追加消息）；默认使用会话所用 Harness 及其当前模型（新会话即工作区默认 Harness 的默认模型），`harnessId` 可改用同一 Host 上的其他 Harness，`model` 可覆盖为所选 Harness 接受的模型。返回 `{ ok, text?, warning?, error?, harnessId?, model? }`；见 §4.16 |
| `ctx.panels.register({ id, title, description?, render(input), action(action, input) })` | 注册一个插件面板；`render` 返回声明式视图模型，`action` 处理表单提交 |
| `ctx.newConversations.register({ id, title, description?, render(input), action(action, input) })` | 注册一个“新对话”来源；核心的统一“新对话”弹窗会在“创建方式”中列出它，并内嵌渲染与面板相同的声明式视图模型。来源动作返回 `conversationId` 时客户端打开对应会话。适合需要一个完整自定义面板的旧式来源；SmartRouter 0.5.0 已迁移到表单模式 |
| `ctx.newConversations.registerForm({ id, title, description?, renderForm(input), action(action, input) })` | 注册一个**表单型**“新对话”来源。核心与 Host 会话共用同一张表单、字段校验和底部唯一主操作，`renderForm(input)` 返回 `{ description?, notices?, fields?, submit? }`，当前表单值在 `input.values` 中；`reloadOnChange` 字段变化时会重新请求表单。提交动作返回 `{ ok: true, conversationId }` 时客户端打开对应会话。旧 `register` 的 panel 模式继续保留，用于兼容未迁移来源 |
| `ctx.settings.register({ id, title, description?, render(input), action(action, input) })` | 注册一个插件设置页；在「设置 → 插件」中点击插件卡片的「设置」进入，`render` 返回与面板相同的声明式视图模型，`action` 处理表单提交 |
| `ctx.sidebar.register({ id, title, description?, render(input), action(action, input) })` | 注册一个左侧栏插件位组件；`render` 返回紧凑视图模型（标题、副标题、指标、环形仪表、进度条、提示、按钮），其 `input.context.selectedHarness` 提供当前选中会话的 Harness `{ id, kind, label }`；`action` 的 `input` 同样带 `context.selectedHarness`（见 §4.4） |
| `ctx.connections.register({ id, title, description?, render(input), action(action, input) })` | 向左侧服务器连接栏注册组件；`render` 返回 `{ accent?, items: [{ id, label, sublabel?, status?, active?, icon?, accent? }] }`，点击条目触发 `action({ type: "select", id })` |
| `ctx.secrets.get(key)` / `set(key, value)` / `delete(key)` | 按插件隔离的密钥读写；由核心加密存储（Electron `safeStorage`，不可用时回退 0600 文件） |
| `ctx.storage.get(key)` / `set(key, value)` / `delete(key)` | 按插件隔离的 JSON 持久化存储；key 1–120 字符、无控制字符，单插件总数据 ≤1 MiB，落盘在 `<stateDir>/plugin-data/<pluginId>.json`，不进入状态快照；返回 Promise |
| `ctx.harnesses.register(contribution)` | 注册一个 Harness 描述符（可选带 Node ACP 适配器文件），返回取消注册函数；字段、限制、密钥映射与同步生命周期见 §4.9 |
| `ctx.themes.register({ id, name, description?, themes })` | 注册一个主题包（可含浅色/深色主题），返回取消注册函数；字段、token 白名单与自动选择规则见 §4.13 |
| `ctx.pets.register({ id, title, description?, render(input), action(action, input) })` | 注册一个可拖动的悬浮桌宠贡献；`render` 返回桌宠视图，`action` 处理点击互动；桌面层由核心渲染（见 §4.14） |

API 版本保持 `1`；上述成员均为向后兼容的增量。

v1 核心事件（payload 都是纯 JSON 快照）：

| 事件 | payload |
| --- | --- |
| `conversation.created` | `{ conversation: 会话快照 }` |
| `conversation.deleted` | `{ conversationId, conversation: 会话快照（删除前） }` |
| `conversation.renamed` | `{ conversationId, title, titleSource }` |
| `turn.started` | `{ conversationId, turnId, conversation: 会话快照 }` |
| `turn.completed` | `{ conversationId, turnId, stopReason, conversation: ... }` |
| `turn.failed` | `{ conversationId, turnId, error, conversation: ... }` |
| `turn.cancelled` | `{ conversationId, turnId, stopReason, conversation: ... }` |
| `message.completed` | `{ conversationId, turnId, conversation: ..., message: { id, role, text, at }, firstUserTurn? }`（`firstUserTurn` 仅用户消息事件携带，表示这是该会话第一轮用户消息；旧核心不提供该字段） |

会话快照包含 `id`、`title`、`titleSource`、`profileId`、`local`、`harnessId`、`harnessKind`、`nativeSessionId`、`pluginId`、`pluginConnectionId`、`marker`、`workspaceLocal`、`workspaceRemote`；`conversation.deleted` 在删除前捕获快照，插件可据此清理外部服务里的对应会话。`conversation.renamed` 的 payload 只有 `conversationId`/`title`/`titleSource`，不带会话快照；插件需要自己用 `ctx.conversations.list()` 按 `conversationId` 查找该会话的 `pluginId`/`pluginConnectionId`/`nativeSessionId` 后再决定是否回写外部服务（用户手动重命名时 `titleSource` 为 `manual`，插件自己改名时为 `plugin:<插件 id>`）。

说明：v1 的 `message.completed` 只发送用户消息和回合结束后的助手最终文本快照，不发送流式 token 事件；后续如果开放流式事件，会做合并/节流，且只用于显示，不回写消息内容。

### 4.3 会话标题来源（`titleSource`）

为了让"自动标题"类插件不会覆盖用户手动设置的标题，会话新增 `titleSource`：

- `default`：初始标题（工作区目录名等，尚未手动命名）；
- `manual`：用户手动重命名；
- `plugin:<插件 id>`：由某个插件设置。
- 插件通过 `ctx.conversations.sync` 同步会话时，可以为生成的新会话或占位标题传入 `titleSource: "default"`，使该会话像普通初始标题一样允许自动标题插件接管；手动标题和其他插件的标题仍不可覆盖。

规则由核心强制执行：

- 用户手动重命名后，插件再调用 `rename` 会被拒绝（除非用户在核心层面显式清除来源）；
- 插件只能修改 `default` 或自己拥有的 `plugin:<自己的 id>` 标题，不能覆盖其他插件或用户的标题；
- 旧版本状态文件里没有 `titleSource` 的会话，加载时按 `manual` 处理，避免升级后突然被插件改名；
- 标题仍由核心校验（非空、最长 120 字符）、保存、同步到界面和对等端。

### 4.4 扩展宿主协议（简版）

主进程与 `plugin-host.mjs` 之间一行一个 JSON 对象，op 区分：

主进程 → 宿主：

- `init`：`{ apiVersion, appVersion, locale, plugins: [{ id, name, version, dir, main }] }`（`locale` 为 `en` 或 `zh-CN`，用于 `ctx.locale` 与宿主自身文案；`plugins[].name` 是当前语言的显示名）
- `event`：`{ event, payload }`
- `result`：插件发起的核心调用的结果
- `request`：`{ id, method: "panel.render" | "panel.action" | "sidebar.render" | "sidebar.action" | "settings.render" | "settings.action" | "connections.render" | "connections.action" | "pet.render" | "pet.action", payload: { pluginId, panelId? / sidebarId? / settingsId? / connectionId? / petId?, input?, action? } }`
- `shutdown`：停用/重启

宿主 → 主进程：

- `ready`：`{ results: [{ id, ok, error?, panels?, sidebar?, settings?, connections?, pets?, themes?, harnesses? }] }`（`harnesses` 为该插件注册的 Harness 贡献，由核心归一化校验，见 §4.9；插件运行中通过 `ctx.harnesses.register` 变更时宿主会再发送 `op: "harnesses"` 更新；`pets` 为桌宠贡献的 `{ id, title, description }` 元数据）
- `call`：`{ id, pluginId, method, params }`
- `log`：`{ pluginId, level, message }`

宿主进程会接管 `process.stdout.write`，把插件里的 `console.log` 也变成 `log` 消息，避免污染协议通道；插件抛错或激活失败只影响自己（激活阶段），事件处理器异常由宿主捕获并记录。宿主异常退出时，主进程会有限次自动重启；短时间内连续崩溃会停止并标记失败。事件在宿主启动/重启期间会短暂排队（有上限），启动完成后补发。

- 表单型“新对话”来源（`registerForm`）：与面板共用扩展宿主请求，但返回专用表单模型 `{ description?, notices?, fields?, submit? }`。`fields` 支持 `text`、`password`、`textarea`、`number`、`checkbox`、`select`、`radio`、`date`、`time`、`datetime`、`directory`、`file`。`select`/`radio` 的选项可带 `description`、`meta`、`hint` 与 `disabled`；`number`/日期时间字段可带 `min`、`max`、`step`；`directory`/`file` 分别调用本机目录/文件选择器。`reloadOnChange: true` 的字段变化后，渲染层把最新的 `{ values }` 交给 `renderForm` 并重新计算字段和选项。表单值由渲染层持有，插件保持无状态；所有提交值为字符串（`checkbox` 为 `"true"`/`"false"`，数字和日期时间保持输入框的字符串形式），`submit.id` 指向唯一主操作，`action({ type: "submit", id, values }, { values })` 返回 `conversationId` 后客户端打开会话。插件不直接接触 DOM 或 React；需要通用表单词汇之外控件的来源，应继续使用旧的 panel 模式或把配置放进设置页。`ready` 返回的 `panels` 元数据中，该贡献带 `newConversation: true` 与 `form: true`。
- 面板、侧栏与密钥相关协议：
- 宿主 → 主进程：`ready` 的每个插件结果附带 `panels`、`sidebar`、`settings`、`connections` 元数据（`[{ id, title, description }]`）以及 `harnesses`（该插件注册的 Harness 贡献数组）；`call` 新增 `secrets.get` / `secrets.set` / `secrets.delete`；`response` 返回面板/侧栏/设置/连接栏请求结果。
- 主进程 → 宿主：`request`：`{ id, method: "panel.render" | "panel.action" | "sidebar.render" | "sidebar.action" | "settings.render" | "settings.action" | "connections.render" | "connections.action", payload: { pluginId, panelId? / sidebarId? / settingsId? / connectionId?, input?, action? } }`。
- 面板 `render` 返回的声明式视图模型结构：`{ title?, description?, accent?, controls?, actions?, sections }`。`sections` 支持 `metrics`、`rows`、`bars`、`gauges`、`donut`、`table`、`notice`、`form`、`list`（可带点击动作的条目）九种，`actions` 是面板顶部的操作按钮；其中 `openPanel` 可直接在同一弹窗中切到当前插件的另一个面板（例如从额度详情进入 API 密钥管理），`openSettings: true` 打开该插件的设置页，`disabled: true` 配合 `disabledReason` 可禁用暂不可用的操作。`list` 条目可带 `action: { id, label?, values?, pickDirectory? }`：有 `label` 时渲染为行内按钮（否则整行可点击）；`pickDirectory` 指定一个值字段名时，客户端先打开系统目录选择器，把选中路径写入该字段再调用插件动作，取消选择则不调用。宿主负责渲染，插件不直接接触 DOM 或 React。面板动作与面板内表单提交返回 `{ ok: true, conversationId }` 时，客户端会选中对应会话（设置页没有会话跳转上下文，保持原样）；返回 `message` 时用作保存成功的反馈文案。
- 面板与设置页的 `form` 字段与表单型新对话来源使用同一套完整字段词汇：`text`、`password`、`textarea`、`number`、`checkbox`、`select`、`radio`、`date`、`time`、`datetime`、`directory`、`file`。`select`/`radio` 使用 `options: [{ value, label, description?, meta?, hint?, disabled? }]`；`number`/日期时间字段使用原生输入并支持 `min`、`max`、`step`（`datetime` 渲染为本地日期时间选择器）；`directory`/`file` 由本机目录/文件选择器选择并显示当前路径，可清除，值为本机绝对路径；`checkbox` 使用 `"true"`/`"false"`，必填时要求勾选；字段可声明 `visibleWhen: { field, equals? / notEquals? / in? }`，仅在依赖字段当前值匹配时显示、校验并提交。提交值始终是字符串，日期时间值分别为 `YYYY-MM-DD`、`HH:mm` 与 `YYYY-MM-DDTHH:mm`，可见的必填字段和 `env` 行格式在提交前由客户端以当前界面语言做字段级校验（见 §4.15 的定时任务表单），成功后显示保存状态。两种表单共用同一个表单字段组件，避免同类字段在设置页和新对话页能力不一致。
- 可视化分区：`gauges` 的每个条目是 `{ label, ratio, caption?, tone? }`，以圆环和中央百分比展示 0..1 的比例（常用于剩余额度）；`donut` 是 `{ items: [{ label, value, display?, tone? }], center? }`，按 `value` 计算并绘制占比环图与图例。`tone` 可选 `neutral | ok | warn | danger | info | violet`，缺省时使用中性色或调色板；无效比例会显示为 `—`。
- 设置页 `render` 返回与面板相同的声明式视图模型，由「设置 → 插件 → 点击插件的设置」打开；插件配置表单应放在设置页中，面板只放展示内容。
- 侧栏 `render` 返回：`{ title?, subtitle?, accent?, metrics?, gauges?, bars?, notice?, action?, actions?, headerActions? }`，其中 `gauges` 使用与面板相同的 `{ label, ratio, caption?, tone? }` 结构并以紧凑圆环展示；`action`/`actions` 在卡片底部渲染为按钮，可选 `openPanel` 指向插件的面板 id（宿主打开详情弹窗），或 `openSettings: true` 直接打开该插件在 ACP 设置中的设置页；`headerActions` 渲染在标题栏右侧、刷新图标左侧，支持 `icon: "info"`（信息）与 `icon: "settings"`（齿轮），同样支持 `openPanel`/`openSettings`；`accent` 是插件主题色，用于侧栏卡片标题与连接栏。
- 侧栏 `render(input)` 会收到宿主上下文：`input.context.selectedHarness` 为当前选中会话的 Harness `{ id, kind, label }`，没有选中会话时为 `null`。切换会话且 Harness 变化时，宿主会重新请求侧栏视图；同一 Harness 内切换会话不会重复请求。
- 侧栏 `action(action, input)` 的 `input` 也携带同一份 `context.selectedHarness`（包括 `headerActions` 与底部 `actions` 中需要宿主调用插件 `action` 的按钮；带 `openPanel`/`openSettings` 的按钮由渲染层直接打开面板/设置页，不调用插件 `action`），插件据此把动作路由到选中会话所属的 Harness/连接，而不是只跟随全局 active 状态。`input.context` 缺省时（旧内核）插件应回退到自己的 active 连接。
- 回合结束自动刷新：渲染层监听会话运行状态，当某会话从 `running`/`starting` 转为非运行状态（回合完成/失败/取消）时，自动重新请求一次侧栏插件卡片视图；流式输出期间不逐 token 刷新。这样插件在 `turn.completed`/`turn.failed`/`turn.cancelled`/`message.completed` 后同步的历史、用量或额度能反映到卡片上，不依赖用户手动刷新或轮询。该刷新不会改变插件事件分发或视图模型的约定，旧内核没有这项增量时插件仍可用（只是需要手动刷新）。
- 连接栏 `render` 返回：`{ accent?, items: [{ id, label, sublabel?, status?, active?, icon?, accent? }] }`，渲染在左侧服务器连接栏中；点击条目发送 `action({ type: "select", id })`，由插件切换当前连接。
- 桌宠 `render` 返回：`{ title?, emoji?, image?, speech?, accent?, actions?: [{ id, label }], hidden? }`。`image` 只接受 `data:image/(png|jpeg|webp|gif|svg+xml);base64,...` 且限制 512 KiB；渲染层将其挂在应用窗口右下角，支持拖动、记住位置、多宠物错开、约 10 秒轮询；点击宠物触发 `action({ type: "pet", id: "pet" }, {})`，动作按钮触发 `action({ type: "action", id }, {})`。详情见 §4.14。
- 插件发起的核心调用（`call`）新增 `storage.get/set/delete`、`conversations.create`、`conversations.send` 与 `models.complete`；`conversations.create/send` 在宿主侧使用 180 秒超时，`models.complete` 使用 300 秒超时（要先启动临时 Harness 会话再等待模型回复），其它调用维持 30 秒。扩展宿主还会把面板/侧栏/连接栏/设置动作请求的等待时间放宽，避免插件在动作中串行建会话并发送时被超时截断。

### 4.5 设置页

「设置 → 插件」是插件的**设置与管理**页，不放插件的展示页：已安装插件区列出名称、版本、来源、状态、错误信息、启用/停用与重新加载按钮，并按 manifest/市场元数据提供搜索、分类、标签筛选与分页；从市场或插件包安装的插件可移除，开发目录可停止调试。下方提供「插件市场」区域，从 `extension.hi55555.cn` 拉取索引，按分类、标签、搜索词筛选并安装/更新插件，同样支持分页；安装与更新按钮使用不同样式区分。插件自己的展示页通过左侧栏插件位或弹窗呈现。

### 4.6 插件市场上维护的示例插件：`official.session-title`

`official.session-title` 0.2.4（Beta13）在收到用户消息的 `message.completed` 后，如果会话 `titleSource` 为 `default`，通过 `ctx.models.complete` 在临时 Harness 会话中总结第一条消息并生成标题，再调用核心的 `conversations.rename`。0.2.2 起同时根据首条消息生成最多 3 个会话标签，优先复用已有标签，通过 `ctx.tags` 与 `conversations.setTags` 写入；0.2.4 起只在第一轮用户消息（`firstUserTurn`）生成并写入标签，后续轮次不再更新或覆盖已有标签，写入时也会保留会话上已有的标签；旧版核心缺少标签接口时保留仅生成标题的行为。默认跟随会话所用 Harness 及其当前模型（新会话即工作区默认 Harness 的默认模型）；插件设置页可以同时选择生成标题所用的 Harness（来自已有会话的 Harness）与模型，或填写自定义模型 ID（仅在选择「自定义模型 ID…」时显示自定义输入框）。模型调用失败或设置失配时退回本地规则（取消息第一行、压缩空白、截断到 40 个字符），失败只记日志，不影响会话；不会覆盖用户手动设置的标题。插件指定的模型若不在所选 Harness 暴露的选项内，核心会保留该 Harness 的默认模型生成标题并通过 `warning` 说明，不会把不兼容的模型 ID 发给 Harness。

这回答了之前关于“自动命名是否需要调用模型”的问题：插件现在使用模型总结标题，但模型能力由核心提供（见 §4.16），插件自己仍不持有 API Key，也不直接访问供应商。

### 4.7 插件面板、左侧栏插件位与密钥存储

为了让插件能提供可见页面和保存敏感凭据，在最小 API 上增加了几组能力：

- **面板**：插件在 `activate` 中调用 `ctx.panels.register(...)`，用于详情等展示页；主进程通过扩展宿主请求 `panel.render(input)`，把返回的声明式视图模型交给渲染进程的通用 `PluginPanelView` 渲染。表单提交走 `panel.action`，插件处理完由宿主重新拉取视图。面板由左侧栏组件的 `action.openPanel` 打开为弹窗，不直接出现在设置页。
  - 视图模型字段全部是可序列化 JSON，渲染层不认识插件内部逻辑；未来要限制 UI 插件权限或换到沙箱页面时，插件侧接口不用重写。
  - 面板输入（例如时间范围 tabs）由渲染层保存在 `input` 对象中并在重新渲染时原样传回。
- **设置页**：插件在 `activate` 中调用 `ctx.settings.register(...)`，用于放置登录凭据、密钥等配置表单；主进程通过扩展宿主请求 `settings.render(input)`，由「设置 → 插件」中点击插件卡片的「设置」进入，视图模型和面板相同，提交走 `settings.action`。每个已安装插件的卡片都提供「设置」入口；没有设置贡献的插件会显示空状态提示。
- **左侧栏插件位**：插件在 `activate` 中调用 `ctx.sidebar.register(...)`。渲染进程的 `SidebarPluginWidgets` 把已启用插件的侧栏组件渲染在左侧栏底部（设置按钮上方），支持指标、环形仪表、进度条、提示、底部操作按钮和标题栏小图标；`action.openPanel`/`headerActions[].openPanel` 会打开对应面板弹窗，`openSettings: true` 会直接打开该插件的设置页。侧栏视图通常只展示摘要，不调用复杂表单。
- **密钥**：`ctx.secrets` 按插件 id 隔离，存于 `<stateDir>/plugin-secrets.json`。主进程可用时用 Electron `safeStorage` 加密；不可用时以 0600 权限明文保存并在文档中说明。密钥只传回所属插件，不进入 `state.json`、会话日志、事件 payload 或状态快照。

### 4.8 插件市场上的额度公社插件：`official.quota-commons`

该插件由独立市场仓库维护（源在 `acp-remote-extensions/plugins/official-quota-commons`），对接额度公社网关 `https://gateway.hi55555.cn`（Quota Commons，接口为 `/user/login`、`/user/login/totp`、`GET /api/member/summary?range=today|7d|30d` 以及 `/user/api-keys`），用当前用户账号登录后展示用量，并管理当前账号自己的 API 密钥。0.1.7 起使用标题栏小图标；0.1.8 起支持插件界面多语言，要求 ACP Remote `>=0.1.0-beta.3`：

左侧栏（摘要，位于左侧栏底部）：

- 未登录时显示「请登录」按钮，点击直接打开「设置 → 插件 → 额度公社」的设置页；
- 登录后显示当前账号的「总费用」，以及当前会话 Harness 对应渠道可用的额度信息：「5 小时额度」「周额度」优先取个人限额的 `5h`/`7d` 窗口，没有时取订阅额度里对应时长的窗口；渠道有 API 余额时额外显示「API 余额」，按币种汇总并去掉同一渠道下金额完全相同的重复分组；只有余额的渠道只显示余额，进度条为空。额度条按 Harness 的 `id`/`kind`/`label` 匹配渠道（如 DSH → DeepSeek、Codex → Codex、Claude → Claude），匹配不到渠道的 Harness（如 SmartRouter、当前没有对应渠道的 Antigravity）不显示额度信息；不再显示请求数、额度当量占比和底部按钮。
- 标题栏右上角（刷新图标左侧）显示信息图标，只用于打开额度详情。

详情面板：

- 全局费用、请求数、总 Tokens、活跃成员；
- 我的费用、请求数、Tokens、额度当量及费用/额度占比；
- 顶部提供「管理 API 密钥」入口，直接切换到当前插件的 API 密钥面板；
- 用占比环图展示我占全站的费用或额度当量比例；
- 各渠道的个人限额与订阅额度以圆环展示剩余比例，说明文字给出已用/剩余/上限与释放时间；低于 30% 显示警告色，低于 10% 显示危险色；
- 各渠道用量占比进度条、API 余额、模型费用分布环图与模型用量表。

API 密钥面板：

- 列出当前账号的密钥（默认掩码显示）、使用范围（渠道/模型组）和创建时间；
- 新建密钥（留空自动生成）、指定渠道/模型组 ID；创建后的提示只显示一次，之后可在管理视图显示/隐藏明文；
- 点击密钥进入管理视图，可显示/隐藏明文、修改密钥或使用范围、删除密钥（需二次确认）。

实现要点：

- 服务地址、登录名和密码在「设置 → 插件 → 额度公社」的「设置」中配置；额度面板只展示用量、限额与余额，不再包含登录表单。
- 登录名、密码和服务地址保存在插件自己的密钥存储；会话 token、密钥明文和面板编辑状态只缓存在扩展宿主进程内存中，不落盘。
- API 密钥管理沿用成员登录会话，通过网关的 `/user/api-keys`（`GET` 列表、`POST` 创建、`PATCH /:id` 修改、`DELETE /:id` 删除）只操作当前账号自己的密钥；明文密钥不会写入日志、会话或配置文件。
- 登录失败、需要 TOTP 两步验证、网络错误都转成侧栏或面板内的提示；TOTP 验证码只在当次登录使用，不保存。
- 服务地址可在设置页表单里修改，默认网关地址也可用环境变量 `ACP_QUOTA_COMMONS_URL` 覆盖（测试用）。
- 错误信息和日志不包含密码、token 或 API 密钥明文。

### 4.9 插件贡献 Harness 与适配器包

插件可以在激活时通过 `ctx.harnesses.register(contribution)` 声明 ACP Harness，并可选地携带一组自包含的 Node ACP 适配器文件。**Host 0.5.0 起不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`；所有 Harness 都由已启用插件贡献。** 控制器在 `hello` 成功后总是调用 `harness.sync`，把当前所有已启用插件的贡献**全量同步**给每个已连接的 Host（本机 localhost 或 SSH 远程），不再按旧 Host 的能力位跳过。Host 把适配器文件和注册表落盘到自己的 `~/.acp-remote/` 下，并把它们作为 `source: "plugin"` 的 Harness 加入 `hello` / `harness.list`。现有的 Harness 列表、新建会话、切换 Host 等界面与流程不需要改动，插件 Harness 自动出现。

官方 Harness 插件提供 DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe 与 Factory Droid 共 16 个条目（见 §4.11）；SmartRouter 也通过插件贡献 Harness（见 §4.10）。Host 内置列表与 `harnesses.json` 自定义 Harness 均已移除。

#### 4.9.1 描述符

```js
export default async function activate(ctx) {
  ctx.harnesses.register({
    id: "my-agent",
    kind: "my-agent",
    name: "My Agent",
    description: "内部 ACP Agent", // 可选
    args: ["--verbose"], // 可选：追加在适配器入口之后的启动参数
    versionArgs: ["--version"], // 可选：用于探测版本
    environment: "managed", // 可选：auto / system / managed，官方 Harness 建议 managed
    adapter: {
      entry: "adapter.mjs",
      files: ["adapter.mjs", "lib/helper.mjs"], // 省略时默认 [entry]；entry 会自动补入
    },
    env: { MY_AGENT_MODE: "acp" }, // 可选；随注册表写到 Host，不要放密钥
    secrets: { MY_AGENT_API_KEY: "apiKey" }, // 可选：ENV 名 -> 插件密钥 key
    supportsOnlyA: true,
    onlyA: { args: ["--only-a"], env: { MY_AGENT_TOOLS: "bridge" } },
  });
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 实例唯一 id，匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`；只需在本次同步内唯一，不存在内置或 `harnesses.json` 的保留冲突（多个插件注册相同 `id` 仍按跨插件冲突处理）。 |
| `kind` | 是 | Harness 类型，同样匹配上述 id 规则，也只需在本次同步内唯一（跨插件冲突仍会被拒绝）。 |
| `name` | 是 | 显示名，非空字符串，最长 120 字符。 |
| `description` | 否 | 描述文本（当前保存于描述符与 Host 注册表，不放入 `harness.list` 项）。 |
| `command` | 视情况 | 不带 `adapter` 时必填，非空字符串；与 `adapter` 互斥（同时提供会被拒绝）。 |
| `args` | 否 | 字符串数组，最多 64 项、每项 ≤1000 字符，默认 `[]`。 |
| `versionArgs` | 否 | 字符串数组，同上；用于探测版本。 |
| `version` | 否 | 声明的版本字符串；存在时优先于 `versionArgs` 探测。 |
| `environment` | 否 | `auto`、`system` 或 `managed`。命令型 Harness 的解析与安装运行时策略。`auto` 先使用 ACP Remote 托管目录，再回退 Host 系统 PATH；`system` 只使用系统 PATH；`managed` 只使用 ACP Remote 托管目录并按需准备托管 Node.js。 |
| `env` | 否 | 附加环境变量，最多 100 项；键匹配 `^[A-Za-z_][A-Za-z0-9_]*$`，值可为字符串/数字/布尔并统一转成字符串。会以明文写入 Host 注册表（0600），**不能放密钥**。 |
| `supportsOnlyA` | 否 | 是否支持“仅 A 环境”；为 `true` 时必须同时提供非空的 `onlyA.args` 或 `onlyA.env`（见 §4.9.4）。 |
| `creatable` | 否 | 默认 `true`。为 `false` 时该 Harness 不出现在通用「新对话」的 Harness 选择器中，核心 `createConversation` 也会拒绝用它直接创建；适合由插件通过 `ctx.newConversations.registerForm` 自己创建会话、Harness 只用于已有会话恢复/发送的场景（SmartRouter 使用此模式）。 |
| `onlyA` | 否 | `{ args?: string[], env?: envObject }`；仅当 `envAllow === "A"` 时由 Host 追加参数并合并环境变量。 |
| `adapter` | 否 | `{ entry: string, files?: string[] }`；文件路径相对插件目录，见 §4.9.2。 |
| `secrets` | 否 | `{ ENV_NAME: secretKey }`，把环境变量名映射到该插件自己的密钥 key（`ctx.secrets`）；Host 只保存映射，不保存密钥值，见 §4.9.3。 |
| `pluginConnectionId` | 否 | 插件自定义的连接/作用域 id（≤200 字符，不含控制字符），随描述符同步到 Host。用该 Harness 新建会话时，核心自动把对话标记为 `pluginId` + `pluginConnectionId`，并设置 `pluginWorkspacePinned: true`（用户在「新对话」中选择的工作区和标题不会被插件同步覆盖）；侧栏插件连接范围据此筛选会话。 |
| `setup` | 否 | 安装引导、设置页与认证引导元数据，**只留在客户端**，不随 `harness.sync` 发送。`{ docs?, envHint?, envTemplate?, install?: [{ id, label, description?, required?, minVersion?, command?, windowsCommand?, packages? }], auth?: { methods: [...] } }`；详见 §4.12.1。旧版核心会忽略该字段。 |

- 未知字段被忽略；所有已启用插件合计最多贡献 **32** 个 Harness。
- 校验分两层：
  1. `ctx.harnesses.register` 立即同步抛错：贡献不是普通对象；`id`/`kind` 不匹配 `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`；缺少/空 `name`；同一插件内 `id` 重复；字段类型不对（`description`/`version` 非字符串，`args`/`versionArgs`/`onlyA.args`/`onlyA.env`/`env`/`onlyA`/`adapter`/`secrets` 的形状不对，`adapter.entry` 为空，`adapter.files` 非数组）；同时提供 `adapter` 与 `command`；既没有 `adapter` 也没有非空 `command`；声明 `supportsOnlyA: true` 却没有非空的 `onlyA.args`/`onlyA.env`。这些错误发生在插件 `activate` 阶段，插件会加载失败并显示原因。
  2. 插件宿主 `ready` 后由核心 `normalizePluginHarness` 校验：`name` 长度（≤120）、`description` 去空白、`version` 长度（≤200 字符，去除首尾空白，不含 NUL/CR/LF）、`pluginConnectionId`（非空字符串，≤200 字符，不含控制字符）、`args`/`versionArgs`/`onlyA.args` 的条数与每项长度（≤64 项、每项 ≤1000 字符）、`env`/`onlyA.env` 的键与值（≤100 项、键匹配 `^[A-Za-z_][A-Za-z0-9_]*$`、值为标量）、`secrets` 的键与密钥名（≤100 项、密钥名匹配 `^[A-Za-z0-9_.:-]{1,120}$`）、`setup`（文档 URL、组件、npm 包名与命令，见 §4.12.1）、适配器路径语法/越界/符号链接/存在性/普通文件/大小/文件数/总大小，以及跨插件 `id`/`kind` 冲突、全局 32 个上限。这些失败项记入插件的 `harnessErrors` 且不贡献该 Harness，插件本身仍保持启用；Host 在 `harness.sync` 时还会拒绝本次请求内重复的 `id`/`kind`，错误记录到该连接的 `harnessSyncError`。错误信息按当前界面语言输出，并尽量指出具体字段/文件。
- `register` 返回取消注册函数；在 `ready` 之前取消注册会把它从 `ready.harnesses` 中移除，取消后可以再次注册相同 `id`。插件停用/重载时由宿主自动清理。
- 插件的 Harness 元数据（`{ id, kind, name, supportsOnlyA, creatable?, adapter }`）和 `harnessErrors` 会出现在插件管理接口的列表结果中；「设置 → 插件」的插件卡片会显示贡献的 Harness 与无效条目原因。命令型 Harness 插件以及声明了 `setup` 的适配器型 Harness 插件，其设置页会由核心额外注入一个「Harness 设置」页（见 §4.12）；`setup` 元数据本身不进入 `plugin.harnesses` 的列表快照，也不发送给 Host。
- 插件需要自己决定创建参数（例如选择外部项目或对话类型）时，应把 Harness 标记为 `creatable: false`，并通过 `ctx.newConversations.registerForm` 注册表单型“新对话”来源；统一弹窗会在“创建方式”里显示该来源，并与 Host 共用同一张表单和底部主操作，核心不会把这类 Harness 放进通用 Harness 选择器。

#### 4.9.2 适配器文件与 Host 部署

- 适配器是随插件目录打包的 Node 脚本（入口推荐 `.mjs`），按 ACP（stdio JSON-RPC）与 Host 通信；Host 以 `[适配器入口绝对路径, ...描述符 args]` 启动它。
- `adapter.entry` 是入口文件相对插件目录的路径；`adapter.files` 是要部署的全部文件（相对路径），省略时为 `[entry]`，`entry` 不在 `files` 中时会自动补入。文件必须真实位于插件目录内（解析符号链接后仍在插件目录内，且必须是普通文件）；路径必须是相对路径、用 `/` 分隔，不含 `\`、NUL/CR/LF、`.`/`..` 段，长度 ≤200 字符，不能有前导/结尾斜杠。
- 限制（控制器与 Host 两侧一致）：每个 Harness 最多 **16** 个文件、单文件 ≤**1 MiB**、单 Harness 合计 ≤**8 MiB**；所有插件合计最多 **32** 个 Harness。
- 控制器读取每个文件的内容（UTF-8），随 `harness.sync` 发送 `{ path, content, sha256 }`；Host 校验路径、大小与 SHA-256 后，在 `~/.acp-remote/harness-connections/host-<随机串>/` 下写入 `plugin-harnesses/<pluginId>/<相对路径>`（尽量 `0600`）和 `plugin-harnesses.json`（`{ version: 1, harnesses: [{ pluginId, pluginVersion, harness }] }`，`0600`）。注册表只保存描述符，不含文件内容与密钥值；完整协议见 [docs/protocol.md](protocol.md) 的 `harness.sync`。
- 启动适配器 Harness 时，Host 用 Host 自己的 Node 运行：`command` = Host 上解析到的 Node 可执行文件（`process.execPath`，优先 `whichSync` 结果），`args` = `[已部署入口的绝对路径, ...描述符 args]`。因此适配器必须能直接用 Host 的 Node 运行（Host 保持零依赖，只有 Node 内置模块；需要其它依赖时把依赖文件一并放进 `adapter.files`，Host 不会执行 `npm install`）。
- 版本显示：描述符声明了 `version` 就直接使用；适配器 Harness 未声明 `version` 时，若 `versionArgs` 非空则执行 `node <入口> ...versionArgs` 探测，否则版本为 `null`。命令型 Harness 沿用现有版本探测逻辑。
- 每条连接的 `plugin-harnesses/` 由 `harness.sync` 独占管理：每次同步后 Host 会移除不再属于期望集合的旧文件和插件目录；同步空列表会清空注册表并删除该目录内容。不要手工往该目录放文件。
- 如果插件目录中的适配器文件在同步前被改动或删除（读取失败或 SHA-256 与归一化时不一致），该 Harness 会被跳过并记入同步错误，不会把坏文件发到 Host。
- 列出 Harness 或创建会话时，Host 会用最近一次成功同步的内容恢复缺失或损坏的文件。插件停用后的同步会移除相应的恢复副本。

#### 4.9.3 密钥映射与环境变量

- `secrets: { ENV_NAME: secretKey }` 只声明“环境变量 ← 插件密钥 key”的映射；密钥值仍保存在电脑 A 的插件密钥存储中（`ctx.secrets`，见 §4.7），不写入 Host 的注册表、`plugin-harnesses/`、会话日志或事件 payload。
- 每次创建/恢复会话前，控制器按 Harness 的 `secrets` 映射与 `setup.auth` 的 `api-key` 方法向插件密钥存储取值，组成 `env` 随本次 `session.create` 发给 Host。未在 `setup.auth` 中声明的旧式 `secrets` 映射仍是必填项：缺少时会话创建失败并提示 `插件 Harness 缺少密钥：<ENV>`；`setup.auth` 声明的 API Key 是可选的（可以改用登录或复用 Host 配置），已保存的值会注入，不会因未保存而阻止会话启动。对于 Codex/DSH，声明了 `provision` 的 `api-key` 还会在保存时通过厂商 CLI 写入共享凭据作用域 canonical 并链接到同作用域 Profile；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件，显式 `CODEX_HOME`/`DSH_HOME` 不参与共享凭据管理。密钥值不会写入日志。
- Host 侧会话环境合并优先级（低 → 高）：Host 进程环境（含 `~/.acp-remote/env`） < 描述符 `env` < `onlyA.env`（仅 `envAllow === "A"` 时） < `session.create` 的会话级 `env`。因此同一 Harness 的不同会话可以注入不同的密钥/环境值。
- 密钥名在插件侧必须匹配 `^[A-Za-z0-9_.:-]{1,120}$`（否则登记为 `harnessErrors`；环境变量名仍匹配 `^[A-Za-z_][A-Za-z0-9_]*$`）；Host 侧 `harness.sync` 接受 ≤200 字符且不含 NUL/CR/LF 的密钥名。密钥值通过插件密钥存储加密保存：会话中通常以环境变量注入；声明了 `provision`/`deprovision` 的官方 Harness（如 Codex）通过厂商 CLI 把凭据写入共享凭据作用域 canonical 文件并链接到隔离 Profile，而不是把明文密钥写进命令行参数、插件注册表或日志。描述符 `env` 是明文落盘的，不能放密钥。

#### 4.9.4 仅 A 环境（onlyA）策略

- 插件 Harness 声明 `supportsOnlyA: true` 时，必须提供非空的 `onlyA.args` 或 `onlyA.env`；否则核心归一化与 Host `harness.sync` 都会拒绝该贡献（Host 注册表中 `supportsOnlyA` 也按“存在 `onlyA.args`/`onlyA.env`”计算）。这防止插件 Harness 在没有隐藏 B 原生工具措施的情况下声称支持仅 A。
- 当 `envAllow === "A"` 时：Host 先要求 `supportsOnlyA` 为真，否则返回 `EUNSUPPORTED`；启动前确保 `~/.acp-remote/patches/only-a.yml` 存在；`harness.args` 与 `onlyA.args` 中的 `$HOME` / `${HOME}` 会先在 Host 侧展开为服务器用户主目录（只替换这两个变量，不经过 shell）；若描述符带 `onlyA`，追加展开后的 `onlyA.args` 并合并 `onlyA.env`。Host 不再按 `kind: "dsh"` 特判，也不会自动追加 `--patch`；官方 `official.harness-dsh` 的 `onlyA.args` 已显式包含 `--patch $HOME/.acp-remote/patches/only-a.yml`。
- Host 0.5.0 不再读取 `~/.acp-remote/harnesses.json`，没有自定义 Harness 通道；所有 Harness（包括声明 `supportsOnlyA`/`onlyA` 的）都必须由插件贡献。
- Host 只能执行描述符声明的参数/环境策略，无法验证适配器是否真的隐藏了原生工具；这是插件作者的责任与信任边界。

#### 4.9.5 同步生命周期

- **插件操作**：启用/停用、重新加载、从市场安装或更新插件后，控制器触发同步（即使操作失败或插件被停用也会同步，以便移除已停用的 Harness）。只有插件宿主成功重启并处理完所有已启用插件后，核心才发出 Harness 变更事件；加载/重启的中间状态不触发同步；宿主崩溃且尚未恢复时不触发（连续崩溃达到上限后插件标记失败，会触发一次空贡献同步，把对应 Harness 从 Host 移除）。
- **建立连接**：`hello` 成功、连接标记在线后，控制器先等待插件宿主就绪（确保首次同步带上已启用插件的贡献），然后对所有已连接 Host 做一次全量同步（包括空列表，用于清理），再刷新 Harness 列表，之后才同步会话列表/状态。`hello` 自带发现结果，因此未同步过的 Host 在同步完成前的短暂窗口内不会包含插件 Harness。
- **Host 崩溃/重连**：Host 退出时会尝试清理本连接的目录。重连后控制器重新同步当前的插件集合，其他连接和异常退出遗留的目录都不会参与发现。
- **离线 Host**：离线期间停用或更新的插件在下次连接的首次同步中生效。
- **串行与错误**：同一连接上的同步串行执行，避免并发全量替换交错。同步失败不会导致连接失败或中断已有会话，也不向连接流程抛错（连接流程会等本次同步尝试结束再返回）；错误写入该连接的 `harnessSyncError` 并通过连接快照暴露（「服务器设置」的服务器列表会显示「Harness 同步失败」，不会泄漏密钥值）；同步成功但部分插件 Harness 校验/读取失败时，错误信息也汇总到 `harnessSyncError`。对不支持 `harness.sync` 的旧 Host，调用失败同样记入 `harnessSyncError`，不视为连接错误，但旧 Host 不是兼容目标。
- **对已有会话的影响**：同步只替换 Host 上的注册表与适配器文件，不重启、不迁移正在运行的会话进程。之后新建/恢复会话按最新 Harness 列表解析：被停用的 Harness 不可再选，已有对话会因 Harness 不可用而禁用/报错。

#### 4.9.6 远端 Host 与旧 Host 兼容

- Host 0.5.0 起，本机与 SSH 远程都走同一条 stdio `harness.sync` 通道，不需要额外端口、反向隧道或服务器端配置；部署目标始终是**该 Host 用户**的 `~/.acp-remote/`（本机模式下即当前用户主目录）。`hello` 后控制器总是调用 `harness.sync`，不再检查 `capabilities.harnessSync`。
- 旧 Host（0.4.0 及更早）不是 Harness 同步的兼容目标：0.4.0 仍识别 `harness.sync` 但按旧规则（内置/自定义冲突）校验，可能返回 `EINVAL`；0.3.0 及更早返回 `ENOTFOUND`。错误写入该连接的 `harnessSyncError`，不阻塞连接，但旧 Host 上不会得到插件 Harness。客户端重连时会按现有 Host 上传逻辑把 `~/.acp-remote/host.mjs` 更新到当前版本。
- Host 0.5.0 不再读取 `~/.acp-remote/harnesses.json`；插件注册表的解析问题只影响对应条目，并出现在 `warnings` / 插件错误中。
- 旧客户端（0.4.0 及更早）不会调用 `harness.sync`：0.4.0 只认识旧的 `capabilities.harnessSync` 能力位，Host 0.5.0 已不再返回它；0.3.0/0.2.0 不认识该方法。如果 Host 上已有其他客户端同步的插件 Harness，旧客户端会在 `hello`/`harness.list` 里看到 `source: "plugin"` 的条目并按普通 Harness 处理（忽略未知字段），但不会解析插件密钥，因此这类会话不会注入 `secrets` 映射的环境变量。

#### 4.9.7 已知限制

- **适配器运行时**：适配器只能用 Host 的 Node 运行，不能假设服务器上另装了运行时或 npm 依赖；Host 不执行安装步骤。额外的 npm 依赖文件可一并放进 `adapter.files`（仍由 Host 的 Node 运行）；其它运行时或系统依赖仍需通过在 Host 上安装、或在插件描述符的 `env`/`onlyA` 中配置来提供。
- **可信代码与 Host 范围**：启用带 Harness 的插件后，其描述符与适配器文件会被同步到所有已连接的 Host；插件代码与适配器代码在这些 Host 上执行。当前**没有按插件选择目标 Host 的授权/白名单**，也没有适配器签名、审核或沙箱；安装/启用插件等同于信任它能在这些 Host 上运行。只给特定 Host 安装插件不受支持。
- **Harness UI 由核心统一渲染**：命令型 Harness 插件以及声明了 `setup` 的适配器型 Harness 插件通过 `setup` 元数据获得核心生成的安装引导与启动设置页（§4.12）；插件仍不能提交任意 Harness 专属 React/HTML 页面，未声明 `setup` 的适配器型 Harness（如 SmartRouter）如需配置页需自行实现插件设置页。
- **onlyA 由插件负责**：Host 只执行 `onlyA` 参数/环境策略，无法验证适配器是否真的隐藏原生工具。
- **所有 Harness 都由插件提供**：Host 不再内置任何 Harness（DSH、Codex、Claude、Antigravity 等均已迁出），也不再读取 `harnesses.json`。升级后需在插件市场安装并启用对应 Harness 插件（16 个官方 Harness 插件的 id 与启动命令见 §4.11），且 Host 上仍要能运行对应命令；否则不会出现该 Harness，或会以 `available: false` 列出（例如 `未找到命令 codex-acp`）。插件包可以携带自包含 Node 适配器文件（如 `official.harness-dsh`）或只提供命令描述符；首次连接本机 Host 时，客户端会自动检测本机已安装的 Harness 并安装对应官方插件（`detection` 元数据，见 §4.11），并自动安装插件 `setup` 中声明且缺失的 npm CLI/ACP 适配器。未命中自动检测、远程 Host 或没有 npm 包的 Harness 仍需在「Harness 设置」页手动一键安装或按提示手动安装。
- **密钥与运行中会话**：密钥通过环境变量或 Codex/DSH 共享凭据作用域提供；运行中会话环境与凭据文件不会热切换，也没有自动重启/恢复或统一凭据切换（见 §7）。Codex/DSH 的登录/登出会同步到同一凭据作用域的新会话与后续 Profile，但不会重启正在运行的 Harness。未在 `setup.auth` 声明的旧式 `secrets` 缺失仍会导致新会话创建失败；`setup.auth` 凭据缺失时由 Harness 报认证错误。
- **手工 `plugin-harnesses/` 目录**：由同步独占管理，不是用户配置入口；Host 不再有 `harnesses.json` 自定义入口，新增 Harness 需要通过插件贡献。

### 4.10 插件市场上的 SmartRouter 插件：`official.smartrouter`

该插件由独立市场仓库维护（源在 `acp-remote-extensions/plugins/official-smartrouter`），把 SmartRouter（本地参考版本 2.5.0，AGPL-3.0）作为另一种 Harness 与会话来源接入 ACP Remote。SmartRouter 0.7.0 要求 ACP Remote `>=0.1.0-beta.7`（表单型“新对话”来源 `ctx.newConversations.registerForm`、统一表单壳与底部主操作依赖 0.1.0-beta.5；「项目」设置页的行内系统目录选择动作依赖 0.1.0-beta.7；旧内核会在插件市场中看到它不兼容并被拒绝安装）：

- 在「设置 → 插件 → SmartRouter → 设置」中添加/校验 `cf2.` Key（`GET /v1/me`），Key 存在插件密钥存储中；额度面板只展示额度，不包含 Key 表单；项目、会话、可用对话类型与额度自动拉取；
- 支持保存多个 SmartRouter 服务器 Key，但同一时间只连接一个（与 SmartRouter 桌面客户端一致）。插件通过 `ctx.connections.register` 在左侧服务器连接栏显示每个 SmartRouter 服务器的陶土色图标，点击切换当前连接；工作区随当前连接切换。设置页列出已保存的连接并支持移除连接（删除 Key、从连接列表移除、active 回退、注销该连接 Harness、清理删除标记）；已有会话在重新添加同一 Key 前不可继续；
- 侧栏卡片、标题栏与面板跟随选中会话：侧栏 `render` 与 `action` 都读取 `input.context.selectedHarness`——选中 SmartRouter 会话时，卡片额度、标题栏「额度详情」、额度面板与「项目」设置页都针对该会话所属连接；没有选中 SmartRouter 会话时跟随连接栏当前连接。「额度详情」与「配置」都移到标题栏小图标（`headerActions`，`info` 与 `settings`），卡片底部不再显示“新建会话”或“配置”按钮；
- 每个连接通过 `ctx.harnesses.register` 贡献独立 Harness（`kind: smartrouter-<id>`，带 `pluginConnectionId: <连接 id>` 与 `creatable: false`），适配器文件与密钥映射由核心随 `harness.sync` 同步到 Host；该 Harness 不出现在通用「新对话」的 Harness 选择器里，只用于已有会话恢复与发送。适配器只从环境变量 `ACP_SMARTROUTER_TICKET` 读取 Key；
- 插件通过 `ctx.conversations.list/sync` 把 SmartRouter 会话自动镜像为 ACP Remote 关联会话（工作区取 SmartRouter 项目绑定的本机文件夹：网关 `project.localFolder` 或 Linux 客户端 `linux-folders.json`；未绑定时回退到 `~/.acp-remote/workspaces/SmartRouter/<服务器>/<项目>/`，同一连接下不同项目可对应不同工作区），导入历史、标题、模型/思考强度/权限模式选项，并通过 `marker` 提供上游对话类型图标与右下角 SmartRouter 角标（Claude、Codex、Antigravity，旧核心忽略该字段）；0.3.5 起的历史转换会把 `TodoWrite` 转成任务计划、`text.compact`/`isCompactSummary` 转成压缩提示/摘要、用户消息里的附件在文本末尾追加「📎 名称」；
- 新建会话与项目绑定：统一「新对话」弹窗的“创建方式”里提供 SmartRouter 表单来源（`ctx.newConversations.registerForm`，id `new-session`）。它与 Host 使用同一张表单和底部主操作：多连接时先切换连接（单连接直接显示当前连接），再选择对话类型（Claude/Codex/Antigravity，未就绪项标出原因）和项目；项目为单选卡片，选择「新建项目」后在同一表单中填写项目名称，并通过本机目录选择器选择可选本机文件夹，点底部按钮提交并返回 `conversationId`，客户端打开新会话。项目不再支持点击即创建。通用 Harness 来源里不会出现 SmartRouter；「设置 → 插件 → SmartRouter → 项目」以紧凑列表逐行显示项目和当前工作区，点击行内「更换」/「选择」用系统目录选择器绑定/改绑——Windows/UNC 绝对路径走网关 `PUT /v1/projects/:id/folder`，本机 POSIX 绝对目录校验后写入 SmartRouter Client 的 `linux-folders.json`；绑定/创建后立即同步该连接；
- 在 Linux 上，插件设置中不再提供全局远程控制开关，而是给每个 SmartRouter 会话提供「隔离运行」选项（`isolation_mode`，默认 `isolated`，可选 `full-access`）。由于上游当前只支持 Key 级、单目录的放行，插件先做兼容聚合：同一连接下任一会话选择「完全放行（整个 Key）」就启动该 Key 的全局本机 SSH 通道；全部关闭后停止；选项、当前归属会话和工作区会持久化，适配器重启或插件重载后恢复。多个会话同时放行时当前使用最近启用放行会话的工作区，真正的每会话/工作区隔离需要上游支持（已向上游提交 issue #1）。「项目」设置页以紧凑列表显示项目与当前工作区，点击行内「更换」/「选择」通过系统目录选择器绑定/改绑；新建项目表单也使用系统目录选择器，均不再要求手输路径。详见 [会话级隔离运行](smartrouter.md#会话级隔离运行070)。
- 旧版本或既有会话：此前从 ACP Remote「新对话」直接用 SmartRouter Harness 创建的会话仍会在同步时按原生会话 ID 收编进对应 SmartRouter 连接作用域，保留用户选择的 Host、工作区与标题，并清理旧的重复 `Untitled Session` 镜像（不会归档 SmartRouter 会话）。0.4.0 起不再通过通用 Harness 创建新的 SmartRouter 会话；
- 在 ACP Remote 删除关联会话时，插件通过 `conversation.deleted` 事件归档对应的 SmartRouter 会话，并在插件密钥里记录本地删除标记（网关暂时不可达时保留标记并在后续同步重试），因此刷新侧栏或下次同步不会把已删除会话重新导入；若同一原生会话还有另一个未删除的 ACP Remote 会话，则只隐藏/清理被删的那条，不归档网关会话；
- 事件回写：`conversation.renamed` → 网关 `PUT /v1/sessions/:id` 回写标题（失败只记日志）；订阅 `turn.completed`/`turn.failed`/`turn.cancelled`/`message.completed`，对属于本插件的会话按连接防抖后强制同步历史，定时器由 `ctx.effect` 清理；外部新消息与额度随回合结束、侧栏刷新与连接切换更新；
- 回合派发与重连修复（0.3.6）：首次派发后迟到的空闲 `chat_subscribed` 快照不再把回合提前结束（只有已派发回合的重订阅快照才用于判断掉线期间是否已完成）；`chat.subscribe` 只在尚未订阅时发送，重连后不重复订阅；
- 适配器能力（0.3.6）：`AskUserQuestion` → ACP `elicitation/create` 表单（`QuestionCard`，单选/多选，回答写回 `chat.permission-response` 的 `updatedInput.answers`；跳过/取消对应 `decline`/`cancel`，客户端无表单能力时降级为审批卡片）；`ExitPlanMode` → 「计划，等你确认」审批卡片（批准并执行 / 继续修改计划）；`TodoWrite` → ACP `plan`（实时与历史，不再显示普通工具卡）；每轮结束前发 `usage_update`（读取网关 messages 页 `tokenUsage`）；`availableCommands` 提供 `/compact`（Claude/Antigravity，Codex 为空）；`promptCapabilities` 全为 `true`，图片/音频/PDF/文本资源经 `POST /v1/assets` 上传后进入 `options.images`/`options.files`；
- 左侧栏卡片只展示所选连接的额度，额度面板只展示额度；标题栏齿轮（`headerActions` 的 `settings` 图标，`openSettings: true`）打开设置页，SmartRouter 表单来源（`new-session`）在统一「新对话」中与 Host 共用表单和底部主操作，选择连接/对话类型/项目并新建会话；会话的模型、思考强度、权限模式选项会随 `chat.send` 发送；`/compact` 由适配器在 `session/new`/`session/resume`/`session/load` 的结果中返回；
- 主题色为陶土色（连接栏图标、侧栏卡片与面板 `accent`）。

关联会话不会立即启动 Harness，首次发送消息或切换会话选项时才按需恢复 SmartRouter 原生会话。限制（同一时间只连接一个 SmartRouter 网关、自动镜像/新建关联会话仅本机 Host、旧版本在其他 Host 手动新建的会话可被收编、外部新消息按刷新/轮询/回合结束同步、已归档会话无法查看/恢复、ACP 模式与 A 侧 bridge MCP 不适用、协议版本依赖、`supportsOnlyA: false`、`creatable: false`、`engines` 为 `>=0.1.0-beta.7` 等）、已接入与仍不支持的接口清单、验收步骤见 [smartrouter.md](smartrouter.md)。

### 4.11 官方 Harness 插件

Host 0.5.0 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`；DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid 共 16 个 Harness 都由插件市场里的官方 Harness 插件贡献。源码在独立市场仓库 `acp-remote-extensions/plugins/official-harness-*`；Beta13 发布时 `official.harness-codex` 为 `0.4.1`，其余 14 个插件为 `0.4.0`，`official.harness-dsh` 为 `0.7.0`，均要求 `engines.acpRemote: ">=0.1.0-beta.13"`（引导式认证需要 Beta13 的 `setup.auth` 渲染与 Host `harnessAuth`）：

| 插件 | 版本 | `id` / `kind` | 启动命令与参数 | onlyA |
| --- | --- | --- | --- | --- |
| `official.harness-dsh` | `0.7.0` | `dsh` | 随插件打包的 `adapter.mjs` 启动 `dsh --profile acp --patch <bridge>`（内置增强 ACP 桥；仍可透传 `--patch`） | `supportsOnlyA: true`；`onlyA.args: ["--patch", "$HOME/.acp-remote/patches/only-a.yml"]` |
| `official.harness-codex` | `0.4.1` | `codex` | `codex-acp` | 否（`supportsOnlyA: false`） |
| `official.harness-claude` | `0.4.0` | `claude` | `claude-agent-acp` | 否 |
| `official.harness-antigravity` | `0.4.0` | `antigravity` | `agy acp --app-data-dir appdata --disable-telemetry` | 否 |
| `official.harness-gemini` | `0.4.0` | `gemini` | `gemini --acp` | 否 |
| `official.harness-qwen` | `0.4.0` | `qwen` | `qwen --acp` | 否 |
| `official.harness-kimi` | `0.4.0` | `kimi` | `kimi acp` | 否 |
| `official.harness-opencode` | `0.4.0` | `opencode` | `opencode acp` | 否 |
| `official.harness-cursor` | `0.4.0` | `cursor` | `cursor-agent acp` | 否 |
| `official.harness-copilot` | `0.4.0` | `copilot` | `copilot --acp` | 否 |
| `official.harness-kiro` | `0.4.0` | `kiro` | `kiro-cli acp` | 否 |
| `official.harness-goose` | `0.4.0` | `goose` | `goose acp` | 否 |
| `official.harness-cline` | `0.4.0` | `cline` | `cline --acp` | 否 |
| `official.harness-auggie` | `0.4.0` | `auggie` | `auggie --acp` | 否 |
| `official.harness-mistral-vibe` | `0.4.0` | `mistral-vibe` | `vibe-acp` | 否 |
| `official.harness-factory-droid` | `0.4.0` | `factory-droid` | `droid exec --output-format acp-daemon` | 否 |

- 除 `official.harness-dsh` 外，其余 15 个插件通过 `ctx.harnesses.register` 贡献命令型 Harness（不携带 ACP 适配器文件），插件提供 Harness 描述符和托管安装元数据。官方 Harness 可以在描述符中声明 ACP Remote 的托管运行环境，系统 PATH 作为兼容模式保留，设置页可以选择 `auto`、`system` 或 `managed`。`auto` 仍用于兼容未升级的插件描述符。`official.harness-dsh` 是携带 `adapter.files` 的适配器型 Harness：内置 `adapter.mjs`、`bridge.mjs`、`auth.mjs`、`dsh-loader.mjs`、`version.mjs`，由 Host 用托管或系统 Node 启动，再以 `--patch` 把增强 ACP 桥挂到 stock `dsh --profile acp` 上。每个会话拥有客户端管理的 Harness Profile，Profile 按 Host、插件、Harness 和 provider/model 路由隔离，Codex 使用独立 `CODEX_HOME`，DSH 使用独立 `DSH_HOME`。Beta13 起 Host 0.8.0 在创建新的隔离 Profile 时会从 Host 用户已有的 `~/.codex/config.toml` 与 `~/.dsh/profiles/acp/cordis.patch.yml` 播种非凭据配置（不覆盖 Profile 已有文件；空模板 DSH patch 会被替换），因此自托管 provider 配置无需手工复制，自托管 Codex 也不会再因为空 `CODEX_HOME` 而报 `Authentication required`。Codex `auth.json` 与 DSH `.credentials.yaml` 改由 Host 共享凭据作用域 `~/.acp-remote/credentials/<digest>/` 管理并由各 Profile 链接使用（见下一条），不再每个路由 Profile 各自复制；显式 `CODEX_HOME`/`DSH_HOME` 仍优先且不参与共享凭据管理。Profile 方案和当前实现状态见 [托管 Harness 与隔离 Profile 架构决策](DECISION-2026-12-31-managed-harness-profiles.md)。0.5.0 起增强桥在 `agentCapabilities._meta["acp-remote.continuation"]` 声明原生上游继续能力：收到空 ACP 提示时按 DSH 原生语义继续上一轮可恢复的模型错误或被连接中断的回合，不新增“继续”用户消息；无法原生继续时返回 `-32010`，配合 Host `0.7.0+` 的 `session.continue` / `sessionContinue` 使用（见 [protocol.md](protocol.md) §4.10.1）。增强桥还会把 DSH 的 `compaction/summary` / `compaction/end` 投影为带 `_meta["acp-remote.compaction"]` 的 `agent_message_chunk`（保留原可读文本），包括手动 `/compact` 与自动压缩，供客户端显示为压缩提示卡片（见 [protocol.md](protocol.md) §2.2）。其余命令型 Harness 不需要改适配器：Host `0.7.0+` 的 `session.continue` 会在它们未声明原生继续时，把客户端随请求发来的继续指令（本地化文本“继续”）发送在中断历史之后，让模型从停下的位置继续（不重放原始用户提示词或附件，也不新增本地“继续”消息）；同一中断链只发送一次这条指令，后续继续只尝试原生继续；旧 Host 或无法继续时才退回发送简短的“继续”。所有官方 Harness 插件的「Harness 设置」页可查看安装说明、触发一键安装、配置引导式认证（`setup.auth`）或按 Host 覆盖参数/环境变量（见 §4.12）。首次连接本机 Host 时，客户端还会按插件的 `detection` 元数据自动安装命中的官方插件和缺失的 npm 适配器：`plugin.json` 中 `detection: { commands: [...], autoInstall: true }` 会进入市场索引；`commands` 是用于扫描本机 PATH（POSIX 上回退登录 shell）的 Harness/基础 CLI 命令名，例如 Codex 为 `["codex-acp", "codex"]`、Claude 为 `["claude-agent-acp", "claude"]`、DSH 为 `["dsh"]`。插件安装后，Host 若有该 Harness 但命令不可用（命令型无命令；适配器型设置页依赖缺失导致版本探测为空），控制器会对 `setup.install` 中必装且带 `packages` 的组件调用 `harness.install`；每个插件版本的同一组件在 24 小时内最多自动尝试一次（记录在客户端 `state.json` 的 `harnessAutoInstall`），手动一键安装不受此限制。自动扫描只针对本机 Host。
- `official.harness-codex` 0.4.1 的认证方式：按顺序提供「ChatGPT 订阅登录（浏览器，推荐）」（`login-browser`，`codex login`，`loopback: true`、`needsInput: false`、`recommended: true`；Host 启动本地登录服务并给出授权链接，浏览器授权后自动回调完成登录，无需复制验证码；远程 Host 临时建立本地 SSH 回调端口转发，本地回调端口不可用时提示改用设备码登录）、「ChatGPT 订阅登录（设备码，备用）」（`login`，`codex login --device-auth`，`needsInput: false`；输出验证链接和一次性验证码，解析验证码并支持一键复制，在任意设备打开链接并输入验证码即可，不需要浏览器或端口转发）、API Key（`CODEX_API_KEY`，保存时通过 `codex login --with-api-key` 写入共享凭据作用域，移除时运行 `codex logout`）与复用 Host 登录/自托管配置（沿用 Host `~/.codex/config.toml` 非凭据配置，并通过共享凭据作用域复用 `auth.json` 登录凭据，而不是为每个隔离 Profile 单独复制凭据）。认证方式、登录凭据同步与共享凭据作用域细节见 §4.12.1、§4.12.2 及上方共享凭据作用域说明。
- 官方 Harness 插件都提供 `setup` 元数据：npm 包型组件会安装到 Host 托管目录，脚本型组件会执行插件声明的官方安装命令。Codex / Claude 的 ACP 适配器包自带兼容的 Codex / Claude 运行时，其余 CLI 内置 ACP。`setup.docs`、`setup.envHint` 与 `setup.envTemplate` 用于引导，声明了 `packages` 或安装命令的组件会参与一键安装和自动安装计划。
- 所有官方 Harness 插件都声明 `versionArgs: ["--version"]`；DSH 的适配器 `--version` 从已安装的 `@deepseek-ai/dsh` 读取版本，CLI 缺失时静默失败（Host 记为 `null` 以触发安装引导）；其启动器会用 `--patch` 挂载内置桥接，并透传插件/onlyA 的额外 `--patch`。命令型 Harness 在 `--version` 不可用时回退读取已安装包的 `package.json` 版本。
- `official.harness-auggie` 在描述符 `env` 中设置 `AUGMENT_DISABLE_AUTO_UPDATE=1`；`official.harness-factory-droid` 设置 `DROID_DISABLE_AUTO_UPDATE=true` 与 `FACTORY_DROID_AUTO_UPDATE_ENABLED=false`，用于关闭自动更新（这些值会明文写入 Host 注册表，不含密钥）。
- `onlyA` 语义：Host 在仅 A 会话启动前确保 `~/.acp-remote/patches/only-a.yml` 存在，并展开 `onlyA.args` 里的 `$HOME` / `${HOME}`；Host 不再按 `kind: "dsh"` 特判，也不会自动追加 `--patch`。`official.harness-dsh` 通过 `onlyA.args` 显式引用该文件（见 §4.9.4）；Host 不会把 patch 内容搬进插件。其余 15 个官方 Harness 插件均为 `supportsOnlyA: false`，选“仅 A 环境”时会明确报错。
- 迁移前后差异：
  - **之前**：Host 内置 `codex` / `claude` / `antigravity`，`dsh` 曾由 Host 内置并在仅 A 时自动追加 `--patch`；`~/.acp-remote/harnesses.json` 可注册自定义 Harness。
  - **之后**：Host 不再内置任何 Harness，也不再读取 `harnesses.json`；所有条目经 `harness.sync` 注册并以 `source: "plugin"` 出现。`id`/`kind` 只需在本次同步内唯一（跨插件重复仍会被拒绝）。
- **兼容性**：ACP Remote `0.1.0-beta.1` 及更早版本在插件市场里会看到这些条目为“不兼容”并拒绝安装；Host 0.5.0 以下不再支持新的 Harness 同步约定（见 §4.9.6）。
- **升级注意**：升级到 Harness 全面插件化的版本后，已有对话会因找不到 Harness 而被阻塞/标记为无法继续；本版在首次连接本机 Host 时会自动扫描本机 Harness 并安装检出的官方插件，远程 Host 则需用户在「设置 → 插件 → 插件市场」安装并启用对应 Harness 插件。启用后同 `id`/`kind` 的已有会话继续可用。升级到带 Harness 设置页的新版后，已安装的旧版插件（0.1.0/0.2.0）仍可使用，但没有安装引导；在插件市场更新到新版（`official.harness-dsh` 0.5.0，其余官方 Harness 插件 0.2.x）后即可在设置页看到安装与启动设置。`official.harness-dsh` 0.5.0 复用用户现有 `~/.dsh` profile 与 `sessions` 目录，已有会话仍可通过 `session/resume` 继续。

测试：`tests/harness-market.test.mjs`（原名 `harness-dsh-market.test.mjs`）从已构建市场安装官方 Harness 插件（`official.harness-*`，见 §4.11），覆盖 Beta13 下列表兼容、安装、插件 active、贡献元数据、本机 Host 发现 `source: "plugin"` 的 Harness，以及旧版本下标记不兼容并拒绝安装；`tests/harness-plugins.test.mjs` 覆盖插件运行时、跨插件冲突、`$HOME` 展开、Host patch 文件写出、密钥映射、同步与停用清理；`tests/harness-setup.test.mjs` 覆盖 `setup` 校验、设置页渲染、按 Host 覆盖与持久化，以及通过假 npm 的 `harness.install` 端到端；`tests/harness-auth-settings.test.mjs` 等认证设置与回环隧道测试覆盖 `setup.auth` 校验（含 `loopback`/`needsInput` 与浏览器/设备码登录方式）、API Key 保存/清除、登录任务输出/URL 动作/验证码解析与一键复制/回填/取消、远程 Host 临时 SSH 本地回调端口转发与失败提示回退设备码，以及 Host 能力门控；`tests/harness-profile-seed.test.mjs` 覆盖 Codex/DSH 隔离 Profile 的 Host 非凭据配置播种；`tests/host-credential-scope.test.mjs` 覆盖 Host 共享凭据作用域目录与 canonical 权限、Profile 符号链接/copy 回退与重链、按 mtime 从 canonical/Host/旧 Profile 首次播种与迁移、同 mtime 保留、内容相同不重写、登录/provision 同步、登出（含令牌失效自动 logout）清空且不从旧 Host 文件复活、显式 `CODEX_HOME`/`DSH_HOME` 不参与以及 DSH 显式 `DEEPSEEK_API_KEY` 优先；`tests/codex-credential-scope.test.mjs` 覆盖 Codex `auth.json` canonical 同步、新建模型路由 Profile 复用最新登录、会话内 `/logout`/令牌失效清理，以及「Harness 登录 + 新会话/切换模型后发送消息」的模拟闭环（登录后新路由 Profile 可发送消息，登出后返回认证错误与可读提示）；`tests/host-auth.test.mjs` 覆盖 Host `harness.auth*` 流式输出、脱敏、stdin、取消、失败与 Profile 环境；`tests/host-selection-memory.test.mjs` 覆盖上次选择的 Host 记忆；`tests/config-options.test.mjs`、`tests/model-capabilities.test.mjs` 覆盖模型/思考强度同步与模型级多模态附件校验；`tests/harness-auto-setup.test.mjs` 覆盖市场 `detection` 归一化、本机命令扫描、自动安装对应插件与缺失 ACP 适配器，以及重复运行不重复安装。市场构建缺失时相关测试会跳过。

凭据作用域测试说明：默认 CI 使用 mock Harness/本机 Host 覆盖「Harness 登录 + 新会话/切换模型后发送消息」的模拟闭环——先通过 `harness.auth` 完成一次引导式登录或 API Key provision，再新建会话或切换模型创建同一凭据作用域下的新路由 Profile，确认其凭据链接到同一个 canonical 并能发送消息；随后触发登出，确认 canonical 与同作用域 Profile 凭据被清理，后续发送返回认证错误与可读提示。Codex 浏览器登录的回环回调、远程 Host 临时 SSH 本地回调端口转发、本地回调端口不可用时的设备码回退提示，以及设备码验证码解析与一键复制动作由认证设置与回环隧道测试覆盖；真实浏览器授权步骤仍需在 Live Smoke 中人工确认，验证本机/远程回调与设备码备用路径。真实 Harness Live Smoke 属于可选的人工/秘密注入发布门禁，不进入默认 CI：建议在发布前以人工执行或通过 Secrets 注入凭据的独立工作流，对 Codex、DSH 分别完成真实登录（或 provision）→ 新建会话 → 切换模型/新建路由 Profile → 发送消息 → 登出（含 Codex 会话内 `/logout`）→ 确认同作用域 Profile 凭据被清理且后续请求提示认证错误；凭据只从受控 Secret/环境注入，不写入仓库、CI 缓存或日志。详见 [AGENT/testing.md](../AGENT/testing.md) 与 [protocol.md](protocol.md) §4.4.1、§4.9。

### 4.12 Harness 安装引导、启动设置与认证（Host 0.6.0；认证任务需 Host 0.8.0 / Beta13）

Harness 插件负责“桥接”到某个 CLI/ACP 适配器（适配器型 Harness 也可随插件携带自己的 Node 适配器文件）。为了让用户不必手工查命令、改插件源码，核心为命令型 Harness，以及声明了 `setup` 的适配器型 Harness，提供一个由插件 `setup` 元数据驱动的统一设置页，并支持按 Host 覆盖启动参数与引导式认证。相关实现：`electron/lib/plugins.mjs` 的 `normalizeHarnessSetup` / `harnessSettingsContext`；`electron/lib/controller.mjs` 的 `renderHarnessSettings` / `harnessSettingsAction` / `harnessEnvForConversation`；`electron/lib/harness-auto-setup.mjs` 的 `planHarnessAutoInstall`；Host 的 `harness.install`、`harness.auth*`、隔离 Profile 非凭据配置播种、共享凭据作用域（`~/.acp-remote/credentials/<digest>/`、`credentialRef` 链接与登录/登出同步）与托管 PATH；渲染层 `PluginPanelView` 的 `textarea`、`openUrl` 与 `autoRefreshMs` 静默轮询支持。

#### 4.12.1 `setup` 元数据

`setup` 是可选的、仅客户端使用的字段，不会写入 Host 注册表。结构：

```js
setup: {
  docs: "https://example.com/install", // 可选，http(s) 安装/使用文档
  envHint: "可设置 CODEX_HOME 等非密钥变量；不要填写密钥。", // 可选
  install: [
    {
      id: "codex-acp", // 必填，组件内唯一；[A-Za-z0-9][A-Za-z0-9._-]{0,63}
      label: "Codex ACP 适配器（codex-acp）", // 必填，≤120 字符
      description: "通过 npm 安装……", // 可选，≤500 字符
      required: true, // 可选，默认 true
      minVersion: "2.17.0", // 可选，要求的 Harness/ACP 适配器最低版本（精确 semver）
      command: "curl -fsSL https://example.com/install.sh | bash", // 可选，POSIX 手动命令
      windowsCommand: "irm https://example.com/install.ps1 | iex", // 可选，Windows 手动命令
      packages: ["@agentclientprotocol/codex-acp"], // 可选，1..8 个 npm 包 spec；非空时提供一键安装
    },
  ],
  auth: {
    methods: [
      {
        id: "login-browser", // 唯一；[A-Za-z0-9][A-Za-z0-9._-]{0,63}
        kind: "login", // login：在 Host 上运行登录命令
        label: "ChatGPT 订阅登录（浏览器，推荐）", // ≤120 字符
        description: "在 Host 上启动本地登录服务，浏览器授权后自动回调完成登录", // ≤500 字符
        command: "codex", // Host 上解析的可执行命令，不经 shell
        args: ["login"], // 可选，≤16 项，每项 ≤1000 字符
        loopback: true, // 可选，默认 false；Host 启动本地登录/回调服务，远程 Host 临时建立本地 SSH 回调端口转发
        needsInput: false, // 可选，默认 true；false 表示登录过程无需在界面手动输入
        recommended: true, // 可选，推荐方式
      },
      {
        id: "login",
        kind: "login",
        label: "ChatGPT 订阅登录（设备码，备用）",
        description: "打开链接并输入一次性验证码，不需要浏览器或端口转发",
        command: "codex",
        args: ["login", "--device-auth"],
        needsInput: false,
      },
      {
        id: "api-key",
        kind: "api-key", // api-key：加密保存并注入环境变量
        label: "API Key",
        description: "使用 OpenAI API Key",
        env: "CODEX_API_KEY", // 注入的环境变量名，同一 Harness 内唯一
        secretKey: "codexApiKey", // 插件密钥库中的密钥名
        placeholder: "sk-...", // 可选，≤200 字符
        provision: { // 可选：保存密钥时在 Host 上执行（wait 模式，stdin: "secret" 传入密钥）
          command: "codex",
          args: ["login", "--with-api-key"],
          stdin: "secret",
        },
        deprovision: { // 可选：移除密钥时在 Host 上执行
          command: "codex",
          args: ["logout"],
        },
      },
      {
        id: "host",
        kind: "host", // host：说明如何复用 Host 已有登录/自托管配置
        label: "复用 Host 登录 / 自托管配置",
        description: "复用 Host 上的 Codex CLI 登录/自托管配置；登录凭据由共享凭据作用域管理",
      },
    ],
  },
}
```

- 限制：`install` 最多 4 个组件；每个组件最多 8 个 npm 包；`minVersion` 可选，必须是 `x.y.z`（可带预发布/构建后缀）形式的语义化版本；`packages` 只接受 `pkg`、`@scope/pkg`、`pkg@version` / `@tag` 形式（版本可含常见 semver 范围字符 `^ ~ < > = *`；拒绝空格、shell 元字符、路径、URL、`--` 开头参数）；`docs` 与 `setup.auth.methods[].docs` 必须是 http(s) URL。`setup.auth.methods` 最多 8 项，`id` 唯一；`kind` 只能是 `api-key`、`login`、`host`；`api-key` 必须有合法的 `env`、`secretKey`（且 `env` 不重复）；`login` 必须有非空 `command`，可选 `args`（≤16 项，都不含 NUL/CR/LF）、`loopback`（布尔，默认 `false`）、`needsInput`（布尔，默认 `true`）与 `recommended`（布尔）；`description` ≤500 字符，`label` ≤120 字符。违规的 `setup` 会让整个 Harness 贡献被拒绝并记入 `harnessErrors`。客户端与 Host 的包 spec 规则保持一致。
- `login` 的 `loopback` 与 `needsInput` 语义：`loopback: true` 表示登录命令在 Host 上启动本地登录/回调服务，浏览器完成授权后自动回调结束登录，无需复制验证码；远程 Host 会由 SSH 连接临时建立本地回调端口转发把浏览器回调送到 Host。若本地回调端口不可用或端口转发失败，界面提示改用设备码等备用登录方式。`needsInput: false` 表示登录过程中不需要界面显示手动输入/回填表单（浏览器自动回调或设备码轮询由 Host 命令自行推进）；默认 `true` 时保留验证码/确认文本输入表单。设备码登录会从输出中解析一次性验证码并提供一键复制动作。Codex 0.4.1 同时声明推荐的 `login-browser`（`codex login`）与备用的 `login`（`codex login --device-auth`）。
- `api-key` 方法可选声明 `provision` 与 `deprovision`（`{ command, args?, stdin? }`，命令字段规则与 `login` 相同；`provision.stdin` 只能是 `"secret"`，`deprovision` 不接受 `stdin`）。保存 API Key 时控制器先以 `wait` 模式在目标 Host 上运行 `provision`：若 `stdin: "secret"` 则把密钥经 stdin 传入，Host 清理/脱敏输出后返回结果；只有成功才把密钥写入插件密钥库。移除 API Key 时先运行 `deprovision`，成功后再删除本地密钥。Codex 使用这一机制通过 `codex login --with-api-key` 把凭据写入该 Profile 链接的共享凭据作用域 canonical `auth.json`（成功后 Host 同步 canonical 并链接同作用域所有 Profile），通过 `codex logout` 清空 canonical 并移除同作用域所有 Profile 凭据；未声明该字段的 Harness 仍只把密钥注入环境变量。
- 组件可以同时有 `packages` 与 `command`：`packages` 用于一键安装，`command` / `windowsCommand` 会作为手动安装指引展示。没有 `packages` 时仅展示手动命令与文档。
- 未提供 `setup` 的命令型 Harness 仍会得到核心注入的「Harness 设置」页：可查看检测状态、填写自定义命令路径/参数/环境变量，但没有一键安装按钮。未提供 `setup` 的适配器型 Harness 不注入该页（仍由插件自己的设置处理）。
- 声明了 `setup` 的适配器型 Harness 会得到「Harness 设置」页：适配器始终可由 Host Node 启动，但若其 `setup.install` 声明了 npm 包而 `--version` 探测为空，则按 CLI 未就绪处理，显示缺失提示与一键安装按钮，并纳入本机 Host 自动安装计划；表单不提供命令路径覆盖，仅保留附加参数与环境变量。
- `setup.auth` 是 Beta13 新增的客户端认证引导元数据（不发给 Host）：官方 16 个 Harness 插件都声明了至少一个 `api-key` 方法与 `host` 方法，除 DSH、Gemini、Qwen（它们的订阅/账号登录需在 Host CLI 或会话内完成，`host` 方法会说明步骤）外，还声明了 `login` 命令。`api-key` 对应的密钥通过插件密钥库保存，并按 `env` 注入会话；不再要求这些环境变量必须配置才能启动会话（旧式未在 `setup.auth` 声明的 `secrets` 仍保持必填）。登录或 API Key provision 成功后，Host 将凭据同步回共享凭据作用域 canonical 并链接同作用域所有 Profile；登出（退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）清空 canonical 并移除同作用域 Profile 凭据；显式 `CODEX_HOME`/`DSH_HOME` 不参与共享凭据管理（见 §4.11）。

#### 4.12.2 设置页内容

「设置 → 插件」中，只要插件处于 active 且贡献了至少一个命令型 Harness，或至少一个声明了 `setup` 的适配器型 Harness，就会在插件设置里出现「Harness 设置」页（未声明 `setup` 的适配器型 Harness 不注入该页，仍由插件自己的设置处理）。设置页：

- 多 Host / 多 Harness 时提供顶部选择器；默认使用上次为新建会话或 Harness 设置选择过的 Host（`lastHostProfileId`），没有记录时回退到当前 active Host，再回退到第一个 Host；Harness 默认取该插件的第一个可配置 Harness。切换 Host 会记住该选择。
- 显示目标 Host 的在线状态、默认命令与参数、Host 解析到的命令路径/版本/可用性、当前是否使用自定义启动设置，以及托管安装目录 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>`。
- Host 离线时仍可保存启动设置，但不会显示安装/重新检测；Host 未同步该 Harness 或命令缺失时给出对应提示。
- 列出 `setup.install` 组件、描述、必装/可选、手动安装命令；Host 在线、支持一键安装且当前命令缺失时给出「安装 <组件>」按钮，并在 `setup.docs` 存在时给出「安装文档」按钮（通过系统浏览器打开）。如果用户填写了自定义 `command` 覆盖且该命令找不到，则不显示一键安装（安装默认包无法修复自定义路径），改为提示修正路径或恢复默认设置。
- 存在 `setup.auth` 时显示「认证」区域：列出各认证方式及状态（已配置 API Key / 尚未开始 / 正在登录 / 已登录 / 登录失败 / 已取消 / Host 登录配置可用）。API Key 方式提供密码表单（保存/替换/移除，提示将注入的 `env`）；登录方式提供「登录 / 重新登录」按钮（`recommended: true` 的浏览器登录优先展示），点击后由 Host 执行插件声明的命令，页面按 `autoRefreshMs` 轮询并实时显示去 ANSI、脱敏后的输出；输出中出现 http(s) 链接时显示「打开登录页面」按钮；`loopback: true` 的登录方式（如 Codex 浏览器登录）会在 Host 上启动本地登录服务并在浏览器授权后自动回调完成登录，远程 Host 由 SSH 连接临时建立本地回调端口转发，无需复制验证码；若本地回调端口不可用或端口转发失败，界面提示改用设备码等备用方式。设备码登录的输出会解析一次性验证码并提供一键复制按钮；`needsInput: false` 的方法不显示手动输入表单，`needsInput: true`（默认）时登录进行中显示「取消登录」与验证码/确认文本输入表单（`auth-input`），完成后提示点击「检查健康状态」。`host` 方式说明如何复用 Host 已有的 CLI 登录和自托管配置（Codex/DSH 的非凭据配置播种与共享凭据作用域见 §4.11）。凭据缺失或尚未配置时显示引导提示，以及「下一步」行（先完成安装，再认证，最后运行健康检查并新建会话选择模型）。
- 提供启动设置表单：命令路径（仅命令型 Harness；可填命令名或可执行文件的完整路径；Host 解析时展开 `$HOME` / `${HOME}` / 前导 `~/`，目录或没有执行权限的文件会被判为不可用并给出原因）、附加参数（每行一个，追加在默认参数之后）、环境变量（每行 `KEY=value`，`#` 注释；值原样传给 Harness，不展开 `$HOME` 等 shell 变量）。环境变量框提供通用示例模板，插件可以通过 `envTemplate` 提供自己的模板，用户也可以点击「插入模板」。启动设置整体明文保存在客户端 `state.json` 与 Host 注册表；界面明确提示不要填写 API Key/Token，密钥应使用 Harness 凭据表单或 Host 的 `~/.acp-remote/env`。

#### 4.12.3 按 Host 的启动覆盖

- 覆盖保存在客户端 `state.json` 的 `harnessSettings`：`profileId → pluginId → harnessId → { command?, args?, env? }`，按 Host 隔离；不修改插件贡献本身，也不影响其他 Host。
- 每次 `harness.sync` 前，控制器把对应 Host 的覆盖合并进该 Host 的描述符：`command` 替换（仅命令型）、`args` 追加在默认参数之后、`env` 与插件 `env` 合并（覆盖同名键），然后随全量同步发送。Host 仍按原逻辑校验并落盘到 `plugin-harnesses.json`。
- 保存时会校验：命令 ≤1000 字符且不含 NUL/CR/LF；附加参数与插件默认参数合计 ≤64 项、每项 ≤1000 字符；环境变量与默认 env 合计 ≤100 项、键匹配 `^[A-Za-z_][A-Za-z0-9_]*$`、值 ≤4000 字符、不允许重复键。校验失败不修改状态。
- 保存/重置后立即向该 Host 同步；若同步失败（例如旧 Host 拒绝、命令无效等），会回滚到之前的覆盖并再次同步，避免一个错误设置影响该 Host 上其他 Harness。
- 覆盖只影响新启动/恢复的 Harness 进程；运行中的会话环境不会热更新。清空字段并保存或点击「恢复默认设置」会移除对应覆盖。
- 覆盖的权威副本在客户端 `state.json`，Host 只保留最近一次 `harness.sync` 合并后的描述符；更换客户端或同一 Host 被另一客户端同步时会以那次同步为准（与插件 Harness 贡献本身的全量同步语义一致）。

#### 4.12.4 一键安装与托管目录

- Host 0.6.0 新增 `harness.install` RPC 与 `capabilities.harnessInstall: true`（协议仍为 2；详见 [protocol.md](protocol.md)）。控制器仅在目标 Host 在线且声明该能力时显示并调用一键安装，客户端超时 11 分钟；Host 内部 npm 超时 10 分钟。
- 安装目标为 `<Host 用户主目录>/.acp-remote/harness-tools/<pluginId>/<harnessId>/`；Host 执行 `npm install --prefix <dir> --no-audit --no-fund --loglevel=error <packages...>`，不经过 shell，包名在控制器与 Host 两侧校验。安装成功后刷新托管 PATH 并清空 Harness 发现缓存；随后控制器调用 `harness.list` 重新探测。
- Host 启动时、`harness.install` 成功后以及 `harness.list` 刷新时，会把**当前 `plugin-harnesses.json` 中仍存在的 Harness** 对应的托管 `node_modules/.bin` 前插到 Host 的 `PATH`；Harness 进程继承该 `PATH`，因此新命令可直接启动与探测版本。托管的 `.bin` 优先级高于系统 PATH 中同名命令。插件停用/卸载后，对应目录不再前插到 `PATH`，但磁盘文件保留（可手动删除 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/` 清理）；重新启用且 Harness 重新同步后会再次生效。
- 一键安装会执行 npm 包安装脚本并运行第三方代码；普通手动安装/启用插件不会触发任何安装，但首次连接本机 Host 时，自动检测命中的官方 Harness 插件会自动安装，并对其 `setup.install` 中必装且带 `packages` 的组件调用 `harness.install`（失败后同一插件版本在 24 小时内不重复自动尝试，见 §4.11）。配置可信的插件市场来源仍然重要。首次安装失败时 Host 会删除本次新建的托管目录；已有安装的更新失败时保留原目录（npm 可能已部分更新），错误信息包含 npm 输出尾部（去 ANSI、截断）。再次安装会复用同一目录。
- 插件从市场升级时，控制器会在完成 `harness.sync` 后检查每个在线且支持 `harness.install` 的 Host 上该插件贡献的 Harness 版本：若组件 `minVersion` 或带版本的 `packages` 要求未满足、命令/版本缺失，或 `packages` 未固定版本（插件升级可能依赖更新的 ACP 适配器），会通过 `harness.install` 自动刷新托管目录并重新探测版本；已满足版本要求的组件不会重复安装，用户填写了自定义命令覆盖的 Harness 会跳过，失败会记录到插件日志。首次连接本机 Host 的自动引导同样会检查 `minVersion` 与带版本包的要求。远程 Host 仍只有用户显式点击一键安装，或在插件升级时随上述自动刷新更新。
- npm 子进程使用最小化环境：`~/.acp-remote/env` 中只有基础/代理/CA/`npm_config_*` 等允许项会转发，密钥类变量不会传入；错误尾部会按 env 文件值和密钥变量值脱敏后再截断。包内安装脚本仍可读取被允许转发的基础环境与 Host 的 `~/.npmrc`，因此一键安装仍只应针对信任的官方包。
- Cursor、Kiro 等没有官方 npm 包的 Harness 只提供文档与手动安装指引；用户也可以手动安装任意 CLI，然后在设置页填写完整命令路径（例如 `~/.local/bin/agent`），无需放进托管目录。托管目录由 ACP Remote 管理，卸载/清理时可直接删除对应子目录。
- 安装只提供 CLI/ACP 适配器，不代替登录或订阅授权。需要密钥的 Harness 通过 `setup.auth`（或旧式 `secrets` 映射）声明凭据字段，Harness 设置页提供加密保存入口与引导式登录入口。缺少凭据时，会话错误卡片提供「配置 Harness 凭据」按钮；认证错误（含 Codex 访问令牌无法刷新、刷新令牌被撤销/过期等）会归类为「认证错误」并给出指向 Harness 设置的可读修正提示。Host 的 `~/.acp-remote/env` 仍可作为兼容方式使用。需要密钥的 Harness 不要把 API Key 填进启动设置、`envHint` 或 `envTemplate`。Beta13 的登录任务 RPC、共享凭据作用域与安全限制见 [protocol.md](protocol.md) §4.4.1、§4.9。

### 4.13 主题插件

主题插件通过 `ctx.themes.register(contribution)` 声明一个**主题包**（theme pack）：一个命名集合，内含 1–8 个具体主题；每个主题指定 `mode: "light" | "dark"` 和一组设计 token 的颜色。设置 → 外观中的“配色主题”按主题包选择，应用根据当前浅色/深色模式自动使用对应变体；主题包缺少当前模式的变体时回退到它的第一个变体；插件停用、卸载、加载失败或宿主崩溃时主题贡献被清空，界面回退到内置主题。

```js
export default function activate(ctx) {
  ctx.themes.register({
    id: "new-year",
    name: "过年主题色",
    description: "朱红与鎏金的春节配色",
    themes: [
      {
        id: "light",
        name: "浅色",
        mode: "light",
        colors: { background: "#fdf7f2", foreground: "#3a1f1a", primary: "#c62828" },
      },
      {
        id: "dark",
        name: "深色",
        mode: "dark",
        colors: { background: "#1b1211", foreground: "#f7e8d9", primary: "#cc3338" },
      },
    ],
  });
}
```

- 贡献字段：`id`（主题包 id，`THEME_ID_RE`）、`name`（必填）、`description`（可选）、`themes`（非空数组）。每个主题有 `id`、`mode`、可选 `name` 与 `colors`；同一个主题包内每个 `mode` 最多一个主题，主题 id 不可重复。单个插件最多 8 个主题包；`register` 在数据无效时抛错，插件加载失败并显示具体字段。
- 可覆盖的 token 是 `src/styles.css` 的语义设计变量：`background`、`foreground`、`card`、`card-foreground`、`muted`、`muted-foreground`、`border`、`border-strong`、`primary`、`primary-foreground`、`accent`、`accent-foreground`、`sidebar`、`sidebar-foreground`、`sidebar-accent`、`ring`、`destructive`、`ok`、`warn`、`info`、`violet`、`plugin-accent-lightness`、`shadow-sm`/`shadow-md`/`shadow-lg`、`overlay`、`commit-bar`，以及新增的 `selection`、`link`、`user-bubble`、`code-background`、`code-keyword`/`code-string`/`code-number`/`code-function`/`code-comment`/`code-meta`/`code-addition`/`code-deletion`。完整顺序以 `electron/lib/theme-protocol.mjs` 的 `THEME_TOKENS` 为准；未提供的 token 使用内置默认值。
- 颜色值是 CSS 值（`#rgb`、`oklch(...)`、`rgb(... / ...)`、颜色混合或阴影表达式均可），最长 200 字符；校验拒绝控制字符、`;`、`{}`、`url(` 与 `expression(`。主题是纯数据，不执行插件代码，不打开任意样式表。
- 渲染层从快照读取已启用且 active 插件的 `plugin.themes`，过滤后只把白名单 token 通过 `document.documentElement.style.setProperty("--token", value)` 写入根元素；选择保存在 localStorage 的 `acp-remote-color-theme`，键为 `<plugin id>::<theme pack id>`。切换浅色/深色时会自动切换变体，不重新下载或重启插件。
- 宿主在 `ready` 中返回 `themes`，运行期通过 `ctx.themes.register` 的取消函数动态增删时发送 `op: "themes"`；插件管理器再次校验并写入 `plugin.themes`，随后通过状态快照通知界面。设置 → 插件卡片会显示“贡献的主题：…”。
- 官方主题插件：`official.theme-common`（常用配色，8 个主题包：Solarized、Catppuccin、Nord、Dracula、GitHub、Gruvbox、Tokyo Night、One Dark）、`official.theme-dsh`、`official.theme-codex`、`official.theme-new-year` 与 `official.theme-smartrouter`，均提供浅色与深色主题，要求 ACP Remote `>=0.1.0-beta.4`。

测试：`tests/plugins.test.mjs` 覆盖主题贡献的注册、列表与无效数据导致插件加载失败；`tests/themes.test.mjs` 覆盖贡献校验、渲染层主题包收集/模式选择、token 白名单与根元素变量写入/清除。

### 4.14 桌宠插件：`official.desktop-pet`

桌宠通过 `ctx.pets.register({ id, title, description?, render(input), action(action, input) })` 贡献。宿主在 `ready` 中返回 `pets` 元数据，管理器把它们放进插件列表快照；渲染层只收集已启用且 active 插件的桌宠，按固定层（`z-index` 低于模态框）覆盖在窗口右下角，不占用普通布局。

- `render(input)` 返回 `{ title?, emoji?, image?, speech?, accent?, actions?: [{ id, label }], hidden? }`。`image` 必须是受限的 base64 image data URL（支持 png/jpeg/webp/gif/svg+xml，整串 ≤512 KiB）；非法图片被忽略并回退到 emoji、标题首字符或通用图标。`hidden: true` 时不显示。
- 桌宠可拖动并记住位置（localStorage 键包含插件 id 与宠物 id），多只宠物初始位置错开，窗口尺寸变化时重新约束位置。渲染层约每 10 秒刷新一次视图，也会在插件列表/状态、会话运行集合变化和互动动作完成后刷新。
- 点击宠物发送 `{ type: "pet", id: "pet" }`；点击 `actions` 按钮发送 `{ type: "action", id }`；动作结果返回后重新请求 `render`。每个插件最多贡献 8 个桌宠。
- 官方 `official.desktop-pet`（0.1.0，要求 `>=0.1.0-beta.6`）提供自绘的小橘猫及 5 套表情 SVG，监听 `turn.started`、`turn.completed`、`turn.failed`、`turn.cancelled`、`conversation.deleted` 切换工作/开心/难过/平静状态，并在闲置时轮换气泡；点击和“摸摸”“聊聊天”动作会在中英文界面下给出对应反馈。插件只读取自带资源，不联网、不写文件。

测试：`tests/plugins.test.mjs` 覆盖桌宠贡献校验、元数据、render/action 转发与停用清理；`tests/pet-ui.test.mjs` 覆盖图片/视图净化、位置保存与越界约束、收集规则；扩展市场仓库的 `tests/desktop-pet.test.mjs` 覆盖插件的事件与状态机。

### 4.15 定时任务插件：`official.schedule`

定时任务插件把 DSH Automation tasks 的“指令 + 运行时间 + 目标会话”能力做成声明式插件。插件使用 `ctx.storage` 持久化任务，使用 `ctx.effect` 管理 10 秒调度定时器，并通过 `ctx.conversations.create/send` 走核心正常的会话创建与发送路径；因此核心仍负责 Host 连接、Harness 可用性、工作区、权限及运行状态校验。

- 任务支持一次性时间与 5 段 cron（本地时区；`*`、列表、范围、步长、星期 0-7、英文月份/星期缩写；DOM 与 DOW 同时受限时按标准 OR 语义）；非法或永不命中的规则在保存时拒绝。
- 目标三种模式：已有会话直接发送；`reuse` 首次按模板会话 `create` 后保存并复用已创建会话；`new` 每次按模板会话 `create` 新会话再发送。创建新会话时标题为任务名或“任务名 · 月-日 时:分”。
- 任务字段、下一次运行时间、最近结果与最多 20 条运行历史持久化在插件的 `tasks` storage key；插件停用时定时器清理、任务不再执行。ACP Remote 运行期间调度；重启后一次性任务会补跑一次，周期任务只补跑最近一次错过的触发。同一任务不会重叠执行，失败写入历史后继续后续调度。
- 界面由侧栏摘要（启用任务数、运行中数量、下次运行）和面板式任务管理组成：任务列表/选中、新建、编辑、暂停/恢复、立即运行、删除（二次确认）以及运行记录；表单使用新增的 `select` 字段从 `ctx.conversations.list()` 选择目标/模板会话。
- 已知限制：ACP Remote 关闭期间不执行；目标 Host 未连接或目标会话正在运行时本次发送失败并记录，不排队；一次性任务失败后结束、不自动重试；cron 仅标准 5 段，不支持 `@daily` 宏、`?`、`L/W/#`。`ctx.storage` 单插件总量上限 1 MiB。
- 官方 `official.schedule`（0.1.3，要求 `>=0.1.0-beta.6`）实现以上能力；其插件测试覆盖 cron 计算、一次性/周期补跑、三种目标模式、失败续跑、暂停/恢复/编辑/删除、存储容错与面板/侧栏流程；核心侧 `tests/plugin-schedule-core.test.mjs` 覆盖存储隔离/限制/损坏文件、`create/send` 参数与状态隔离、超时映射及表单 `select`。

### 4.16 模型调用插件 API：`ctx.models.complete`

核心为需要模型能力的插件提供受控调用。调用 `ctx.models.complete({ conversationId, prompt, model?, harnessId? })` 时，核心在原会话的 Host 上启动一次性 ACP 会话（独立 Harness 进程），发送 `prompt`，收集助手文本后关闭会话并终止该进程。未传 `harnessId` 时使用会话所用 Harness；传入时改用同一 Host 上的对应 Harness（按 `id` 或 `kind` 匹配）。工作目录优先使用 Host 用户目录下的 `.acp-remote/title-session`，Host 未报告用户目录时沿用原会话工作目录。临时会话不会加入 ACP Remote 会话列表，也不会向原对话追加消息。A 侧工具桥接不启用，权限请求会被拒绝，提问会被取消。

- 默认模型：未传 `harnessId` 且未传 `model` 时优先使用原会话 `configOptions` 中的当前模型；新会话的该值就是工作区默认 Harness 的默认模型。传了 `harnessId` 但未传 `model` 时使用该 Harness 的默认模型。`model` 可传所选 Harness 暴露的模型选项值或名称；若 Harness 暴露了可选模型列表但其中没有该值，核心不会调用 `session.setOption` 写入不兼容的模型，而是继续使用临时会话的默认模型并通过返回值的 `warning` 说明（避免某些 Harness 接受未知模型 ID 后在 `session.prompt` 才报 `Internal error`）。设置失败时同样继续使用默认模型并返回 `warning`。
- 持久化边界：临时 Harness 会话不进入 ACP Remote 会话列表，进程会在调用结束时终止；但某些 Harness 可能在自身服务端持久化原生会话（例如 Codex 的会话文件或 SmartRouter 网关会话）。如果标题生成不应在某个 Harness 中留下原生会话，可以在插件设置中固定使用另一个 Harness（例如专用的本地/网关 Harness）与对应模型。
- 返回值：`{ ok: true, text, model?, warning?, harnessId, harnessKind }`；输入无效、Harness 不可用、会话不可见、超时或模型未返回文本时返回 `{ ok: false, error }`。提示词上限 120000 字符、模型 ID 上限 1000 字符、返回文本上限 100000 字符；单次等待模型回复最多 120 秒，插件宿主的核心调用上限为 300 秒。
- 边界：这是基于 Harness 的模型调用，不是统一的供应商/凭据服务；核心不保存供应商 Key，模型、提供方凭据与计费仍由 Harness 及 Host 的环境配置决定。临时调用目前没有单独的并发上限、费用统计或按插件授权，进入统一供应商阶段前仍需补上成本控制（§10）。

## 5. 插件类型与内核边界

| 类型 | 例子 | 形态 | 阶段 |
| --- | --- | --- | --- |
| 会话/事件插件 | 自动标题、通知、摘要、归档 | 事件订阅 + 核心动作/贡献点 | Phase 1（示例已有） |
| 主题插件 | 配色主题包（浅色/深色、代码高亮色） | `ctx.themes.register` + 声明式 token；渲染层只应用白名单变量 | Phase 1（本分支已支持，见 §4.13） |
| 桌宠插件 | 悬浮宠物、回合状态反馈 | `ctx.pets.register` + 声明式视图；渲染层负责悬浮、拖动与轮询 | Phase 1（本分支已支持，见 §4.14） |
| 自动化/定时任务插件 | Automation tasks、周期指令 | `ctx.storage` + 调度 + `ctx.conversations.create/send` | Phase 1（本分支已支持，见 §4.15） |
| 工具插件 | A 侧工具通过桥接 MCP 暴露给 Harness | 工具注册 | 后续 |
| Connection Provider | SSH、本机、其他接入方式 | 配置 Schema + 代码提供者 | Phase 2 |
| Workspace Provider | A 侧文件挂载、B 侧文件、同步 | 能力声明 + 代码提供者 | Phase 2 |
| Harness 插件（命令型 / 适配器包） | 官方 16 个 Harness 插件（DSH、Codex、Claude、Antigravity、Gemini CLI 等），以及适配器型 Harness（如 SmartRouter、内部 Agent） | `ctx.harnesses.register` + 适配器文件同步到 Host；`onlyA` 策略与密钥环境变量映射 | Phase 1（本分支已支持，见 §4.9、§4.11） |
| 统一供应商管理 | API Key、供应商、额度 | 高权限服务 + 各 Harness 适配器 | 单独阶段，见 §7 |
| UI 插件 | 左侧栏插件位、详情面板、消息渲染 | 先声明式；后续沙箱页面 | Phase 1 已有侧栏与面板，Phase 3 再做任意页面 |

内核不插件化：会话/消息日志与恢复、持久化与迁移、权限审批规则、状态同步、Host 协议客户端、插件运行时与信任管理、基础 UI 外壳。审批边界尤其不能交给插件直接改写。Harness 的发现、会话与进程管理仍在内核，但 Harness 描述符与 ACP 适配器包现在可以由插件贡献并同步到 Host（§4.9）；适配器运行在 Host 上，属于受信代码。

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
- ACP 有 `session/set_config_option`（以及 `config_option_update` 通知），但配置项由各 Agent 自己声明（常见如 model、reasoning effort），不是标准化的供应商/API Key 管理接口，也不是标准凭据协议。ACP Remote 把这些配置项透传到界面，并保留选项/choice 的描述、推荐值以及可选的模型级输入模态元数据（见 §4.12.2 与 `docs/sessions.md`），用于推理强度同步和按模型限制图片/音频/PDF 附件；标准 ACP 本身没有按模型声明多模态的字段，因此这属于 ACP Remote 的兼容扩展约定。
- 各个 Harness 的供应商和 Key 通常由自己的环境变量或配置文件管理：
  - Host 当前在启动时加载 `~/.acp-remote/env`（只补未设置的变量）；
  - 每个插件 Harness 可在描述符中配置 `env`（明文写入 Host 注册表，不应放密钥），或通过 `secrets` 映射注入环境变量；
  - Harness 进程启动时环境变量按优先级合并：Host 环境（含 `~/.acp-remote/env`） < `harness.env` < `onlyA.env`（仅 A 环境） < 会话级 `session.create.env`（见 §4.9.3），进程启动后环境不可变；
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
| 用户手动配置每个 Harness | 现状 | Host 的 `~/.acp-remote/env` 与插件 Harness 描述符的 `env` / `secrets` 已支持，但分散、无法统一管理 |

因此第一步最现实的实现是：**"新会话生效 + 切换时可选重启旧会话"**，并且必须按 Harness 做适配器。不能对外声称是 ACP 标准能力。

需要新增的扩展点（部分已落地，其余仍在后续）：

- 核心的 Provider/Credential 服务（或插件 API 的高权限命名空间）：保存供应商列表和密钥，操作注册表与错误信息；密钥使用系统安全存储（Electron `safeStorage`/keychain）或至少 0600 文件并明确警告，绝不写入 `state.json`、会话日志或事件 payload。**尚未实现**；本版只有按插件隔离的 `ctx.secrets` 存储与"密钥 → 环境变量"映射（见 §4.9.3）。
- Host 协议增量：`session.create` 的可选会话级 `env` 已实现（见 §4.9.3 与 `docs/protocol.md`）；`session.resume` 的环境覆盖、"应用后重启会话"的控制命令仍未实现；未知字段保持向后兼容。
- Harness 适配器：**部分实现**——插件可以通过 `ctx.harnesses.register` 贡献 Harness 描述符与自包含 Node 适配器文件（见 §4.9）；适配器自行读取环境变量/配置，核心不承载供应商语义；核心统一的供应商/凭据适配层仍未实现。
- 动态切换策略：切换供应商/Key 时默认只影响新会话；提供显式动作"立即应用到运行中的会话"（逐个重启/恢复并报告失败）；绝不静默中断正在运行的回合，除非用户确认。**未实现**。
- 与 Quota Commons 的对应：后续若做额度管理，需要从未知供应商 API 获取用量或通过代理转发来统计；第一步最多记录本地估算/用量事件，不应假装有准确额度。**未实现**。

### 7.4 需要继续确认的问题

1. 要支持哪些 Harness（DSH、Codex、Claude、其他）以及哪些供应商？（决定适配器工作量和是否需要 base URL 覆盖）
2. "覆盖"的范围：只覆盖 API Key，还是也覆盖供应商/base URL/默认模型？是否每个服务器 Host 分别配置，还是所有 Host 共用一份？
3. 密钥保存在哪里、是否允许从 A 电脑传到 B 服务器？如果允许，如何避免被保存到 B 的普通文件、日志或进程参数里？
4. 切换时对运行中的会话如何处理：只影响新会话、提示后重启、还是自动重启并恢复？
5. 额度管理期望到什么程度：仅本地统计/展示、供应商 API 查询，还是做统一代理网关？这决定是否需要 Quota Commons 式的共享额度池和归因机制。
6. 是否要求插件自身可知 ACP 之外的 provider 概念，还是核心提供统一的 Provider/Credential API 供多个插件（标题生成、额度面板等）复用？

### 7.5 建议

不要把统一供应商管理硬塞进 ACP 或第一阶段的最小插件框架里。先确认上面的问题，再立项为"高权限官方插件 + 核心 Provider 服务 + Host 协议增量"；其中"新会话按插件密钥映射注入环境变量"的底层通道已随 Harness 插件落地（见 §4.9），但统一凭据/供应商服务、运行中会话显式重启/恢复、代理网关和额度归因仍未实现，需按 §7.4 确认后再立项。

## 8. 阶段路线

- **Phase 0（前置整理，未做）**：把 `Controller` 对 Host 的调用抽象成会话后端接口；整理统一事件；把连接能力声明从硬编码中抽出。
- **Phase 1（本版已做最小版）**：独立扩展宿主、清单/版本/生命周期、事件 + 显式动作、插件面板与侧栏插件位、密钥存储、插件贡献 Harness 与适配器包（§4.9）、Harness 全面插件化（16 个官方 Harness 插件，§4.11）、安装引导与按 Host 配置启动参数（§4.12）、主题插件与设计 token（§4.13）、桌宠（§4.14）、定时任务（§4.15）、插件持久化存储与会话创建/发送能力、表单型新对话来源、插件设置页、启停与重载、静态插件市场客户端、只读官方插件目录、测试。
- **Phase 2**：连接提供者（先 SSH 官方插件）、工具、配置 Schema 表单、声明式 UI 贡献。
- **Phase 3**：插件市场发布/发布者/签名/审核/权限分级（索引与下载已完成，见 §11）、沙箱 UI 页面、AI 编写插件的模板与校验工具。
- **独立线**：统一供应商管理（按 §7 确认后立项）。

## 9. 如何写一个最小插件（给 AI 和人类）

1. 在用户插件目录创建应用数据目录下的 `plugins/<id>/plugin.json` 和 `index.mjs`（开发时可在独立市场仓库 `acp-remote-extensions/plugins/` 放插件源码并构建）。
2. 入口导出 `activate(ctx)`（或 `default` 函数），只使用 `ctx` 提供的 API；不要假设能 import 应用内部模块，不要直接改文件状态。
3. 用 `ctx.on(event, handler)` 观察事件；需要修改会话时调用 `ctx.conversations.rename` 这类显式动作，由核心校验与持久化。
4. 如果插件要提供配置项：调用 `ctx.settings.register(...)`，把登录凭据、Key 等表单放在返回的视图模型里；面板（`ctx.panels.register`）只放展示内容。
5. 如果插件要贡献 Harness：调用 `ctx.harnesses.register(...)`，带适配器时把入口和所有需要的文件放进插件目录并在 `adapter.files` 里列出；密钥用 `secrets` 映射，不要写进 `env`（见 §4.9）。启用后核心会把 Harness 同步到所有已连接的 Host（`hello` 后总是调用 `harness.sync`）。
6. 如果插件要提供配色主题：调用 `ctx.themes.register(...)`，为主题包提供 `id`、`name` 与浅色/深色 `themes`（见 §4.13）；颜色用语义 token，不要写入任意 CSS 规则。
7. 如果需要持久化配置或按计划运行任务：用 `ctx.storage` 保存 JSON 状态，用 `ctx.effect` 清理定时器，用 `ctx.conversations.create/send` 按正常校验创建会话或发送指令（见 §4.15）；不要把任务记录写进插件目录或 `state.json`。
8. 如果插件要提供桌宠：调用 `ctx.pets.register(...)`，在 `render` 中返回受限的视图字段（见 §4.14）；不要在插件里直接接触 DOM 或创建窗口。
9. 在设置 → 插件中启用/重新加载，查看错误。第三方插件是受信代码，拥有扩展宿主进程的本机权限；带 Harness 的插件同步后也会在所选 Host 上执行适配器代码。

## 10. 未决问题

- 连接提供者和工作区提供者的具体接口形态。
- 主题已支持按浅色/深色自动选择主题包内的变体；后续可支持为浅色/深色分别固定不同主题包、VS Code 式的细粒度颜色覆盖，以及字体/圆角等非颜色 token。
- 模型调用服务已有基础能力（`ctx.models.complete`，见 §4.16）；按插件授权、并发上限、费用统计与成本控制仍未实现。
- 插件市场发布者、身份/签名、权限分级、更新与回滚策略（基础索引/下载/更新已实现，见 §11）。
- 插件日志的持久化与界面展示。
- 插件 Harness 的选择性 Host 授权、适配器签名/审核，以及非 Host Node 运行时的适配器支持。

## 11. 插件市场是怎么运作的

插件市场不是运行时的一部分，而是一层"发现 → 分发 → 安装 → 校验 → 更新"的外围设施；应用内核只负责加载本地已安装的插件。

### 11.1 当前实现

- **地址**：默认索引 `https://extension.hi55555.cn/index.json`，可通过环境变量 `ACP_REMOTE_PLUGIN_MARKET_URL` 覆盖（测试/本地开发用）。
- **第三方安装确认**：启动桌面端前将 `ACP_REMOTE_PLUGIN_MARKET_URL` 指向开发市场的 `/v2/index.json` 即可试用。只有默认索引的 `official.*` 条目允许自动检测和安装。其他条目（包括自定义索引的所有条目）在每次安装或更新前都会弹出系统对话框，展示插件 ID、版本、市场来源和市场声明的发布者 ID。取消后不会下载或启用插件。插件能以用户身份执行 Node.js 代码，Harness 还可能在已连接的 SSH 主机上执行命令。请使用本次更新后的客户端测试，旧客户端缺少这一步确认。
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
      "category": "integrations",
      "tags": ["quota", "usage", "api-key", "gateway"],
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
- **移除**：从市场或插件包安装的插件可由主进程确认后停止扩展宿主、删除安装目录、清除启用状态、移除内存日志，并重新扫描/重启宿主与全量同步 Harness；按插件 ID 保存的设置、密钥和 `ctx.storage` 数据保留，便于之后重新安装。开发目录只能停止调试，源目录不会被删除。
- **更新**：比较已安装版本与索引版本，较旧时显示「更新」并用同一流程原地更新，保留原来的启用状态；新安装的插件默认启用。更新失败保留旧版本。更新页、已安装页和发现页的更新提示条都提供「一键更新」按钮：按顺序下载并替换所有兼容的可用更新，显示当前进度与百分比；不兼容的更新自动跳过；单个插件失败或取消第三方确认后继续处理其余插件，全部替换完成后统一扫描、重载扩展宿主并同步一次（激活失败的插件会回滚后统一再重载一次），不在逐个更新时刷新界面，最后再刷新一次市场与更新提醒并汇总成功、跳过和失败数量，失败详情会保留在页面提示中。
- **分类与标签**：`plugin.json` 与索引条目可带 `category`（单个主分类，固定为 `harness` / `integrations` / `appearance` / `productivity` / `other`）和 `tags`（最多 6 个、每项 1–24 字符的自由检索标签）。市场构建脚本严格校验，客户端对旧索引或无效字段宽容降级；两者只用于分类筛选、标签筛选和搜索，不参与权限、安装或安全判断。设置页的已安装插件区和市场区都提供搜索、分类筛选、标签筛选与分类计数，并与搜索词按 AND 组合；两个列表分别筛选，每页展示 8 个插件并支持分页。
- **更新提醒**：应用启动后后台检查一次插件市场，若有已安装且兼容的插件可更新，会弹出 toast 提醒，并在左侧栏设置按钮、设置页「插件」分页和已安装插件列表中显示可更新标记；在设置页刷新市场或完成安装/更新后同步刷新提醒状态。
- **兼容性**：检查 `apiVersion` 和 `engines.acpRemote`；不兼容的插件在列表中禁用并显示原因，安装前也会拒绝。
- **信任**：当前所有插件仍是**可信代码**，安装意味着信任它可以执行本机代码。索引里的 `publisher` 只作展示和预留，尚未做签名验证、审核或权限强制；SHA-256 只保证从索引到下载包的一致性，前提是索引本身通过 HTTPS 获取。
- **官方与用户插件分层**：`electron-builder.yml` 将 `official-plugins/` 作为只读资源随应用打包，`main.mjs` 在开发和生产环境都提供官方插件目录。插件市场和手工开发插件仍使用独立的 `<stateDir>/plugins/` 目录，插件源码和静态市场内容在独立的 `acp-remote-extensions` 仓库。
- `official.smartrouter` 0.10.6 与 `official.session-title` 0.2.4 要求 ACP Remote `>=0.1.0-beta.7`（后者使用 `ctx.models.complete` 与设置页 Harness/模型选择，自动标签在旧核心上退回仅标题；`visibleWhen` 等新表单能力要求 Beta12 核心；自动标签仅在首轮写入依赖 `message.completed.firstUserTurn`；0.10.6 同时提供结构化压缩卡片与模型输入模态元数据透传，配合 Beta13 核心按模型限制附件）；`official.theme-common`、`official.theme-dsh`、`official.theme-codex`、`official.theme-new-year` 和 `official.theme-smartrouter` 要求 `>=0.1.0-beta.4`；`official.desktop-pet` 与 `official.schedule` 要求 `>=0.1.0-beta.6`（后者使用 `ctx.pets`、`ctx.storage`、`ctx.conversations.create/send` 与表单 `select`）；`official.quota-commons` 0.1.15 提供凭据设置快捷入口。Beta13 的 `official.harness-codex` 0.4.1、`official.harness-dsh` 0.7.0 与其余 14 个官方 Harness 插件 0.4.0 要求 `>=0.1.0-beta.13`。旧版核心会忽略 `setup` 安装、设置与认证元数据，仍可启动已安装的命令。
- **手动本地插件**：开发者仍可直接把插件目录放到 `<stateDir>/plugins/` 后点「重新加载」；这些插件默认停用。
- **发布者字段**：`market.config.json` / `plugin.json` 的 `publisher` 已写入索引，后续可在此扩展发布者身份、签名、审核状态、权限分级和更新回滚策略。

### 11.2 尚未做

- 发布者认证、签名校验、审核流程、权限强制与恶意插件防护；
- 插件图标、详情页、README/更新日志展示；
- 多版本目录与回滚 UI 的实现（目前索引每个插件只提供一个最新版本；设计见 §11.3）；
- 定时自动检查（当前启动后检查一次；一键全部更新已在设置页提供，仍需手动触发）；
- 第三方任意 UI 页面的沙箱方案。

### 11.3 安装指定历史版本（设计）

目标：用户可以从已发布的版本中明确选择一个历史版本并切换（包括回滚），同时让旧客户端、旧市场和现有安装流程继续可用。建议在现有索引条目上增加**可选**的多版本信息，而不是另立一套市场协议。

**索引格式**

保持顶层条目仍然是该插件的最新版本，旧客户端继续只读取顶层字段。在每个条目上增加 `versions`，按版本从新到旧排列，其中必须包含顶层最新版本：

```json
{
  "id": "official.smartrouter",
  "version": "0.7.0",
  "download": { "url": "packages/official.smartrouter-0.7.0.tar.gz", "sha256": "…", "size": 12345 },
  "versions": [
    {
      "version": "0.7.0",
      "apiVersion": 1,
      "engines": { "acpRemote": ">=0.1.0-beta.7" },
      "permissions": [],
      "publishedAt": "2026-12-27T00:00:00.000Z",
      "changelog": "…",
      "download": { "url": "packages/official.smartrouter-0.7.0.tar.gz", "sha256": "…", "size": 12345 },
      "revoked": false
    },
    {
      "version": "0.6.0",
      "apiVersion": 1,
      "engines": { "acpRemote": ">=0.1.0-beta.5" },
      "permissions": [],
      "download": { "url": "packages/official.smartrouter-0.6.0.tar.gz", "sha256": "…", "size": 12000 },
      "revoked": false
    }
  ]
}
```

- 每个版本都要带自己的 `apiVersion`、`engines`、`permissions`、`download`（SHA-256 与大小）和撤销标记；兼容性、权限展示与校验必须针对**目标版本**计算，不能复用最新版本的字段。`name`、`description`、`publisher` 等展示字段可以继承主条目，也可以按版本覆盖。
- 没有 `versions` 的索引保持原有行为：只有最新版本，界面不显示版本切换。无法识别的版本项忽略并给出警告，不因为一个坏版本丢掉整个插件。
- 客户端不依赖 `version` 字段排序，而是按语义版本比较排序，并显式检查目标版本是否存在于列表中。索引增长后可再增加 `versionsUrl`，把每插件的版本清单拆成按需获取的静态文件；届时保留当前格式作为内嵌回退。

**服务端来源**

- 测试/第三方注册表（`acp-remote-extensions/registry`）已经在 SQLite 中保存每个插件的已发布版本和包文件。`v2/index.json` 的生成需要从“只取最高版本”改为同时输出 `versions`：只列出 `published`（或标记撤销的）版本，`rejected` 不公开；撤销版本保留版本号和原因，只禁止安装。
- 官方静态市场目前只保留 `public/index.json` 的最新条目，但部署时会保留历史 tar.gz。构建脚本应维护一份追加式发布记录（从现有 `public/index.json` 和已存在的包合并，而不是只根据当前源码重写），并保证同一插件、同一版本的版本号和 SHA-256 不被原地改写。删除或撤销某个版本时必须同步更新版本清单。
- 发布前要校验下载 URL 指向的包确实对应这个版本的 `plugin.json`；同版本重新打包应被拒绝或保持字节完全一致。否则版本列表会指向与声明不符的内容。

**客户端安装流程**

- 市场列表结果增加每个插件的版本快照（版本、兼容性、是否已安装、是否撤销、发布时间/变更说明）；设置页在卡片上提供「版本」入口，列出可选版本。当前版本不可点击，撤销版本禁用并显示原因，不兼容版本显示具体原因。
- 安装接口接受显式版本：`installPluginFromMarket(pluginId, { version })`。未指定时保持现有语义，只安装/更新到最新版本；显式指定时必须允许降级，不能再被“已安装更高版本”的检查拒绝，但仍要拒绝未知版本、已撤销版本、`apiVersion`/`engines` 不兼容的版本、非官方来源确认被取消的安装。
- 下载、解压、包内 `plugin.json` 的 `id`/`version` 校验、SHA-256/大小校验、原子替换、启用状态保留和 Harness 全量同步沿用现有安装流程，只把目标条目从最新版本换成所选版本。自动安装只能选最新版本，不能自动降级。
- 确认对话框展示“当前版本 → 目标版本”，第三方插件仍展示发布者 ID 和市场来源。降级要明确标注，并提示旧版本可能无法读取新版本写入的插件数据；默认仍然保留密钥与 `ctx.storage` 数据，不静默删除。插件作者后续可以在清单中声明数据版本和迁移规则，但不作为本期前置条件。
- 当前插件不是从市场安装（本地目录、手工放置）或市场没有历史版本时，不显示版本切换；已安装版本不在市场清单中时仍显示当前版本，允许用户选择市场中的某个版本。

**界面与测试**

- 「更新到 vX」继续只表示更新到最新版本；「切换版本」是独立操作，两者不要合并成含义模糊的安装按钮。更新提示只针对最新版本，降级不自动提示。
- 需要回归测试：带 `versions` 的索引归一化与坏版本降级；安装接口指定旧版本、降级、目标版本不兼容/被撤销/包版本不一致时拒绝；确认回调收到目标版本与当前版本；安装后启用状态和数据保留；旧索引、旧客户端忽略 `versions`；注册表生成与静态市场构建输出完整且顺序稳定的版本列表。

## 插件生态原型的配套工作树

桌面和市场使用同名分支 `prototype/plugin-studio`。市场图文教程见配套仓库的 `docs/handbook.pdf`，也可从本机演示市场打开。以下命令在桌面工作树执行，显式选择配套索引，避免默认读取另一个工作树的开发中版本。

```sh
export ACP_REMOTE_EXTENSIONS_MARKET_DIR="$(cd ../acp-remote-extensions-wt-studio/public && pwd)"
node --env-file=tests/test.env --test --test-concurrency=1 tests/plugins.test.mjs tests/plugin-market*.test.mjs tests/plugin-i18n.test.mjs tests/harness-market.test.mjs
```

设置中的插件页分为发现、已安装、更新与开发者。目录调试和本地安装移入开发者，运行状态、停止调试和日志在已安装。市场索引可携带纯文本 usage 和 changelog。启用中的插件更新后激活失败会尝试恢复旧包，恢复不覆盖插件存储和外部副作用。市场撤销提示按 ID 与版本匹配，刷新时提示用户核对已安装副本。已撤销版本不能再次从当前市场安装，当前实现不强制删除或自动禁用已运行的副本。更新页、已安装页和发现页均可一键顺序更新所有兼容的可用插件，并显示批量进度与结果汇总。
