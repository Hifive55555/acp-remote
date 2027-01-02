# Harness 与登录

Harness 是 ACP Remote 中真正运行 AI 助手（ACP Agent）的组件。从 Beta12 起，Host 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`；所有 Harness 都由插件市场里的官方插件提供，安装、运行环境、CLI/ACP 适配器、登录和健康检查统一在插件的「Harness 设置」页完成。

## 安装 Harness 插件

1. 打开「设置 → 插件 → 插件市场」。
2. 在分类中选择「Harness」，找到需要的工具（如 DSH、Codex、Claude），点击「安装」并确认信任提示。
3. 安装完成后插件会出现在「已安装的插件」中并默认启用，其贡献的 Harness 会同步到所有已连接的 Host。

首次连接**本机 Host** 时，客户端还会自动扫描本机 `PATH` 中已安装的 Harness 命令，自动安装命中的官方 Harness 插件，并对插件声明且缺失的 npm CLI/ACP 适配器执行自动安装（每个插件版本的同一组件在 24 小时内最多自动尝试一次；手动一键安装不受此限制）。自动扫描只针对本机 Host；远程 Host 需要在插件市场手动安装并启用。

> **信任与安全**：插件是可信的本地代码，运行在独立的扩展宿主进程中。一键安装会在 Host 上执行 `npm install`（可能运行包内安装脚本）或插件声明的官方安装脚本，请只使用可信的官方市场来源。插件的启用状态、Harness 描述符与适配器文件会同步到已连接的 Host，目前没有按插件选择 Host 的白名单或适配器沙箱。

## 官方 Harness 列表

官方 Harness 插件源码位于独立的市场仓库 `acp-remote-extensions/plugins/official-harness-*`，共 16 个：

| 插件 ID | Harness `kind` | 启动命令 / 适配器 | 仅 A 环境 |
| --- | --- | --- | --- |
| `official.harness-dsh` | `dsh` | 随插件提供的 `adapter.mjs` 启动 `dsh --profile acp --patch <增强桥>` | 支持（`supportsOnlyA: true`，使用 `onlyA` 补丁） |
| `official.harness-codex` | `codex` | `codex-acp`（`@agentclientprotocol/codex-acp`，自带兼容运行时） | 不支持 |
| `official.harness-claude` | `claude` | `claude-agent-acp`（`@agentclientprotocol/claude-agent-acp`，自带兼容运行时） | 不支持 |
| `official.harness-antigravity` | `antigravity` | `agy acp --app-data-dir appdata --disable-telemetry` | 不支持 |
| `official.harness-gemini` | `gemini` | `gemini --acp` | 不支持 |
| `official.harness-qwen` | `qwen` | `qwen --acp` | 不支持 |
| `official.harness-kimi` | `kimi` | `kimi acp` | 不支持 |
| `official.harness-opencode` | `opencode` | `opencode acp` | 不支持 |
| `official.harness-cursor` | `cursor` | `cursor-agent acp` | 不支持 |
| `official.harness-copilot` | `copilot` | `copilot --acp` | 不支持 |
| `official.harness-kiro` | `kiro` | `kiro-cli acp` | 不支持 |
| `official.harness-goose` | `goose` | `goose acp` | 不支持 |
| `official.harness-cline` | `cline` | `cline --acp` | 不支持 |
| `official.harness-auggie` | `auggie` | `auggie --acp` | 不支持 |
| `official.harness-mistral-vibe` | `mistral-vibe` | `vibe-acp` | 不支持 |
| `official.harness-factory-droid` | `factory-droid` | `droid exec --output-format acp-daemon` | 不支持 |

- 除 DSH 外，其余 15 个为**命令型 Harness**：插件只提供描述符与托管安装元数据，Host 负责查找并启动对应的 CLI/ACP 适配器。
- **DSH** 是携带适配器文件的适配器型 Harness，内置增强 ACP 桥（支持原生继续、压缩通知等）；Host 用托管或系统 Node.js 启动它。
- **Cursor CLI、Kiro CLI** 等没有官方 npm 包的 Harness 只提供文档与手动安装指引；也可以在启动设置中填写本机已安装 CLI 的完整命令路径。
- 只有声明并实现 `onlyA` 策略的 Harness 才支持“仅 A 环境”；其余 15 个官方 Harness 在新建会话中选择“仅 A”时会明确报错，不会悄悄退化为共享环境。

## 打开「Harness 设置」

入口：「设置 → 插件 → 已安装的插件」中点击该插件，进入「Harness 设置」页；插件卡片上也提供「打开 Harness 设置」入口。

页面内容自上而下包括：

1. **目标 Host 选择**：多 Host / 多 Harness 时可在顶部切换；Host 离线时仍可保存启动设置，但不会显示安装与检测操作。
2. **Harness 状态**：显示目标 Host 在线状态、默认命令与参数、解析到的命令与版本、Harness 状态、运行环境、节点运行时、托管安装目录、托管 Profile、发现的 Profile、健康状态、凭据与认证状态，以及「下一步」提示。
3. **运行环境与 Node.js 运行时**：见下一节。
4. **托管 Profile 与认证**：见后文。
5. **安装 CLI / ACP 适配器**：列出必装/可选组件与安装方式。
6. **启动设置**：按 Host 覆盖命令路径、附加参数与环境变量。

## 运行环境：自动 / 系统 PATH / 托管环境

在「启动设置」的「运行环境」中可以选择三种模式：

| 模式 | 行为 | 适用场景 |
| --- | --- | --- |
| 自动（优先使用 ACP Remote 托管环境，找不到时回退到系统 PATH） | 优先使用托管工具目录，找不到时再使用 Host `PATH` 中的可用程序 | 默认推荐；兼容已有环境与托管安装 |
| 仅使用系统 PATH | 只使用 Host 的 `PATH` 中已有命令，不使用托管目录 | 你希望完全由系统/自行管理的 CLI 提供 |
| 仅使用 ACP Remote 托管环境 | 只使用托管目录，忽略系统 `PATH` | 需要锁定版本、避免系统旧版本干扰（如过旧的 `codex-acp`） |

补充说明：

- **默认与优先级**：`auto` 是默认值，优先使用 ACP Remote 托管目录，系统 `PATH` 只作为回退；Host 会把当前仍注册的 Harness 对应的托管 `node_modules/.bin` 前插到 Host 的 `PATH`，Harness 进程继承该 `PATH`。插件停用或卸载后，对应目录不再进入 `PATH`，但磁盘文件保留。
- **托管目录**：npm 包安装到 `<Host 用户主目录>/.acp-remote/harness-tools/<pluginId>/<harnessId>/`；`~/.acp-remote/harness-tools/` 不会自动清理，可手动删除对应子目录。
- **Node.js 运行时**：Harness 需要 Node.js 时，可选择「ACP Remote 托管运行时」或「系统运行时」。托管运行时不可用或版本不满足 Harness 要求时，会在需要时自动下载；设置页会显示当前解析到的运行时来源和版本。
- **Windows**：通过 npm 全局安装的 Harness 命令通常是 `.cmd` 包装（如 `dsh.cmd`），Host 会按 `PATH` 与 `PATHEXT` 找到它并通过 `cmd.exe` 启动，不需要手工处理；无需修改全局 npm 前缀。

## 安装 CLI / ACP 适配器

「安装 CLI / ACP 适配器」区域由插件的 `setup` 元数据驱动：

- 列出每个组件的标签、说明、必装或可选、手动安装命令（POSIX 与 Windows 命令按平台展示）和安装文档链接。
- Host 在线、支持一键安装且当前命令缺失时，会出现「安装 `<组件>`」按钮。一键安装会在目标 Host 上运行官方安装器（npm 包会装进托管目录），安装完成后自动刷新 Harness 列表并重新探测版本。
- 如果已经安装过但状态仍未就绪，可点击「重新检测」；如果刚启用或更新了插件但 Host 还没列出该 Harness，请重新连接 Host。
- 如果你为命令型 Harness 填写了**自定义命令路径**，一键安装按钮会隐藏（安装默认包无法修复自定义路径）；请修正或恢复默认命令，或手动安装组件。
- 安装只提供 CLI/ACP 适配器，**不代替登录或订阅授权**；安装完成后仍需在「认证」区域完成登录、保存 API Key 或复用 Host 登录。
- 插件升级时，如果插件的 `minVersion` 或带版本的 npm 包要求未满足，客户端会对在线且支持 `harness.install` 的 Host 自动刷新对应托管目录；远程 Host 的首次安装仍由你点击一键安装触发。
- 旧 Host（不支持 `harness.install`）只隐藏一键安装按钮，仍可按手动命令安装并填写命令路径。`official.harness-dsh` 0.6.2 以下若出现桥接错误，请更新插件。

## 认证与登录

存在 `setup.auth` 元数据的 Harness 会在设置页显示「认证」区域。官方 16 个 Harness 插件都声明了 API Key 与「复用 Host 登录/配置」方式；除 DSH、Gemini、Qwen（订阅/账号登录需在 Host CLI 或会话内完成，由 `host` 方式说明步骤）外，其余 Harness 还提供一键登录命令。

### 认证方式

| 方式 | 工作机制 | 界面要点 |
| --- | --- | --- |
| **API Key** | 密钥加密保存在插件的密钥存储中，仅在此 Harness 启动时按声明的环境变量注入；带 `provision` 的 Harness（如 Codex）在保存时还会通过厂商 CLI 写入共享凭据作用域 | 「API Key」「保存 API Key」「替换 API Key」「移除 API Key」；提示将注入的变量名（如 `Injected as …`）；不会把密钥写入 Profile 状态或 Host 日志 |
| **订阅/账号登录** | 在 Host 上以该 Profile 的环境运行插件声明的登录命令（如 `codex login`），实时显示脱敏后的输出 | 「登录」/「重新登录」；有链接时显示「打开登录页面」；设备码方式解析「一次性验证码」并支持「复制验证码」；需要交互时填写「验证码或确认文本」并「发送」；可「取消登录」；完成后提示点击「检查健康状态」 |
| **复用 Host 登录/配置** | 沿用 Host 用户已有的 CLI 登录与自托管配置；Codex/DSH 通过共享凭据作用域复用 `auth.json` / `.credentials.yaml`，非凭据配置从 Host 播种 | 显示「Host 登录/配置」状态，并说明如何复用；不会为每个隔离 Profile 复制凭据 |

**登录流程细节**：

- 认证状态会显示为「未配置」「已配置 API Key」「已登录」「正在登录」「登录失败」「登录已取消」「尚未开始」或「Host 登录/配置可用」等。
- `loopback: true` 的浏览器登录（如 Codex 的「ChatGPT 订阅登录（浏览器，推荐）」）会在 Host 上启动本地登录服务；远程 Host 会通过 SSH 临时建立本地回调端口转发，浏览器授权后自动完成登录，无需复制验证码。若本地回调端口被占用或无法建立回调隧道，界面会提示改用设备码登录。
- 设备码登录（如 Codex 的「ChatGPT 订阅登录（设备码，备用）」）输出验证链接与一次性验证码，不依赖浏览器或端口转发。
- 登录任务只在 Host 与控制器内存中运行，不写入状态文件或日志；输出会去除 ANSI 转义并脱敏；支持取消，失败或断开时会终止进程树。
- 切换 Host 或重连服务器后，正在进行的登录任务不会保留，需要重新登录。

### 共享凭据作用域（Codex / DSH）

- Host 0.8.0 起，Codex 的 `auth.json` 与 DSH 的 `.credentials.yaml` 不再随每个路由 Profile 复制，而是存放在 Host 的共享凭据作用域 `~/.acp-remote/credentials/<digest>/` 中的 canonical 文件（权限 0600，目录 0700），由同作用域的所有隔离 Profile 通过符号链接（无法创建时回退独立副本）使用。
- 同一 Host、插件和 Harness 下的不同模型路由 Profile 默认共享同一个 `credentialRef`，所以新建会话、切换模型或创建新路由 Profile 通常不需要重新登录。也可以在 Profile 元数据中显式填写不同的「凭据引用」来隔离凭据；它只是标签，不包含密钥本身。
- 在设置页登录或保存 API Key（provision）成功后，凭据会同步回 canonical 并链接到同作用域的所有 Profile；登出（退出登录命令、Codex 会话内 `/logout` 或令牌失效自动 logout）会清空 canonical 并移除同作用域所有 Profile 的凭据。
- 首次播种/迁移按文件修改时间选择最新凭据（来自已有 canonical、Host 用户的 `~/.codex/auth.json` / `~/.dsh/.credentials.yaml` 或旧 Profile）；已初始化的作用域在登出清空后不会从旧 Host 文件“复活”。
- 显式 `CODEX_HOME` / `DSH_HOME` 仍保持权威，不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。
- 兼容方式：`~/.acp-remote/env`（每行 `KEY=VALUE`，支持 `#` 注释和引号，权限建议 `600`，Host 只在启动时加载并只补充未设置的变量）仍可使用，但更推荐通过设置页的认证区域管理密钥。

