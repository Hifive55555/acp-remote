# 插件开发与 AI 工作区

ACP Remote 内置了一套插件开发工具包、Agent 技能和命令行工具，目标是让你可以直接对 AI 说需求，由 Agent 在本地工作区里创建、运行、测试、预览并打包插件。插件运行在当前用户权限下，**开发、预览和安装都执行可信本地代码，不是沙箱**。

如果你只是想安装和使用现成插件，请看[插件市场与常用插件](./plugins.md)。开始前建议先按[新用户入门](./getting-started.md)安装一个 Harness 并确认能发送消息。

## 快速开始：让 AI 帮我做插件

1. 打开「设置 → 插件 → 开发者」。
2. 点击「让 AI 帮我做插件」。应用会在 `~/ACP Remote Plugins` 准备工作区，并自动完成：
   - 将应用内置的 `acp-plugin-kit.tar.gz` 安全解压到 `~/ACP Remote Plugins/acp-plugin-kit/`（每次打开都会整体刷新，替换旧工具包）；
   - 在 `~/ACP Remote Plugins/AGENTS.md` 写入工作区级 Agent 指南；
   - 生成 `acp-remote-plugin`（POSIX）和 `acp-remote-plugin.cmd`（Windows）两个包装脚本。
3. 应用关闭设置页，打开一条新的对话草稿：工作区已选为 `~/ACP Remote Plugins`（文件在本机），输入框已预填一段提示词，但**不会自动发送**。你可以先把示例需求改成自己的插件想法。
4. 选择可用的 Harness 并发送。Agent 会按 `AGENTS.md` 和 `acp-plugin-kit/skills/acp-remote-plugin/SKILL.md` 的指引，使用工作区根目录的 `./acp-remote-plugin`（Windows：`.\acp-remote-plugin.cmd`）执行 CLI。
5. Agent 通常先创建 `local.counter`（counter 模板），写入只统计成功回合、不读取对话正文、不联网的设置页，然后运行 `check`，再向 `dev` 注入 `turn.completed`、`turn.failed`、`turn.cancelled`、`turn.completed` 并断言输出「已完成 2 个回合」，同时验证只有失败/取消时为 0。
6. 测试通过后，Agent 会用 `open` 请求桌面预览。应用会弹出原生信任确认框，**必须由你本人确认**信任目录并自动重载；确认后打开插件设置页，保存源码改动会自动刷新。之后可以在同一工作区继续发消息迭代。
7. 需要长期使用时，让 Agent 运行 `pack` 生成 `<id>-<version>.tar.gz`，再到「设置 → 插件 → 开发者 → 安装插件包」导入。示例提示词明确要求不要上传市场；只有你明确要求时才提交。

补充：

- 演示模式下「让 AI 帮我做插件」不可用；它依赖桌面应用的插件开发 IPC 和可发送消息的 Harness。
- 重复点击会刷新工具包、`AGENTS.md` 和包装脚本，但保留工作区里已有的插件源码子目录。
- 工作区路径和工具包路径可用环境变量 `ACP_REMOTE_PLUGIN_KIT`、`ACP_REMOTE_PLUGIN_WORKSPACE` 覆盖（测试/高级用途）；正常使用不需要设置。
- 预填提示词中的「本地插件」「不读取对话正文、不联网」「不要上传市场」是模板需求，你可以在发送前自由修改。

## 工作区里有什么

```text
~/ACP Remote Plugins/
├─ AGENTS.md                     # 给 Agent 的工作区说明（每次刷新）
├─ acp-remote-plugin             # POSIX CLI 包装脚本（每次刷新）
├─ acp-remote-plugin.cmd         # Windows CLI 包装脚本（每次刷新）
├─ acp-plugin-kit/               # 随应用提供的工具包（每次整体刷新，请勿手改）
│  ├─ scripts/plugin.mjs         # 插件 CLI 入口
│  ├─ scripts/template/          # hello / counter / failures 模板与 AGENTS.md
│  ├─ registry/package.mjs       # 清单校验与 tar.gz 打包
│  ├─ sdk/API.md、index.d.ts、plugin.schema.json
│  ├─ skills/acp-remote-plugin/SKILL.md
│  ├─ docs/quickstart.md、handbook.pdf
│  └─ runtime/                   # 真实插件运行时代码与 LICENSE
└─ local.counter/                # Agent 创建的插件源码子目录（示例）
```

