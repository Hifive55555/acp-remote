# 故障排查

本页按症状组织常见问题的检查命令、日志位置与恢复步骤。遇到问题时先确认：**应用版本**（设置 → 关于与更新）、**当前连接的 Host**（本机 localhost / 哪台 SSH 服务器）、**具体错误卡片上的分类与原始错误**，再按对应条目排查。

## 先收集这些通用信息

| 信息 | 位置/方法 |
| --- | --- |
| 应用版本、平台、是否预发布 | 设置 → 关于与更新 |
| 当前 Host 与连接状态 | 左侧连接栏的服务器图标；点击打开连接菜单，可刷新 Harness / 断开 / 重连 |
| 应用状态目录 | Electron userData（Windows 通常 `%APPDATA%\ACP Remote`，Linux 通常 `~/.config/ACP Remote`，可用 `ACP_REMOTE_STATE_DIR` 覆盖）；包含 `state.json`（及 `.bak`）、`conversations/`、`drafts.json`、`attachments/`、`plugin-secrets.json`、`peer-identity.json`、`peers.json`、`window-state.json` |
| Host 数据目录 | 本机或远程 Host 用户主目录下的 `~/.acp-remote/`（Windows 为 `%USERPROFILE%\.acp-remote\`）；包含 `host.mjs`、`env`、`profiles/`、`credentials/`、`harness-tools/`、`harness-connections/`、`workspaces/`、`patches/`、`runtimes/node/` |
| 插件日志 | 「设置 → 插件 → 已安装」每个插件卡片下的「插件日志」（内存中保留最近 100 条）；开发者目录调试也可在终端运行 CLI `dev` 查看输出 |
| 会话错误 | 会话消息区错误卡片（含分类、修正建议与可展开的「原始错误」）；通知中心的历史提醒 |
| Windows 节点日志 | Node Agent 的日志写到 stderr，经 SSH 通道返回；执行节点插件的警告会进入插件日志。路径：B 上 `%USERPROFILE%\.acp-remote\windows-node-agent.mjs`、`%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`、工作区 `%USERPROFILE%\ACP Remote Workspace` |
| Android 日志 | 应用内设置页提示、系统通知/Toast；应用私有目录保存会话、身份与 `profile/update.apk` |

::: tip 反馈问题时
请提供：版本、平台、客户端类型（Linux/Windows/Android）、Host 类型（本机/SSH/执行节点）、复现步骤、错误卡片原文（可复制「原始错误」）、相关插件日志或 Windows Agent 的 stderr 输出。**发送前删除 API Key、token、私钥、密码等敏感内容。**
:::

## 1. 连接与 SSH

| 症状 | 检查与恢复 |
| --- | --- |
| Windows 提示找不到 SSH 客户端 | 在 PowerShell 运行 `ssh -V`。本机模式不需要 SSH；远程模式可安装 OpenSSH 客户端，或安装 **Git for Windows**（应用会优先使用其 `ssh.exe`），也可设置 `ACP_REMOTE_SSH_BIN` 指向可用的 `ssh.exe` 后**重启应用**。 |
| 提示“检测到 Windows 自带的 OpenSSH 客户端……会因标准输出管道问题挂起” | Win32-OpenSSH 从 Node 以管道启动可能挂起。安装 Git for Windows（应用自动选用 `C:\Program Files\Git\usr\bin\ssh.exe`），或安装 MSYS2/Cygwin 的 ssh 并用 `ACP_REMOTE_SSH_BIN` 指定后重启。 |
| SSH 连接失败/超时 | 终端执行 `ssh -vvv <别名或 user@host>`。应用使用 `BatchMode=yes`，不会提示密码：若终端需要输入密码/口令，说明未配置密钥或 ssh-agent。检查 `~/.ssh/config` 的 HostName/User/Port/IdentityFile、私钥路径与权限，以及云安全组/防火墙是否放行 SSH 端口（默认 22）。 |
| SSH 首次连接或主机密钥错误 | 常规 SSH Host 首次使用 `accept-new`；若服务器主机密钥变更会失败，先核对服务器指纹并更新本机 `known_hosts`。Windows 执行节点使用 `StrictHostKeyChecking=yes`，必须先把 B 的主机密钥写入受信任的 `known_hosts`（`ssh-keyscan -t ed25519 <host>` 或系统 `ssh` 连接一次），再检查插件里的 Known-hosts/私钥路径。 |
| 服务器准备不足 | 在服务器上执行 `node -v`（若探测不到 Node.js，客户端会尝试下载并校验托管 Node.js 到 `~/.acp-remote/runtimes/node/`，网络受限时可预装 Node.js >= 18）、`command -v sshfs`（仅共享挂载需要）、检查 `~/.acp-remote/` 写权限与主目录存在。 |
| 连接后 Harness 列表为空/同步失败 | Host 不再内置 Harness：到「设置 → 插件 → 插件市场」安装并启用对应 `official.harness-*` 插件；查看连接菜单是否有「Harness 同步失败：…」错误。检查服务器 `~/.acp-remote/harness-connections/` 权限，或重连触发重新上传 `host.mjs`。 |
| 本机 localhost 未连接/一直“启动中” | 本机模式不需要 SSH 或防火墙。确认状态目录可写（可设置 `ACP_REMOTE_STATE_DIR` 指向可写目录后重启）、没有设置阻止自动连接的 `ACP_REMOTE_NO_AUTOCONNECT=1`；在左侧服务器图标菜单选择「本机 (localhost)」重连，并检查启动应用终端中的主进程错误。 |
| 想临时不自动连接上次服务器 | 启动前设置 `ACP_REMOTE_NO_AUTOCONNECT=1`。 |

## 2. Harness 安装、启动与登录

| 症状 | 检查与恢复 |
| --- | --- |
| 看不到某个 Harness | 该 Harness 的插件未安装/未启用。到「设置 → 插件 → 插件市场」安装并启用对应官方插件（共 16 个官方 Harness 插件：DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen、Kimi、OpenCode、Cursor、Copilot、Kiro、Goose、Cline、Auggie、Mistral Vibe、Factory Droid）。Host 不再读取 `harnesses.json`。 |
| 显示“未找到命令 dsh / codex-acp…” | 打开该插件的「Harness 设置」查看目标 Host 的检测状态、命令路径与版本；可在页面一键安装缺失的 npm CLI/ACP 适配器（装到 `~/.acp-remote/harness-tools/<pluginId>/<harnessId>/` 并由 Host 前插 PATH），或填写完整命令路径/参数/环境变量（按 Host 覆盖）。也可在 Host 终端手动验证命令：Linux `command -v dsh`、`dsh --version`；Windows PowerShell `Get-Command dsh`、`where.exe dsh`、`dsh --version`。 |
| Windows 找不到 npm 全局命令 | 命令通常在 `%APPDATA%\npm`（例如 `%APPDATA%\npm\dsh.cmd`）。检查 `$env:PATH -split ';'` 并把目录加入用户 PATH 后重启应用；Host 会按 `PATHEXT` 优先找到 `.cmd`，经 `cmd.exe` 启动，不需要改成 `.exe`。若仍不行，在 Harness 设置里填完整 `.cmd` 路径。 |
| 一键安装失败 | 查看 Harness 设置里的安装日志/错误尾部（已脱敏）。确认目标 Host 在线、支持 `harness.install`（Host 0.6.0+）、磁盘与网络/代理可用；失败后可在 24 小时自动重试窗口外手动重试。npm 安装会执行第三方脚本，请只使用可信官方插件。 |
| Harness 启动失败/立即退出 | 在 Host 终端手动执行同样的命令与参数，确认可启动。检查附加参数/环境变量（含 `~/.acp-remote/env`）是否写错；`.ps1` 不能直接执行，应通过 `.cmd` 包装或 `powershell.exe -File`。修改启动覆盖后只影响新启动/恢复的 Harness 进程。 |
| 提示 AUTH/认证错误、模型不可用 | 进入该插件的「Harness 设置 → 认证」：可选 API Key 保存（加密保存，注入会话环境）或订阅/账号登录（浏览器回环登录、设备码登录等）。远程 Host 的浏览器登录会临时建立本地 SSH 回调端口转发，失败时改用设备码。Codex 可在会话内 `/logout` 清除登录；共享凭据作用域登出会清空 canonical 并移除同作用域所有 Profile 的凭据。旧式 `secrets` 缺少时会话无法创建，按提示在 Harness 设置填写。 |
| 自托管 Codex/DSH 报认证/配置错误 | 新隔离 Profile 会从 Host 的 `~/.codex/config.toml`、`~/.dsh/profiles/acp/cordis.patch.yml` 播种非凭据配置，但已有 Profile 不覆盖；显式 `CODEX_HOME`/`DSH_HOME` 保持权威。检查 Host 上这些配置与 `~/.acp-remote/profiles/`、`~/.acp-remote/credentials/` 权限（0700/0600）。DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。 |
| 会话报“无法启动”/Harness 不可用 | 查看错误卡片分类与「原始错误」；在 Harness 设置运行健康检查；确认仅 A 环境只有 DSH（`official.harness-dsh`）或声明 `onlyA` 的插件支持，Codex 等会明确拒绝。 |

## 3. 插件安装与加载

| 症状 | 检查与恢复 |
| --- | --- |
| 市场列表为空/加载失败 | 检查网络与代理（设置 → 网络；远端 Host 不代理插件宿主），确认可访问默认市场 `https://extension.hi55555.cn/index.json`。测试/自定义市场可通过 `ACP_REMOTE_PLUGIN_MARKET_URL` 覆盖；本地开发市场只允许回环地址。 |
| 安装按钮置灰并提示“当前版本不兼容” | 插件要求更高 `engines.acpRemote` 或 `apiVersion` 不匹配。升级 ACP Remote 或等待插件更新；不要通过修改清单强行安装。 |
| 第三方插件安装/更新弹出确认框 | 这是预期安全确认（非默认索引的 `official.*` 每次安装/更新都会显示插件 ID、版本、市场来源与发布者 ID）。核对来源；取消则不会下载或启用。 |
| 插件“加载失败/配置无效” | 在已安装列表展开「插件日志」查看报错；读取卡片上的错误/`harnessErrors`；检查插件清单 `id`、`apiVersion`、`main`、`engines`、文件列表；修复后点「重新加载插件」。开发目录调试时可在「开发者」页暂停自动重载或点「停止调试」。 |
| 插件设置打不开/已停用 | 停用时需先启用；加载失败的插件需重新加载或查看错误；若已卸载会提示“该插件不存在或已被卸载”。 |
| 插件更新失败 | 保留旧版本是预期回滚行为；查看页面错误提示与日志，确认市场/网络、包校验和解压失败原因后重试。移除插件不会删除其设置、密钥和 `ctx.storage` 数据；重新安装可继续使用。 |
| 本地开发目录无法预览 | 通过「设置 → 插件 → 开发者 → 打开插件目录/让 AI 帮我做插件」操作；桌面端会弹出原生信任确认，确认后才会监听并打开设置页。退出应用后目录授权失效，源码不会删除。确保没有把插件目录直接放进安装目录。 |

