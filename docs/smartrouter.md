# SmartRouter 接入（插件市场插件 `official.smartrouter`）

> 状态：实验性实现，针对 SmartRouter 2.5.0 网关的 `cf2.` Key、REST `/v1/*` 与 WebSocket `/v1/ws` 协议。
> 插件源码在独立仓库 `acp-remote-extensions` 的 `plugins/official-smartrouter/`，通过 `extension.hi55555.cn` 插件市场分发；自动测试使用 `tests/smartrouter-fake.mjs` 模拟网关，真实 SmartRouter 服务器上的验收步骤见本文末尾。

## 它解决什么问题

SmartRouter 是另一套远程 AI 工作软件：网关保存在 VPS 上，客户端用一把 `cf2.` Key 认证，对话属于 SmartRouter 的“项目”，Claude Code / Codex / Antigravity 都在服务器上运行。ACP Remote 这边则通过 ACP 协议驱动 Harness，工作区与执行环境可选。

这个插件做两件事：

1. **适配 SmartRouter Key**：从插件市场安装后，在左侧栏 SmartRouter 卡片点「配置」，在面板里粘贴 `cf2.` Key，校验并保存；侧栏展示连接状态与额度摘要，面板展示当前 Key 的项目、最近会话与额度。
2. **把 SmartRouter 会话接入 ACP Remote**：把 SmartRouter 注册成一个普通自定义 Harness（`kind: smartrouter`，显示名 SmartRouter）；选中它新建对话时，可以在面板里填一个已有 SmartRouter 会话 ID 来**接入并继续**该会话，也可以让适配器按工作区目录名自动创建 SmartRouter 项目和新会话。

## 组成

| 文件 | 作用 |
| --- | --- |
| `acp-remote-extensions/plugins/official-smartrouter/plugin.json` | 插件清单（id `official.smartrouter`，API v1） |
| `acp-remote-extensions/plugins/official-smartrouter/index.mjs` | 插件入口：侧栏与面板、密钥与配置文件同步、Harness 注册 |
| `acp-remote-extensions/plugins/official-smartrouter/client.mjs` | 网关客户端：`cf2.` Key 解析、REST、WebSocket 重连与订阅补发 |
| `acp-remote-extensions/plugins/official-smartrouter/adapter.mjs` | ACP 适配器：stdio JSON-RPC 与 SmartRouter REST/WS 的双向翻译 |
| `acp-remote-extensions/public/packages/official.smartrouter-0.1.0.tar.gz` | 插件市场分发包（由 `node scripts/build.mjs` 生成） |
| 插件激活/保存时复制的文件 | 把 `client.mjs`、`adapter.mjs` 复制到 `~/.acp-remote/smartrouter/` |
| `~/.acp-remote/smartrouter/config.json` | 适配器配置（0600）：Key、默认项目、provider、本机文件夹、待接入会话 ID |
| `~/.acp-remote/harnesses.json` | 注册的 `smartrouter` Harness（0600） |

## 协议映射

| ACP Remote / ACP | SmartRouter |
| --- | --- |
| 自定义 Harness `smartrouter`（命令为当前应用可执行文件，参数是复制出来的 `adapter.mjs`） | 适配器进程由 Host 启动，每个 ACP 对话一个进程 |
| `initialize` | 声明 `loadSession`、`sessionCapabilities.resume`、`close` |
| `session/new` | 读取配置的 Key；若配置里有一次性 `attachSessionId`，`GET /v1/sessions/:id` 直接接入；否则按 `cwd` 的名称复用/新建项目（`GET /v1/projects`、`POST /v1/projects`）再 `POST /v1/sessions` |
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
2. 左侧栏出现 SmartRouter 卡片；未配置时点「配置」打开面板，粘贴 SmartRouter 管理端签发的 `cf2.` Key；按需填写：
   - **默认项目**：SmartRouter 的项目 ID 或名称；留空则新建对话时按 ACP Remote 工作区目录名自动复用/创建；
   - **本机文件夹**：可选，仅当 SmartRouter 桌面端的本机远程控制需要时填写，必须是 Windows 绝对路径；填写且默认项目存在时会调用 `PUT /v1/projects/:id/folder` 绑定。
3. 点击「保存并连接」。插件会校验 Key（`GET /v1/me`），把 Key 保存到插件密钥存储，同时写入 `~/.acp-remote/smartrouter/config.json`（0600），复制适配器并注册 `smartrouter` Harness。
4. 在左侧连接栏对本机 Host 点击「刷新 Harness」（若之前已经连上）；新建对话时选择 **SmartRouter**。
5. 若要接入已有 SmartRouter 会话：在侧栏点「详情」打开面板，在「最近会话」表里复制会话 ID，填到「接入已有会话」并提交；下一次用 SmartRouter Harness 新建对话会直接接入该会话。这个待接入 ID 是一次性的，创建后自动清除。
6. 面板里的「额度」表单会调用 SmartRouter 的额度刷新（在服务器上查询一次 Claude 额度）；侧栏卡片显示连接状态、运行/排队数与 Claude 5 小时/本周额度剩余。

插件市场发布步骤（在独立工作区 `acp-remote-extensions` 中进行）：

```sh
cd acp-remote-extensions
node scripts/build.mjs   # 生成 public/index.json 与 public/packages/*.tar.gz
```

然后把 `public/` 部署到 `extension.hi55555.cn` 的静态目录（见该仓库 `README.md` 与 `deploy/nginx-extension.conf`）。

## 范围与已知限制

