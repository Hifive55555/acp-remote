# SmartRouter 接入（插件市场插件 `official.smartrouter`）

> 状态：实验性实现，针对 SmartRouter 2.5.0 网关的 `cf2.` Key、REST `/v1/*` 与 WebSocket `/v1/ws` 协议。
> 插件源码在独立仓库 `acp-remote-extensions` 的 `plugins/official-smartrouter/`，通过 `extension.hi55555.cn` 插件市场分发。
> SmartRouter 0.3.4 要求 ACP Remote `>=0.1.0-beta.3`：会话收编、删除归档和连接作用域依赖该版本起提供的 `pluginConnectionId`、`conversation.deleted` 会话快照与 `pluginWorkspacePinned` 接口；更早的内核会在插件市场中把该插件标记为不兼容并拒绝安装/加载。

## 它解决什么问题

SmartRouter 是另一套远程 AI 工作软件：网关保存在 VPS 上，客户端用 `cf2.` Key 认证，对话属于项目，Claude Code / Codex / Antigravity 都在服务器上运行。本插件把 SmartRouter 的会话接入 ACP Remote：

1. **只配置 SmartRouter Key**：在「设置 → 插件 → SmartRouter → 设置」中添加 `cf2.` Key（左侧栏卡片的「配置」按钮会直接打开这里）；页面里只有 `cf2.` Key 一个输入框，项目、会话、可用对话类型和额度都自动拉取。
2. **多服务器连接栏**：SmartRouter 允许保存多把 Key，但同一时间只连接一把（与 SmartRouter 桌面客户端一致）。插件在左侧服务器连接栏显示每个 SmartRouter 服务器图标，点击哪个就切换到哪个连接；下方工作区只显示该服务器的会话，侧栏卡片和额度面板显示该服务器的额度。
3. **自动同步会话**：插件把每个连接的 SmartRouter 会话镜像为 ACP Remote 关联会话，工作区使用该会话所属 SmartRouter 项目绑定的本机文件夹；没有可用绑定时才回退到 `~/.acp-remote/workspaces/SmartRouter/<服务器名>/<项目名>/`。导入历史并同步标题、模型列表等；会话绑定的 Harness 也按连接区分，切换当前连接不会改变已有会话使用的网关。从 ACP Remote「新对话」直接用 SmartRouter Harness 创建的会话会按原生会话 ID 收编进对应连接作用域，保留用户选择的工作区和标题，不生成重复的 `Untitled Session` 镜像。
4. **删除会同步归档**：在 ACP Remote 删除关联会话会归档对应的 SmartRouter 会话，并保留本地删除标记；刷新侧栏或下次同步不会重新导入。
5. **会话选项**：会话输入框上方可选择 SmartRouter 的模型、思考强度、权限模式；选项会随 `chat.send` 发送。
6. **额度面板**：面板只显示当前连接的额度（Claude、Codex、Antigravity 可用时显示剩余进度条与重置时间），不再显示会话数、运行/排队等（这些在工作区或 SmartRouter 客户端可见）。
7. **主题色**：SmartRouter 连接图标、侧栏卡片和面板使用香蕉黄（`oklch(0.82 0.17 96)`）。

## 组成

| 文件 | 作用 |
| --- | --- |
| `acp-remote-extensions/plugins/official-smartrouter/plugin.json` | 插件清单（id `official.smartrouter`，API v1） |
| `acp-remote-extensions/plugins/official-smartrouter/index.mjs` | 插件入口：设置页、连接栏/侧栏/面板、连接与密钥管理、Harness 贡献、会话同步 |
| `acp-remote-extensions/plugins/official-smartrouter/client.mjs` | 网关客户端：`cf2.` Key 解析、REST、WebSocket 重连与订阅补发 |
| `acp-remote-extensions/plugins/official-smartrouter/adapter.mjs` | ACP 适配器：stdio JSON-RPC 与 SmartRouter REST/WS 的双向翻译 |
| `acp-remote-extensions/public/packages/official.smartrouter-0.3.4.tar.gz` | 插件市场分发包（由 `node scripts/build.mjs` 生成） |
| `~/.config/SmartRouter Client/linux-folders.json` | SmartRouter Linux 客户端保存的“项目 → 本机文件夹”绑定（只读；可用 `ACP_SMARTROUTER_CLIENT_DIR` 指定数据目录） |
| `~/.acp-remote/workspaces/SmartRouter/<服务器名>/<项目名>/` | 项目未绑定可用本机文件夹时的回退关联会话工作区（由插件通过 `ctx.conversations.sync` 指定） |
| Host 的 `~/.acp-remote/plugin-harnesses/` | 插件通过 `ctx.harnesses.register` 贡献的适配器文件（由 ACP Remote 内核同步） |

