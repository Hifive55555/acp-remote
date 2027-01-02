# SSH 远程服务器

ACP Remote 默认连接本机 Host（`localhost`），不需要 SSH 配置。你也可以通过 SSH 连接自己的 Linux 服务器作为远程 Host，让 AI 助手进程运行在服务器上，同时保留本机工作区、文件预览或桥接工具。本文中沿用项目术语：**电脑 A** 是运行 ACP Remote 客户端的设备，**服务器 B** 是通过 SSH 连接的 Linux Host。

一个对话固定属于创建它的 Host；可以同时连接多个 Host（`localhost` 和多台 SSH 服务器），各 Host 的进程、会话和插件 Harness 部署相互独立。Windows 电脑作为轻量执行节点的接入方式见 [Windows 执行节点](./windows-node.md)，不要与远程 Host 混淆。

## 服务器前提

| 项目 | 电脑 A（客户端） | 服务器 B（远程 Host） |
| --- | --- | --- |
| 操作系统 | Linux 或 Windows（本版本按这两个平台设计） | **仅 Linux**；Windows 服务器不支持作为远程 Host |
| SSH | 系统 OpenSSH 客户端 `ssh`；Windows 需 Git for Windows 的 ssh（见下文）或 `ACP_REMOTE_SSH_BIN` | 已启动 sshd，支持密钥登录或 ssh-agent，**非交互式**（`BatchMode=yes`），不会弹出密码提示 |
| 认证 | 配置 `~/.ssh/config` 别名，或填写服务器地址、端口、用户名和私钥路径 | 公钥已加入服务器用户的 `~/.ssh/authorized_keys` |
| Node.js | — | 不强制预装：客户端会探测服务器 Node，缺少或版本低于 18 时按需下载 ACP Remote 托管 Node.js 到 `~/.acp-remote/runtimes/node/`（默认 22.14.0，需能访问 `nodejs.org`）；也可预先安装 Node.js **>= 18** 并确保在 PATH 中 |
| Shell 工具 | — | POSIX shell 与 `sha256sum`（或 `shasum`），用于上传和校验 Host 脚本 |
| 共享挂载 | 仅 Linux 客户端；需要本机 sshd 允许 TCP 转发并写入 `~/.ssh/authorized_keys` | `sshfs` 与可用的 `/dev/fuse`（例如 `apt-get install sshfs`） |
| 权限 | 本机 `~/.ssh` 可读；使用 `accept-new` 首次写入 known_hosts 时目录可写 | 用户对 `$HOME` 可写（Host 会在 `~/.acp-remote/` 下创建文件和工作区） |
| 环境与凭据 | — | Harness 需要的 API Key 放在 `~/.acp-remote/env`（`600` 权限）或通过「Harness 设置」的认证区域配置 |

关于 Windows 客户端连接 SSH：

- 客户端使用本机 `ssh` 可执行文件；Windows 自带的 Win32-OpenSSH（`System32\OpenSSH\ssh.exe`）从 Node 以管道启动时可能挂起，应用会优先选择 Git for Windows 自带的 `ssh.exe`。
- 如果提示检测到 Windows 自带 OpenSSH 客户端无法使用，请安装 Git for Windows，或设置环境变量 `ACP_REMOTE_SSH_BIN` 指向可用的 `ssh.exe` 后重启应用。
- OpenSSH 连接参数包含 `BatchMode=yes`、`ConnectTimeout=12`、`ServerAliveInterval=30`、`StrictHostKeyChecking=accept-new`；首次连接会接受并记录新主机密钥，但主机密钥变化时仍会失败，不会静默换钥。

## 新增、连接与切换 Host

1. 打开「设置 → 服务器」（左侧连接栏最右侧的齿轮图标也会打开服务器设置），找到「添加服务器」。
2. 选择连接方式：
   - **SSH 配置别名**：下拉选择 `~/.ssh/config` 中的 `Host` 别名（例如 `buildbox`），使用本机 OpenSSH 的配置、密钥和 `known_hosts`。如果没有别名，可先在终端配置 `~/.ssh/config`，或切换到「手动连接」。
   - **手动连接**：填写服务器地址（必填）、端口（默认 22）、用户名（可选，默认使用 ssh 配置/当前用户）、私钥文件（可选，留空使用 ssh 默认密钥，例如 `~/.ssh/id_ed25519`）。
