# 安全与权限

ACP Remote 采用**本地优先、显式授权、可信代码**的安全模型：会话、工作区文件和大多数凭据保存在你选择的电脑或服务器上；跨设备能力（Peer 共享、网关、执行节点、插件市场、更新）各自有独立的信任边界。理解这些边界比记住某一条安全设置更重要。

## 威胁模型与边界

| 组件 | 信任与能力边界 |
| --- | --- |
| 桌面应用与 Host | 运行在你的操作系统账户下。Host 通过 stdio 与本机或 SSH 隧道通信，不监听网络端口（Android 端仅监听随机回环地址）。 |
| Harness 与 ACP 适配器 | 由你安装并启用的插件提供；在 Host 上以你的账户权限运行，能执行命令、读写工作区。Harness 自身发起的工具审批由 ACP 权限卡片呈现。 |
| 插件 | **可信本地代码**，运行在独立扩展宿主进程中，拥有当前用户权限；不是安全沙箱。 |
| 附近电脑共享（Peer） | 面向可信局域网/可信网关。发现与握手明文，配对后应用层加密；没有 TLS/PKI、账号体系或审计日志。 |
| 共享网关（`/acp-peer`） | 负责设备登记、转发与下线通知，不保存会话记录；同一网关设备互相可见名称、平台、身份标识与共享状态。 |
| Windows 执行节点 | 通过 SSH 启动轻量 Agent；节点身份为持久化 Ed25519 公钥，能力调用由短时签名 Grant 授权。 |
| Android 客户端 | 会话数据、身份与插件在应用私有目录；WebView 只连接应用内的随机回环地址，明文网络仅允许 `127.0.0.1`。 |
| 更新与插件市场 | 更新包、市场索引与下载走 HTTPS；发布清单由 OpenPGP 签名；插件包校验 SHA-256；Harness/插件作者身份尚未签名验证。 |

**最终边界是你的操作系统账户**：能读取你用户目录的人可以读取应用状态、会话记录、插件密钥（回退明文时）、Peer 身份与 token、Windows 节点 `identity.json` 等。请使用系统账户隔离、锁屏和磁盘加密，不要与他人共用同一个系统账户。

## SSH Host Key 与远程凭据

### 常规 SSH 服务器（Host）

- 使用系统 OpenSSH，参数包含 `BatchMode=yes`（不弹出密码输入，仅支持密钥或 ssh-agent）、`ConnectTimeout=12`、`ServerAliveInterval=30` 与 `StrictHostKeyChecking=accept-new`。
- **首次连接**会信任并记录服务器主机密钥到本机 `known_hosts`；之后主机密钥发生变化会导致连接失败。请在首次连接前通过可信渠道核对主机指纹；也可以使用 SSH 配置别名（读取 `~/.ssh/config`、密钥与 `known_hosts`）或手动填写私钥文件。
- 连接建立后客户端会把 `host/host.mjs` 上传到服务器 `~/.acp-remote/host.mjs` 并启动；升级客户端重连时会校验并更新该文件。
- 远程 Host 的 Harness 账号、配置与凭据位于服务器用户目录下，不由客户端直接持有密码。

### Windows 执行节点与部署助手（更严格）