`AGENTS.md` 和 `SKILL.md` 的核心约定是：

- `acp-plugin-kit/` 每次刷新，不要修改；插件源码放在工作区下的独立子目录。
- 优先使用工作区根目录的包装脚本执行 CLI；它自动选择 ACP Remote 托管 Node.js 运行时并预设桌面预览目标。
- 除 `plugin.json` 和入口文件外，所有运行时文件必须逐项列入 `plugin.json` 的 `files`。
- 先用 `check` 和 `dev` 验证清单、语法、事件逻辑和设置页 JSON，再用 `open` 请求桌面预览；不要代替用户确认信任目录。
- 未经用户明确要求，不要上传或发布到插件市场；插件拥有当前用户权限，不要读取对话正文、上传文件、保存密钥或访问网络，除非用户明确要求并理解影响。

### 包装脚本做了什么

包装脚本由应用按当前安装位置生成，不是固定模板：

- POSIX 脚本从 `~/.acp-remote/runtimes/node/*/*/bin/node` 中选择 ACP Remote 托管 Node.js 运行时，找不到时回退到系统 `node`，仍找不到则报错并提示安装托管运行时或 Node.js 22.13+。
- Windows 脚本从 `%USERPROFILE%\.acp-remote\runtimes\node\*\*\node.exe` 选择托管运行时，找不到时回退到 `where node`。
- 打包版把 `ACP_REMOTE_APP` 默认指向当前桌面可执行文件（AppImage 取 `APPIMAGE`，否则取进程可执行路径）；开发模式把 `ACP_REMOTE_DIR` 指向桌面源码目录。之后 `open` 会据此启动桌面预览。
- 也可以用环境变量 `ACP_REMOTE_NODE` 显式指定 Node、用环境变量 `ACP_REMOTE_APP` 覆盖预览程序；显式设置的值优先。

## 插件包结构

一个插件是一个目录，至少包含 `plugin.json` 和 ESM 入口模块（推荐 `index.mjs`）：

```text
local.counter/
├─ plugin.json
├─ index.mjs
├─ lib/format.mjs        # 可选，额外文件必须写进 files
└─ sdk/                  # 由 init 复制，仅用于编辑器提示，无需列进 files 或发布
```

### plugin.json

`init` 生成的清单包含以下字段；推荐以 `sdk/plugin.schema.json` 为准：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 插件唯一 ID。市场与 CLI 要求 `publisher.slug` 形式：小写字母开头，两段只含小写字母、数字和 `-`，每段最长 32 字符；运行时校验更宽松（允许字母、数字、`.`、`_`、`-`、`@`），但发布市场必须符合 `publisher.slug` |
| `name` | 是 | 显示名，建议不超过 120 字符 |
| `version` | 是 | `X.Y.Z` 语义版本，发布市场时每个新版本都要递增 |
| `apiVersion` | 是 | 插件 API 版本，当前固定为 `1` |
| `main` | 是 | 插件入口，相对插件目录的 `.mjs` / `.cjs` / `.js` 文件，不能越出目录 |
| `category` | 市场必填 | 单个主分类：`harness`、`integrations`、`appearance`、`productivity`、`other`；运行时缺失时归为 `other` |
| `description` / `usage` / `changelog` | 否 | 展示说明、用法与更新日志；市场发布时后两者各最多 2000 字符 |
| `tags` | 否 | 检索标签，最多 6 个不同标签，每个 1–24 字符；市场构建会规范化为小写并去重 |
| `permissions` | 否 | 字符串数组，例如 `network`、`network.transport`；仅用于展示，限制不了系统访问 |
| `engines.acpRemote` | 否 | 如 `>=0.1.0-beta.13`，运行时会校验当前客户端版本，不兼容则拒绝加载与安装 |
| `platforms` | 否 | `desktop` / `android` 数组；省略或为空表示仅桌面端；Android 端只发现声明 `android` 的官方市场插件 |
| `files` | 否 | 除 `plugin.json` 和 `main` 外的运行时文件相对路径列表；市场发布示例必须逐项列出，不支持通配符和符号链接 |
| `locales` | 否 | 多语言名称、描述、用法、更新日志映射，例如 `{ "en": { "name": "...", "description": "..." } }` |
| `transportMain` | 否 | 传输类插件入口（相对路径）；在独立的二进制 transport worker 中加载，用于注册 `ctx.transports` |
| `repository` / `license` | 市场发布必填 | 公开 GitHub 仓库地址（`https://github.com/owner/repo`）与实际开源许可证（如 MIT、Apache-2.0、GPL-3.0-only 等支持列表） |

