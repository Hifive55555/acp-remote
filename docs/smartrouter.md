# SmartRouter 接入（插件市场插件 `official.smartrouter`）

> 状态：实验性实现，针对 SmartRouter 2.5.0 网关的 `cf2.` Key、REST `/v1/*` 与 WebSocket `/v1/ws` 协议。
> 插件源码在独立仓库 `acp-remote-extensions` 的 `plugins/official-smartrouter/`，通过 `extension.hi55555.cn` 插件市场分发。
> SmartRouter 0.7.0 要求 ACP Remote `>=0.1.0-beta.7`：表单型“新对话”来源 `ctx.newConversations.registerForm` 以及它与 Host 共用的表单壳/底部主操作依赖 `0.1.0-beta.5`；「项目」设置页的行内系统目录选择动作依赖 `0.1.0-beta.7`；Harness 的 `creatable: false` 元数据与侧栏标题栏 `settings` 图标自 `0.1.0-beta.4` 起可用；更早的内核会在插件市场中把该插件标记为不兼容并拒绝安装/加载。
> 0.4.0 起 SmartRouter Harness 不再出现在通用“新对话”的 Harness 列表；0.5.0 起创建会话由统一“新对话”弹窗的 SmartRouter 表单来源完成，并与 Host 共用底部主操作。侧栏卡片底部的「新建会话」「配置」按钮已移除，配置移到标题栏齿轮。0.7.0 起插件设置中不再展示全局「远程控制」，改为每个会话的「隔离运行」选项；Linux 本机工作区放行状态会跨适配器/插件重启持久化。
> 另见主题插件 `official.theme-smartrouter`：它参考 SmartRouter 客户端的暖色、低对比配色（浅色 `#faf9f5` / `#c96442`，深色 `#262624` / `#d97757`），在 ACP Remote「设置 → 外观 → 配色主题」中选择，并按浅色/深色模式自动切换。

> 0.10.5 起，Windows 和 macOS 也显示 SmartRouter 的本机工作区入口。默认使用仅限项目目录的本机文件通道，支持列出、读取和写入文件，不执行本机命令。需要运行本机命令时，在「项目」设置页单独阅读风险说明并确认「完全本机权限」。Claude、Codex 和 Antigravity 都使用同一套会话级工作区入口。工具审批仍是独立选项，Claude 的审批设置不会替代本机工作区连接。
> 0.10.6（配合 ACP Remote Beta13）起，`/compact` 与自动压缩帧会带 `_meta["acp-remote.compaction"]`（状态、触发方式、`preTokens`/`postTokens`/`durationMs`），客户端显示为结构化压缩卡片；压缩完成后的 `postTokens` 会作为 `usage_update` 的已用量上报（保留网关的上下文窗口大小），历史导入也生成同样的压缩块，用户发送的 `/compact` 等斜杠命令显示为命令行。

## 它解决什么问题

SmartRouter 是另一套远程 AI 工作软件：网关保存在 VPS 上，客户端用 `cf2.` Key 认证，对话属于项目，Claude Code / Codex / Antigravity 都在服务器上运行。本插件把 SmartRouter 的会话接入 ACP Remote：

1. **只配置 SmartRouter Key**：在「设置 → 插件 → SmartRouter → 设置」中添加 `cf2.` Key（侧栏卡片标题栏的齿轮会直接打开这里）；页面里只有 `cf2.` Key 一个输入框，项目、会话、可用对话类型和额度都自动拉取。
2. **多服务器连接栏**：SmartRouter 允许保存多把 Key，但同一时间只连接一把（与 SmartRouter 桌面客户端一致）。插件在左侧服务器连接栏显示每个 SmartRouter 服务器图标，点击哪个就切换到哪个连接；下方工作区只显示该服务器的会话。侧栏卡片额度、额度面板与「项目」设置页会跟随**当前选中会话所属的 SmartRouter 连接**（即 `selectedHarness`），没有选中 SmartRouter 会话时跟随连接栏当前连接。
3. **自动同步会话**：插件把每个连接的 SmartRouter 会话镜像为 ACP Remote 关联会话，工作区使用该会话所属 SmartRouter 项目绑定的本机文件夹；没有可用绑定时才回退到 `~/.acp-remote/workspaces/SmartRouter/<服务器名>/<项目名>/`。导入历史并同步标题、模型列表等；历史中的任务计划（`TodoWrite`）、上下文压缩卡片/摘要与用户附件名也会一并转换。会话绑定的 Harness 也按连接区分，切换当前连接不会改变已有会话使用的网关。旧版本从「新对话」直接创建的 SmartRouter 会话仍可按原生会话 ID 收编并保留原工作区/标题。
4. **删除会同步归档**：在 ACP Remote 删除关联会话会归档对应的 SmartRouter 会话，并保留本地删除标记；刷新侧栏或下次同步不会重新导入。
5. **会话选项与输入**：会话输入框上方可选择 SmartRouter 的模型、思考强度、权限模式和「隔离运行」选项；模型/思考强度/权限模式会随 `chat.send` 发送。Claude / Antigravity 会话提供 `/compact` 命令；图片、音频、PDF/文本附件经网关 `POST /v1/assets` 上传后随消息发送。
6. **提问、计划审批与任务计划**：SmartRouter 的 `AskUserQuestion` 转成 ACP 提问卡片（`QuestionCard`，单选/多选，选择结果写回 `chat.permission-response` 的 `updatedInput.answers`）；`ExitPlanMode` 显示为「计划，等你确认」审批卡片（批准并执行 / 继续修改计划）；`TodoWrite` 实时和历史都转成 ACP 任务计划（`plan`）；每轮结束前上报上下文用量（`usage_update`）。
7. **项目与本机文件夹**：统一「新对话」弹窗的 SmartRouter 表单来源可以选择连接、对话类型和项目，再点击底部按钮新建会话；选择「新建项目」后在同一表单内填写项目名，并通过「选择目录」弹窗选择可选本机文件夹，再提交；「设置 → 插件 → SmartRouter → 项目」可查看项目与当前绑定，并绑定/改绑本机文件夹。
8. **额度面板与标题栏详情**：额度详情面板只显示所选连接的额度（Claude、Codex、Antigravity 可用时显示剩余进度条与重置时间），「额度详情」与「配置」都在侧栏卡片标题栏的小图标中（`headerActions`），底部不再有按钮。
9. **重命名与回合刷新**：在 ACP Remote 重命名会话会回写 SmartRouter 标题；订阅 `turn.completed`/`turn.failed`/`turn.cancelled`/`message.completed`，回合结束后防抖强制同步该会话历史，侧栏卡片随之刷新额度。
10. **连接管理**：设置页会列出已保存的连接并支持移除（删除 Key、从连接列表移除、回退 active、注销该连接 Harness、清理删除标记）；已有会话在重新添加同一 Key 前不可继续使用。
11. **主题色**：SmartRouter 连接图标、侧栏卡片和面板使用陶土色（`#c96442`）。