## 4. 会话发送、流式输出与取消

| 症状 | 检查与恢复 |
| --- | --- |
| 输入框禁用/提示无法继续 | 查看会话头部状态与错误提示：所属 Host 未连接、Harness 不可用、工作区失效或共享会话离线/只读都会禁用输入。连接对应 Host 后重试；离线 Host 可在有其它在线 Host 时手动「切换 Host」（需 Harness 类型与存储模型兼容）。 |
| 发送后无反应或报 EBUSY | 当前回合仍在运行时会话不允许重复发送，可把消息放入排队列表（发送后显示“排队中”，可在当前回合结束后自动合并发送，支持撤回）；共享会话中若对方正忙也会返回 `EBUSY`。 |
| 流式输出中断/连接断开 | 断线或 Harness 退出后，远程会话会暂停；发送按钮变为「继续」图标，点击后会重连 Host、恢复远程原生会话并继续被打断的工作。若无法恢复，会自动新建会话并补发必要上下文。也可直接点左侧服务器图标重连。 |
| 发送消息失败/认证错误/模型不支持 | 展开错误卡片「原始错误」。认证问题到 Harness 设置重新登录或保存 Key；模型不支持时客户端会自动刷新一次模型列表，可手动打开模型菜单搜索/刷新；检查 Host 的 Harness base URL、密钥、模型配置。 |
| 附件无法发送 | 每次最多 4 个、总计 2 MiB，UTF-8 文本共 256 KiB；图片自动压缩（最长边 1024 px、单张最多 256 KiB）。类型受当前 Harness/模型 `promptCapabilities`/`inputModalities` 限制（例如模型不支持图片会被拒绝）；共享会话由被访问方按本机 Host 与 Harness 能力校验；Host 不支持附件会提示升级 Host。 |
| 斜杠命令没有/不可用 | 输入 `/` 查看当前 Harness 原生命令；旧会话可点「连接会话并加载原生命令」；命令由适配器声明，例如 SmartRouter 的 Claude/Antigravity 提供 `/compact`、Codex 为空。DSH 未提供原生斜杠命令时会提示。 |
| 取消/停止失败 | 「停止生成」通过 ACP `session/cancel` 取消当前回合；检查 Host 连接是否正常、共享会话是否允许取消；共享只读会被对方以 `EPERM` 拒绝。 |
| 草稿丢失/重启后恢复 | 每个会话草稿独立写入状态目录 `drafts.json`，发送成功或删除会话会清理；待发送附件只在本次运行内存中缓存，重启不保留。若状态目录不可写会丢失草稿，可设置 `ACP_REMOTE_STATE_DIR` 到可写目录。 |