清单和打包规则要点：

- `main` 与 `transportMain` 必须位于插件目录内部且文件存在；运行时按目录内真实文件校验。
- 包内只能包含 `plugin.json`、入口和 `files` 明确列出的文件；最多 256 个文件，单个文件路径安全且长度受限，不允许符号链接、绝对路径或 `..`。
- 市场包压缩后不超过 2 MiB，解压后不超过 8 MiB；`plugin.json` 不超过 64 KiB。
- 发布时不能自己声明 `publisher`，发布者由市场按已注册账号分配；`id` 前缀不能使用保留名（如 `official`、`acp`、`acp-remote`、`admin`、`marketplace`、`system`）。

### 入口与 v1 API

入口模块支持 `export default function (ctx)`、`export function activate(ctx)` 或 `export function apply(ctx)`，推荐默认导出 `async function activate(ctx)`；宿主会等待异步激活完成。插件只能使用 `ctx` 提供的 API，不要 import 应用内部模块、接触 DOM 或直接修改状态文件。

| 能力 | API | 说明 |
| --- | --- | --- |
| 事件 | `ctx.on(event, handler)` | 支持 `conversation.created`、`conversation.deleted`、`conversation.renamed`、`turn.started`、`turn.completed`、`turn.failed`、`turn.cancelled`、`message.completed`、`network.nodes.changed`、`network.session.changed`；监听器在卸载时自动移除 |
| 清理 | `ctx.effect(fn)` | 注册定时器等资源，`fn` 返回清理函数；插件停用/卸载时自动清理 |
| 设置页 | `ctx.settings.register({ id, title, render, action? })` | 返回声明式视图 JSON；表单提交走 `action` |
| 面板 / 侧栏 / 新对话 | `ctx.panels.register`、`ctx.sidebar.register`、`ctx.newConversations.register` / `registerForm` | 由核心统一渲染；动作返回 `conversationId` 时打开会话 |
| 主题 / 桌宠 | `ctx.themes.register`、`ctx.pets.register` | 纯声明式数据，分别限制 8 个主题包/8 个桌宠；主题只应用白名单 CSS token |
| Harness | `ctx.harnesses.register` | 声明命令型 Harness 或随包适配器文件；启用后同步到所有已连接 Host |
| 会话 | `ctx.conversations.rename/list/create/send/setTags/sync` | 走核心校验和正常运行路径 |
| 模型调用 | `ctx.models.complete({ conversationId, prompt, model?, harnessId? })` | 在临时 Harness 会话中总结文本，不加入会话列表；单次等待最多 120 秒，超时/失败返回 `{ ok: false, error }` |
| 存储 | `ctx.storage.get/set/delete` | 按插件 ID 持久化 JSON，键 1–120 字符，单插件总量 1 MiB |
| 密钥 | `ctx.secrets.get/set/delete` | 按插件 ID 隔离，系统可用时加密保存；不要把密钥写入日志、设置页或清单 |
| 日志 | `ctx.logger.info/warn/error` | 显示在插件卡片的「插件日志」中（内存最近 100 条） |
| 多语言 | `ctx.locale.t(value, vars)` | 插件自写文本可按当前界面语言选择，如 `{ en: "Details", "zh-CN": "详情" }` |
| 节点网络（进阶） | `ctx.network`、`ctx.trust`、`ctx.sessions`、`ctx.transports.register`、`ctx.capabilities.register`、`ctx.placements.register` | 用于传输、节点能力和授权插件，属于高权限可信代码模型 |