## 组成

| 文件 | 作用 |
| --- | --- |
| `acp-remote-extensions/plugins/official-smartrouter/plugin.json` | 插件清单（id `official.smartrouter`，API v1，版本 0.7.0，要求 ACP Remote `>=0.1.0-beta.7`） |
| `acp-remote-extensions/plugins/official-smartrouter/index.mjs` | 插件入口：设置页（连接、项目）、连接栏、侧栏（卡片 + 标题栏）、额度面板、统一“新对话”来源、连接与密钥管理、Harness 贡献、会话同步、重命名与回合事件回写 |
| `acp-remote-extensions/plugins/official-smartrouter/client.mjs` | 网关客户端：`cf2.` Key 解析、REST（项目/文件夹/会话/消息/额度/资产上传）、WebSocket 重连与订阅补发 |
| `acp-remote-extensions/plugins/official-smartrouter/adapter.mjs` | ACP 适配器：stdio JSON-RPC 与 SmartRouter REST/WS 的双向翻译（提问/计划审批/任务计划/用量/命令/附件/历史转换） |
| `acp-remote-extensions/plugins/official-smartrouter/access.mjs` | 会话级「隔离运行」选项的持久化：按连接/原生会话保存 0600 记录，并保存当前 Key 级放行的归属会话/工作区快照 |
| `acp-remote-extensions/public/packages/official.smartrouter-0.7.0.tar.gz` | 插件市场分发包（由 `node scripts/build.mjs` 生成） |
| `~/.config/SmartRouter Client/linux-folders.json` | SmartRouter Linux 客户端保存的“项目 → 本机文件夹”绑定；插件读取它决定工作区，也会在「项目」设置页把本机 POSIX 目录的绑定写入该文件（可用 `ACP_SMARTROUTER_CLIENT_DIR` 指定数据目录） |
| `~/.acp-remote/workspaces/SmartRouter/<服务器名>/<项目名>/` | 项目未绑定可用本机文件夹时的回退关联会话工作区（由插件通过 `ctx.conversations.sync` 指定） |
| `~/.acp-remote/smartrouter/isolation/` | 会话隔离运行记录与当前 Key 级放行状态；`sessions/` 保存每个 SmartRouter 原生会话的选择，`active.json` 保存当前归属会话、工作区与放行状态（可用 `ACP_SMARTROUTER_ACCESS_DIR` 覆盖根目录） |
| Host 的 `~/.acp-remote/harness-connections/host-<随机串>/plugin-harnesses/` | 插件通过 `ctx.harnesses.register` 贡献的适配器文件（由 ACP Remote 内核同步） |
| 左侧栏卡片与标题栏（`ctx.sidebar`） | 跟随选中会话所属连接显示额度条与提示；标题栏信息图标（`headerActions`）打开「额度详情」面板，齿轮图标（`headerActions`，`icon: "settings"`）打开设置页；底部不再有按钮 |
| 「额度详情」面板（`ctx.panels`，id `smartrouter`） | 显示所选连接的额度条（Claude/Codex/Antigravity）与「刷新额度」；可从侧栏标题栏信息图标或面板入口打开 |
| SmartRouter“新对话”来源（`ctx.newConversations.registerForm`，id `new-session`） | 与 Host 共用 ACP Remote 统一「新对话」弹窗的表单壳和底部主操作；多连接时选择连接，选择对话类型（Claude/Codex/Antigravity，未就绪项标出原因）和项目后点击“开始对话”；选择「新建项目」后在同一表单填写名称，并通过本机目录选择器选择可选本机文件夹；成功后返回 `conversationId` 供客户端打开；不再支持点击项目即创建 |
| 「项目」设置页（`ctx.settings`，id `projects`） | 用紧凑列表逐行显示每个项目及其当前工作区；点击「更换」/「选择」通过系统目录选择器绑定/改绑（Windows/UNC 路径走网关 `PUT /v1/projects/:id/folder`，本机 POSIX 目录写入本机 `linux-folders.json`）。不再显示服务器项目路径或额外的绑定表单 |
| 「SmartRouter」设置页（`ctx.settings`，id `config`） | 添加 `cf2.` Key、查看已保存连接、切换/移除连接；移除连接会删除该连接 Key、注销 Harness 并回退 active |

插件不再手写 `~/.acp-remote/harnesses.json`；适配器只从环境变量 `ACP_SMARTROUTER_TICKET` 读取 Key（由 `ctx.secrets` + `secrets` 映射注入），旧的 `~/.acp-remote/smartrouter/config.json`、`ACP_SMARTROUTER_CONFIG` 与 `attachSessionId` 机制已在 0.3.4 移除。每个连接贡献一个独立 Harness，并标记 `creatable: false`（只用于已有会话，不在通用“新对话”的 Harness 列表中出现）。

## 协议映射