## 5. 文件预览与工作区权限

| 症状 | 检查与恢复 |
| --- | --- |
| “窗口宽度不足，无法打开文件预览” | 窗口过窄时预览不可用；放大窗口宽度（或调整布局/收起侧栏后重试）。 |
| 预览显示二进制不支持/加载失败 | 文件预览支持代码、Markdown、PDF 与图片等；二进制文件只显示元数据。文件在 B 时通过 Host 读取，检查 Host 连接与工作区路径；共享会话只读向对方请求。预览不会修改或复制文件。 |
| 路径超出工作区/被拒绝 | 文件工具和预览只允许访问当前会话工作区，并检查符号链接/junction 解析后的真实路径；Windows 跨盘符访问会被拒绝。确认工作区选对，不要从工作区链接到外部路径；`local_shell` 仅以工作区为 cwd，不限制命令访问范围。 |
| SSHFS 挂载失败（文件在 A + B 要用） | 仅 Linux 客户端支持。确认：A 运行 sshd 且允许 TCP 转发；B 安装 `sshfs` 且 `/dev/fuse` 可用（`which sshfs`、`ls -l /dev/fuse`）；A 的 `~/.ssh/authorized_keys` 已有带 `acp-remote-sftp` 注释的受限公钥（可删除该行撤销授权后重连重新写入）；如 A 的 sshd 不在 22 端口设置 `ACP_REMOTE_A_SSHD_PORT`，用户名用 `ACP_REMOTE_A_USER`。 |
| Windows 客户端“当前环境不支持把电脑 A 的工作区共享给服务器” | 预期限制：Windows 客户端不支持共享挂载（“文件在 A + A+B”置灰）。改用“仅 A 环境”（Harness 需支持 `onlyA`，如 `official.harness-dsh`）或把工作区放到服务器 B。 |
| 远程预览很慢 | 文件在 A 时 B 经 SSHFS 元数据/读写每次往返两段 SSH；大仓库遍历较慢，可把工作区放到 B 或缩小目录。 |