声明式视图支持 `notice`、`form`、`list`、`table`、`metrics`、`rows`、`bars`、`gauges`、`donut` 等 section 类型；表单字段支持 `text`、`password`、`textarea`、`number`、`checkbox`、`select`、`radio`、`date`、`time`、`datetime`、`directory`、`file`（含 `visibleWhen`、`reloadOnChange` 等能力）。所有提交值为字符串。详细类型与字段见工具包中的 `sdk/API.md` 和 `sdk/index.d.ts`。

## CLI 常用命令

在工作区根目录或任意插件目录，优先使用包装脚本；没有包装脚本时用 `node "$CLI" <命令>`，其中 `CLI` 指向 `scripts/plugin.mjs`。

| 命令 | 作用与常用参数 |
| --- | --- |
| `init <publisher.slug> [dir] [--template hello\|counter\|failures]` | 新建插件骨架：`plugin.json`、`index.mjs`、`AGENTS.md` 和 `sdk/`。默认模板为 `hello`；`counter` 演示回合计数与 `ctx.storage`；`failures` 只统计失败回合。不指定 `dir` 时创建同 ID 的目录 |
| `check [dir]` | 校验清单、入口语法、文件白名单和打包规则（不要求发布字段），输出包含 `id`、`version`、`files` 的 JSON |
| `preflight [dir]` | 发布前离线预检：按发布规则校验清单、公开仓库、许可证、文件白名单、语法和包大小，输出 `id`、`version`、`files`、`bytes`、`sha256`、`readyForReview` 和 `checks`；不会上传或创建归档 |
| `dev [dir] [--event <事件>]...` | 在临时数据目录中加载真实插件运行时，激活插件，按顺序注入示例事件并渲染设置页，输出包含插件状态、事件和 `views` 的 JSON；每次使用新的临时配置并在退出时清理 |
| `open [dir]` | 启动或通知桌面应用以 `--preview-plugin=<绝对路径>` 加载目录；只报告请求是否发出，桌面端会弹出原生信任确认 |
| `pack [dir]` | 校验并生成 `<id>-<version>.tar.gz` 到插件目录，打印归档绝对路径；归档已存在时拒绝覆盖（先移走旧归档或递增版本） |
| `publish [dir]` | 重新打包并上传到 `ACP_MARKET_URL` 指定的市场（默认回环地址 `http://127.0.0.1:4178`，远程地址必须使用 HTTPS）；需要环境变量 `ACP_MARKET_TOKEN`；输出市场响应 JSON |
| `publish-local [dir]` | 上传到本机私有市场（仅回环地址），需要先启动 `acp-remote-extensions` 的 `npm run market:local`；无需令牌，使用 `ACP_LOCAL_MARKET_URL`（默认 `http://127.0.0.1:4178`） |

其他细节：