插件不再手写 `~/.acp-remote/harnesses.json`；适配器只从环境变量 `ACP_SMARTROUTER_TICKET` 读取 Key（由 `ctx.secrets` + `secrets` 映射注入），旧的 `~/.acp-remote/smartrouter/config.json`、`ACP_SMARTROUTER_CONFIG` 与 `attachSessionId` 机制已在 0.3.4 移除。每个连接贡献一个独立 Harness。

## 协议映射

| ACP Remote / ACP | SmartRouter |
| --- | --- |
| 插件贡献 Harness（每个连接一个 `kind: smartrouter-<id>`，`pluginConnectionId` 标记连接作用域） | Host 用插件适配器启动 ACP 进程，环境变量带该连接的 Key |
| `session/new` | 自动选择可用且已就绪的对话类型，自动复用最近的 SmartRouter 项目（没有则创建），再 `POST /v1/sessions` |
| `session/resume` | 校验会话（`GET /v1/sessions/:id`），不重放历史 |
| `session/load` | 校验会话并分页读取历史并转成 ACP `session/update` |
| `session/prompt` | WebSocket `chat.send`（带 `options: { model, effort, permissionMode }`），等待 `complete` |
| `session/update` 流式文本 / 思考 / 工具 | WS 的 `stream_delta`、`text`、`thinking`、`tool_use`、`tool_result` 转成 ACP 更新 |
| `session/cancel` | WS `chat.abort`，30 秒未收到 `complete` 则按 `cancelled` 结束 |
| `session/request_permission` | WS `permission_request` 转成 ACP 请求；用户选择后回复 `chat.permission-response` |
| `session/set_config_option` | 修改模型、思考强度和权限模式，随下一条 `chat.send` 发送 |
| 额度查询 | 面板/侧栏使用 `GET /v1/quota`；「刷新额度」调用 `POST /v1/quota/refresh` |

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

从 ACP Remote「新对话」直接用 SmartRouter Harness 创建的会话属于用户手动创建：核心在创建时写入 `pluginId`、`pluginConnectionId` 和 `pluginWorkspacePinned: true`，后续同步只把它收编进 SmartRouter 连接作用域，不改写用户选择的 Host、工作区和标题；如果旧版本曾为同一个 SmartRouter 原生会话生成过一个 `Untitled Session` 镜像，同步会保留用户创建的会话并清理旧的插件镜像（不会归档 SmartRouter 会话）。

删除关联会话时，插件归档对应的 SmartRouter 会话（与 SmartRouter 客户端的“删除对话”一致：从列表移除并归档，服务器上的对话记录仍保留），并记录本地删除标记直到网关列表不再包含该会话；因此刷新侧栏或下次同步不会重新导入。如果同一 SmartRouter 原生会话仍被另一个 ACP Remote 会话使用，则只隐藏/清理被删的那条，不归档网关会话。

注意：ACP Remote 的工作区用于侧栏归组、文件预览和适配器进程 `cwd`；SmartRouter 里的 Agent 实际执行目录仍由 SmartRouter 项目决定。只有在 SmartRouter 桌面端在线并启用本机远程控制时，VPS 上的 Agent 才会通过 SmartRouter 自己的 SSH 通道操作绑定的本机文件夹；ACP Remote 的 A 侧桥接/挂载不会介入 SmartRouter 会话。

## 使用

1. 在 ACP Remote 的「设置 → 插件 → 插件市场」安装或更新 **SmartRouter**。
2. 在「设置 → 插件 → SmartRouter → 设置」或左侧栏 SmartRouter 卡片的「配置」中粘贴 `cf2.` Key 并保存；需要多个 SmartRouter 服务器时继续粘贴另一把 Key。
3. 左侧服务器连接栏出现 SmartRouter 香蕉黄图标；点击图标切换到对应 SmartRouter 服务器，工作区、侧栏卡片额度与额度面板随连接切换。
4. 会话自动出现在其 SmartRouter 项目绑定的本机工作区下（未绑定时在 `~/.acp-remote/workspaces/SmartRouter/<服务器>/<项目>/`）；点击会话进入并同步历史。新建会话使用侧栏卡片或面板的「新建会话」，会建在当前连接项目列表最前面的项目里（SmartRouter 按创建时间从新到旧排列），并沿用该项目的工作区。也可以点击「新对话」选择 SmartRouter Harness 和任意工作区创建会话；该会话会按原生会话 ID 收编到对应 SmartRouter 连接下，并保留你选择的工作区与标题。
5. 在会话输入框上方切换模型、思考强度、权限模式后发送消息即可。
6. 面板「刷新额度」查询一次当前连接的额度。
7. 删除 Sidebar 中的 SmartRouter 关联会话：确认后会话消失，SmartRouter 侧对应会话会被归档；再次刷新侧栏或重新点击 SmartRouter 连接图标，已删除会话不会回来。