## 6. Git 视图（Beta13 实验，只读）

| 症状 | 检查与恢复 |
| --- | --- |
| 提示“此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host” | 服务器 Host 低于 0.8.0 或未声明 `workspaceGit`；重新连接以更新 `host/host.mjs`。引用过滤与本轮改动分别要求 `workspaceGitRefs`、`workspaceGitTurns`；多仓库发现要求 `workspaceGitLocations`，旧 Host 回退为工作区根单仓库。 |
| 提示“未安装 Git 或 PATH 中找不到 git” | 在运行 Git 查询的机器上确认 `git --version`：A 侧本地工作区使用 A 的 git；文件在 B 时使用 B 的 git。安装/加入 PATH 后刷新预览或重新连接。 |
| “当前文件夹不是 Git 仓库”/“暂不支持裸 Git 仓库” | Git 视图需要非裸仓库；多仓库工作区根不是仓库时会进入仓库发现，若未发现子仓库显示空状态/扫描截断提示；裸仓库会被跳过。 |
| 共享工作区无法查看 Git | 预期限制：对等共享工作区暂不支持 Git 视图，也不向对方请求 Git 数据。 |
| 分支/标签筛选报“Git 引用不存在” | 选中的引用可能已被删除；切回“全部分支和标签”或点击刷新。工作区刷新后仓库位置失效时返回总览或刷新仓库列表。 |
| 提交/本轮改动被截断或按钮不显示 | 日志每页 50 条（单页上限 100），提交详情/本轮改动最多 1000 个变更文件、补丁上限 512 KiB；超出会截断。取消/失败/无改动的回合不显示「查看本轮改动」；旧 Host 缺少 `workspaceGitTurns` 或快照超时会静默跳过。本轮改动记录保存在状态目录 `git-turn-diffs/`，删除会话会清理。 |
| 多仓库扫描不完整 | 有界扫描最大深度 3 层、最多约 32 个位置/2000 个目录/约 5 秒，超出会显示截断提示；隐藏目录和 `node_modules` 等重型目录被跳过，嵌套仓库/子模块不会单独列出（可将子模块目录作为工作区打开）。 |