- 不带参数或参数不合法时 CLI 会打印用法；`--help` / `-h` 打印用法并正常退出。
- `init` 参数必须是 `publisher.slug` 形式（例如 `alice.hello`），否则报错。
- `dev --event` 可重复指定多个事件，按传入顺序触发；支持的事件名与 `ctx.on` 一致（常用如 `turn.completed`、`turn.failed`、`turn.cancelled`、`message.completed`、`conversation.created`、`conversation.renamed`）。示例事件载荷中的会话 ID 固定为 `preview`，不读取真实会话。
- `dev` 每次从空存储开始；它只实现了 `ctx.storage` 的核心调用，其他核心调用（真实会话、Host、密钥、主题/面板渲染等）会报错提示到桌面端测试。命令会清理环境变量，只保留 `PATH`、`HOME`、`USERPROFILE`、`SYSTEMROOT`、`TEMP`、`TMP`、`TMPDIR`、`LANG` 等基础变量。
- `dev` 需要工具包自带的 `runtime/` 或环境变量 `ACP_REMOTE_DIR` 指向已安装依赖的桌面源码目录；否则会提示无法找到插件运行时。
- `dev` 会向 stderr 输出警告：`Running trusted local code with your OS permissions. This is not a sandbox.`；任何插件用 `ctx.logger.error` 记录错误都会让预览失败退出。
- `open` 按顺序查找桌面程序：环境变量 `ACP_REMOTE_APP`；开发模式（设置了 `ACP_REMOTE_DIR` 且存在本地 Electron 与 `dist/index.html`，非 Windows）下的 Electron；Windows 安装目录（`%LOCALAPPDATA%\Programs\acp-remote`、`%LOCALAPPDATA%\Programs\ACP Remote`、`%ProgramFiles%\ACP Remote` 等）和 PATH 中的 `acp-remote`；Linux 的 `/usr/bin/acp-remote`、`/usr/local/bin`、`/opt/ACP Remote`、`~/.local/bin`、桌面 `.desktop` 文件和 PATH。找不到时会提示设置 `ACP_REMOTE_APP` 或使用「设置 → 插件 → 开发者 → 打开插件目录」。
- `preflight` 不生成归档文件；需要交审核或手动上传时再运行 `pack`。`publish` / `publish-local` 会在内存中重新打包，不依赖已有归档。

## 本地预览与开发模式

### 打开插件目录（边改边看）

1. 进入「设置 → 插件 → 开发者」，点击「打开插件目录」，选择包含 `plugin.json` 的目录（不能位于已安装插件目录内，也不能与已安装插件或正在调试的目录重复）。
2. 确认原生信任提示「从本地目录运行 …？」后，开发目录会以启用状态加载并自动打开设置页。
3. 之后保存目录中的源码，约 300 毫秒后自动重载；重载会重启共享扩展宿主，其他已启用插件也会一并重载。`node_modules` 和 `.git` 中的变化会被忽略。
4. 插件列表的开发卡片会显示源码路径和操作：可「暂停自动重载 / 恢复自动重载」；展开「插件日志」查看最近日志（最多 100 条，内存保存）；点击「停止调试」会卸载插件并结束目录监听。
5. 退出应用会结束所有目录调试；源码不会被删除，按插件 ID 保存的数据、设置和密钥仍会保留，下次打开目录可继续使用。

也可以从命令行让桌面端打开目录：

```sh
./acp-remote-plugin open local.counter
```

应用已经在运行时再次传入 `--preview-plugin=/绝对路径` 也会触发信任确认和预览；确认前不会加载代码。

### 安装插件包（长期使用）

在「开发者」点击「安装插件包」，选择工具包或 `pack` 生成的 `.tar.gz`：

- 应用会校验包格式与清单、安全解压到用户插件目录、要求你在信任提示中确认，然后安装并启用，重启应用后仍保留。
- 同名/同 ID 插件已安装或正在调试时不会覆盖：请先「停止调试」或移除已安装插件；开发目录的调试与插件包安装是两个独立实例。
- 从市场或插件包安装的插件可「移除」；移除会停止插件、删除磁盘文件，但保留设置、密钥和 `ctx.storage` 数据，重新安装同 ID 插件可继续使用。

### 打包与检查说明

