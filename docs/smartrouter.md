# SmartRouter 接入（插件市场插件 `official.smartrouter`）

> 状态：实验性实现，针对 SmartRouter 2.5.0 网关的 `cf2.` Key、REST `/v1/*` 与 WebSocket `/v1/ws` 协议。
> 插件源码在独立仓库 `acp-remote-extensions` 的 `plugins/official-smartrouter/`，通过 `extension.hi55555.cn` 插件市场分发；自动测试使用 `tests/smartrouter-fake.mjs` 模拟网关，真实 SmartRouter 服务器上的验收步骤见本文末尾。

## 它解决什么问题

SmartRouter 是另一套远程 AI 工作软件：网关保存在 VPS 上，客户端用一把 `cf2.` Key 认证，对话属于 SmartRouter 的“项目”，Claude Code / Codex / Antigravity 都在服务器上运行。ACP Remote 这边则通过 ACP 协议驱动 Harness，工作区与执行环境可选。

这个插件做两件事：

1. **只配置 SmartRouter Key**：从插件市场安装后，在「设置 → 插件 → SmartRouter → 设置」中填写 `cf2.` Key（左侧栏卡片的「配置」按钮也会直接打开这里）；保存后校验 Key。项目、会话、本机文件夹和可用的对话类型（Claude/Codex/Antigravity）都由插件自动拉取，不再让用户填写项目 ID/本机文件夹或选择 Harness。
2. **自动同步并进入会话**：插件把 SmartRouter 的会话自动镜像成 ACP Remote 的关联会话（放在客户端侧栏的 `SmartRouter` 工作区分组下），并导入已有历史；点击侧栏会话或面板里的会话即可进入。侧栏/面板的「新建会话」会在 SmartRouter 自动选择项目与可用对话类型创建会话，然后在客户端打开对应的 ACP Remote 会话。

## 组成

| 文件 | 作用 |
| --- | --- |
| `acp-remote-extensions/plugins/official-smartrouter/plugin.json` | 插件清单（id `official.smartrouter`，API v1） |
| `acp-remote-extensions/plugins/official-smartrouter/index.mjs` | 插件入口：设置页、侧栏与面板、密钥与配置文件同步、Harness 注册 |
| `acp-remote-extensions/plugins/official-smartrouter/client.mjs` | 网关客户端：`cf2.` Key 解析、REST、WebSocket 重连与订阅补发 |
| `acp-remote-extensions/plugins/official-smartrouter/adapter.mjs` | ACP 适配器：stdio JSON-RPC 与 SmartRouter REST/WS 的双向翻译 |
| `acp-remote-extensions/public/packages/official.smartrouter-0.2.1.tar.gz` | 插件市场分发包（由 `node scripts/build.mjs` 生成） |
| Host 的 `~/.acp-remote/plugin-harnesses/` | 插件通过 `ctx.harnesses.register` 贡献的适配器文件（`adapter.mjs`、`client.mjs`），由 ACP Remote 内核在 `harness.sync` 时部署 |
| 插件密钥存储 | SmartRouter Key 保存在插件密钥存储中，创建会话时通过 `secrets` 映射注入适配器环境变量 `ACP_SMARTROUTER_TICKET`（不写入 Host 注册表） |
| `~/.acp-remote/plugin-harnesses.json` | 内核同步的插件 Harness 注册表（只保存描述符，不含 Key） |

插件不再手写 `~/.acp-remote/harnesses.json`；SmartRouter Harness 由插件通过 `ctx.harnesses.register` 贡献，并随 `harness.sync` 同步到已连接的 Host。

## 协议映射

| ACP Remote / ACP | SmartRouter |
| --- | --- |
| 插件贡献的适配器型 Harness（命令为 Host 的 Node，参数为已部署的 `adapter.mjs`） | 适配器进程由 Host 启动，每个 ACP 对话一个进程 |
| `initialize` | 声明 `loadSession`、`sessionCapabilities.resume`、`close` |
| `session/new` | 读取配置的 Key；自动选择可用且已就绪的对话类型，自动复用最近的 SmartRouter 项目（没有则创建 `SmartRouter`），再 `POST /v1/sessions`（兼容旧的 `attachSessionId` 配置，但新流程不再使用） |
| `session/resume` | 校验会话（`GET /v1/sessions/:id`），不重放历史 |
| `session/load` | 校验会话并分页读取 `GET /v1/sessions/:id/messages`，把历史转成 ACP 的 `session/update`（当前 ACP Remote 创建/恢复对话时一般走 `session/resume`，不会重复显示历史） |
| `session/prompt` | WebSocket 发送 `chat.send`（带 `clientMessageId`、`options: { model, effort, permissionMode }`），等待这一轮结束的 `complete` 帧 |
| `session/update` 流式文本 / 思考 / 工具 | WS 的 `stream_delta`、`text`、`thinking`、`tool_use`、`tool_result` 帧翻译为 `agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update` |
| `session/cancel` | WS `chat.abort`，30 秒未收到 `complete` 则按 `cancelled` 结束 ACP 这一轮 |
| `session/request_permission` | WS `permission_request` 转成 ACP 请求；用户选择后回复 WS `chat.permission-response` |
| `session/set_config_option` | 修改适配器记录的本轮选项（`model`、`effort`、`permission_mode`），随下一条 `chat.send` 的 `options` 发送 |
| 额度查询 | 面板的「刷新额度」调用 `POST /v1/quota/refresh`，查看缓存值用 `GET /v1/quota` |