插件市场发布步骤（在独立工作区 `acp-remote-extensions` 中进行）：

```sh
cd acp-remote-extensions
node scripts/build.mjs   # 生成 public/index.json 与 public/packages/*.tar.gz
```

然后把 `public/` 部署到 `extension.hi55555.cn` 的静态目录（见该仓库 `README.md` 与 `deploy/nginx-extension.conf`）。

## 范围与已知限制

- **同一时间连接一个 SmartRouter 网关**：与 SmartRouter 桌面客户端一致（可保存多把 Key，但只连接当前一把）；切换连接时不会迁移已有会话，已有会话仍使用创建它的连接对应的 Harness。
- **工作区绑定来源**：SmartRouter 的 Linux 绑定保存在本机 SmartRouter 客户端数据目录；如果 ACP Remote 与 SmartRouter 客户端不在同一台电脑（或项目绑定的是另一台电脑的 Windows 路径），无法读取时使用回退工作区。当前没有在 ACP Remote 里新建/改绑 SmartRouter 项目的界面；新建会话复用该连接项目列表最前面的项目。
- **工作区与执行目录不同**：ACP Remote 工作区取 SmartRouter 项目绑定的本机文件夹（用户从「新对话」手动创建的会话保留用户选择的工作区），但 SmartRouter 服务端 Agent 的默认工作目录仍是 VPS 项目目录；本机文件访问依赖 SmartRouter 桌面端自己的本机远程控制。
- **删除语义**：删除 ACP Remote 关联会话会归档 SmartRouter 会话（不是物理删除，对话记录仍保留在服务器上）。若删除时 SmartRouter 网关不可达，本地删除标记会先让会话保持隐藏，并在后续同步时重试归档。若同一原生会话还有另一个 ACP Remote 会话存在，则只删除当前条目，不归档网关会话。
- **手动创建的会话不会被移动**：从「新对话」用 SmartRouter Harness 创建的会话保留所选工作区，不会因为 SmartRouter 项目绑定而改变归组；自动同步/插件内新建的会话仍跟随项目绑定的本机文件夹。
- **只支持本机 Host**：插件运行在 ACP Remote 的扩展宿主进程里；通过 `ctx.harnesses.register` 贡献的适配器会随 `harness.sync` 同步到所有已连接的 Host，但关联会话目前只在本机 Host 上创建。
- **历史与同步**：首次同步/打开会话或刷新侧栏卡片时，插件会导入/刷新 SmartRouter 历史；正在运行的会话不会被历史替换。外部新消息按侧栏刷新/连接切换同步。
- **模型选项**：关联会话的模型、思考强度、权限模式由插件在同步时根据网关模型列表生成；运行中的会话由适配器持有当前选择，适配器重启后按默认模型列表重建（SmartRouter 的会话详情不返回上次选项）。
- **不支持 `supportsOnlyA`**：适配器无法隐藏 SmartRouter 服务端原生工具，`supportsOnlyA: false`。
- **TLS**：Key 里的网关地址必须是 `https://<IP>`；测试可设置 `ACP_SMARTROUTER_INSECURE=1` 允许 `http://127.0.0.1:<port>`。
- **协议版本依赖**：直接依赖 SmartRouter 2.5.0 的 REST/WS 帧格式，网关升级后可能需要同步适配。
- **许可证**：SmartRouter 是 AGPL-3.0；这里按协议独立实现客户端。插件/适配器由独立仓库 `acp-remote-extensions` 分发，其许可由该仓库单独声明。

### 尚未接入的接口

对照 ACP Remote `0.1.0-beta.3` 与当前 SmartRouter 2.5.0 协议，以下接口/能力尚未接入（不影响基本收发消息，但属于已知缺口）：