- `pack` 使用确定性 USTAR 子集打包，拒绝符号链接、绝对路径和 `..`；归档中只包含 `plugin.json`、`main` 和 `files` 列出的文件。
- `check` 每次都应运行；`preflight` 是提交市场前的预检，不会替代实际安装测试。
- 工具包里的 `docs/quickstart.md` 和 `docs/handbook.pdf` 提供完整图文教程，CLI 始终以实际打印的用法为准。

## 本地市场与提交审核

### 本地私有市场（验证安装、更新与市场索引）

在 `acp-remote-extensions` 的源码工作区中启动只监听回环地址的私有市场：

```sh
cd ../acp-remote-extensions
npm run market:local
```

另开终端，在插件目录执行：

```sh
ACP_LOCAL_MARKET_URL=http://127.0.0.1:4178 ./acp-remote-plugin publish-local
```

`publish-local` 不需要账号或令牌；同一插件 ID 的同一开发版本可以覆盖，市场会立即重建 `/v2/index.json`。然后退出正在运行的 ACP Remote，用环境变量把客户端扩展源指向本地市场再启动：

```sh
ACP_REMOTE_PLUGIN_MARKET_URL=http://127.0.0.1:4178/v2/index.json acp-remote
```

在「设置 → 插件 → 发现」安装该插件（非官方条目每次安装/更新都会弹出信任确认）。注意：当前客户端没有单独的市场源输入框，扩展源由启动前的 `ACP_REMOTE_PLUGIN_MARKET_URL` 决定；不要把这个开发环境变量指向不可信的公网索引。目录预览与从市场安装是两套独立实例，目录预览保存即可重载，市场安装更适合验证安装、更新和索引字段。本地市场默认数据在 `.registry-local/`，只能用于本机，不要暴露到局域网或公网。

### 提交市场

1. 在市场的开发者中心注册发布者；本地演练可使用 `npm run market:demo` 访问 `http://127.0.0.1:4178/#developer`，演示身份只能用于本机测试。
2. 把 `plugin.json` 的 `id` 前缀改为已注册发布者，填写 `repository`、`license`，并在公开仓库保留与包一致的版本源码；不要自行声明 `publisher`。
3. 运行 `./acp-remote-plugin check`、`dev` 和 `preflight`，确认 JSON 中的 `readyForReview` 为 `true`，且 `files` 完整列出运行时文件。
4. 二选一提交：
   - 网页上传：运行 `pack`，在市场开发者中心上传生成的 `.tar.gz`。
   - CLI 提交：在市场开发者中心生成发布令牌，通过可信密钥管理工具或环境变量注入 `ACP_MARKET_URL` 与 `ACP_MARKET_TOKEN`，运行 `publish`。不要把令牌写进提示词、源码或命令行参数。
5. 响应中的 `status: "pending"` 表示已提交等待人工审核；审核通过并重新生成索引后才会在市场出现。当前市场没有历史版本切换 UI，每次更新请递增 `version`。

## 手动使用工具包

没有桌面应用或想手动操作时：

1. 准备 Node.js 22.13+（工具包运行时要求；包装脚本可自动使用 ACP Remote 托管运行时）。
2. 从插件市场页面下载「开发工具包」或使用应用内置的工具包，解压到例如 `~/Projects/acp-plugin-kit`。包内包含真实扩展宿主运行时、类型提示、清单 Schema、模板、技能和 `docs/handbook.pdf`，终端预览无需克隆桌面源码或安装 npm 依赖。
3. 执行：

```sh
export CLI="$HOME/Projects/acp-plugin-kit/scripts/plugin.mjs"
node "$CLI" init local.counter --template counter
cd local.counter
node "$CLI" check
node "$CLI" dev --event turn.completed --event turn.failed --event turn.cancelled --event turn.completed
node "$CLI" open
node "$CLI" pack
```