| ACP Remote / ACP | SmartRouter |
| --- | --- |
| 插件贡献 Harness（每个连接一个 `kind: smartrouter-<id>`，`pluginConnectionId` 标记连接作用域，`creatable: false` 禁止通用 Harness 创建） | Host 用插件适配器启动 ACP 进程，环境变量带该连接的 Key |
| `session/new` | 自动选择可用且已就绪的对话类型，自动复用最近的 SmartRouter 项目（没有则创建），再 `POST /v1/sessions`；返回 `configOptions` 与 `availableCommands` |
| `session/resume` | 校验会话（`GET /v1/sessions/:id`），不重放历史；返回 `configOptions` 与 `availableCommands` |
| `session/load` | 校验会话并分页读取历史并转成 ACP `session/update`；返回 `configOptions` 与 `availableCommands` |
| `availableCommands` | 由 `session/new`、`session/resume`、`session/load` 的结果返回（Host 读取 `created.availableCommands`），不使用 `available_commands_update` 通知：Claude 与 Antigravity 提供 `/compact`（「压缩当前会话上下文」），Codex 为空列表 |
| `session/prompt` | WebSocket `chat.send`（带 `options: { model, effort, permissionMode }`），等待 `complete` |
| `session/prompt` 附件 | 图片/音频/PDF/文本资源块先 `POST /v1/assets?name=&type=` 上传（原始字节），成功后图片记入 `options.images`，音频与 PDF/文本等资源记入 `options.files`，条目为 `{ path, name, size, mimeType }`；只有附件、没有正文时正文用「请查看附件。」；上传失败则本次发送报错 |
| `session/update` 流式文本 / 思考 / 工具 | WS 的 `stream_delta`、`text`、`thinking`、`tool_use`、`tool_result` 转成 ACP 更新 |
| `session/update` 任务计划 | WS `tool_use` / `tool_result` 中的 `TodoWrite` 转成 ACP `plan`（条目含 `content`/`priority`/`status`），不再显示普通工具卡；历史导入同样转换并抑制同 `toolId` 的 `tool_result` 工具卡 |
| `session/update` 用量 | 每轮结束（`complete` 或取消）前读取最新 `messages` 页的 `tokenUsage`，在结束回合前发出 `usage_update { used, size }`；若本回合完成了压缩并拿到 `postTokens`，用它作为 `used` 并保留已知上下文窗口大小，避免网关旧计数覆盖压缩后占用；读取失败或超过约 3 秒超时不会阻塞回合结束，也不会在 `session/resume` 时产生额外通知 |
| `session/update` 上下文压缩 | `text.compact` 帧转成带 `_meta["acp-remote.compaction"]` 的更新（`running`/`done`/`failed`、`trigger`、`preTokens`、`postTokens`、`durationMs`、`error`，同一轮压缩共享块 id 以便原地合并），同时保留可读文本供旧客户端显示；客户端显示为压缩卡片 |
| `session/cancel` | WS `chat.abort`，30 秒未收到 `complete` 则按 `cancelled` 结束 |
| `session/request_permission`（普通工具） | WS `permission_request` 转成 ACP 审批卡片（允许/拒绝）；允许时回复 `chat.permission-response { requestId, allow: true, updatedInput: 原始 input }`，拒绝或取消时带 `message` |
| 提问（`AskUserQuestion`） | WS `permission_request` 中的 `AskUserQuestion`：客户端声明 `elicitation.form` 时转成 ACP `elicitation/create` 表单（`QuestionCard`；单选用 `oneOf`，多选用 `array` + `items.anyOf`），`accept` 把答案写入 `updatedInput.answers` 随 `chat.permission-response` 回传；跳过对应 `decline`（回传「用户跳过了这个问题」），取消/错误对应 `cancel`（`allow: false`）；客户端无表单能力时降级为普通审批卡片；`pending`/`resolved`/`cancelled` 与回合结束时都会清理待处理请求 |
| 计划审批（`ExitPlanMode`） | WS `permission_request` 中的 `ExitPlanMode`：显示为「计划，等你确认」审批卡片（`rawInput` 用计划内容），选项为「批准并执行」/「继续修改计划」；拒绝时回传「用户没有批准这个计划，请继续规划」 |
| `session/set_config_option` | 修改模型、思考强度、权限模式和「隔离运行」选项；模型/思考强度/权限模式随下一条 `chat.send` 发送，隔离运行驱动插件主机 |
| `conversation.renamed` | 事件只带 `conversationId`/`title`/`titleSource`；插件用 `ctx.conversations.list()` 查到会话属于本插件且有原生会话 ID / 连接 ID 时，调用 `PUT /v1/sessions/:id { summary }` 回写标题；失败只记日志 |
| 回合事件回写 | 订阅 `turn.completed`/`turn.failed`/`turn.cancelled`/`message.completed`：对属于本插件的会话按连接防抖（约 200–300 ms）后强制同步该会话历史，使外部产生的消息与额度更新反映到侧栏；定时器由 `ctx.effect` 清理 |
| 额度查询 | 面板/侧栏使用 `GET /v1/quota`；「刷新额度」调用 `POST /v1/quota/refresh` |
| 会话历史 | `GET /v1/sessions/:id/messages` 分页导入：`text`/`thinking`/`tool_use`/`tool_result`/`error`；`TodoWrite` → `plan`；`text.compact` → 结构化压缩块（含前后 token 与耗时）、`isCompactSummary` → 摘要正文；以 `/` 开头的用户命令标记为 `slashCommand`；用户消息里的图片/文件在文本末尾追加「📎 名称」 |
| 项目与文件夹 | SmartRouter 来源/项目设置页使用 `GET /v1/projects`、`POST /v1/projects { name, folder? }`；Windows/UNC 绝对路径通过 `PUT /v1/projects/:id/folder { folder }` 保存到网关；本机 POSIX 绝对目录校验存在且为目录后写入 SmartRouter Client 的 `linux-folders.json`（不经过网关） |

连接 WebSocket 时固定使用 `?client=mobile` 与 `smartrouter` + `key.<秘密>` 子协议：不会把用户的 SmartRouter 桌面客户端挤下线，也不要求项目先绑定本机文件夹。

## 工作区语义

SmartRouter 的“项目”有两层目录：

- **服务器项目目录**：`project.path`（例如 `/home/workspace/claudefans-projects/<keyId>/<名称>-<随机>`)；Claude Code / Codex / Antigravity 实际在 VPS 的这个目录里运行。
- **本机文件夹**：SmartRouter 桌面端新建项目时必须绑定一个本机文件夹，用于让 VPS 上的 Agent 通过 SmartRouter 自己的本机远程控制（SSH）操作这台电脑。Windows/macOS 客户端的绑定会随 `POST /v1/projects` 或 `PUT /v1/projects/:id/folder` 保存到网关，`GET /v1/projects` 以 `project.localFolder` 返回；Linux 客户端因为网关只接受 Windows 路径，改为把绑定保存在本机 `linux-folders.json`（按 Key id 与 `project.path` 索引），所以同一个项目从网关 API 看可能是 `localFolder: null`。

ACP Remote 的关联会话工作区按以下顺序解析：

1. `project.localFolder`（网关保存的绑定），且该路径在当前系统上是存在且可用的绝对目录；
2. SmartRouter Linux 客户端 `linux-folders.json` 中该 Key id + `project.path` 对应的本机目录（可用 `ACP_SMARTROUTER_CLIENT_DIR` 指定数据目录）；
3. 以上都不可用时回退到 `~/.acp-remote/workspaces/SmartRouter/<服务器名>/<项目名>/`。

因此同一个 SmartRouter 连接下的不同项目可以对应不同工作区；修改 SmartRouter 里的项目绑定后，下次同步会更新关联会话的 `workspaceLocal`/`workspaceRemote`。侧栏按工作区路径归组，所以 SmartRouter 会话会出现在对应本机工作区下（与 ACP Remote 原生会话同目录时归入同一组）。