- **只支持本机 Host**：插件运行在桌面应用进程里，写入的 `harnesses.json` 和适配器文件在电脑 A 本地。通过 SSH 添加的远程服务器 B 上的 Host 读取的是 B 的 `~/.acp-remote/harnesses.json`；目前插件 API 没有访问 SSH Host 文件系统的能力，远程 Host 需要后续内核扩展（Host 协议/插件 API 增量）才能一键配置。本版不提供远程 Host 的手工部署路径：SmartRouter 的 Claude/Codex 始终在 SmartRouter 自己的 VPS 上运行，这与 ACP Remote 远程 Host B 的文件/环境模型并不一致。
- **历史显示**：接入已有会话后，ACP Remote 的对话记录只保存接入之后产生的新消息；SmartRouter 侧原有完整历史仍在 SmartRouter 客户端中。
- **工作区语义**：SmartRouter 的 Claude/Codex 在 VPS 上运行，文件在服务器项目目录。ACP Remote 选择的工作区目录只用于命名/匹配 SmartRouter 项目，不会自动变成 SmartRouter 的工作目录；如果同时绑定 SmartRouter 的本机文件夹且 SmartRouter 桌面端在线，网关会按它自己的说明让 Claude 通过本机远程控制操作电脑，这与 ACP Remote 的 A 桥接是两套机制。
- **恢复后的模型选项**：SmartRouter 的 `GET /v1/sessions/:id` 不返回消息级的模型/推理强度/权限模式；`session/resume` 后适配器按 SmartRouter 模型列表默认值重建配置项，不保证与上次发送时的选项一致。
- **断线补发**：适配器会保存每个会话已见的 `seq` 并在重连后重新订阅；若一轮在断线期间已经结束，只能在重新订阅时看到 `isProcessing: false` 并结束这一轮，已错过的流式文本不会补发到 ACP Remote 对话记录（SmartRouter 客户端会从自己的历史刷新）。
- **协议版本依赖**：直接依赖 SmartRouter 2.5.0 的网关 REST/WS 帧格式（`cf_hello`、`chat.send`、`stream_delta`、`complete`、`permission_request` 等）。SmartRouter 网关升级后可能需要同步适配；测试以假网关覆盖协议形状，不保证对未来版本自动兼容。
- **不支持 `supportsOnlyA`**：适配器只是另一个远程 Harness，无法隐藏 SmartRouter 服务端的原生工具，因此 `supportsOnlyA: false`；选择“仅 A 环境”会被 ACP Remote 明确拒绝。
- **TLS**：Key 里的网关地址必须是 `https://<IP>`，由 Node 的 TLS 校验；测试时可设置 `ACP_SMARTROUTER_INSECURE=1` 允许 `http://127.0.0.1:<port>`。生产环境不会接受 http。
- **Key 落盘**：插件密钥存储里是加密保存（系统安全存储可用时）；为了让适配器子进程能读 Key，`~/.acp-remote/smartrouter/config.json` 以 0600 权限保存 Key 明文。这是本地同用户可读的边界，请不要共享该目录。
- **许可证**：SmartRouter 是 AGPL-3.0。这里按协议独立实现客户端（未复制 SmartRouter 源码），插件/适配器随 ACP Remote 以 MIT 发布；如需分发修改后的 SmartRouter 或其代码片段，请自行确认 AGPL 义务。

## 测试与验收

自动测试：

```sh
node --test --test-concurrency=1 tests/smartrouter.test.mjs
```

覆盖：`cf2.` Key 解析、ACP 初始化、`session/new` 自动建项目、流式文本去重、思考/工具调用、配置项切换、`session/cancel` 与 `chat.abort`、权限双向转发、`session/load` 历史重放、`session/resume`、一次性接入已有会话、插件面板/侧栏保存 Key/注册 Harness，以及通过 `Controller` 走完“插件配置 → 本机 Host 发现 SmartRouter → 创建对话 → 发送消息 → 助手回复”的纵向链路。另有一项测试从已构建的 `acp-remote-extensions/public/index.json` 启动本地市场服务，验证 `official.smartrouter` 安装并启用。

测试会从环境变量 `ACP_REMOTE_SMARTROUTER_PLUGIN_DIR` 或同级目录 `../acp-remote-extensions-smartrouter`、`../acp-remote-extensions` 解析插件源码；找不到时相关用例跳过（应用仓库本身不再携带插件源码）。市场安装测试同理从 `ACP_REMOTE_SMARTROUTER_MARKET_DIR` 或同级目录的 `public/` 读取已构建产物。

真实 SmartRouter 验收建议：

1. 在 SmartRouter 管理端复制一把 `cf2.` Key（建议用测试 Key，避免影响正式 Key 的并发/排队）。
2. 在「设置 → 插件 → 插件市场」安装 SmartRouter；在侧栏点「配置」，粘贴 Key。面板应显示当前连接信息、项目列表、最近会话与额度；错误时显示网关返回的中文/JSON 错误。
3. 在本机 Host 刷新 Harness，新建对话并选择 SmartRouter；发送一条简单消息，应看到流式文本、工具调用和最终回复。
4. 在侧栏点「详情」打开面板，在「最近会话」挑一个已有会话，把 ID 填入「接入已有会话」并提交；再新建一个 SmartRouter 对话，发送消息，确认它继续的是该 SmartRouter 会话（同时在 SmartRouter 客户端里能看到同一对话）。
5. 在 SmartRouter 桌面端保持在线时验证：适配器的连接不会把桌面端挤下线；手机端也仍可同时查看同一会话。