4. 若使用 `acp-remote-extensions` 仓库里的 `scripts/plugin.mjs` 且没有 `runtime/`，请设置 `ACP_REMOTE_DIR` 为桌面源码目录；`open` 找不到桌面程序时可设置 `ACP_REMOTE_APP` 为支持目录预览的桌面可执行文件绝对路径。源码开发时设置 `ACP_REMOTE_DIR` 会改用 Electron 源码运行预览。
5. 也可以把工具包目录交给任意 Agent，给出你的想法，并让它先读 `skills/acp-remote-plugin/SKILL.md`。例如：

> 阅读 skills/acp-remote-plugin/SKILL.md。请给我做一个本地插件，在设置页显示已完成的任务数。失败和取消不计入。模拟成功、失败、取消和再次成功，断言结果为 2。测试通过后用 open 请求桌面预览。不要上传市场。

## 调试建议

- **先 `check` 再 `dev`**：`check` 报错通常是最直观的清单、文件白名单或语法问题；`dev` 输出中确认 `status` 为 `active`、`views.<设置页 id>.sections` 符合预期，并检查 stderr 是否有错误日志。
- **覆盖失败路径**：至少用 `--event turn.completed`、`turn.failed`、`turn.cancelled` 组合验证成功、失败、取消和边界条件；每次 `dev` 都是空存储，需要跨事件持久化的逻辑要在同一次命令里传多个事件。
- **区分终端预览与桌面验证**：`dev` 不运行真实 Harness、Host、密钥、主题/桌宠渲染和面板交互；这些必须在桌面端用独立设置或真实会话验证。终端预览通过的插件仍可能在实际会话中失败。
- **桌面预览没有弹窗或打不开**：检查 `open` 输出是否提示「Desktop preview requested」；若报找不到桌面程序，设置 `ACP_REMOTE_APP` 或改从「开发者 → 打开插件目录」手动打开。确认提示被取消时不会加载插件。
- **保存后没有刷新**：检查开发卡片是否处于暂停自动重载；查看插件日志中的激活错误；清单中 `id` 或入口变化后需要修正后重新加载。
- **插件在桌面端显示「配置无效」或「加载失败」**：逐项核对 `apiVersion`、`engines.acpRemote`、`main` 是否存在、`files` 是否列全、`id` 是否与已有插件冲突；错误会直接显示在卡片和插件日志中。
- **`Cannot find module .../plugins.mjs` 或工具包运行时缺失**：说明没有使用完整工具包（缺少 `runtime/`）且未设置 `ACP_REMOTE_DIR`；重新下载完整工具包或通过「让 AI 帮我做插件」重建工作区。
- **包装脚本提示缺少 Node.js**：先在 ACP Remote 的 Harness 设置中安装/准备托管 Node.js 运行时，或系统安装 Node.js 22.13+。包装脚本优先使用托管运行时，不会因为系统 Node 缺失而失败。

## 安全注意事项

- 插件、`dev`、目录预览和 `pack` 产物都是**可信本地代码**：以当前用户身份执行，可读写文件、运行命令、访问网络；没有操作系统沙箱。只在可信工作区和可信 Agent 下开发，并审查生成的代码。
- 不要把 API Key、令牌、密码等写入插件源码、`plugin.json`、设置页明文、日志或环境变量设置；敏感数据使用 `ctx.secrets`，且不要写入会话日志或共享给其他插件。
- 不要未经用户明确要求读取对话正文、批量上传本地文件、联网或提交市场；提交市场必须由用户提供 `ACP_MARKET_URL`/`ACP_MARKET_TOKEN`，且不要在输出中泄露令牌。
- `open` 的信任确认必须由用户本人操作；确认后就意味着该目录的代码改动会自动执行，暂停自动重载或退出应用前都可能影响当前环境。
- 本地市场只允许回环地址；不要把私有市场暴露给局域网或公网，也不要让应用长期连接不受信任的自定义索引。
- 发布前核对 `preflight` 的文件列表、许可证、公开仓库与版本；不要收录 `node_modules`、测试数据、真实凭据或未声明用途的额外文件。
- 更多安全模型见[安全与权限](./security.md)，安装和使用插件见[插件市场与常用插件](./plugins.md)。