在 ACP Remote 里也可以管理绑定：

- **「设置 → 插件 → SmartRouter → 项目」**：从上到下逐行列出当前连接（或选中 SmartRouter 会话所属连接）的项目及其当前工作区；点击行内「更换」/「选择」弹出系统目录选择器，选择后立即绑定/改绑。
  - 选择 **Windows 绝对路径**（`C:\...`，或 `\\server\share` 形式的 UNC 路径）时调用网关 `PUT /v1/projects/:id/folder`，绑定保存在网关，其他电脑上的 SmartRouter 客户端也能看到；当前这台电脑能否使用该工作区仍取决于该路径在本机是否存在且为目录。
  - 选择**本机 POSIX 绝对目录**（如 `/home/me/project`）时，插件校验目录存在且为目录，然后写入 SmartRouter Client 的 `linux-folders.json`（与读取相同的目录：`ACP_SMARTROUTER_CLIENT_DIR` → `XDG_CONFIG_HOME` → `~/.config` + `SmartRouter Client`，文件权限 `0600`）；不经过网关。
  - 通过表单提交的相对路径或非绝对路径仍会返回明确错误。绑定/创建项目后会立即同步一次该连接，使关联会话工作区跟着更新。
- **统一「新对话」中的 SmartRouter 来源**创建项目时也可以通过本机目录选择器选择可选本机文件夹，走同样的路径规则；创建后直接在该项目里新建一个会话。

旧版本从 ACP Remote「新对话」直接用 SmartRouter Harness 创建的会话仍会在同步时按原生会话 ID 收编进 SmartRouter 连接作用域，并保留原来的 Host、工作区和标题；如果旧版本曾为同一个 SmartRouter 原生会话生成过一个 `Untitled Session` 镜像，同步会保留用户会话并清理旧的插件镜像（不会归档 SmartRouter 会话）。0.4.0 起新建的 SmartRouter 会话统一由上述来源创建。

删除关联会话时，插件归档对应的 SmartRouter 会话（与 SmartRouter 客户端的“删除对话”一致：从列表移除并归档，服务器上的对话记录仍保留），并记录本地删除标记直到网关列表不再包含该会话；因此刷新侧栏或下次同步不会重新导入。如果同一 SmartRouter 原生会话仍被另一个 ACP Remote 会话使用，则只隐藏/清理被删的那条，不归档网关会话。

### 会话级隔离运行（0.7.0）

0.7.0 起「设置 → 插件 → SmartRouter → 项目」不再展示全局远程控制开关；Linux 的 SmartRouter 会话在输入区的会话配置下拉中新增「隔离运行」选项：

- **隔离（仅 VPS）**（默认）：不启动本机通道。
- **完全放行（整个 Key）**：请求开放本机的 SmartRouter 工作区。

「隔离运行」只控制本机工作区通道，不替代「权限模式」中的工具审批；当前只提供“隔离”和“完全放行”两档，不展示上游暂不支持的只读/工作区写入级别，避免把未生效的权限显示出来。

SmartRouter 2.5.0 的网关目前只有 Key 级、单目录的放行能力，无法按会话/项目真正隔离，因此 0.7.0 采用兼容聚合：

- 同一连接下任意一个会话选择「完全放行（整个 Key）」，插件就为该 Key 启动全局本机 SSH 通道；所有会话都恢复「隔离（仅 VPS）」后停止。
- 当前授权目录取该连接的当前归属会话的 ACP 工作区（通常是项目绑定的本机文件夹）。多个会话同时放行时，当前只使用最近启用放行的会话工作区；当前归属会话不再放行或被删除时，会改选仍放行的会话。**这不是会话级权限隔离**，只是为后续上游支持预留的接入层。
- 会话选项本身会持久化（适配器重启后仍恢复）；插件还会把当前 Key 级的归属会话、工作区与放行状态保存到本机。ACP Remote / 插件重载或重启后，只要仍存在选择完全放行的会话，本机通道会自动恢复，无需再次点击开关。
- 适配器按网关、项目路径和本机 cwd 匹配当前放行状态，在普通消息后附加 Linux SSH 操作说明；普通聊天继续走移动端连接。斜杠命令不追加。服务端 Agent 仍在 VPS 运行，提示无法强制它选择本机工具。
- 当前授权状态以整把 Key 的网关通道生效，**同一 Key 下的其他会话在底层也可能访问该目录**；SSH 说明只对与当前授权项目/工作区匹配的会话附加，不能把这种提示差异当作安全隔离。

使用前需要普通 Linux 用户、可用的用户命名空间、OpenSSH、bubblewrap 和 ssh-keygen，无需在系统中开启 SSH 服务。未绑定本机文件夹时关联会话通常使用空的回退工作区；要访问真实项目，请先在「项目」页绑定本机文件夹再放行。请仅对自己的可信 VPS 开启。网关按 Key 选取桌面连接，开启本机通道会替换同一 Key 的其他桌面客户端。本机命令在独立命名空间中执行，默认目录为工作区，系统程序只读，用户配置、外网、SFTP、端口转发和交互式终端不可用。网络断开后自动重连，其他桌面接管、删除连接或停用插件时停止；ACP Remote 退出后本机通道也会消失。重启后会按保存的会话选择自动恢复，这意味着选择了完全放行的会话在下次打开 ACP Remote 时仍会恢复本机访问，直到在会话中改回隔离。