连接 WebSocket 时固定使用 `?client=mobile` 并用 `smartrouter` + `key.<秘密>` 子协议：这是 SmartRouter 给手机/网页客户端的方式，不会把用户的 SmartRouter 桌面客户端挤下线，也不要求项目先绑定 Windows 本机文件夹。适配器发出的 `chat.send` 不携带 `cwd`，工作目录始终由 SmartRouter 会话所在项目决定。

## 使用

1. 启动 ACP Remote，打开「设置 → 插件 → 插件市场」，找到 **SmartRouter** 并点击「安装」（或「更新」；应用本体不再内置插件）。
2. 左侧栏出现 SmartRouter 卡片；未配置时点「配置」打开「设置 → 插件 → SmartRouter → 设置」，粘贴 SmartRouter 管理端签发的 `cf2.` Key 并保存。**只需要 Key**，没有项目、本机文件夹或 Harness/对话类型选项。
3. 保存后插件会校验 Key、把 Key 存入插件密钥存储、通过 `ctx.harnesses.register` 贡献适配器型 Harness（内核在 `hello` 后与插件变更时通过 `harness.sync` 将其同步到已连接的 Host），并自动拉取项目和会话。插件会自动连接本机 Host、刷新 Harness（无需手动点「刷新 Harness」或新建对话时选择 SmartRouter）。
4. SmartRouter 会话会自动出现在 ACP Remote 的侧栏会话列表（`SmartRouter` 工作区分组），同时出现在插件面板的「SmartRouter 会话」列表。点击任意会话即可进入对应 ACP Remote 会话，并同步它的历史与新消息。
5. 点击侧栏卡片或面板的「新建会话」/「新建 SmartRouter 会话」，插件会自动选择最近的 SmartRouter 项目和可用的对话类型，创建 SmartRouter 会话并打开对应的 ACP Remote 会话。
6. 面板里的「额度」表单会调用 SmartRouter 的额度刷新（在服务器上查询一次 Claude 额度）；侧栏卡片显示会话数、运行/排队数与 Claude 5 小时/本周额度剩余。

插件市场发布步骤（在独立工作区 `acp-remote-extensions` 中进行）：

```sh
cd acp-remote-extensions
node scripts/build.mjs   # 生成 public/index.json 与 public/packages/*.tar.gz
```

然后把 `public/` 部署到 `extension.hi55555.cn` 的静态目录（见该仓库 `README.md` 与 `deploy/nginx-extension.conf`）。

## 范围与已知限制