3. 可以填写显示名称；点击「保存并连接」。
4. 连接过程依次完成：SSH 探测（检查 shell、Node.js 版本；缺少合格 Node 时下载并校验托管 Node.js）、上传并校验 Host 脚本、启动 `host/host.mjs`、完成 `hello` 握手、同步已启用插件的 Harness 并刷新 Harness 列表。失败时会显示具体错误。
5. 连接成功后，主页按 Host 分组列出可用的 Harness；「新对话」里可通过 Host 下拉框选择目标服务器，创建后对话固定在该 Host。
6. 左侧连接栏以一行图标显示本机和各 SSH 服务器（用主机/服务器图标、颜色、右下角状态点和在线/连接中/离线/错误区分）。点击图标打开菜单，可以刷新 Harness 或断开连接；每个连接的单独设置也在该菜单中。
7. 连接成功的 Host 会记入应用状态的 `connectedProfileIds`，下次启动自动重连；连接失败不会留在自动重连队列中，可手动重试。连接失败也不会抢占当前活跃 Host。

「已保存的服务器」列表显示每个配置的名称、`ssh 别名` 或 `user@host:port`、连接状态；连接出错时显示错误，Harness 同步失败时显示「Harness 同步失败：…」。多个 Host 可以同时在线，并行工作。

## 远程 Host 脚本上传与更新机制

远程 Host 是单文件脚本 `host/host.mjs`，通过 SSH 上传到服务器用户目录 `~/.acp-remote/host.mjs`，由探测到的 `node` 运行，而不是在客户端本地运行。

- 客户端计算本地 `host.mjs` 的 SHA-256，通过**一次 SSH 调用**在服务器上同时完成校验和上传：
  - 读取 `~/.acp-remote/host.mjs` 的 SHA-256（使用 `sha256sum`，没有时尝试 `shasum -a 256`）；
  - 哈希相同则不上传，直接返回未变化标记；
  - 不同则把新内容写入同目录临时文件，校验临时文件哈希一致后原子重命名覆盖 `host.mjs` 并 `chmod +x`。
- 因此**每次重新连接都会检测并自动更新 Host 脚本**；升级客户端后重连即可把远程 Host 更新到当前版本，无需手动拷贝。如果远程 `host.mjs` 被外部修改，也会在下次连接时被校验并覆盖。
- 客户端启动远程 Host 时以 `ACP_REMOTE_LOCALE=<界面语言> <node路径> "$HOME/.acp-remote/host.mjs"` 方式运行，Host 通过 stdio 与客户端交换换行分隔的 JSON 消息。
- 远程连接会在同一条 SSH 连接上携带反向隧道（`-R 0:127.0.0.1:22`），用于共享挂载；如果服务器禁用远程端口转发，隧道不可用，但普通会话仍可继续。

服务器上会创建或使用以下位置：

| 路径 | 用途 |
| --- | --- |
| `~/.acp-remote/host.mjs` | 远程 Host 脚本（自动上传/更新） |
| `~/.acp-remote/env` | Host 和 Harness 的环境变量文件，每行 `KEY=VALUE`，支持 `#` 注释和引号；权限建议 `600`；只在 Host 启动时加载，修改后需重新连接 |
| `~/.acp-remote/runtimes/node/` | 客户端按需下载的托管 Node.js 运行时（当服务器没有 Node >= 18 时） |
| `~/.acp-remote/workspaces/<会话id>` | 工作区文件放在服务器 B 时的默认会话目录；会话启动时按 `mkdir -p` 语义创建 |
| `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/` | 通过「Harness 设置」一键安装的 npm CLI/ACP 适配器及其 `node_modules/.bin` |
| `~/.acp-remote/profiles/` | 按 Host、插件、Harness 和模型路由隔离的 Profile 配置目录 |
| `~/.acp-remote/credentials/<digest>/` | Host 0.8.0+ 的共享凭据作用域 canonical 文件（如 Codex `auth.json`、DSH `.credentials.yaml`，权限 `0600`） |
| `~/.acp-remote/harness-connections/host-<随机串>/plugin-harnesses/` | 当前 SSH 连接专属的插件 Harness 适配器文件及 `plugin-harnesses.json` 注册表；Host 退出时尝试清理 |
| `~/.acp-remote/sftp_key` | 共享挂载时客户端写入的受限 SFTP 私钥（仅「文件在 A 且 B 需要访问」时使用） |

## 文件与命令在哪里执行