> 缺少凭据时，会话错误卡片会提供「配置 Harness 凭据」按钮。认证错误（包括 Codex 访问令牌无法刷新、刷新令牌被撤销或过期等）会归类为「认证错误」，并提示到 Harness 设置保存 API Key、重新登录或复用 Host 登录/配置。

## 启动设置（按 Host 覆盖）

「启动设置」只作用于当前选择的目标 Host，留空字段使用插件默认值：

- **命令路径**（仅命令型 Harness）：可填写命令名或可执行文件完整路径，解析时支持 `~` 与前导 `$HOME` 展开。目录、没有执行权限的文件不可用；填写自定义命令后不再显示一键安装。
- **附加参数**：每行一个参数，追加在插件默认参数之后。
- **环境变量**：每行一个 `KEY=value`，以 `#` 开头的行为注释；值会原样传给 Harness，**不会展开 `$HOME` 等 shell 变量**。可点击「插入模板」使用示例或插件提供的模板。
- 保存后立即同步到该 Host；清空字段保存或点击「恢复默认设置」会移除覆盖。覆盖只影响之后新启动/恢复的 Harness 进程，运行中的会话环境不会热更新。
- 启动设置会**明文保存**在客户端状态与 Host 注册表中，请不要在这里填写 API Key 或 Token。若把 Harness 声明的密钥环境变量误填进环境变量框，保存时客户端会将其移入加密的插件密钥存储。
- 界面支持「重新检测」「检查健康状态」「恢复默认设置」「保存启动设置」等操作；Host 离线时仍可保存启动设置，但安装与检测需要先连接 Host。