## 7. 附近电脑共享（Peer）

先确认端口与防火墙；完整机制见 [附近电脑共享（Peer）](./peer-sharing.md)。

```sh
# Linux：查看监听
ss -ltnup | grep -E '45871|45872|45873'
# 在另一台机器测试
nc -vz <对方地址> 45872
```

```powershell
# Windows
Get-NetTCPConnection -LocalPort 45872 -State Listen -ErrorAction SilentlyContinue
Get-NetFirewallRule -DisplayName "ACP Remote Peer*"
Test-NetConnection <对方地址> -Port 45872
```

| 症状 | 检查与恢复 |
| --- | --- |
| 扫描不到电脑 | 对方需开启「允许被发现」与「允许配对与连接」；同子网且无 AP 客户端隔离；检查双方防火墙（双向时两台都要放行入站 TCP 监听端口与 UDP `45871`，或自动回退的 `45873`）；用手动配对输入对方地址和界面显示的实际监听端口；同机双实例用 `127.0.0.1` 验证。 |
| Windows 网络为“公用”导致连不上 | 实测公用网络下入站可能被静默丢弃：把 Wi-Fi 改为专用网络，或用管理员 PowerShell 添加 `-Profile Private` 的 TCP `45872` / UDP `45871` 入站规则（端口变化后按实际端口放行）。 |
| 配对码错误/过期 | 配对码 120 秒有效，同一请求输错 5 次作废；重新发起配对并由被配对方点「允许」后再输入。 |
| 只有单向/无法自动连接 | 双方都需开启监听并放行入站端口；检查是否一方手动开启过“断开”导致自动重连暂停；在对应方向点「重新连接」或重启应用。旧版对端会退化为单向。 |
| 发送/审批被禁用或一直等待 | 对方共享模式可能是「只读」；或审批默认由对方确认（需对方操作，或对方在「对方访问我」把本机设为「对方可审批工具」）。检查共享会话是否离线。 |
| 换 IP/端口后离线 | 让对方重新扫描/手动重连，或重启一侧应用；确认路由器未隔离客户端；建议 DHCP 保留。已连接对端会通过 `peer.endpoint` 更新，离线对端需重新扫描或手动地址。 |
| 取消配对后旧连接仍在/对方仍能访问 | 「断开」不是撤销；请「取消配对」。若对方当时离线，其旧记录会在重连时被 `ENOTRUSTED` 拒绝，需要重新配对。 |
| 与执行节点发现冲突 | 旧版执行节点占用 UDP `45871` 与 Peer 冲突；升级节点并重新「连接并添加」迁移到 `45874`（见[升级到 Beta14](./upgrading.md)）。 |
| 跨网络网关连接失败 | 网关地址必须是 HTTPS（默认 `https://api.hi55555.cn/acp-peer`）；两端连接同一网关并已配对；同一网关设备名称/平台可见但只有已配对设备能访问共享会话；断开网关不等于取消配对。 |

## 8. Windows 执行节点、UDP 发现与防火墙