新建会话时有两个独立选择：**工作区文件放在哪台电脑**、**Harness 允许在哪台电脑执行命令**。远程会话中，Harness 进程始终运行在服务器 B；你可以分别决定文件和工具所在位置：

| 组合 | 工作区文件 | Harness 可用工具 | 文件访问方式 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | 电脑 A 的目录 | 仅 B 的原生工具 | B 通过 SSHFS 挂载 A 的目录（反向隧道） |
| 文件 B · 仅 B 环境 | 服务器 B 的目录（默认 `~/.acp-remote/workspaces/<id>`，也可填已有绝对路径） | 仅 B 的原生工具 | 文件只保存在 B |
| 文件 A · 仅 A 环境 | 电脑 A 的目录，不复制到 B | 仅 A 的 `acp_remote` 桥接工具；B 原生工具隐藏 | 文件只在 A，命令也只在 A |
| 文件 A · A+B 共享环境 | 电脑 A 的目录 | B 原生工具 + A 桥接工具 | B 通过 SSHFS 挂载 A 的目录 |

- 本机 Host（`localhost`）下工作区和运行环境统一，新建会话只需选择 Harness 和本地目录。
- 「仅 A 环境」由 Harness 声明并实现 `onlyA` 策略：DSH 支持；Codex 等未声明 `supportsOnlyA` 的 Harness 会明确拒绝，而不是退化为共享环境。
- 选择「仅 A」或「A 和 B」时，远程助手通过 `acp_remote` MCP 使用 `local_shell`、`local_read_file`、`local_write_file`、`local_list_dir` 等工具在 A 上操作工作区。文件工具会检查符号链接解析后的路径，命令以工作区为当前目录运行；审批与否取决于 Harness 的权限模式和工具审批设置。
- 选择「文件 A + 环境含 B」时需要共享挂载，**仅 Linux 客户端可用**；Windows 客户端会禁用「A 和 B」选项，控制器也会拒绝创建/迁移该类会话。
- 更完整的文件、Git、预览与执行位置说明见[工作区与执行位置](./workspaces.md)和[文件预览与 Git](./files-and-git.md)。

## SSHFS 反向隧道与共享挂载

共享挂载的目标是：工作区真实文件只保存在电脑 A，服务器 B 上的 Harness 通过 `sshfs` 直接读写同一份文件，不复制、不双向同步。流程如下：

1. 客户端在连接 B 的 SSH 连接上追加 `-R 0:127.0.0.1:22`（本地 sshd 端口默认 22）。OpenSSH 在 B 的 `127.0.0.1` 上分配一个临时端口转回 A 的 sshd，客户端从 ssh stderr 的 `Allocated port <n> for remote forward` 读取端口。
2. 客户端生成一把专用 ed25519 密钥（保存在应用状态目录的 `sftp_key`），并把公钥以 `restrict,command="internal-sftp",from="127.0.0.1"` 选项追加到 A 的 `~/.ssh/authorized_keys`（注释为 `acp-remote-sftp`）。该密钥只能从回环地址做 SFTP，不能开 shell 或转发端口；首次添加会在会话中显示系统提示。
3. 客户端把私钥通过 Host RPC 写入 B 的 `~/.acp-remote/sftp_key`（`0600`），并探测 B 上的 `sshfs`/`fusermount`。
4. Host 在 B 上执行 `sshfs <用户>@127.0.0.1:<A 的目录> ~/.acp-remote/workspaces/<会话id> -p <隧道端口> -o IdentityFile=... -o reconnect ...`，把 A 的目录挂载到 B 的会话目录；Harness 的 `cwd` 就是这个挂载点。
5. 删除对话、关闭 Host 或正常断开（`bye`）时，Host 自动卸载对应挂载点（优先 `fusermount3 -u`，回退 `fusermount -u`）；连接异常退出后残留的挂载在下一次操作或清理时尝试卸载。

前置条件与变量：