- **会话镜像只支持本机 Host**：SmartRouter 的适配器型 Harness 会像其他插件 Harness 一样通过 `harness.sync` 同步到所有已连接的 Host（由 Host 的 Node 运行，联网访问 SmartRouter 网关），但插件通过 `ctx.conversations.sync` 镜像/关联的会话只支持本机 Host；在远程 Host 上手动选择 SmartRouter Harness 新建的会话不会出现在本机的关联会话列表里。SmartRouter 的 Claude/Codex 始终在 SmartRouter 自己的 VPS 上运行，这与 ACP Remote 远程 Host B 的文件/环境模型并不一致，因此不提供远程 Host 的一键配置/镜像路径。
- **历史与同步**：首次同步/打开会话时插件会把 SmartRouter 历史导入关联会话的客户端记录并继续同步标题与新消息；在 SmartRouter 客户端外部产生的新消息要在插件刷新（侧栏卡片刷新、面板刷新或约 5 分钟周期）或再次打开该会话后才会更新到客户端。正在运行的会话不会被历史替换（避免覆盖当前生成）。
- **工作区语义**：关联会话统一使用插件自动创建的工作区 `~/.acp-remote/workspaces/SmartRouter`，用户无需选择；SmartRouter 的 Claude/Codex 实际在 VPS 运行，文件在服务器项目目录。若 SmartRouter 项目本身已绑定本机文件夹且桌面端在线，网关仍按其自带的本机远程控制说明执行，这与 ACP Remote 的 A 桥接是两套机制。
- **恢复后的模型选项**：SmartRouter 的 `GET /v1/sessions/:id` 不返回消息级的模型/推理强度/权限模式；`session/resume` 后适配器按 SmartRouter 模型列表默认值重建配置项，不保证与上次发送时的选项一致。
- **断线补发**：适配器会保存每个会话已见的 `seq` 并在重连后重新订阅；若一轮在断线期间已经结束，只能在重新订阅时看到 `isProcessing: false` 并结束这一轮，已错过的流式文本不会补发到 ACP Remote 对话记录（SmartRouter 客户端会从自己的历史刷新）。
- **协议版本依赖**：直接依赖 SmartRouter 2.5.0 的网关 REST/WS 帧格式（`cf_hello`、`chat.send`、`stream_delta`、`complete`、`permission_request` 等）。SmartRouter 网关升级后可能需要同步适配；测试以假网关覆盖协议形状，不保证对未来版本自动兼容。
- **不支持 `supportsOnlyA`**：适配器只是另一个远程 Harness，无法隐藏 SmartRouter 服务端的原生工具，因此 `supportsOnlyA: false`；选择“仅 A 环境”会被 ACP Remote 明确拒绝。
- **TLS**：Key 里的网关地址必须是 `https://<IP>`，由 Node 的 TLS 校验；测试时可设置 `ACP_SMARTROUTER_INSECURE=1` 允许 `http://127.0.0.1:<port>`。生产环境不会接受 http。
- **Key 落盘**：Key 保存在插件密钥存储中（系统安全存储可用时加密），创建会话时通过 `secrets` 映射以环境变量 `ACP_SMARTROUTER_TICKET` 注入适配器子进程；不写入 Host 的注册表或 `plugin-harnesses/`。旧版插件可能遗留明文保存 Key 的 `~/.acp-remote/smartrouter/config.json`（0600），升级后请删除该目录。环境变量对同用户进程可见，请不要共享该用户会话。
- **许可证**：SmartRouter 是 AGPL-3.0。这里按协议独立实现客户端（未复制 SmartRouter 源码），插件/适配器随 ACP Remote 以 MIT 发布；如需分发修改后的 SmartRouter 或其代码片段，请自行确认 AGPL 义务。

## 测试与验收

自动测试：

```sh
node --test --test-concurrency=1 tests/smartrouter.test.mjs
```

覆盖：`cf2.` Key 解析、ACP 初始化、`session/new` 自动建项目、流式文本去重、思考/工具调用、配置项切换、`session/cancel` 与 `chat.abort`、权限双向转发、`session/load` 历史重放、`session/resume`、插件只凭 Key 保存配置、侧栏/面板自动同步会话并将其关联为 ACP Remote 会话、点击会话打开并刷新历史、新建 SmartRouter 会话后通过 ACP 适配器发送消息与收到回复，以及通过 `Controller` 走完纵向链路。另有一项测试从已构建的 `acp-remote-extensions/public/index.json` 启动本地市场服务，验证 `official.smartrouter` 安装并启用。

测试会从环境变量 `ACP_REMOTE_SMARTROUTER_PLUGIN_DIR` 或同级目录 `../acp-remote-extensions-smartrouter`、`../acp-remote-extensions` 解析插件源码；找不到时相关用例跳过（应用仓库本身不再携带插件源码）。市场安装测试同理从 `ACP_REMOTE_SMARTROUTER_MARKET_DIR` 或同级目录的 `public/` 读取已构建产物。

真实 SmartRouter 验收建议：

1. 在 SmartRouter 管理端复制一把 `cf2.` Key（建议用测试 Key，避免影响正式 Key 的并发/排队）。
2. 在「设置 → 插件 → 插件市场」安装 SmartRouter；在侧栏点「配置」或进入「设置 → 插件 → SmartRouter → 设置」，只粘贴 Key 保存。面板应自动显示当前连接信息、项目、会话与额度；不需要选择 Harness、填写项目 ID 或本机文件夹。
3. 观察 ACP Remote 侧栏出现 `SmartRouter` 工作区分组及 SmartRouter 会话；点击一个会话进入，应看到导入的历史。发送一条消息，应看到流式文本、工具调用和最终回复。
4. 点击「新建会话」/「新建 SmartRouter 会话」，确认会自动创建 SmartRouter 会话并打开对应的 ACP Remote 会话，发送消息后回复正常；在 SmartRouter 客户端也能看到该对话。
5. 在 SmartRouter 客户端里向某个已关联会话补充消息后，刷新 SmartRouter 侧栏卡片或重新打开该会话，确认客户端记录同步更新。
6. 在 SmartRouter 桌面端保持在线时验证：适配器的连接不会把桌面端挤下线；手机端也仍可同时查看同一会话。