## 模型与附件能力

- 客户端不硬编码模型名，也不直接访问模型网关。模型列表、推理强度和其他配置项都来自 Harness 通过 ACP `session/new`（以及运行中的 `config_option_update`）报告的 `configOptions`。
- 推理强度兼容 `category: "thought_level"` 以及 `thinking_level`、`reasoning_effort`、`effort`、`推理强度` 等常见 id/名称；新会话默认值、Profile 选择与刷新恢复使用同一套识别规则。
- 每个会话的配置选择会保存到会话元数据；重新连接或重启后按 Harness 当前支持的选项重新应用；成功切换模型或思考强度后，同一 Host 上使用同一 Harness 的新会话会沿用“模型 + 思考强度”选择。
- 模型菜单支持搜索；菜单右侧的刷新按钮会重新连接当前会话、恢复原生会话（保留历史）并重新读取 Harness 的 `configOptions`，若只有选择值变化而目录不变则不会重建会话。会话运行中不能刷新。
- **附件能力**：Harness 会话级能力决定是否支持图片、音频、PDF 等附件；Beta13 起如果当前模型提供 `inputModalities` 或 `promptCapabilities` 元数据，有效附件能力会进一步按模型收窄，文件选择器、输入框校验与发送前校验都会拒绝该模型不支持的附件类型，切换模型后立即生效。详细限制见[会话与消息](./conversations.md)。
- 若发送后 Harness 返回“模型不受支持”类错误，客户端会自动刷新一次模型列表。
- 如果是供应商/模型服务配置问题（例如 Codex 内置模型目录与你的网关不匹配），可在服务器上调整 Harness 的模型目录/Provider 配置；隔离 Profile 会从 Host 已有配置播种自托管 provider 设置。