- 官方 `official.ssh-node-transport` 插件与 `scripts/deploy-windows-node.mjs` 使用 `StrictHostKeyChecking=yes`，**必须先通过系统 `ssh` 或 `ssh-keyscan` 把 Windows 主机密钥写入受信任的 `known_hosts`**，否则连接/部署会失败。
- 插件表单可填写 SSH 私钥路径、Known-hosts 文件和 HostKeyAlias；不填时使用系统 OpenSSH 默认配置。
- 除了 SSH 主机密钥，执行节点还锁定**节点应用身份**（Stable Node ID + Ed25519 公钥），详见下文[Windows 执行节点](#windows-执行节点)。

### 文件在 A 时的 SFTP 受限密钥

当 Linux 客户端选择“文件在 A、服务器 B 要用”时：

- 客户端生成一把专用 ed25519 密钥（`sftp_key`，存放在应用状态目录），把公钥以 `restrict,command="internal-sftp"` 追加到电脑 A 的 `~/.ssh/authorized_keys`，注释中包含 `acp-remote-sftp`。该密钥只能做 SFTP，不能开 shell 或转发端口。
- 服务器 B 通过已有 SSH 连接上的反向隧道访问 `127.0.0.1` 的临时转发端口，并用 `sshfs` 挂载电脑 A 的目录；挂载点只位于 B 的 `~/.acp-remote/workspaces/` 下，会话结束/删除或连接断开时卸载。
- **撤销授权**：删除电脑 A `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 注释的行。若 A 的 sshd 不在 22 端口，可用 `ACP_REMOTE_A_SSHD_PORT`；用户名可用 `ACP_REMOTE_A_USER` 覆盖。
- 共享挂载仅 Linux 客户端支持；Windows 客户端不写入 `authorized_keys`，也不支持该模式。该方案不向公网开放端口，但每次连接都会临时授权 B 的 sshfs 挂载所选目录。

## 凭据存储与权限

| 数据 | 存储方式与位置 | 保护级别 |
| --- | --- | --- |
| 插件密钥（`ctx.secrets`，包括 Harness API Key、SmartRouter Key、额度公社登录等） | `<stateDir>/plugin-secrets.json`，按插件 ID 隔离 | 主进程可用时用 Electron `safeStorage` 加密；不可用时回退为 `0600` 明文 JSON 并记录警告。密钥只回传给所属插件，不写入 `state.json`、会话日志、事件 payload 或状态快照 |
| Host 环境变量（兼容方式） | Host 的 `~/.acp-remote/env`（每行 `KEY=VALUE`，支持注释和引号） | 建议权限 `0600`，Host 启动时加载一次；进程环境已有的同名变量优先。不要让密钥进入启动设置或 `env` 描述符（它们是明文） |
| 共享凭据作用域（Codex/DSH 登录凭据） | Host 的 `~/.acp-remote/credentials/<digest>/` | 目录 `0700`，canonical 文件 `0600`（Codex `auth.json`，DSH `.credentials.yaml`）；由 Host 的 Profile 符号链接使用（无法建链接时回退独立副本） |
| 隔离 Profile 配置 | Host 的 `~/.acp-remote/profiles/<digest>/` | `0700`，保存路由配置（Codex `config.toml`、DSH provider patch 等）与会话状态，不保存密钥值 |
| Harness 登录任务 | 仅 Host 与控制器内存 | 不写入 `state.json` 或日志；Host 清理 ANSI 并对输出中的密钥变量值脱敏，输出和并发有上限，超时/断开终止进程树 |
| 附近电脑身份与配对 | `<stateDir>/peer-identity.json`、`peers.json` | `0600` 明文存储（含 Ed25519 私钥与配对 token），**不是系统 keychain**；Windows 上 `chmod` 语义不生效 |
| 应用状态、会话与附件 | `<stateDir>/state.json`、`conversations/*.jsonl`、`attachments/`、`drafts.json`、`plugin-secrets.json` 等 | 依赖用户目录权限，未整体加密；Windows 依赖账户隔离 |
| Windows 节点身份 | `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json` | Agent 以 `0600` 权限写入（Windows 上依赖用户目录 ACL）；丢失/删除后会变成新节点 |
| Android 数据 | 应用私有目录（会话、身份、插件、`profile/update.apk`） | 依赖 Android 应用沙箱；不开启系统备份（`allowBackup=false`） |

::: warning 不要在明文位置填密钥
Harness 设置页的“启动设置/附加环境变量”会明文保存在客户端 `state.json` 与 Host 注册表；插件描述符的 `env` 也会明文写入 Host 注册表。API Key/Token 应使用 Harness 设置页的凭据表单、插件自己的设置页（`ctx.secrets`），或 Host 的 `~/.acp-remote/env`。
:::

## 隔离 Profile 与共享凭据作用域

Beta13 引入的 Profile 机制把**路由配置**与**凭据**分开管理：

- **Profile 范围**由 Host、插件、Harness 和模型路由组成，保存稳定 Profile ID、provider/model 完整路由、ACP 配置选项、运行时版本指纹、凭据引用 `credentialRef` 与配置 revision。Profile 只保存稳定的 `credentialRef`，**不保存密钥值**。
- 每个会话记录创建时使用的 `harnessProfileId` 与 `harnessProfileRevision`。Profile 修改后，新会话使用新 revision，已有原生线程保持原绑定；切换供应商通过新会话或显式迁移完成。
- Host 为 Profile 创建 `~/.acp-remote/profiles/<digest>/` 隔离目录，权限 `0700`；Codex 使用隔离的 `CODEX_HOME`，DSH 使用隔离的 `DSH_HOME`，并通过 `ACP_REMOTE_PROFILE_DIR`、`ACP_REMOTE_PROFILE_REVISION` 向其他 Harness 暴露统一上下文。
- **非凭据配置播种**：新 Profile 会从 Host 用户已有配置播种非凭据配置（Codex 复制 `~/.codex/config.toml`，DSH 用 `profiles/acp/cordis.patch.yml` 替换空/默认模板），已有 Profile 文件不覆盖，复制文件权限 `0600`。
- **共享凭据作用域**：同一 Host、插件和 Harness 下的路由 Profile 默认共享同一个 `credentialRef`，对应 `~/.acp-remote/credentials/<digest>/`；也可以显式指定不同 `credentialRef` 隔离凭据（可在 Harness 设置页的 Profile 元数据中编辑名称与 `credentialRef`）。
- **登录/登出同步**：在 Harness 设置页登录或保存 API Key（provision）成功后，凭据写入 canonical 并链接/同步到同作用域所有 Profile；登出（`harness.auth` 退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）会清空 canonical 并移除同作用域 Profile 的凭据，且已初始化作用域不会从旧 Host 文件“复活”。
- **显式环境变量优先**：显式 `CODEX_HOME` / `DSH_HOME` 保持权威、不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。

相关背景与限制见 [Harness 与登录](./harnesses.md) 和 [插件开发与 AI 工作区](./plugin-development.md)。

## 工具审批、权限卡与表单提问

- **工具审批**：Harness 发 ACP `session/request_permission`，Host 转成 `session.permission` 通知，界面显示允许/拒绝卡片（`PermissionCard`），回复经 `session.permissionReply` 回传。选项来自 Harness（通常有允许一次、始终允许、拒绝一次、始终拒绝等）。
- **表单提问**：Harness 发 `elicitation/create`（`form` 模式），Host 校验 schema 后显示 `QuestionCard`，支持单选、多选、文本、数字/整数、布尔和数组字段；按钮「提交回答」「跳过」「取消」分别对应 ACP 的 `accept`/`decline`/`cancel`。`url` 模式的 elicitation 目前不支持，Host 会让 Harness 降级。
- **Harness 支持差异**：Codex ACP（≥2.17）与 Claude Agent ACP（≥0.119）在客户端声明 `elicitation.form` 后启用提问；SmartRouter 适配器把 `AskUserQuestion` 和 `ExitPlanMode` 转成提问/审批卡片；当前 DSH ACP 配置不发送 elicitation（仅有工具审批）。
- **审批由 Harness 行为决定**：某些 Harness 对工作区内读写自动放行，是否弹出审批卡片取决于其 ACP 适配器和自身策略；ACP Remote 只负责呈现与回传，不替 Harness 决定命令内容。
- **桥接工具边界**：`local_shell` 把工作区设为当前目录，但命令本身仍可访问工作区外的位置；文件工具（`local_read_file`/`local_write_file`/`local_list_dir`）会检查路径与符号链接/junction 解析后的真实路径，拒绝工作区外访问。Windows 节点文件工具限制在节点工作区内（读上限约 2 MiB、写上限约 8 MiB），终端能力 PowerShell 属于高风险能力，渲染能力只执行 Agent 配置的 renderer profile，模型不能把任意 PowerShell 塞进渲染模板。
- **共享会话审批**：默认由被访问方确认工具请求和提问；被访问方可在「附近电脑 → 已配对的电脑 → 对方访问我」把某台电脑设为「对方可审批工具」，仅影响该方向。只读或离线时审批被禁用/拒绝。取消回合的权利始终保留在被访问方。

## 插件扩展宿主与信任边界

- **独立扩展宿主**：插件不运行在 Electron 主进程或渲染进程，而由主进程通过子进程（Electron 下 `ELECTRON_RUN_AS_NODE=1` 复用自带 Node）运行 `plugin-host.mjs`，用换行分隔 JSON 通信。宿主崩溃或卡死可由核心重启，不拖垮整个应用；但插件仍以当前用户权限运行，**扩展宿主用于隔离崩溃/事件循环，不是安全沙箱**。
- **声明式界面**：插件贡献的设置页、面板、侧栏组件、主题、桌宠等都返回可序列化 JSON，由宿主统一渲染；渲染进程不直接加载第三方 React 代码或 DOM。生产环境渲染层启用严格 CSP、`contextIsolation`、`sandbox`，禁用 `nodeIntegration`，阻止渲染层导航，外部链接只允许 `http://`/`https://` 并交给系统浏览器。
- **安装来源与校验**：默认市场索引 `https://extension.hi55555.cn/index.json`；安装时校验 `plugin.json` 的 `id`、`version`、`apiVersion`、`engines.acpRemote`，下载包校验 SHA-256 与大小，安全解压（拒绝绝对路径、`..`、符号链接），原子替换到 `<stateDir>/plugins/<id>/`，失败回滚旧版本。官方 `official.*` 插件随应用只读分发并默认启用；只有默认索引的 `official.*` 条目允许本地检测后自动安装。
- **第三方安装确认**：非官方条目（以及自定义市场索引的所有条目）每次安装/更新前都会弹出系统对话框，展示插件 ID、版本、市场来源和市场声明的发布者 ID；取消则不下载或启用。
- **尚未做到**：发布者身份签名、审核流程、权限强制与恶意插件防护尚未实现；`publisher` 字段只用于展示，**权限声明不限制插件对操作系统的访问**（插件页会明确提示）。SHA-256 只保证从索引到下载包的一致性，前提是索引本身通过 HTTPS 获取。请只使用可信插件市场与可信插件。
- **本地开发调试**：打开插件目录或在开发者页选择源码目录时，桌面端会弹出原生信任确认；确认后监听源文件自动重载，退出应用后授权失效（源码不会被删除）。本地市场只允许回环地址；`dev` 与桌面插件都以当前用户权限执行代码。不要代替他人确认信任提示。
- **插件密钥**：见上文凭据表。插件数据（`ctx.storage`）按插件 ID 隔离，单插件总量上限 1 MiB；插件停用/卸载会卸载监听与清理钩子，但移除已安装插件时默认保留其设置、密钥和 `ctx.storage` 数据。
- **Harness 插件与适配器**：启用带 Harness 的插件后，描述符与适配器文件会全量同步到所有已连接的 Host（本机或 SSH），并在这些 Host 上运行；目前没有按插件选择目标 Host 的授权/白名单、适配器签名或沙箱。一键安装会在 Host 上执行 npm 安装脚本（最小化环境、错误输出脱敏），因此只应针对信任的插件与官方市场。
- **Android 插件**：只发现官方市场声明 `platforms: ["android"]` 的插件；运行在应用进程权限的 Worker 中，安装前有权限确认；不能运行依赖桌面 CLI、SSH 或独立 Host 子进程的插件。

插件系统的更多设计见 [插件市场与常用插件](./plugins.md)。

## 附近电脑共享权限

- **全局共享模式**：每台电脑对“别人访问我”只有一个全局共享模式（`off`/`read`/`continue`），不能按工作区或会话细分；开启共享后对方能拿到本机当前全部会话目录与历史（单会话历史按约 5 MiB 截断），并只读浏览共享工作区文件。
- **只读 vs 可继续**：只读允许查看历史、事件、工作区列表和只读预览；所有写操作（`prompt`/`cancel`/`setOption`/`create`/`permissionReply`/`questionReply`）都由监听方服务端再次校验并返回 `EPERM`。可继续还允许取消回合、改选项、审批/回答和新建会话。`workspace.read`/`conversation.history` 等都限制在工作区内并做符号链接检查。
- **审批委托是每方向独立的**：默认 `approve:"owner"` 由本机确认；改为 `approve:"peer"` 只影响对方访问本机的方向。只应把审批权委托给可信电脑；被委托方可以触发 Harness 工具执行，并读取共享会话历史（可能包含代码或密钥片段）。
- **身份与加密**：每台电脑生成 Ed25519 身份（`peerId = p_ + sha256(公钥) 前 16 位十六进制`）；一次配对成功后共用同一对身份与随机 token；每条连接各自用临时 X25519 + HKDF-SHA256 派生 AES-256-GCM 方向密钥，并用 Ed25519 签名和 HMAC 证明校验双方身份与 token。配对码为 6 位数字、120 秒有效、同一请求输错 5 次作废；待处理配对和每来源数量有限额。
- **明文与限制**：发现帧、配对消息和握手消息是明文；发现开启后局域网内任何人都能探测到 `peerId`、显示名、主机名、平台、TCP 端口和源地址。配对通道由 X25519 保护，但理论上主动中间人可在多次重新发起配对时反复尝试 6 位码，因此应在可信局域网/可信网关内配对。配对完成后的连接有 token 与身份签名，不依赖配对码。
- **本地存储**：身份私钥与 token 明文保存在 `0600` 文件中，没有 keychain；Windows 上权限位不生效。长期密钥泄露可冒充设备，直到对方取消配对。
- **撤销与审计**：没有 actor/来源标识和审计日志，访问方的消息/审批与本地无法区分；`断开` 只断开并暂停自动重连，不是撤销；真正撤销要「取消配对」。取消时若对端离线，对端旧记录仍在，但重连会被 `ENOTRUSTED` 拒绝，需要重新配对。
- **Android/网关边界**：同一网关设备可见名称、平台、身份标识和共享状态；网关不保存会话记录，但当前没有账号准入和逐用户配额。手机仅在访问电脑时不需要开启监听；如开启反向共享，仍然按本机共享模式与全局范围暴露本机会话。使用非个人化显示名，只批准自己发起的配对；断开网关不会取消配对。

详细步骤与端口排查见 [附近电脑共享（Peer）](./peer-sharing.md)。

## Windows 执行节点

- **节点身份**：Windows Agent 首次启动生成 Ed25519 密钥并写入 `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`；`nodeId = p_ + sha256(公钥 Base64) 前 16 位十六进制`，是稳定应用身份。**不要删除 identity.json**；删除后重新生成会被 A 视为新设备，需要重新确认。IP、DHCP 租约或显示名变化不会改变节点 ID。
- **首次发现与锁定**：首次添加采用受 SSH host key 保护的信任首次发现——客户端先完成 `StrictHostKeyChecking=yes` 的 SSH 连接，再把 Agent 返回的公钥写入配置（`expectedNodeId`/`expectedPublicKey`）；后续连接会拒绝节点 ID 或公钥变化。官方插件表单不暴露 `allowUnsigned`，节点配置保持公钥固定。
- **能力 Grant**：A 为每次能力调用签发短期（约 60 秒）Ed25519 Grant，包含版本、ID、issuer、issuerPub、subject、resource（`capability:<nodeId>/<pluginId>/<kind>/<capabilityId>`）、actions（需包含 `capability.invoke`）、constraints（如 `expiresAt`）、issuedAt 和签名。Agent 每次 `capability.invoke` 都验证受信 issuer、subject、resource、动作、时间戳、过期时间和签名，签名无效/过期/不匹配即拒绝。
- **工作区与能力约束**：文件工具与渲染输入/输出限制在节点工作区（默认 `%USERPROFILE%\ACP Remote Workspace`）内，路径穿越与工作区外路径被拒绝；当前官方 Agent 注册三项能力：`terminal.shell`（Windows PowerShell，高风险）、`storage.workspace`（工作区内文件读写）、`document.render`（受控文档渲染，产物返回元数据与 SHA-256）。文档渲染只接受 Agent 配置的 renderer profile（在 B 上通过 `ACP_REMOTE_NODE_RENDERERS` 配置命令模板），模型不能注入任意 PowerShell 作为 renderer 命令。
- **LAN 发现只是提示**：节点 UDP 发现公告中的能力只用于展示和候选筛选；实际执行仍经过 SSH 通道、节点身份、公钥与 Grant 校验。发现公告不授予任何访问权。
- **部署与系统副作用**：部署助手会在 B 上写入 `windows-node-agent.mjs`、创建持久化目录和工作区、注册登录时计划任务 `ACP Remote Windows Node`、启动文件夹启动器 `ACP Remote Windows Node.cmd`，并创建/更新名为 `ACP Remote Node Discovery` 的入站 UDP（`45874`，Profile Any）防火墙规则；需要时还会停止旧的 Agent 进程。B 仍需 Windows OpenSSH Server、Node.js 和可用的用户会话。
- **边界**：当前原型未提供完整 Invocation 审计、流式进度、取消、artifact 持久 ID 等（仍在后续垂直切片）；执行节点能力仍在快速演进中。节点工作区不是操作系统沙箱：`terminal.shell` 仍可执行工作区外命令，只应接入可信局域网并保护 Windows 账户。

更多字段与操作见 [Windows 执行节点](./windows-node.md) 和 [MCP 与多节点网络](./execution-network.md)。

## 更新签名与校验

发布产物由一把专用 OpenPGP 发布密钥签名：

```text
UID:         ACP Remote Release <acp-remote@hi55555.cn>
Primary key: ed25519, [C], expires 2029-12-26
Signing subkey: ed25519, [S], expires 2028-12-26
指纹:        4726 C98F 6EBD C4BF 3611  75EA 1ABA 6E42 C6EF FF46
```

公钥保存在仓库 `signing/acp-remote-archive-keyring.asc`，也会随 Release 发布。验证下载的 Linux 安装包或清单时，将 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 与待校验文件放到同一目录：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

- **AppImage** 另有分离签名 `*.AppImage.asc`，可单独 `gpg --verify acp-remote-<版本>-linux-x86_64.AppImage.asc acp-remote-<版本>-linux-x86_64.AppImage`。
- **APT 源** 的 `Release` / `InRelease` / `Release.gpg` 使用同一把密钥签名；安装公钥后 `apt update` 会校验签名。`beta` 通道包含预发布与最新版本，`stable` 只包含正式版。
- **Windows 安装包**（NSIS）目前**没有代码签名**，首次运行 SmartScreen 可能提示“未知发布者”；请核对下载来源、文件哈希并验证 `SHA256SUMS.txt.asc`。Windows 应用内增量更新会校验更新包与 blockmap。
- **Android APK** 使用本地测试签名，系统安装器会校验包名、`versionCode` 递增与签名一致；应用内更新会先按 `SHA256SUMS.txt` 校验完整 APK 的 SHA-256，再交给系统安装。签名不一致、包名不匹配、版本号未递增或校验失败不会安装。
- **应用内更新渠道**：预发布版本使用下载站 `beta/` 通道，正式版使用 `stable/` 通道；Windows NSIS 与 Linux AppImage 支持应用内更新和增量下载，`.deb` 由 APT/系统包管理器更新。可用 `ACP_REMOTE_DISABLE_UPDATER=1` 关闭更新检查（仅排错用）。
- 如果无法验证签名，请停止安装并从官方下载页或 GitHub Releases 重新获取产物。

## 许可证与第三方声明

- ACP Remote 采用 **ACP Remote 非商业学习许可 1.1**（`LicenseRef-ACP-Remote-NCL-1.1`）。默认仅允许自然人用于非商业学习目的（个人学习、非商业课堂教学/学习、非商业学术研究）；**公司、学校、非营利组织、政府机构等组织使用以及任何商业使用都需要作者事先书面许可**。禁止使用本软件或其任何部分训练/微调 AI 模型、改名、移除署名等；作者可随时撤销许可（详见 `LICENSE`）。`LICENSE-FAQ.md` 仅帮助理解，不是许可条款。商业/组织授权见 `COMMERCIAL.md`，贡献代码前需阅读 `CONTRIBUTING.md` 并同意 `CLA.md`。
- 第三方组件声明见仓库根目录 `THIRD-PARTY-NOTICES.md`（由 `pnpm generate:notices` 生成，涵盖运行时依赖及 Vite 打包的前端依赖），Electron 自带的 Chromium 与 Node.js 许可文本随应用以 `LICENSES.chromium.html` 和 `LICENSE.electron.txt` 发布。各第三方组件仍受其自身许可证约束。
- 插件源码和插件市场位于独立仓库，插件、适配器和相关服务可能使用各自许可证（例如 SmartRouter 协议实现与插件/适配器有独立许可声明）；安装或分发插件前请核对其来源与许可证。你的工作区文件、对话、提示词与输出归你或原权利人所有。

相关阅读：[Android 与移动端](./mobile-android.md) · [升级到 Beta14](./upgrading.md) · [常见问题](./faq.md)
