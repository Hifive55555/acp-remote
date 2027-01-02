# 常见问题

## 安装与平台选择

### 应该下载哪个安装包？

| 平台 | 安装包 | 说明 |
| --- | --- | --- |
| Windows x64 | `acp-remote-<版本>-win-x64-setup.exe`（NSIS） | 当前未做代码签名，SmartScreen 可能提示“未知发布者”，请核对来源与哈希 |
| Linux x64 | `acp-remote-<版本>-linux-x86_64.AppImage` 或 `acp-remote-<版本>-linux-amd64.deb` | AppImage `chmod +x` 后直接运行；`.deb` 用 `sudo apt install ./…` 或 APT 源安装 |
| Android | `acp-remote-<版本>-android.apk`（预览版，测试签名） | Android 8+ 的 ARM64/x86_64；需要现代 System WebView |
| 服务器 B（SSH） | 不需要安装 ACP Remote 客户端 | 需要 Linux、SSH 密钥登录；Node.js 可由客户端引导托管，也可预装 Node.js >= 18 |

下载页面：<https://api.hi55555.cn/dl/acp-remote/>；GitHub Releases 保留发布记录与原始构建产物。也提供稳定版 `stable/` 与预发布版 `beta/` 通道及对应 APT 源。

### 需要自己安装 Node.js 吗？

大多数情况下不需要：