真正的按会话/项目/工作区隔离需要 SmartRouter 网关支持；已向上游提交 [issue #1](https://github.com/yunjuyihao/SmartRouter/issues/1)。详见「工作区语义」与“已知限制”。

## 使用

1. 待官方插件市场上架 **SmartRouter 0.7.0** 后，在 ACP Remote 的「设置 → 插件 → 插件市场」安装或更新（需要 ACP Remote `>=0.1.0-beta.7`）。如果市场仍显示 0.6.0，下面涉及 0.7.0 的操作暂不可用。
2. 在「设置 → 插件 → SmartRouter → 设置」或侧栏 SmartRouter 卡片标题栏的齿轮中粘贴 `cf2.` Key 并保存；需要多个 SmartRouter 服务器时继续粘贴另一把 Key。设置页会列出已保存的连接，可切换、移除连接（移除会删除该连接的 Key 与 Harness，已有会话在重新添加同一 Key 前不可继续）。
3. 左侧服务器连接栏出现 SmartRouter 陶土色图标；点击图标切换到对应 SmartRouter 服务器，工作区随连接切换。选中某个 SmartRouter 会话后，侧栏卡片额度、标题栏「额度详情」与「项目」设置页会跟随该会话所属连接；没有选中 SmartRouter 会话时跟随连接栏当前连接。
4. 会话自动出现在其 SmartRouter 项目绑定的本机工作区下（未绑定时在 `~/.acp-remote/workspaces/SmartRouter/<服务器>/<项目>/`）；点击会话进入并同步历史。
5. **新建会话**：点击 ACP Remote 的「新对话」，在“创建方式”中选择 **SmartRouter**（统一弹窗的表单型 `new-session` 来源）：
   - 保存了多个 SmartRouter 连接时，先在表单的「连接」字段中选目标服务器（默认连接栏当前 active 连接）；单连接不显示该字段；
   - 在「对话类型」中选择 Claude / Codex / Antigravity（未就绪的类型会标出原因，默认选第一个可用且已就绪的类型）；
   - 在「项目」卡片中选择项目（展示服务器路径与当前本机文件夹绑定）；
   - 如需新项目，选择「新建项目」，在同一表单中填写项目名称，并通过「选择目录」按钮打开本机目录选择器（可清除，留空则不绑定）；
   - 填写完成后点击底部「开始对话」或「创建项目并新建会话」提交；成功后客户端会打开返回的 `conversationId`。通用 Harness 选择器里不再出现 SmartRouter，避免在 ACP Remote 工作区与 SmartRouter 项目之间产生错配。
6. **项目与文件夹**：打开「设置 → 插件 → SmartRouter → 项目」，每个项目占一行，右侧显示当前工作区；点击行内「更换」/「选择」弹出系统目录选择器，选中后立即绑定或改绑。Windows/UNC 路径保存到网关，本机 POSIX 目录写入 `linux-folders.json`。绑定后关联会话的工作区随下次同步更新。
7. 在会话输入框上方切换模型、思考强度、权限模式和「隔离运行」后发送消息即可；Linux 上要将某个会话的 ACP 工作区开放给 VPS Agent 时，把该会话的「隔离运行」改为「完全放行（整个 Key）」。`/` 菜单里 Claude / Antigravity 会话会出现 `/compact`（「压缩当前会话上下文」），Codex 没有命令。用回形针可发送图片、音频、PDF/文本附件（由适配器上传到网关后随消息发送）。
8. 回合进行中按 SmartRouter 的权限/提问协议出现对应卡片：普通工具审批为允许/拒绝；`AskUserQuestion` 显示为选择/多选提问卡片（提交/跳过/取消）；`ExitPlanMode` 显示为「计划，等你确认」审批卡片；`TodoWrite` 显示为任务计划而不是普通工具卡。每轮结束前会更新上下文用量。
9. 在 ACP Remote 重命名关联会话会把新标题回写到 SmartRouter（`PUT /v1/sessions/:id`）；回合结束时插件会防抖同步该会话历史，侧栏卡片随之刷新额度。
10. 面板/标题栏信息图标「额度详情」只显示所选连接的额度；点「刷新额度」查询一次当前连接。
11. 删除 Sidebar 中的 SmartRouter 关联会话：确认后会话消失，SmartRouter 侧对应会话会被归档；再次刷新侧栏或重新点击 SmartRouter 连接图标，已删除会话不会回来。

插件市场发布步骤（在独立工作区 `acp-remote-extensions` 中进行）：

```sh
cd acp-remote-extensions
node scripts/build.mjs   # 生成 public/index.json 与 public/packages/*.tar.gz
```

然后把 `public/` 部署到 `extension.hi55555.cn` 的静态目录（见该仓库 `README.md` 与 `deploy/nginx-extension.conf`）。

## 范围与已知限制

- **同一时间连接一个 SmartRouter 网关**：与 SmartRouter 桌面客户端一致（可保存多把 Key，但只连接当前一把）；切换连接时不会迁移已有会话，已有会话仍使用创建它的连接对应的 Harness。
- **工作区绑定来源**：工作区绑定可来自网关 `project.localFolder`（Windows/macOS 客户端保存）或本机 `linux-folders.json`（Linux 客户端）。绑定/改绑已可在 ACP Remote 的「项目」设置页与统一「新对话」的 SmartRouter 来源里完成：Windows/UNC 路径保存到网关但需要该路径在目标电脑存在；POSIX 本机目录只写入这台电脑的 `linux-folders.json`，不会出现在网关的 `localFolder`。如果 ACP Remote 与 SmartRouter 客户端不在同一台电脑，或绑定路径在本机不存在，仍使用回退工作区。
- **工作区与执行目录不同**。将会话的「隔离运行」设为完全放行后，Agent 才通过 SSH 操作本机文件。单独绑定目录仅关联工作区。
- **删除语义**：删除 ACP Remote 关联会话会归档 SmartRouter 会话（不是物理删除，对话记录仍保留在服务器上）。若删除时 SmartRouter 网关不可达，本地删除标记会先让会话保持隐藏，并在后续同步时重试归档。若同一原生会话还有另一个 ACP Remote 会话存在，则只删除当前条目，不归档网关会话。
- **已归档会话不可见**：SmartRouter 网关只有归档 `DELETE /v1/sessions/:id`，没有列出已归档会话或恢复接口；插件也不提供查看/恢复已归档会话的入口。
- **旧版本手动创建的会话不会被移动**：旧版本从「新对话」用 SmartRouter Harness 创建的会话保留所选工作区，不会因为 SmartRouter 项目绑定而改变归组；0.4.0 起通过 SmartRouter 来源新建的会话跟随项目绑定的本机文件夹。
- **连接移除的后果**：移除连接会删除该连接保存的 Key、注销对应 Harness、清理删除标记并回退 active 连接到剩余连接；该连接下已有的 ACP Remote 关联会话在重新添加同一把 Key（同一个 Key id）之前无法继续运行。移除连接不会删除或归档 SmartRouter 网关上的会话。
- **只支持本机 Host**：插件运行在 ACP Remote 的扩展宿主进程里；通过 `ctx.harnesses.register` 贡献的适配器会随 `harness.sync` 同步到所有已连接的 Host，但关联会话自动镜像只在本机 Host 上创建。
- **历史与同步**：首次同步/打开会话、刷新侧栏卡片或回合结束（`turn.*`/`message.completed` 防抖）时，插件会导入/刷新 SmartRouter 历史；正在运行的会话不会被历史替换。外部其他设备产生的新消息没有主动推送，仍依赖侧栏刷新、连接切换、回合结束回写与周期性同步。
- **历史单会话上限**：插件同步时每个会话最多取 5 页 × 200 条（1000 条）；适配器 `session/load` 最多 5 页 × 500 条（2500 条），更早历史不导入。
- **从网关导入的历史消息**只追加「📎 名称」，插件不会重新下载附件。用本机 ACP Remote 发送的附件有本地预览副本，历史刷新时客户端尝试保留匹配消息的附件信息。删除会话时会清理本地副本。
- **模型选项**：关联会话的模型、思考强度、权限模式由插件在同步时根据网关模型列表生成；运行中的会话由适配器持有当前选择，适配器重启后按默认模型列表重建（SmartRouter 的会话详情不返回上次选项）。0.10.6 起若网关模型条目提供 `inputModalities`、`capabilities.inputModalities`、`promptCapabilities` 或 `capabilities` 中的 `image`/`audio`/`embeddedContext` 字段，适配器会把它们作为模型 choice 的 `_meta` 透传给 ACP Remote，由 Beta13 核心按当前模型限制附件类型；网关未提供时仍使用会话级能力。ACP Remote 会把每个会话的选择写入本地会话状态，恢复会话后按当前选项重新校验并通过 `session/set_config_option` 重新应用；「隔离运行」还会由插件从本机持久化记录恢复。
- **隔离运行仍是 Key 级伪隔离**：任一 SmartRouter 会话选择「完全放行（整个 Key）」都会启动该 Key 的全局本机通道，并持久化到下次打开 ACP Remote；它隔离的是“本项目/当前归属工作区”的 SSH 提示与当前授权目录，不是不同会话的底层权限。上游支持按会话/工作区授权后可替换为真正隔离。
- **权限选项仍只有允许/拒绝**：SmartRouter 协议只提供 `allow` + `message`/`updatedInput`，不支持“始终允许”等更细粒度审批选项；提问卡片是唯一的多选/表单入口。
- **不支持 `supportsOnlyA`**：适配器无法隐藏 SmartRouter 服务端原生工具，`supportsOnlyA: false`。
- **TLS**：Key 里的网关地址必须是 `https://<IP>`；测试可设置 `ACP_SMARTROUTER_INSECURE=1` 允许 `http://127.0.0.1:<port>`。
- **协议版本依赖**：直接依赖 SmartRouter 2.5.0 的 REST/WS 帧格式，网关升级后可能需要同步适配。
- **许可证**：SmartRouter 是 AGPL-3.0；这里按协议独立实现客户端。插件/适配器由独立仓库 `acp-remote-extensions` 分发，其许可由该仓库单独声明。

### 已接入能力与剩余限制

对照 ACP Remote `0.1.0-beta.7` 与当前 SmartRouter 2.5.0 协议，下面把 0.7.0 已接入的能力和仍不支持/不适用的部分分开列出。

#### 0.7.0 已接入

- **提问表单（`AskUserQuestion`）**：适配器把 `AskUserQuestion` 权限/提问转成 ACP `elicitation/create` 表单（`QuestionCard`，单选 `oneOf`、多选 `array` + `items.anyOf`），回答写回 `chat.permission-response` 的 `updatedInput.answers`；跳过对应 `decline`，取消对应 `cancel`；客户端没有 `elicitation.form` 能力时降级为普通审批卡片。
- **计划审批（`ExitPlanMode`）**：显示为「计划，等你确认」审批卡片，选项为「批准并执行」/「继续修改计划」；拒绝时带修改意见提示（「用户没有批准这个计划，请继续规划」）。普通 permission 允许时也带 `updatedInput`。
- **任务计划（`TodoWrite`）**：实时 `tool_use` 与历史导入都转成 ACP `plan`（`content`/`priority`/`status`），不再显示普通工具卡，也不重复显示对应的 `tool_result` 工具卡。
- **上下文用量（`usage_update`）**：每轮结束前从最新 `messages` 页的 `tokenUsage` 读取用量并发送 `usage_update { used, size }`；压缩完成且有 `postTokens` 时优先使用压缩后用量，读取失败或超时（约 3 秒）不影响回合结束，`session/resume` 不产生额外用量通知。压缩卡片显示压缩前后 token 与耗时。
- **命令（`availableCommands`）**：`session/new`、`session/resume`、`session/load` 的返回结果带 `availableCommands`；Claude 与 Antigravity 提供 `/compact`，Codex 为空；没有用 `session/update` 通知，避免破坏 resume 行为。
- **附件上传**：`promptCapabilities` 的 `image`/`audio`/`embeddedContext` 均为 `true`；`session/prompt` 中的图片/音频/PDF/文本资源经 `POST /v1/assets` 上传后分别进入 `options.images` / `options.files`（`{ path, name, size, mimeType }`），无正文时用「请查看附件。」。
- **历史转换增强**：`text.compact` 转成压缩提示、`isCompactSummary` 当作摘要正文、用户消息里的图片/文件在文本末尾追加「📎 名称」；`TodoWrite` 历史转 `plan`；原有 `text`/`thinking`/`tool_use`/`tool_result`/`error` 行为保留。
- **侧栏上下文与标题栏**：侧栏 `render` 都使用 `context.selectedHarness`；选中 SmartRouter 会话时卡片额度、额度面板与「项目」设置页跟随该会话连接，否则跟随连接栏 active。`headerActions` 提供标题栏信息图标「额度详情」与齿轮「配置」；底部不再有按钮。
- **SmartRouter 来源（`new-session`）**：通过 `ctx.newConversations.registerForm` 注册为表单型新对话来源；与 Host 共用统一表单壳和底部主操作；多连接时选择连接，选择对话类型（Claude/Codex/Antigravity，标记未就绪原因）和项目后提交；选择「新建项目」后在同一表单填写名称，并通过本机目录选择器选择可选本机文件夹；结果带 `conversationId`，客户端会打开该会话；不再支持点击项目即创建。
- **项目设置页（`projects`）**：紧凑列表逐行显示项目与当前工作区，点击行内「更换」/「选择」直接打开系统目录选择器并绑定/改绑（Windows/UNC 路径 → 网关 `PUT /v1/projects/:id/folder`；本机 POSIX 目录 → 写 `linux-folders.json`）。
- **会话级隔离运行（兼容聚合）**：Linux 的每个会话新增「隔离运行」选项（`isolation_mode`，默认隔离，可选完全放行）；选择完全放行后由插件按 Key 启动全局本机 SSH 通道，适配器/插件重启后恢复，已向上游提交真正按会话/工作区隔离的需求（issue #1）。
- **重命名回写**：`conversation.renamed` → `PUT /v1/sessions/:id` 写回标题，失败只记日志。
- **回合事件与自动同步**：订阅 `turn.completed`/`turn.failed`/`turn.cancelled`/`message.completed`，防抖后强制同步该会话历史；`ctx.effect` 清理定时器。
- **回合派发与重连修复（0.3.6）**：首次派发后迟到的空闲 `chat_subscribed` 快照不会提前结束回合（只有已派发回合的重订阅快照才用于判断掉线期间是否已完成）；`chat.subscribe` 只在会话尚未订阅时发送，重连后不重复订阅。
- **移除连接**：设置页连接列表可移除连接（删除 Key、从连接列表移除、active 回退、注销该连接 Harness、清理该连接的删除标记）；已有会话在重新添加同一 Key 前不可继续。
- **应用侧渲染层配套**（`0.1.0-beta.5`）：新增 `ctx.newConversations.registerForm` 表单型来源，与 Host 共用同一张表单、字段校验和底部唯一主操作；表单值由客户端持有，插件保持无状态；`reloadOnChange` 字段变化时重新请求表单；旧 `ctx.newConversations.register` panel 模式继续兼容。`0.1.0-beta.4` 提供的统一「新对话」弹窗来源、`creatable: false` Harness 隐藏、侧栏标题栏 `icon: "settings"`、侧栏 action 的 `context.selectedHarness`、回合结束自动刷新侧栏卡片、来源/面板动作返回 `conversationId` 时打开会话等能力保持不变。
- **应用侧渲染层配套**（`0.1.0-beta.7`）：`list` 条目的 `action` 支持 `label` 行内按钮和 `pickDirectory` 值字段；客户端先打开系统目录选择器，把选中路径写入该字段后调用插件动作，取消选择则不调用。SmartRouter「项目」设置页用它实现每行项目的「更换」/「选择」。

#### 仍不支持 / 不适用

- **已归档会话的查看/恢复**：SmartRouter 网关只有归档 `DELETE /v1/sessions/:id`，没有列出已归档会话或恢复接口；ACP Remote 无法查看或恢复已归档会话（对话记录仍保留在服务器上）。
- **ACP 模式（`availableModes` / `session/set_mode`）**：Host 当前只支持 `configOptions`（`session/set_config_option`）；SmartRouter 的权限模式通过配置项表达，不使用 ACP 模式接口，也不发 `current_mode_update`。
- **A 侧 bridge MCP / `mcpServers`**：SmartRouter 会话运行在 VPS 上，网关没有 MCP 配置接口，`session/new` 的 `mcpServers` 被忽略；A 侧桥接工具（`acp_remote_a` 等）不能用于 SmartRouter 会话，SmartRouter 侧的 MCP 需在 SmartRouter 客户端/网关配置。
- **跨 Host 自动镜像与主动推送**：自动镜像/插件内新建关联会话只针对本机 Host；其他 Host 用「新对话」手工创建的 SmartRouter 会话可以被收编并保留 Host/工作区，但不会被自动镜像。外部（手机、其他电脑、SmartRouter 桌面端）的新消息没有主动推送，仍靠侧栏刷新、连接切换、回合结束回写与周期性同步。
- **ACP 没有对应动作的 SmartRouter 功能**：background tasks、interject、send-now、stop-task、scheduled messages、edit-send 等没有 ACP 对应动作，插件/适配器不提供入口；只能使用 ACP 已有的发送、取消、审批/提问等动作。
- **权限选项仍只有允许/拒绝**：SmartRouter 协议只支持 `allow` + `message`/`updatedInput`，审批卡片不提供“始终允许”等更细粒度选项。
- **历史单会话上限**：插件同步时每个会话最多 1000 条（5 页 × 200 条）；适配器 `session/load` 最多 2500 条（5 页 × 500 条）。
- 仅从网关导入且没有本机副本的附件只能显示名称。
- **`config_option_update` / `current_mode_update` 不适用**：模型、思考强度、权限模式由适配器在 `configOptions` 中返回并在 `session/set_config_option` 后由 Host 更新，不使用 ACP 的 `config_option_update` 通知；当前也没有可用的 ACP 模式更新通知。
- **`supportsOnlyA: false`**：适配器无法隐藏 SmartRouter 服务端原生工具；A 侧桥接/挂载不介入 SmartRouter 会话。
- **`session/resume` 不重放历史**：只有 `session/load` 会重放历史；关联会话历史由插件通过 `ctx.conversations.sync` 导入。

## 测试

```sh
node --test --test-concurrency=1 tests/smartrouter.test.mjs
node --test --test-concurrency=1 tests/smartrouter-plugin-extra.test.mjs
node --test --test-concurrency=1 tests/smartrouter-adapter-extra.test.mjs
node --test --test-concurrency=1 tests/plugin-sidebar-refresh.test.mjs
```

覆盖：

- **`tests/smartrouter.test.mjs`**（插件与适配器端到端，`tests/smartrouter-fake.mjs` 模拟网关）：`cf2.` Key 解析、ACP 会话与流式/工具/权限/取消、插件只凭 Key 保存配置（设置页）、会话同步与历史导入、按 SmartRouter 项目绑定解析本机工作区（网关 `localFolder` + Linux `linux-folders.json` + 回退路径）、旧版本创建的会话被收编并保留工作区/标题、旧重复镜像清理、删除关联会话后归档 SmartRouter 会话且同步不会重新导入、会话模型/思考强度/权限模式选项在 `chat.send` 中生效、隔离运行选项在适配器重启后的持久化、多个 SmartRouter 连接保存与连接栏切换（同一时间一个 active）、额度面板只显示额度与陶土色主题、从已构建插件市场安装（0.7.0）、旧内核（`0.1.0-beta.1`/`0.1.0-beta.2`/`0.1.0-beta.3`/`0.1.0-beta.4`）拒绝安装 0.7.0。侧栏断言已更新为标题栏 `headerActions` 与无底部按钮；通用 `createConversation` 拒绝 `creatable: false` 的 SmartRouter Harness。
- **`tests/smartrouter-plugin-extra.test.mjs`**（插件 0.7.0 功能，端到端）：多连接下 `selectedHarness` 切换侧栏卡片/额度面板/项目设置目标、标题栏 `headerActions`（额度详情 + 配置齿轮）、`new-session` 表单来源选连接/对话类型/项目、创建项目并开会话、统一底部提交、侧栏无直接创建动作、`projects` 设置页 `set-folder`（每个项目的行内目录选择动作；本机 POSIX 写入 `linux-folders.json` 并更新会话工作区；Windows 路径调用网关 `PUT /v1/projects/:id/folder`）、会话隔离运行选项的 Key 级聚合/通道启动/插件重载恢复、重命名回写 `PUT /v1/sessions/:id`、`turn.completed` 后自动触发历史同步、移除连接（Key/secret/Harness/active 回退/删除标记清理）、`TodoWrite`/`text.compact`/附件名历史导入、`ACP_SMARTROUTER_CLIENT_DIR` 下写入 Linux 文件夹绑定。
- **`tests/smartrouter-adapter-extra.test.mjs`**（适配器 0.3.6 能力）：`AskUserQuestion` → `elicitation/create` 表单（提交写回 `updatedInput.answers`、跳过 `decline`、取消 `cancel`、无表单能力降级为 permission 请求）、`ExitPlanMode` 计划审批卡片与拒绝提示、普通 permission 允许时带 `updatedInput`、`TodoWrite` 实时与历史转 `plan`、`usage_update`（含读取失败/超时不影响回合结束）、`availableCommands`（Claude/Antigravity 的 `/compact`、Codex 为空）、附件经 `POST /v1/assets` 上传进入 `options.images`/`options.files`、首次派发后迟到空闲快照与真实重连后的回合结束判定。
- **`tests/plugin-sidebar-refresh.test.mjs`**（应用侧渲染层）：`running`/`starting` 状态识别、会话从运行中转出触发刷新检测、`starting → running` 不算结束、无结束不触发、流式期间不重复触发、空/畸形输入安全。面板表单提交返回 `conversationId` 时打开对应会话由 `PluginPanelView` 实现，随集成验证（该测试不覆盖 React 组件）。

测试从 `ACP_REMOTE_SMARTROUTER_PLUGIN_DIR` 或同级 `acp-remote-extensions-smartrouter` 目录解析插件源码；找不到时相关用例跳过。插件 0.3.4 起不再包含旧版 ACP Remote 内核的兼容逻辑，0.7.0 要求 ACP Remote `>=0.1.0-beta.7`；更早内核会在插件市场中标记为不兼容并拒绝安装。

真实 SmartRouter 验收建议：

1. 安装 SmartRouter 0.10.3，在「设置 → 插件 → SmartRouter → 设置」（或侧栏标题栏齿轮）粘贴 Key 保存；观察连接栏出现陶土色 SmartRouter 图标，侧栏工作区出现该服务器的会话与工作区目录。
2. 打开「设置 → 插件 → SmartRouter → 项目」：逐行确认项目和工作区；点击某个项目行内的「更换」/「选择」，在系统目录选择器选一个本机 POSIX 目录，确认 `linux-folders.json` 写入该绑定、侧栏关联会话移动到该目录下；再改回另一个本机目录。确认设置页不再显示服务器项目路径、旧绑定表单和全局远程控制开关。
3. 如果保存了多个 Key，点击连接栏图标切换到另一把 Key，确认工作区、侧栏额度和额度面板切换到对应服务器；再点击另一个连接下的 SmartRouter 会话，确认侧栏卡片额度与标题栏「额度详情」跟随该选中会话的连接。
4. 点击 ACP Remote 的「新对话」，在“创建方式”中切换到 SmartRouter：确认为与 Host 共用的表单壳和底部按钮；连接（多连接时）、对话类型（未就绪项带原因）、项目以表单字段呈现。选择项目后点击「开始对话」并确认客户端打开新会话；选择「新建项目」后在同一表单填写名称，并通过目录选择器选择可选本机文件夹，提交后确认项目创建并直接打开新会话，且会话出现在对应工作区。确认侧栏标题栏信息图标能打开额度详情、齿轮能打开设置页，卡片底部没有按钮；通用 Harness 选择器里没有 SmartRouter。
5. 打开一个 Claude 会话，确认模型、思考强度、权限模式和「隔离运行」选项可用；切换后发送消息，确认 SmartRouter 侧收到对应选项；在输入框输入 `/` 确认有 `/compact`（Codex 会话没有），发送 `/compact` 确认被当作命令/文本交给 SmartRouter。
6. 用回形针发送一张图片、一个 PDF 和一个文本文件，确认网关收到 `POST /v1/assets` 上传且消息带附件；确认 SmartRouter 客户端/历史里能看到这些附件，ACP Remote 重新打开会话时历史消息末尾显示「📎 名称」。
7. 在 Claude 会话里触发 `AskUserQuestion`（例如让模型提问/选择），确认出现单选/多选提问卡片：提交后 SmartRouter 收到答案并继续；分别验证「跳过」与「取消」对应的回复；如用旧客户端（不声明 `elicitation.form`）验证降级为普通审批卡片。
8. 以计划模式触发 `ExitPlanMode`，确认卡片标题为「计划，等你确认」且选项为「批准并执行」/「继续修改计划」；批准后执行，拒绝后确认 SmartRouter 收到「用户没有批准这个计划，请继续规划」并继续规划。
9. 触发 `TodoWrite`，确认界面显示为任务计划（实时与重新打开会话后一致），不是普通工具卡。
10. 每轮结束后确认上下文用量有 `usage_update`；断开网关或让 messages 请求失败，确认回合仍能正常结束。
11. 在 ACP Remote 重命名会话，确认 SmartRouter 网关标题随之更新（`PUT /v1/sessions/:id`）。
12. 回合结束后不手动刷新，观察侧栏卡片额度/历史是否自动刷新；外部其他设备产生的新消息确认仍需要侧栏刷新或连接切换才会出现。发一条消息触发首轮回复时确认回合不会提前结束；网络抖动/重连后确认只重放一次、不会重复订阅或提前结束回合。
13. 在设置页移除一个连接：确认 Key 被删除、该连接 Harness 注销、active 回退到剩余连接、侧栏不再显示该连接；该连接下已有会话无法继续，重新添加同一把 Key 后恢复可用。
14. 删除一个关联会话，确认它从侧栏消失；重新点击连接图标刷新同步后该会话不再出现，SmartRouter 客户端里对应会话也被归档。
15. 确认已归档的 SmartRouter 会话在 ACP Remote 中没有查看/恢复入口（网关不提供列出/恢复接口），不会重新出现在侧栏。
16. 在 Linux 上为会话设置「完全放行（整个 Key）」：确认 `~/.acp-remote/smartrouter/isolation/active.json` 记录该连接与会话、出现 `<Key id>.route.json`，与当前授权项目/工作区匹配的会话在普通消息中会附加本机 SSH 说明；把唯一放行的会话改回「隔离（仅 VPS）」后两个文件中的通道状态消失。重启 ACP Remote / 重载插件后，只要仍有会话选择完全放行，通道自动恢复。