- **侧栏上下文与标题栏操作**：侧栏 `render` 未使用 `input.context.selectedHarness`，卡片、额度和「新建会话」只跟随连接栏当前连接，不随选中会话所属 SmartRouter 连接变化；也未使用 `headerActions`，「详情」仍在卡片底部按钮里。
- **插件事件与回写**：只订阅 `conversation.deleted`；未处理 `conversation.renamed`，在 ACP Remote 重命名关联会话不会调用 SmartRouter `PUT /v1/sessions/:id` 回写标题；未订阅 `turn.*`/`message.completed`，外部新消息和额度不会在回合结束时自动刷新（依赖侧栏刷新、连接切换和 5 分钟轮询）。`ctx.effect`、`ctx.conversations.rename` 未使用。
- **ACP 能力**：适配器不发布 `available_commands_update`（`/` 菜单没有 Harness 原生命令）、`usage_update`（无会话级 token/上下文用量）、`config_option_update`、`current_mode_update`、`plan`（计划/待办），也不发 `elicitation/create`（没有表单提问卡片；权限请求固定为允许/拒绝）；未提供 ACP 模式（`availableModes`/`session/set_mode`，Host 当前也只支持配置项）；`promptCapabilities` 全为 `false`（不支持图片/音频/PDF 附件，文本附件由 Host 回退为文本块）；忽略 `session/new` 的 `mcpServers`（A 侧 bridge MCP 工具不可用于 SmartRouter 会话）；历史转换只覆盖 text/thinking/tool_use/tool_result/error，插件同步时单会话最多取 5 页 × 200 条（1000 条），适配器 `session/load` 最多 5 页 × 500 条（2500 条）。
- **SmartRouter 网关接口**：`renameSession` 未接入（同上）；`setFolder` 未接入，不能在 ACP Remote 绑定/改绑项目本机文件夹；新建会话不能选择或创建项目（复用项目列表第一项，没有项目时创建默认 `SmartRouter` 项目），也不能选择对话类型（自动选第一个就绪的 Claude/Codex/Antigravity）；已保存的连接没有删除入口；没有已归档会话的查看/恢复入口。
- **运行范围**：插件自动镜像和新建关联会话只在本机 Host；其他 Host 用「新对话」手工创建的 SmartRouter 会话可以被收编并保留 Host/工作区、删除时归档，但不会被自动镜像。关联会话同步、额度刷新和「新建会话」只针对连接栏当前连接；`supportsOnlyA: false`。

## 测试

```sh
node --test --test-concurrency=1 tests/smartrouter.test.mjs
```

覆盖：`cf2.` Key 解析、ACP 会话与流式/工具/权限/取消、插件只凭 Key 保存配置（设置页）、会话同步与历史导入、按 SmartRouter 项目绑定解析本机工作区（网关 `localFolder` + Linux `linux-folders.json` + 回退路径）、从「新对话」创建的会话被收编并保留工作区/标题、旧重复镜像清理、删除关联会话后归档 SmartRouter 会话且同步不会重新导入、会话模型/思考强度/权限模式选项在 `chat.send` 中生效、多个 SmartRouter 连接保存与连接栏切换（同一时间一个 active）、面板只显示额度与香蕉黄主题、从已构建插件市场安装、旧内核（`0.1.0-beta.1`/`0.1.0-beta.2`）拒绝安装 0.3.4。测试从 `ACP_REMOTE_SMARTROUTER_PLUGIN_DIR` 或同级 `acp-remote-extensions-smartrouter` 目录解析插件源码；找不到时相关用例跳过。插件 0.3.4 起不再包含旧版 ACP Remote 内核的兼容逻辑，要求 ACP Remote `>=0.1.0-beta.3`（更早内核会在插件市场中标记为不兼容并拒绝安装）。

真实 SmartRouter 验收建议：

1. 安装 SmartRouter 0.3.4，在「设置 → 插件 → SmartRouter → 设置」（或侧栏「配置」）粘贴 Key 保存；观察连接栏出现香蕉黄 SmartRouter 图标，侧栏工作区出现该服务器的会话与工作区目录。
2. 如果 SmartRouter 项目已绑定本机文件夹（例如 SmartRouter 客户端项目列表里已选过文件夹），确认侧栏工作区目录就是该本机文件夹路径；如果项目未绑定，确认落在 `~/.acp-remote/workspaces/SmartRouter/<服务器>/<项目>/`。
3. 点击连接栏图标切换到另一把 Key（如果保存了多个），确认工作区、侧栏额度和额度面板切换到对应服务器。
4. 打开一个会话，确认模型、思考强度、权限模式选项可用；切换后发送消息，确认 SmartRouter 侧收到对应选项。
5. 点击「详情」确认面板只显示当前连接的额度（不含会话数/运行/排队）。
6. 点击「新对话」选择 SmartRouter Harness 和你自己的任意工作区创建会话，发送一条消息；确认侧栏 SmartRouter 作用域下出现该会话，且位于所选工作区、标题不被 `Untitled Session` 覆盖；刷新侧栏或重新点击连接图标后不出现重复的 `Untitled Session`。
7. 删除该会话，确认它从侧栏消失；重新点击连接图标刷新同步后该会话不再出现，SmartRouter 客户端里对应会话也被归档。