- 电脑 A 运行 sshd 并允许 TCP 转发（`AllowTcpForwarding` 未禁止远程转发），且 A 的本机 sshd 可从回环地址访问；如果 A 的 sshd 不在 22 端口，用环境变量 `ACP_REMOTE_A_SSHD_PORT` 指定。
- A 的 SFTP 登录用户名默认取当前系统用户，可用 `ACP_REMOTE_A_USER` 覆盖；`authorized_keys` 路径默认 `~/.ssh/authorized_keys`，可用 `ACP_REMOTE_AUTHORIZED_KEYS` 覆盖。这些变量只对 Linux 客户端的共享挂载生效。
- 服务器 B 安装 `sshfs` 且 `/dev/fuse` 可用；缺失时 Host 的 `capabilities.mount` 为 `false`，Linux 客户端会在创建会话前提示「服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）；请选择“仅 A 环境”，或把工作区放到服务器 B」。
- 反向隧道不可用时提示「反向隧道不可用：服务器可能禁用了 TCP 端口转发，或电脑 A 的 SSH 连接未允许远程转发」。
- 取消授权可删除 A 的 `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 注释的行；下次使用共享挂载时会重新追加。

边界：SSHFS 每次元数据/读写都会经过两段 SSH，大仓库遍历和大量小文件操作明显慢于本地；它只挂载当前会话的 A 目录，挂载点位于 B 的 `~/.acp-remote/workspaces` 内。Windows 客户端暂不支持共享挂载（原因与替代方案见[Windows 执行节点](./windows-node.md)和[故障排查](./troubleshooting.md)）。

## 远程 Harness 插件部署

Harness 条目全部由插件贡献，客户端在完成 `hello` 握手后**总是**向每个已连接 Host 执行 `harness.sync`，把当前所有已启用插件贡献的 Harness 全量同步过去；插件启用、停用、安装、更新、重新加载后也会重新同步。

- 适配器型 Harness（例如 DSH 的增强桥接适配器）的入口和文件由客户端随同步发送；Host 校验路径、大小（单文件 ≤ 1 MiB）和 SHA-256 后，部署到当前连接专属目录 `~/.acp-remote/harness-connections/host-<随机串>/plugin-harnesses/<pluginId>/<相对路径>`，注册表写到同目录 `plugin-harnesses.json`（`0600`），只含描述符、不含文件和密钥。
- 命令型 Harness 只同步启动描述符（命令、参数、`versionArgs`、`env`、`onlyA`、`secrets` 映射等）；命令本身需要在 Host 上安装并能在解析后的 PATH 中找到（托管安装到 `~/.acp-remote/harness-tools/...` 位于 PATH 前部）。
- 每次同步是全量替换：不再属于当前启用插件的旧目录、旧文件和注册表条目会被移除；同步空列表会清空该连接的插件 Harness 注册表。不要手工往 `plugin-harnesses/` 放文件。
- 发送限制：所有启用插件合计最多 32 个 Harness；每个 Harness 最多 16 个适配器文件、单文件 ≤ 1 MiB、合计 ≤ 8 MiB；路径必须为安全相对路径且不能包含 `..`、反斜杠、绝对路径等。校验失败整次同步报错且不改动远端文件，部署失败会回滚保留旧状态。
- 密钥不随同步发送：描述符中的 `secrets` 只是 `{ 环境变量名: 插件密钥 key }` 映射，创建或恢复会话时客户端才解析为环境变量并通过 `session.create.env` 注入；不要把 API Key 写进 `env`。
- 同步失败不会阻塞 SSH 连接，但会记录到该连接的 `harnessSyncError`（在服务器设置中显示），该 Host 上的插件 Harness 不可用或保持上一次部署状态。旧 Host 不属于 Harness 同步兼容目标，见下一节。
- 同步只更新注册表和适配器文件，不会终止或迁移正在运行的会话；离线 Host 在重新连接后的首次同步时更新。

Harness 安装与设置由插件市场中的官方 Harness 插件提供：客户端可请求 Host 执行 `npm install --prefix ~/.acp-remote/harness-tools/<pluginId>/<harnessId>/ ...`（需要 Host 声明 `capabilities.harnessInstall` 且 PATH 中有 npm），或展示手动安装命令。旧 Host 会隐藏一键安装按钮，但仍可手动安装并填写命令路径。

## Host 能力协商与旧 Host 降级

客户端在 `hello` 中发送自身能力（如平台、`elicitation.form`、`session.compaction` 等），Host 返回 `protocol: 2`、`hostVersion` 和 `capabilities` 对象。当前 Host 版本为 `0.8.0`，协议版本为 `2`。协议版本目前只做标记，不会因为 `protocol` 不等于 2 而硬性拒绝连接；功能按能力字段是否**明确声明**生效。

| Host 版本 | 新增/变化 | 新客户端的行为 |
| --- | --- | --- |
| `0.2.0` 及更早（legacy） | 没有 `protocol` 和 `capabilities` 字段 | 按历史行为处理；非 Windows 客户端仍会尝试共享挂载，失败时由 `sftp.installKey`/`mount.create` 返回原有错误 |
| `0.3.0` | `protocol: 2`；能力字段 `localExec`、`clientBridge`、`processTreeKill`、`mount` | 基本会话、桥接和挂载可用；无 `harness.sync`，插件 Harness 不可用 |
| `0.4.0` | 增加 `capabilities.harnessSync` 与 `harness.sync`，但仍使用旧的内置/自定义 Harness 规则 | 不是 Harness 同步兼容目标；同步可能失败并记入 `harnessSyncError`，连接不受影响 |
| `0.5.0` | 移除内置 Harness 和 `harnesses.json`，所有 Harness 来自插件贡献；`harness.sync` 不再由能力位门控 | 正常同步插件 Harness；旧客户端不认识该约定时可能看不到插件 Harness |
| `0.6.0` | 增加 `capabilities.harnessInstall` 与 `harness.install`；托管工具目录与 PATH 前插；命令中的 `$HOME`/`~` 展开 | 支持一键安装；旧 Host 不显示/不调用一键安装，仍可手动安装和填写命令路径 |
| `0.7.0` | 增加 `capabilities.sessionContinue` 与 `session.continue` | 支持「继续」向上游续跑；旧 Host 缺少能力位时客户端退回发送可见的「继续」提示 |
| `0.8.0` | 增加 `harnessAuth`、`harnessCredentials`、`workspaceGit`/`workspaceGitRefs`/`workspaceGitTurns`，以及 `harness.auth*`、共享凭据作用域和只读 `workspace.git*` | 支持引导式 Harness 登录、Codex/DSH 共享凭据和 Git 视图；旧 Host 隐藏登录按钮或提示重新连接以更新 Host，不调用 `workspace.git*` 并提示不支持 Git 视图 |

补充规则：

- `mount`：只有 Host 明确返回 `capabilities.mount === false` 且不是 legacy 时才禁用 Linux 客户端的共享挂载；字段缺失保持历史行为。Windows 客户端始终不启用共享挂载。
- 插件 Harness 同步不看能力位：每次 `hello` 后总是尝试 `harness.sync`，失败只记录 `harnessSyncError`。
- `harnessInstall`、`harnessAuth`、`harnessCredentials`、`sessionContinue`、`workspaceGit*` 等以「明确为 `true`」为准；缺失或格式异常按不支持处理。
- 旧 Host 的 `hello`/`harness.list` 响应不含 `protocol`/`capabilities` 时，客户端按 legacy 兼容，不会因此断开。
- 客户端重连时会按校验和机制自动上传新版 `host.mjs`，所以升级客户端后重新连接通常即可获得新 Host 能力。

## 常见问题排查

| 现象 | 可能原因与处理 |
| --- | --- |
| 提示未找到 SSH 客户端 `ssh` | 安装 OpenSSH 客户端；Windows 在「设置 → 应用 → 可选功能」安装 OpenSSH 客户端，或安装 Git for Windows；也可用 `ACP_REMOTE_SSH_BIN` 指向可用的 ssh 可执行文件后重启应用 |
| 提示 Windows 自带 OpenSSH 客户端会挂起 | Win32-OpenSSH 从 Node 以管道启动时可能不退出；安装 Git for Windows（自带可用的 `ssh.exe`，应用会自动优先选择）或设置 `ACP_REMOTE_SSH_BIN` |
| 连接超时 / 连接被拒绝 / 权限拒绝 | 先在终端执行 `ssh -T <别名>` 或 `ssh -T -p <端口> -i <私钥> user@host` 验证网络、端口、用户名和密钥；应用只支持密钥/ssh-agent 的 `BatchMode` 认证，不能输入密码；检查服务器防火墙和 sshd 配置 |
| Host key 校验失败 | 服务器的 known_hosts 记录与当前主机密钥不一致（重装系统、换 IP 复用、中间人风险等）。确认服务器身份后更新本机 `~/.ssh/known_hosts`；不要盲目删除旧记录 |
| 服务器 Node.js 版本过低或找不到 Node | 服务器需要 Node.js >= 18。可预先安装并加入 PATH；否则客户端会尝试从 `nodejs.org` 下载固定版本到 `~/.acp-remote/runtimes/node/` 并校验，需服务器能访问外网；网络受限时请手动安装 Node.js。高级场景可用客户端环境变量 `ACP_REMOTE_NODE_VERSION` 指定 `X.Y.Z` 版本 |
| 安装 Host 脚本失败 | Host 上传需要远程 POSIX shell 与 `sha256sum`（或 `shasum -a 256`），并需要 `$HOME` 可写；出现「传输内容校验不一致」可重试；确认 `~/.acp-remote` 权限和磁盘空间 |
| 连接成功但 Harness 列表为空 | 在「设置 → 插件」安装并启用对应官方 Harness 插件；确认目标 Host 已安装命令（如 `dsh`、`codex-acp`）或使用「Harness 设置」一键安装；点击连接栏中的刷新 Harness；若显示「Harness 同步失败」，根据原因检查客户端版本与 Host 版本 |
| 「Harness 同步失败：…」 | Host 版本过旧或 claude 插件/Harness 配置无效；重新连接让客户端上传新版 Host；检查插件状态与日志。旧 Host（0.4.0 及以下）不会得到插件 Harness |
| 「服务器没有可用的工作区挂载能力…」 | B 缺少 `sshfs` 或不是 Linux。在 B 安装 `sshfs`（如 `apt-get install sshfs`）并确认 `/dev/fuse` 可用后重新连接；或改用「仅 A 环境」/把工作区放到 B |
| 「服务器 B 上没有安装 sshfs…」「尚未安装 SFTP 私钥」 | 旧 Host 或首次挂载失败。安装 `sshfs`、确认 `/dev/fuse`，然后重新连接；确认 B 的 `~/.acp-remote/sftp_key` 已由 Host 写入 |
| 「反向隧道不可用…」 | 服务器 sshd 禁止 TCP 转发，或 A 的 sshd 未运行/未允许转发。检查 B 的 `AllowTcpForwarding`（需要时设为 `yes`）；确认 A 的 sshd 正常运行及端口；若 A 的 sshd 不是 22 端口，设置 `ACP_REMOTE_A_SSHD_PORT` 后重启应用 |
| 共享挂载后 A 的目录没有变化或提示挂载失败 | 检查 A 的 `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 的行是否完整、权限是否正确；确认 B 与 A 的用户名/目录路径正确；重新连接 Host 让 Host 清理残留挂载后再试 |
| Harness 运行缺少 API Key | 把所需变量写入 B 的 `~/.acp-remote/env`（每行 `KEY=VALUE`，权限 `600`），然后重新连接 Host（只在 Host 启动时读取）；或在「Harness 设置 → 认证」中保存 API Key，由客户端在会话启动时注入 |
| 一键安装按钮消失或安装失败 | 旧 Host 不支持 `harness.install` 时只显示手动安装指引，可重新连接更新 Host；安装失败时展开日志查看 npm 错误，确认 Host 有 Node.js/npm，并按提示重试或手动安装后填写命令路径 |
| 提示只能连接 Linux 服务器 / 不支持 Windows 服务器 | 远程 Host 只支持 Linux；如需使用 Windows 电脑的 PowerShell、文件或文档渲染能力，请改用 [Windows 执行节点](./windows-node.md) |

### 连接检查清单

- [ ] A 上 `ssh -T <别名或 user@host>` 能无密码完成认证；`~/.ssh/config` 别名与端口正确。
- [ ] B 是 Linux，用户对 `$HOME` 可写，有 POSIX shell 和 `sha256sum`/`shasum`。
- [ ] B 有 Node.js >= 18 在 PATH 中，或能访问 `nodejs.org` 下载托管 Node.js。
- [ ] 需要共享挂载时，B 已安装 `sshfs` 且 `/dev/fuse` 可用；A 的 sshd 运行且允许 TCP 转发。
- [ ] 已安装并启用需要的 Harness 插件；Harness 命令在 Host 上可见，登录状态或 `~/.acp-remote/env` 已配置。
- [ ] 使用多个 Host 时，确认新对话选择的目标 Host 正确；切换 Host 后插件 Harness 会自动重新同步。

相关页面：[新用户入门](./getting-started.md) · [核心概念](./concepts.md) · [工作区与执行位置](./workspaces.md) · [安全与权限](./security.md) · [升级到 Beta14](./upgrading.md) · [故障排查](./troubleshooting.md)