## 健康检查

点击「检查健康状态」会按当前选中的 Host 与 Harness 执行一次检查：

- 检查会临时创建一个 ACP 会话（使用当前处于活动状态的托管 Profile 的绑定与凭据），因此可能需要几秒钟；期间状态显示「检查中」。
- 结果状态：
  - **健康**：运行时、CLI/适配器和 ACP 会话都已准备好。
  - **降级**：CLI 存在，但运行时、会话初始化或模型服务等部分有问题；界面会显示具体原因（例如 Node.js 运行时版本不满足要求）。
  - **不可用**：Host 未连接、Harness 在 Host 上不可用，或配置/进程退出导致无法启动。
  - **尚未检查**：还没有运行过检查。
- 检查结果会保留显示，即使供应商或模型仍需配置；如果只是供应商/模型问题，先新建会话并在草稿页选择模型（创建/更新隔离 Profile）后再检查。
- 缺少有效凭据时，认证区域也会提示先保存 API Key 或完成登录；点击「下一步」提示会引导你完成安装、认证，再运行健康检查并新建会话选择模型。

## 常见错误与处理

| 现象 / 错误类别 | 常见原因 | 处理建议 |
| --- | --- | --- |
| 命令未找到 / 提示安装 CLI 或适配器 | CLI 或 ACP 适配器未安装，托管目录缺失，或自定义路径错误 | 在「Harness 设置」中点击一键安装，或按「安装文档」手动安装后「重新检测」；检查运行环境是否选成了仅托管/仅系统 PATH |
| 目标 Host 尚未列出此 Harness | 刚启用/更新插件，或 Host 为旧版本未完成同步 | 点击「重新检测」，或重新连接 Host；确认插件处于启用状态 |
| 「当前 Host 不支持一键安装」 | Host 版本过旧（不支持 `harness.install`） | 重新连接以更新 Host，或按手动命令安装并填写命令路径 |
| 认证错误 / 需要认证 | 未保存 API Key、未登录，或 Codex 访问令牌无法刷新、刷新令牌过期/撤销 | 在「Harness 设置 → 认证」中保存 API Key、重新登录，或复用 Host 登录/配置后重试 |
| Harness 运行时错误 | 系统 Node.js 或运行时无法加载 Harness CLI 的原生模块，或版本不满足要求 | 打开 Harness 设置，安装/修复组件并重新检测，让 ACP Remote 使用托管 Node.js 运行时 |
| Harness 桥接错误 | 随插件打包的 ACP 桥未激活（常见于 Harness CLI 与插件版本不匹配） | 更新或重装 Harness 插件（DSH 需 `official.harness-dsh` 0.6.2+），再检查健康状态 |
| Harness 配置错误 | Harness 配置文件无法解析或包含当前版本不支持的值 | 按错误卡片给出的配置文件路径、配置项与行列号修正后重试 |
| 模型服务错误 | 密钥无效、额度不足、模型名/网关不匹配或上游异常 | 检查 Provider 配置，或在输入框下方切换模型后重试；必要时刷新模型列表 |
| ACP 内部错误 | Harness 进程异常退出、协议不兼容，或返回内部错误（常见原因是网关不支持当前模型） | 切换模型或新建会话重试；持续出现时展开「原始错误」查看详情并反馈给 Harness 提供方 |
| Harness 不可用 / 连接错误 | Host 未连接、Harness 不可用、不支持所选执行模式（如仅 A），或网络/挂载失败 | 检查 Host 连接状态并重连；确认 Harness 支持当前执行环境；检查服务器 `sshfs` 与 TCP 转发 |
| 权限错误 | Host 或 Harness 拒绝文件/目录访问 | 检查服务器用户与文件权限，确认路径在工作区内 |

错误卡片会显示归类后的类别、摘要、修正建议与关键事实，原始错误和错误码折叠在「原始错误」中；Toast 只显示简短摘要。更多排错步骤见[故障排查](./troubleshooting.md) 和[常见问题](./faq.md)。

## 相关文档

- [核心概念](./concepts.md)
- [新用户入门](./getting-started.md)
- [会话与消息](./conversations.md)
- [插件市场与常用插件](./plugins.md)
- [安全与权限](./security.md)
- [故障排查](./troubleshooting.md)