- 桌面安装包自带运行时，本机 Host 使用应用自带运行时；远程 Host 首次连接时若服务器 PATH 没有 Node.js，客户端会引导托管 Node.js 到 `~/.acp-remote/runtimes/node/`（网络受限时才需要预装 Node.js >= 18）。
- **Windows 执行节点**的 B 电脑需要 Node.js 和 Windows OpenSSH Server（B 不安装完整 ACP Remote 客户端）。
- Android APK 内置 Node.js 运行时。
- **插件开发**见下文[插件开发需要 Node 吗](#插件开发需要-node-吗)。

### Windows 客户端有哪些限制？

- Windows 客户端支持本机模式 + 连接 Linux 服务器 B；**服务器 B 仍必须是 Linux**。
- “文件在 A + A+B 共享环境”需要电脑 A 的 sshd 与 `authorized_keys`，Windows 客户端不支持（选项会置灰并说明原因）；请选“仅 A 环境”（Harness 需支持 `onlyA`，如安装 `official.harness-dsh` 后的 DSH）或“文件在 B · 仅 B 环境”。
- 连接远程服务器需要可用的 OpenSSH ssh；Windows 自带 Win32-OpenSSH 从 Node 以管道启动可能挂起，应用会优先使用 Git for Windows 的 ssh，也可用 `ACP_REMOTE_SSH_BIN` 指定。
- 不支持 macOS/iOS 客户端；macOS 未作为目标平台设计或验证。

## 本机、服务器与执行节点的选择

### 本机、SSH 服务器、Windows 执行节点和附近电脑共享怎么选？

| 方案 | 适合什么 | 关键点 |
| --- | --- | --- |
| **本机 localhost** | 项目和开发环境都在当前电脑 | 默认模式，不需要 SSH；工作区与环境统一，无需选择文件/命令位置 |
| **SSH 服务器（Host）** | 在 Linux 服务器上运行 Harness，可使用服务器编译/运行环境 | Harness 在服务器执行；可选服务器文件、本机文件经 SSHFS 挂载（仅 Linux 客户端）、仅 A 或 A+B 环境 |
| **Windows 执行节点** | 让本机 AI 会话使用 Windows 电脑的 PowerShell、文件工具和受控文档渲染 | 实验能力；B 只需 Windows OpenSSH Server + Node.js + 用户会话；使用稳定节点 ID、公钥锁定与短期 Grant；与 Peer 共享是两套系统 |
| **附近电脑共享（Peer）** | 两台 ACP Remote 客户端互相查看/继续对方的会话，或手机访问电脑会话 | 不复制文件、不迁移会话；需要配对；记录归被访问方；可只读或可继续 |

只想让 AI 使用另一台电脑的 PowerShell 或文档渲染时，使用 [Windows 执行节点](./windows-node.md)，不需要打开 Peer 共享。详见[核心概念](./concepts.md)。

### “仅 A 环境”为什么有些 Harness 选不了？

“仅 A 环境”要求 Harness 能隐藏服务器 B 的原生工具，由插件声明并实现 `onlyA` 策略；目前官方 16 个 Harness 插件中只有 `official.harness-dsh` 声明 `supportsOnlyA: true`。其他 Harness（包括 Codex、Claude 等）会明确拒绝，不会悄悄退化成共享环境。选择“仅 A”前请先安装并启用对应 Harness 插件。

## Harness 与插件的关系

### 为什么装完应用列表里没有 Harness？

Host 0.5.0 起**不再内置任何 Harness**，也不再读取 `~/.acp-remote/harnesses.json`；所有 Harness 条目都由插件提供。请在「设置 → 插件 → 插件市场」安装并启用对应的官方 Harness 插件（共 16 个：DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid）。

首次连接本机 Host 时，应用会扫描 PATH 中已安装的命令并自动安装匹配的官方插件；远程 Host 需要手动安装/启用插件。安装插件后，在插件的「Harness 设置」中可安装缺失的 CLI/ACP 适配器、配置认证和按 Host 覆盖启动命令/参数/环境变量。

### Harness 和插件是什么关系？

- **Harness** 是实际执行 AI 编程助手的 CLI/ACP 适配器（如 `dsh --profile acp`、`codex-acp`、`claude-agent-acp`）；在 ACP Remote 里由插件注册并同步到 Host。
- **插件**是扩展机制：可以贡献 Harness、主题、页面/面板、侧栏卡片、桌宠、定时任务、额度面板、SmartRouter 会话、SSH 执行节点传输等。
- 除了 Harness 插件，官方插件市场还提供主题插件、会话自动标题、额度公社（Quota Commons）、SmartRouter、桌宠、定时任务和 `official.ssh-node-transport` 等。插件是**可信本地代码**，运行在独立扩展宿主进程中，拥有当前用户权限；安装前请确认来源可信。
- 不同版本有兼容要求（`apiVersion` 与 `engines.acpRemote`），不兼容插件会被市场标注并拒绝安装；详见[插件市场与常用插件](./plugins.md)。

### 需要使用自己的模型服务/账号吗？

需要。ACP Remote 只负责启动 Harness 并展示其报告的模型与推理强度选项，不内置模型账号或统一供应商服务。DSH、Codex、Claude 等需要按各自 Harness 的设置登录订阅账号、填写 API Key 或复用 Host 配置（如 Host 的 `~/.codex/config.toml`、DSH 自定义 provider patch、`~/.acp-remote/env`）。登录/API Key 成功后凭据按 Host 共享凭据作用域管理；显式 `CODEX_HOME`/`DSH_HOME` 保持权威。

## 账号、数据与隐私

### 使用 ACP Remote 需要 GitHub 账号吗？

不需要。应用本身、本机 Host、SSH 远程连接、下载更新和插件市场都不要求 GitHub 账号：

- 下载站：<https://api.hi55555.cn/dl/acp-remote/>（镜像 GitHub Releases）；
- 插件市场：`https://extension.hi55555.cn`；
- Harness 是否需要账号取决于具体 Harness 的模型服务（可能需要 OpenAI、Anthropic、DeepSeek 等供应商账号或 API Key），与 GitHub 无关；
- GitHub 账号只在你想在 GitHub 上查看源码、反馈问题、参与贡献或发布插件时使用。

插件市场发布者账号是独立的市场账号（在市场开发者中心登录/注册），也不要求 GitHub 账号。

### 我的会话、文件和密钥保存在哪里？安全吗？

- 会话记录、草稿、附件副本、应用状态默认保存在本机应用状态目录；Host 的 Profile、凭据、插件 Harness、托管工具和工作区在 Host 的 `~/.acp-remote/`（Windows 节点在节点用户目录下）。
- ACP Remote 不会自动上传你的会话到云端。附近电脑共享不复制文件；跨网络共享网关只转发加密的 Peer 通道数据，不保存会话记录；真正执行和存储仍在被访问电脑。
- 插件密钥使用 Electron `safeStorage` 加密保存；不可用时回退为 `0600` 明文文件并记录警告。Harness 的 Codex/DSH 登录凭据存放在 Host 共享凭据作用域（目录 `0700`、canonical 文件 `0600`），Profile 只保存 `credentialRef` 与路由配置，不保存密钥值。登录任务只在内存中，输出会脱敏。
- 但**应用状态目录、会话日志、Peer 身份/token、`identity.json` 等并非整体加密**，安全性最终依赖你的系统账户权限；Windows 上 `0600` 权限位不生效。请使用独立系统账户、锁屏与磁盘加密，不要让他人读取你的用户目录。
- 详细边界见[安全与权限](./security.md)。

### 把某台电脑设为“对方可审批工具”安全吗？

这意味着对方访问你的电脑时，可以直接批准/拒绝你机器上的工具请求并代你回答提问，还能读取该方向共享的全部会话历史（可能包含代码或密钥片段）；`local_shell` 只限制工作目录，不限制命令访问范围。只应把审批权交给信任的电脑，并可在「附近电脑 → 已配对的电脑 → 对方访问我」随时改回「由我审批」。不再信任时一定要**取消配对**（“断开”只是暂停连接，不是撤销）。

## 更新、Beta 与 Stable

### Beta 和 Stable 如何更新？

- 下载站提供 `stable/`（正式版）与 `beta/`（预发布）通道；APT 提供 `apt/stable` 与 `apt/beta`；当前尚无正式版，stable 仓库尚未生成。Android 始终使用 beta 渠道（含正式版）。
- 应用内更新根据当前版本自动选渠道：版本号包含 `-` 的预发布版本跟随 beta，正式版跟随 stable。应用启动时会自动检查一次，也可在「设置 → 关于与更新」手动检查/下载/重启安装。
- Windows NSIS 与 Linux AppImage 支持应用内更新；Linux `.deb` 由 APT/系统包管理器更新；开发模式或 `ACP_REMOTE_DISABLE_UPDATER=1` 不支持应用内更新。
- Android：会话栏 → 设置 → 关于 → 检查更新；下载后校验，再由 Android 系统确认安装；旧客户端需先手动安装一次支持更新的 APK。
- 更新包与清单可用 OpenPGP 发布密钥验证（`SHA256SUMS.txt.asc`、AppImage `.asc`、APT 签名）；Windows 安装包暂无代码签名，Android 使用测试签名。详见[升级到 Beta14](./upgrading.md)。

### 升级会丢失数据或需要重新登录吗？

通常不会。升级保留 `state.json`、会话日志、草稿、附件、Profile、共享凭据作用域、插件设置/密钥/存储、Peer 配对记录和 Windows 节点配置（前提是不删除 `identity.json`）。但从更早 Beta 升级时旧插件/旧 Host 可能需要更新，旧版 Peer 混用会退化为单向；Windows 节点需重新「连接并添加」迁移到 UDP `45874`，这不会改变节点 ID。升级前建议备份状态目录与 Host `~/.acp-remote/` 中的关键目录；详见[升级到 Beta14](./upgrading.md)。

## 多端共享

### 如何用手机访问电脑上的会话？

1. 电脑打开「设置 → 附近电脑共享」，开启「允许配对与连接」，按需选「只读」或「可继续」，并确保有共享工作区；
2. 手机点「连接电脑」，两端连接同一 HTTPS 网关（默认 `https://api.hi55555.cn/acp-peer`）或连接同一 Wi-Fi 后填写电脑地址与监听端口（默认 `45872`）；
3. 配对时接收方核对设备后点「允许」，显示 6 位码，发起方输入确认；
4. 返回对话后即可查看/继续共享会话，可新建共享会话（需要电脑为「可继续」）、发送附件和使用系统语音输入。

详见 [Android 与移动端](./mobile-android.md)。

### 附近电脑共享会复制文件或同步工作区吗？

不会。共享的单位是工作区，但文件始终留在被访问方（或其连接的服务器）；访问方只能只读浏览/预览对方共享工作区文件与会话历史，不能修改、新建或删除，也不会有离线队列或会话接管。会话记录和插件账号始终在被访问方；访问方只保存在线镜像。

### 如何撤销另一台电脑或手机的访问？

在已配对设备卡片/菜单点「取消配对」。取消后双方信任记录、连接与共享镜像被清理；若对方当时离线，其旧记录会在重连时被拒绝，需要重新配对。关闭「允许配对与连接」或断开网关不会取消已有配对；只读共享下对方也不能发消息或审批。

## 插件开发与兼容性

### 插件开发需要 Node 吗？

- 使用桌面端「设置 → 插件 → 开发者 → 让 AI 帮我做插件」时，应用会在 `~/ACP Remote Plugins` 准备工作区（含内置 `acp-plugin-kit`、技能、`AGENTS.md` 和 `acp-remote-plugin` 包装脚本），包装脚本**优先使用 ACP Remote 托管 Node.js 运行时**（`~/.acp-remote/runtimes/node/`），找不到时回退系统 `node`；如果托管运行时未安装且系统没有 Node.js 22.13+，包装脚本会提示缺少 Node.js。
- 脱离桌面应用单独使用工具包或 CLI 时需要 **Node.js 22.13+**。插件运行时本身随桌面应用提供（扩展宿主使用应用自带 Node），安装/使用插件不需要你单独装 Node.js。
- 插件开发入门、工具包命令（`init`/`check`/`dev`/`open`/`pack`）与本地市场见[插件开发与 AI 工作区](./plugin-development.md)。

### 遇到旧版本或不兼容的插件怎么办？

- 插件市场会检查 `apiVersion` 与 `engines.acpRemote`；不兼容插件显示「当前版本不兼容」并禁用安装/更新。
- 先更新 ACP Remote 到较新版本，再到「设置 → 插件 → 已安装/更新」更新插件；也可以刷新市场后重试。
- 旧版插件没有新元数据时仍可能运行（例如没有安装引导/认证区域、没有远端共享表单、没有新主题 token），但无法使用新能力；部分旧插件在旧 Host 上会降级。若插件来自第三方且未声明兼容，请等待作者更新，不要强行修改清单。
- Android 端只接受官方市场声明 `platforms` 包含 `android` 的插件；桌面插件依赖 SSH/CLI/独立 Host 子进程的能力无法在手机运行。
- 从更早 Beta 升级后，如果旧 Host 不支持某项能力（如 `harness.install`、`harness.auth`、`workspace.git`、`workspaceGitLocations`），重连客户端会自动上传新的 `host/host.mjs`；仍不满足时查看对应页面提示。

### 安装、卸载插件会删除我的数据吗？

- 从市场或插件包移除插件时，主进程会停止扩展宿主、删除安装目录并移除启用状态，但**保留该插件按 ID 保存的设置、密钥（`ctx.secrets`）和 `ctx.storage` 数据**，重新安装后可继续使用。
- 开发者目录调试只能「停止调试」，不会删除源目录；退出应用后授权失效。
- 若你手动删除应用状态目录，则会连同会话、插件数据、Peer 身份和密钥一起丢失。

## 反馈问题与本地 Issue 队列

### 如何反馈问题？

- 在 GitHub 仓库提交 Issue：<https://github.com/Hifive55555/acp-remote/issues>。请附上版本、平台、复现步骤、错误卡片原文、插件日志或 Windows Node Agent stderr（去掉密钥等敏感信息）。
- 也可以参考[故障排查](./troubleshooting.md)先收集通用信息。

### 什么是本地 Issue 队列？怎么用？

Beta13 起项目内置了一套离线可用的本地 Issue 队列（`electron/lib/issue-queue.mjs` 与 `scripts/issue-queue.mjs`），用于自主迭代和发布前 QA 的本地问题记录，不依赖 GitHub 账号、网络或第三方服务。它主要面向从源码仓库工作或运行验收脚本的用户：

```sh
node scripts/issue-queue.mjs create \
  --title "设置页关闭后丢失修改" \
  --severity major --area settings --kind bug \
  --body "Steps: ...\nActual: ...\nExpected: ..." \
  --label beta13-qa \
  --evidence "command:pnpm test"

node scripts/issue-queue.mjs list --status open
node scripts/issue-queue.mjs show local-0001
node scripts/issue-queue.mjs stats
node scripts/issue-queue.mjs events --limit 20
node scripts/issue-queue.mjs export --format markdown
```

- 队列目录优先 `ACP_REMOTE_ISSUE_QUEUE_DIR`，否则在状态目录下 `issue-queue/`；未设置状态目录时 Linux 默认 `~/.config/acp-remote/issue-queue/`、Windows 默认 `%APPDATA%\acp-remote\issue-queue\`。
- 数据文件为 `issues.json`（附 `.bak` 备份）、`events.jsonl` 审计日志与 `.lock`；支持去重指纹、状态机（`open → in_progress → fixed → verified → closed` 等）和多智能体身份（`agent:<id>` / `human:<name>`）。
- `export --format github` 可输出适合 `gh issue create` 的标题/正文/标签结构，便于需要时镜像到 GitHub。本地队列是 Beta13 引入的实验工作流，不是应用界面里的用户反馈按钮。

相关阅读：[新用户入门](./getting-started.md) · [安装与更新](./installation.md) · [设置、快捷键与界面](./settings.md) · [安全与权限](./security.md) · [故障排查](./troubleshooting.md)