| 症状 | 检查与恢复 |
| --- | --- |
| 插件提示 SSH 连接失败/Agent 未就绪 | 确认 B 已安装 Windows OpenSSH Server（`Get-Service sshd`）、Node.js（`node -v`）、可用的 Windows 用户会话；A 能 `ssh <user>@<host>` 免密登录；B 主机密钥已在受信任 `known_hosts`（节点使用 `StrictHostKeyChecking=yes`）；检查 SSH 端口（默认 22）与 Windows 防火墙入站。 |
| 提示“SSH connected, but the Windows agent did not return a stable identity”或部署失败 | 查看插件日志与部署输出；确认 B 上 `%USERPROFILE%\.acp-remote\windows-node-agent.mjs` 存在且可写、`identity.json` 权限/内容正常（不要删除）；必要时运行部署助手带 `--dry-run` 查看计划，或手动执行 `node %USERPROFILE%\.acp-remote\windows-node-agent.mjs --state %USERPROFILE%\.acp-remote\windows-node-agent\identity.json --hello` 验证 `node.hello` 输出。 |
| 节点离线/能力无法调用 | 在插件节点页确认节点在线与能力列表；确认 A 能通过 SSH 启动 Agent；B 上可用 `Get-CimInstance Win32_Process` 查看命令行包含 `windows-node-agent.mjs` 的进程；检查计划任务 `Get-ScheduledTask -TaskName "ACP Remote Windows Node"` 和启动器 `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ACP Remote Windows Node.cmd`。 |
| LAN 发现看不到节点/看到旧端口 | 确认 B 上新 Agent 监听 **UDP `45874`**（`--listen --discovery-port 45874`），防火墙规则 `Get-NetFirewallRule -DisplayName "ACP Remote Node Discovery"` 允许入站 UDP `45874`；Beta14 客户端迁移期也会探测旧端口 `45871`。升级旧 Agent 请使用部署助手重新部署（或删除旧 Agent 后重新「连接并添加」）：若旧 Agent 仍能回答 `node.hello`，插件会直接复用旧 Agent 而不会重新上传。 |
| 提示节点身份变化/公钥变化 | A 拒绝节点 ID 或公钥变化是保护机制。若你确实重装/清空了 B 的 `identity.json`，需把新节点视为新设备重新确认；不要手工伪造/覆盖已固定的 `expectedNodeId`/`expectedPublicKey`。 |
| DHCP 地址变化后连不上 | 在插件节点记录中配置 Fallback hosts（逗号分隔备用地址），客户端会按局域网发现结果、最近成功地址、fallback hosts、主地址依次尝试；建议路由器为 B 做 DHCP reservation。不要重新添加成重复节点（按节点 ID/路由去重）。 |
| 文档渲染失败 | 渲染只接受 Agent 上配置的 renderer profile（B 上环境变量 `ACP_REMOTE_NODE_RENDERERS` 配置命令模板，需包含 `{input}`/`{output}`，且输入输出路径在工作区内）；确认 profile 已配置、命令可在 Windows 上执行、输出文件已生成。`render` 返回 `artifact` 元数据（大小、SHA-256）。 |
| 文件读写/PowerShell 失败 | 确认路径位于节点工作区 `%USERPROFILE%\ACP Remote Workspace`（或自定义 workspace）内；单次读上限约 2 MiB、写上限约 8 MiB；PowerShell 默认超时 60 秒可传 `timeoutMs`（1–600 秒），超时会结束进程树。检查 Grant 是否过期（约 60 秒）或节点身份是否被固定。 |
| 同时运行 Peer 共享时发现异常 | 确认 Peer 使用 UDP `45871`（被占用时回退 `45873`），执行节点使用 UDP `45874`；若旧节点仍占 `45871`，按升级页迁移到 `45874`。 |

## 9. 更新与签名校验

| 症状 | 检查与恢复 |
| --- | --- |
| 提示“当前版本不支持应用内自动更新” | 查看原因文本：开发模式、`ACP_REMOTE_DISABLE_UPDATER=1`、Linux 非 AppImage（.deb 需用 APT/系统包管理器）、不支持的平台。到下载页面手动下载或使用系统包管理器。 |
| 检查更新失败/下载失败 | 检查网络与代理（设置 → 网络，重启生效）；确认能访问 `https://api.hi55555.cn/dl/acp-remote/beta/` 或 `stable/`；查看关于页「上次检查」与错误文本。仍失败时打开下载页面手动下载，并验证签名与 SHA-256。 |
| 更新下载成功但安装失败 | Windows 检查磁盘/权限/杀毒软件拦截；Android 检查是否允许安装未知来源、签名是否一致、版本是否递增；重启应用重试或手动重新安装官方包。 |
| `gpg --verify` 失败 | 确认导入的是官方公钥（指纹 `4726 C98F 6EBD C4BF 3611 75EA 1ABA 6E42 C6EF FF46`），下载的 `.asc`、`SHA256SUMS.txt` 与文件来自官方 Release 且完整；若清单被改过不要安装，重新下载。 |
| `sha256sum -c` 失败 | 文件不完整或来源不一致；重新下载。Windows 可用 PowerShell `Get-FileHash -Algorithm SHA256 <文件>` 对照 `SHA256SUMS.txt`；清单签名需导入公钥后用 Gpg4win 等工具 `gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt`。 |
| APT 更新提示签名/密钥错误 | 重新安装公钥到 `/usr/share/keyrings/acp-remote-archive-keyring.gpg`，检查 `/etc/apt/sources.list.d/acp-remote.list` 中 `signed-by` 路径与 `apt/beta beta main`（或 stable）一致，再 `sudo apt update`。 |
| Windows SmartScreen 提示未知发布者 | 当前 Windows 安装包未做代码签名，属于已知情况；核对来源并校验哈希后再运行。 |
| AppImage 无法启动/沙箱报错 | 确认已 `chmod +x`；Linux 上可尝试 `--no-sandbox` 启动。 |
| Android 提示签名不一致/版本过低/校验失败 | 只能安装同一签名且版本号递增的官方 APK；不要混装来源不明的包。校验失败时重新检查更新/重新下载；确实无法覆盖时备份重要数据后卸载重装会丢失应用私有数据（配对、草稿等）。 |

## 10. Android 专项

| 症状 | 检查与恢复 |
| --- | --- |
| 启动页显示“界面未能加载，请检查 Android System WebView 是否已更新” | 到系统应用商店更新 Android System WebView（或系统 WebView 实现）；仍失败时尝试重启应用/手机。 |
| 无法连接电脑 | 电脑开启「允许配对与连接」；共享模式选「可继续」才能发消息/新建；跨网络时两端连接同一 HTTPS 网关，同一局域网时填电脑地址与实际监听端口（默认 `45872`）；核对配对码并确认双方已互相允许。 |
| 共享会话只读/离线 | 只读共享不能发送/审批/新建；电脑退出、切换服务器或 Host 断开时共享会话离线；断线后只能查看已加载缓存，无离线队列。 |
| 点“+”无法新建共享会话 | 需要电脑共享模式为「可继续」且有共享工作区；若提示“此工作区没有可用的新建入口”，请在共享设备上创建会话或更新插件（旧插件未注册远端表单）；SmartRouter 项目需在电脑上配置并同步过绑定该目录的会话。 |
| 语音输入不可用/报错 | 检查系统是否授予麦克风权限；确认手机系统语音识别服务可用（部分机型/系统无语音服务或缺少中文语言包）；按错误提示处理：没有识别到语音→重试；网络错误→检查网络；语言不支持→切换界面语言或系统语音语言；正忙→稍后重试。系统返回键会先取消语音输入。 |
| 手机插件装不了/市场为空 | 仅官方市场且声明 `platforms` 包含 `android` 的插件会显示；确认市场网络可用；共享会话使用的是电脑上的插件，不是手机插件；手机插件 Worker 具有应用权限，只安装可信插件。 |
| 收不到通知 | Android 13+ 需在系统设置允许通知（`POST_NOTIFICATIONS`）；未授权时只有 Toast；确认应用在后台时未被系统限制。 |
| 应用被切后台后再打开需要重连 | 系统终止进程后需要重新连接网关/电脑；加载过的历史缓存仅在本次运行保留。 |
| 安装/系统要求问题 | APK 仅支持 Android 8+ 的 ARM64/x86_64；内置运行库按 4 KiB 页构建，未验证 16 KiB 页设备；需要支持现代 JavaScript 的 WebView；APK 使用测试签名。 |
| 手机端文件选择/目录选择 | 附件通过系统文件选择器选取；手机没有桌面式目录选择器，不能选择工作区/项目目录或添加 SmartRouter 项目/Key，这些操作请在电脑端完成。 |

相关阅读：[升级到 Beta14](./upgrading.md) · [附近电脑共享（Peer）](./peer-sharing.md) · [Android 与移动端](./mobile-android.md) · [常见问题](./faq.md)
