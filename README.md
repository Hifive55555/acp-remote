# ACP Remote

[![CI](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml)

一个极简的桌面原型：**工作区留在你的电脑上，Harness（如 DSH）在你自己的服务器上运行。**

个人电脑 A 打开桌面客户端，通过 SSH 连接到服务器 B；在 B 上发现可用的 Harness 实例（**所有 Harness 都由插件市场提供**：官方 Harness 插件共 16 个，分别贡献 DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid；对应的 `official.harness-*` 插件 id 与启动命令见 [docs/plugins.md](docs/plugins.md) §4.11；Host 不再内置任何 Harness，也不再读取 `harnesses.json`），新建会话时选择工作区文件放在哪台机器、以及 Harness 的命令允许在哪台机器上执行，然后像平常一样和它对话。

Harness 自身的原生工具（读文件、跑命令等）在服务器 B 上执行；同时每个会话都会自动附加一组 `acp_remote_a` 工具，让 B 上的 Harness 能在你的电脑 A 上执行命令和读写工作区文件：

| 工具 | 作用 |
| --- | --- |
| `a_shell` | 在电脑 A 上以工作区为当前目录运行 shell 命令（Linux 用 `bash -lc`，Windows 用 PowerShell） |
| `a_read_file` | 读取电脑 A 上的工作区文件（支持行偏移/行数） |
| `a_write_file` | 写入/创建电脑 A 上的工作区文件 |
| `a_list_dir` | 列出电脑 A 上的工作区目录 |

路径被限制在当前对话的本地工作区内（包括符号链接解析后），越界请求会被拒绝。

## 文件与环境：每个会话的两种选择

新建会话时选择两个独立维度：

1. **工作区文件放在哪里**：`我的电脑 A` 或 `服务器 B`。
2. **Harness 允许在哪台机器上执行命令**：`仅 A`、`仅 B`、`A 和 B`（共享）。

| 组合 | 工作区文件 | Harness 可用工具 | 文件共享方式 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | A 的目录 | 仅 B 的原生工具（不挂载 A 桥接） | B 用 SSHFS 挂载 A 的目录（经反向隧道） |
| 文件 B · 仅 B 环境 | B 上的目录（默认 `~/.acp-remote/workspaces/<id>`，也可填已有绝对路径） | 仅 B 的原生工具（不挂载 A 桥接） | 文件只保存在 B |
| 文件 A · 仅 A 环境 | A 的目录，不复制到 B | 仅 A 的桥接工具；B 原生工具被隐藏（Harness 需由插件声明 `onlyA` 策略，DSH 由 `official.harness-dsh` 提供） | 文件只在 A，命令也只在 A |
| 文件 A · A+B 共享环境 | A 的目录 | B 原生工具 + A 桥接工具 | B 用 SSHFS 挂载 A 的目录（经反向隧道） |

“仅 A 环境”的实现：Host 在启动仅 A 会话时确保 `~/.acp-remote/patches/only-a.yml` 存在；官方插件 `official.harness-dsh` 通过 `onlyA.args` 显式声明 `--patch $HOME/.acp-remote/patches/only-a.yml`，Host 在 `session.create` 时把 `harness.args` 与 `onlyA.args` 里的 `$HOME` / `${HOME}` 展开为服务器用户主目录（只替换这两个变量，不经过 shell），再追加 `onlyA.args` 并合并 `onlyA.env`。Host 不对 `kind: "dsh"` 特判“仅 A”，但会识别以 `dsh --profile acp` 启动的 CLI Harness，并额外追加 `--patch ~/.acp-remote/patches/dsh-acp-model.yml`（`acp` 行改用 profile 当前的默认模型），避免 DSH ACP 包内置的无图片模型让图片附件能力被误判为不支持。该 overlay 把所有原生工具插件（bash、fs、web、todo 等）设为 `disabled: true`，模型只剩 `acp_remote_a` 的 A 工具。`harness.list` 里的 `supportsOnlyA` 表示该 Harness 是否支持这种受限模式；Codex ACP 目前关不掉 `apply_patch` 等原生工具，因此 `supportsOnlyA=false`，选“仅 A”时会明确报错而不是退化成共享环境。插件贡献的 Harness 若声明 `supportsOnlyA: true`，必须同时提供非空的 `onlyA.args` 或 `onlyA.env` 策略（Host 在仅 A 时展开并追加这些参数、合并环境变量），否则不会被接受，详见 [docs/plugins.md](docs/plugins.md) §4.9。

“文件 B · 仅 B 环境”时 `cwd` 是 B 上的目录，Host 会在不存在时创建它（`mkdir -p` 语义）；`workspaceLocal` 为空。

### 文件在 A 而 B 要用：SSHFS 挂载（无副本、无同步）

当选择“文件在 A”且环境包含 B 时：

1. 客户端在连到 B 的那条 SSH 连接上追加 `-R 0:127.0.0.1:22`，OpenSSH 在 B 的 `127.0.0.1` 上分配一个临时端口，转回电脑 A 的 sshd（`ssh -V` 新版会在 stderr 打印 `Allocated port <n> for remote forward`，客户端读取该端口）。
2. 客户端生成一把专用 ed25519 密钥（存放在应用的 state 目录 `sftp_key`），并把它的公钥以 `restrict,command="internal-sftp"` 形式追加到电脑 A 的 `~/.ssh/authorized_keys`——只能做 SFTP，不能开 shell、不能转发端口。首次添加会在会话里显示一条系统消息。
3. Host 通过已建立的 stdio JSON-RPC 让 B 上的 `sshfs` 把 `user@127.0.0.1:<A 的目录>` 挂载到 B 上的会话目录（`~/.acp-remote/workspaces/<会话id>`），SSH 端口是隧道端口，私钥是刚上传的 `sftp_key`。
4. Harness 的 `cwd` 就是这个挂载点。B 的原生工具、A 上的编辑器、A 桥接工具看到的都是同一份文件：B 写文件会立刻出现在 A 上，不再需要任何复制或写回。

对话删除、Host 退出（SSH 断开、`bye`）时会自动 `fusermount3 -u` 卸载。

环境要求：电脑 A 运行 sshd 且允许 TCP 转发（本地 NixOS 的 `/etc/ssh/sshd_config` 默认允许）；服务器 B 安装 `sshfs`（`apt-get install sshfs`）且 `/dev/fuse` 可用（测试的服务器 B 已安装）。如果 A 的 sshd 不在 22 端口，用环境变量 `ACP_REMOTE_A_SSHD_PORT` 指定；用户名用 `ACP_REMOTE_A_USER` 覆盖（默认取当前系统用户）。

> **Windows 客户端注意**：以上共享挂载方案需要电脑 A 运行 sshd 并写入 `authorized_keys`，本版本在 Windows 客户端上**不支持**（新建会话时“A 和 B”选项会置灰并说明原因，控制器也会明确拒绝），`ACP_REMOTE_A_*` 环境变量仅在 Linux 客户端上生效。Windows 客户端请选“仅 A 环境”或把工作区放到服务器 B。详见 [docs/windows.md](docs/windows.md)。

## 使用

### 下载安装包

下载页面：<https://api.hi55555.cn/dl/acp-remote/>（由本机服务器镜像 GitHub Releases，见 [deploy/acp-remote-downloads](deploy/acp-remote-downloads/README.md)）。[GitHub Releases](https://github.com/Hifive55555/acp-remote/releases) 仍保留发布记录与原始构建产物。

- **Windows x64**：`acp-remote-<版本>-win-x64-setup.exe`（NSIS 安装包）。当前没有代码签名，首次运行 SmartScreen 可能提示“未知发布者”，选择“仍要运行”即可。
- **Linux x64**：`acp-remote-<版本>-linux-x86_64.AppImage`（`chmod +x` 后直接运行）或 `acp-remote-<版本>-linux-amd64.deb`（`sudo apt install ./acp-remote-<版本>-linux-amd64.deb`）。
- 下载服务器按通道提供目录：`https://api.hi55555.cn/dl/acp-remote/stable/`（正式版）和 `https://api.hi55555.cn/dl/acp-remote/beta/`（预发布版）。
- **APT 源**：`https://api.hi55555.cn/dl/acp-remote/apt/stable`（正式版）和 `https://api.hi55555.cn/dl/acp-remote/apt/beta`（最新版，含预发布）。

安装包不包含 Harness、插件或 Node.js；首次连接本机 Host 时，应用会自动扫描本机 PATH 中已安装的 Harness 命令，安装对应的官方 Harness 插件；若 Host 上缺少官方插件声明的 npm CLI/ACP 适配器，还会通过 Host 自动安装到 `~/.acp-remote/harness-tools/`（例如 Codex 的 `codex-acp`、Claude 的 `claude-agent-acp`）。也可以按提示手动安装，或到「设置 → 插件 → 插件市场」安装插件并在该插件的「Harness 设置」中查看检测结果、手动安装或填写完整命令路径。自动扫描仅针对本机 Host；远程服务器 B 仍需按其插件设置页安装并在该服务器上准备命令。Linux 上 AppImage 如遇沙箱问题可用 `--no-sandbox` 启动。

**Linux APT 安装**

```sh
curl -fsSL https://api.hi55555.cn/dl/acp-remote/apt/acp-remote-archive-keyring.asc \
  | sudo gpg --dearmor -o /usr/share/keyrings/acp-remote-archive-keyring.gpg

# stable 与 beta 二选一；当前尚无正式版，stable 仓库尚未生成
echo "deb [signed-by=/usr/share/keyrings/acp-remote-archive-keyring.gpg] https://api.hi55555.cn/dl/acp-remote/apt/stable stable main" \
  | sudo tee /etc/apt/sources.list.d/acp-remote.list
sudo apt update
sudo apt install acp-remote
```

`beta` 通道把上面命令行里的 `apt/stable stable` 换成 `apt/beta beta`。`beta` 始终包含最新版本，`stable` 只包含正式版。

**校验下载**

发布密钥 UID 为 `ACP Remote Release <acp-remote@hi55555.cn>`，指纹：

```text
4726 C98F 6EBD C4BF 3611  75EA 1ABA 6E42 C6EF FF46
```

公钥保存在 [signing/acp-remote-archive-keyring.asc](signing/acp-remote-archive-keyring.asc)，也会随 Release 发布。下载 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 与待校验文件到同一目录后：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

AppImage 另有分离签名 `*.AppImage.asc`；APT 仓库的 `InRelease` / `Release.gpg` 也用同一把密钥签名。详见 [signing/README.md](signing/README.md)。

### 界面语言

界面语言在启动时跟随系统：系统语言为中文时显示简体中文，其他语言、缺少语言信息或无法匹配时显示英文。可用环境变量 `ACP_REMOTE_LOCALE=zh-CN` 或 `ACP_REMOTE_LOCALE=en` 临时覆盖。界面文案、主进程错误与远程 Host 提示都按同一语言输出，详见 [docs/i18n.md](docs/i18n.md)。

### 从源码运行

需要 Node.js >= 22.12 和 pnpm 12（仓库的 `pnpm-workspace.yaml` 用 pnpm 12 的 `allowBuilds` 允许 Electron 安装脚本运行）。

首次安装并启动：

```sh
pnpm install
pnpm build
pnpm start
```

开发模式（Vite 热更新 + Electron）：

```sh
pnpm dev
```

> 在 Linux 上首次运行会为 Electron 的沙箱问题自动加上 `--no-sandbox`（`scripts/start.mjs`）。
> 如果 Electron 二进制没有自动下载，执行一次 `node node_modules/electron/install.js`。

### Windows 客户端

Windows 客户端支持本机模式 + 连接 Linux 服务器 B；可以直接下载上面的 Windows 安装包，也可以从源码运行：

- 需要 Windows 10 22H2 及以上 / Windows 11、Node.js >= 22.12、pnpm 12；在 PowerShell 里执行 `pnpm install`、`pnpm build`、`pnpm start`（开发模式 `pnpm dev`）。
- **本机模式**：首次连接本机 Host 时，应用会自动检测本机已安装的 Harness 并安装对应官方插件（DSH、Codex、Claude、Antigravity、Gemini CLI 等 16 个，见 [docs/plugins.md](docs/plugins.md) §4.11；Harness 条目全部由插件提供），还会自动安装插件声明且缺失的 npm CLI/ACP 适配器。也可以手动到「设置 → 插件 → 插件市场」安装插件，并在该插件的「Harness 设置」中安装或定位对应 CLI/ACP 适配器（npm 安装的一键安装会装到本机 Host 的 `~/.acp-remote/harness-tools/`；npm 安装的 `.cmd` 包装也可由 Host 自动找到并经 `cmd.exe` 启动）；打开应用默认即连本机 localhost；不需要 SSH、WSL 或管理员权限。
- **连接远程服务器 B**：需要系统 OpenSSH 客户端（`ssh`，可在“设置 → 应用 → 可选功能”安装 OpenSSH 客户端）；缺失时应用会按当前界面语言给出安装提示。服务器 B 仍需是 Linux（Node.js >= 18）。
- **桥接工具**：`a_shell` 在 Windows 上通过 PowerShell（`powershell.exe -NoLogo -NoProfile -NonInteractive -Command`）执行，超时会杀掉进程树；文件工具按 Windows 路径规则（盘符、大小写、符号链接/junction）限制在工作区内。
- **共享挂载（文件在 A + A+B 共享）在 Windows 客户端上暂不支持**；请选“仅 A 环境”（安装并启用 `official.harness-dsh` 后的 DSH，或声明了 `onlyA` 策略的插件 Harness）或“文件在 B · 仅 B 环境”。Linux 客户端保持原有行为。

完整步骤、PowerShell 差异、排错与验证清单见 **[docs/windows.md](docs/windows.md)**；协议与能力协商见 [docs/protocol.md](docs/protocol.md)。

默认服务是本机（**localhost**）：客户端自己作为自己的服务，不需要 SSH 配置，也不需要在别的机器上启动任何东西。应用会在本机启动 `host/host.mjs`（使用应用自带的 Node 运行时），工作区和 Harness 的运行环境是同一台电脑，所以没有“文件 A/B”“仅 A/仅 B”的选项——新建对话时只需选 Harness 和本地工作区目录。首次连接本机 Host 时，应用会自动扫描本机已安装的 Harness、安装对应官方插件（DSH、Codex、Claude、Antigravity、Gemini CLI 等 16 个，见 [docs/plugins.md](docs/plugins.md) §4.11），并自动安装缺失的 npm CLI/ACP 适配器；也可以手动打开该插件的「Harness 设置」安装或定位适配器（Host 0.6.0 起支持一键安装到 `~/.acp-remote/harness-tools/`），或手动安装后填写完整命令路径、追加参数/环境变量。插件贡献的 Harness 无需手动部署适配器，由客户端在 `hello` 后同步到本机 Host 的 `~/.acp-remote/plugin-harnesses/`，用应用自带的 Node 运行。如果本机没有 `~/.acp-remote/env`，Harness 会继承应用启动时的环境变量。

也可以通过「服务器设置」添加 SSH 服务器。可以**同时连接多个 Host**（本机 localhost 以及多台 SSH 服务器），各 Host 的 SSH/Host 进程与会话互不影响；左侧以一行连接图标展示每个 Host（颜色、本机/服务器图标与右下角状态点区分各连接及在线/连接中/离线/错误状态），点击图标会打开其右侧菜单，可单独刷新 Harness 或断开连接；这一行最右侧的齿轮图标打开「服务器设置」。启动时会自动重连上次仍保持连接的 Host（`connectedProfileIds` 保存在应用状态里）。添加或连接一台服务器的步骤：

1. 选择 **SSH 配置别名**（读取 `~/.ssh/config`，例如 `Host buildbox`），或切换到 **手动连接**，填写服务器地址、端口、用户名和私钥文件。
2. 点击「保存并连接」。应用会通过 SSH 检查服务器、上传 `host/host.mjs` 到服务器 `~/.acp-remote/host.mjs` 并启动它。
3. 连接成功后，主页会按 Host 分组列出各服务器上可用的 Harness 实例。点击某个 Harness（安装对应 Harness 插件后可见 DeepSeek Harness / Codex / Claude / Antigravity / Gemini CLI 等 16 个），或在「新对话」里通过 Host 下拉框选择要创建 Agent 的服务器。如果某个 Harness 显示不可用，进入该插件的「Harness 设置」查看检测结果、安装引导，并可为不同 Host 分别覆盖启动命令、附加参数与环境变量。
4. 选择本地工作区目录，点击「开始对话」。这个对话从此固定在该 Host 上。
5. 在输入框里发送消息。需要审批的工具调用会出现在消息流里，直接点「允许/拒绝」。

「新对话」的顶部是“创建方式”：默认的 **Host 会话** 使用上面的 Host / Harness / 工作区流程；启用的插件可以通过 `ctx.newConversations.registerForm` 注册**表单型来源**（例如 SmartRouter），与 Host 共用同一张表单、字段校验和底部主操作，选择后由插件提供连接、项目与对话类型，不再显示 Host、工作区、文件位置和运行环境选项。旧的 `ctx.newConversations.register` 整块面板模式仍然兼容，供未迁移的插件继续使用。插件 Harness 也可以声明 `creatable: false`，只用于恢复和继续已有会话，不出现在通用 Harness 选择器里。

每个会话的输入框草稿独立缓存：每次输入都会立即写入本机应用数据目录的 `drafts.json`，切换会话或客户端被意外关闭/退出后，重新打开该会话会自动恢复未发送的文字；消息发送成功后清空对应草稿，删除会话时也会一并清理。

- 在消息开头输入 `/` 查看当前 Harness 的原生命令。旧会话可选择「连接会话并加载原生命令」，无需先发消息。用方向键选中，按 Tab 或 Enter 补全，填写参数后发送。Esc 关闭菜单。
- 命令取决于当前 ACP 适配器和会话，例如 `/compact` 和 `/goal`。命令作为首个文本块原样交给 Harness，客户端不展开为提示词。若尚未收到命令列表，客户端仅为已核对版本的 Codex ACP 2.17.0 和 Claude Agent ACP 0.119.2 提供补全提示。收到列表后以该列表为准，包括空列表（SmartRouter 会话由适配器提供 `/compact`：Claude/Antigravity 有，Codex 为空）。
- 输入 `@` 浏览当前工作区，或用 `@src/` 逐层查找。选中文件会插入相对路径，如 `@"docs/设计 1.md"`。文件内容不会自动随引用发送。
- 用回形针随消息发送本机文件。每次最多 4 个，共 2 MiB，其中 UTF-8 文本共 256 KiB。图片、音频和 PDF 需要 Harness 声明相应的输入能力，实际解析取决于模型。DSH CLI 的 ACP 配置由 Host 额外传入默认模型 overlay，使图片输入能力按 DSH profile 当前默认模型（如 `deepseek-official` / `deepseek-flash`）判断。若不支持内嵌资源，文本附件会以普通文本发送。共享会话暂不支持附件。
- 附件内容会发给当前 Host 和 Harness（SmartRouter 会话由适配器上传到网关后随消息发送）。草稿只保存文字，切换会话后需要重新选择附件。客户端在应用数据目录的 `attachments/` 下按会话保存已发送附件的本机副本，供消息预览使用。删除会话时会清理这些副本。模型回复、工具输出和服务端记录仍可能包含附件内容。
- AI 回复里包含的图片（ACP `agent_message_chunk` 的 `image` 内容块或内嵌图片资源）会直接显示在消息流中，点击图片可打开带缩放和适应窗口的预览。图片按会话保存在本机 `attachments/` 目录，对话日志只记录引用，不重复保存 base64 数据；单张图片最大 5 MiB，仅接受 PNG/JPEG/GIF/WebP。
- 点击左侧栏插件卡片的标题即可折叠或展开，客户端会记住每张卡片的状态。插件卡片的标题栏小图标（`headerActions`）可用于打开详情面板；回合结束时会自动刷新一次插件卡片，不需要手动刷新即可看到插件同步的额度/历史。

每个对话记录它所在的服务器（`profileId`）、Harness 和“存储模型”（工作区文件在 A 还是某台服务器上、环境是仅 A / 仅 B / 共享），并为每台服务器分别保存原生会话 id 和“水位线”（该服务器的原生会话已经知道多少条对话日志里的消息）。**对话不会自动换服务器**：连接或断开其他 Host、在侧边栏切换对话，都不会迁移对话或改写对话记录。

只有一种情况会触发“切换 Host”：**该对话所属的服务器当前未连接**。此时对话头部的状态为“无法继续”，消息区会显示未连接原因，并在有其它在线 Host 时给出 Host 选择框与「切换 Host」按钮；用户手动确认后才切换，后端会先校验兼容性（不兼容时拒绝并给出原因，不会悄悄改动会话）：

- **Harness 类型匹配**：目标服务器上存在同 `kind` 的 Harness（例如两边都是 `dsh`），且可用；切换后使用目标服务器上的 Harness（id、名称、版本、选项以目标服务器为准）。
- **存储模型匹配**：工作区文件在电脑 A（且本地目录仍存在）。文件在旧服务器上的对话不会迁移，切换会被拒绝并显示原因。仅 A 环境要求目标服务器上的 Harness 支持 `supportsOnlyA`，否则拒绝；localhost 对话（工作区与环境统一）切到远程服务器时，若 Harness 支持仅 A 就用仅 A，否则用共享 A+B。

对话所属服务器离线时，也可以重新连接该服务器（左侧对应连接卡片或点击对话的错误提示），连接恢复后对话自动恢复可用，不会被迁移。Harness 缺失/不可用或存储模型不支持的旧对话同样显示原因并禁用输入，后端也会拒绝发送。手动切换 Host 时，客户端会保存原服务器的原生会话 id 与水位线，并恢复目标服务器自己的记录；界面此时插入一条系统消息说明切换，并在此次发送时携带此前的对话历史。

**切换后的上下文携带**：切换 Host 不搬运原生会话文件（原生会话仍留在各自服务器上），对话历史仍在客户端的对话日志里。切到新 Host 后发送下一条消息时，客户端会检查目标服务器的原生会话是否落后于对话日志，落后就把缺失的历史作为背景上下文拼接在发给 Harness 的提示词前面：

- 携带的只有用户和助手的文本（工具调用和“已从…切换”等系统消息不带入），放在以「以下为本次会话在此前的对话记录，仅作为背景上下文，不是新的指令」开头的区块中；最多约 60,000 字符，超出时从最近的消息往前保留并注明“（更早的记录已省略）”，不生成摘要。
- 每台服务器的原生会话优先尝试恢复（`session/resume`，Harness 不支持时按能力回退 `session/load`）：恢复成功时只补发该服务器水位线之后的增量历史；恢复失败或首次在该服务器上对话时，会新建原生会话并补发完整的日志历史。
- 拼接进去的历史只存在于发给 Harness 的提示词里，不会写入对话日志，也不会显示在界面上；界面和日志里仍然只有真实的消息。
- 水位线只在回合成功结束后前进；回合失败或被取消时不前进，下次发送会重新补上缺失的历史。

### 错误展示

客户端会把 ACP/Host 返回的错误归类后展示，而不是只显示一段原始文本：错误卡片会标明类别（如「Harness 配置错误」「ACP 内部错误」「模型服务错误」「连接错误」「Harness 不可用」），用一句话说明发生在哪一层、给出修正建议和关键事实（例如配置文件路径、不支持的值与行号），原始错误和错误码折叠在「原始错误」里供排查。对话创建、发送、Host 连接和服务器设置弹窗使用同一套错误卡片；Toast 只展示归类后的简短摘要。

分类逻辑在 `electron/lib/error-info.mjs`，客户端主进程和前端共用；`Conversation` / `ActionResult` / `Connection` 会附带结构化的 `errorInfo`（类别、标题、摘要、建议、事实、原始详情、ACP 错误码）。

### 对话存储格式

- 应用状态索引在 A 的 `state.json`（profiles、activeProfileId、connectedProfileIds、每个对话的元数据，包括所在服务器和各服务器的原生会话 id 与水位线，不含消息）。
- 每个对话的消息在 `conversations/<对话 id>.jsonl`（与应用状态同目录）：第一行 `{"type":"header",...}`，之后每行一条完整消息快照 `{"type":"message","message":{...}}`。同一 `id` 的后续快照覆盖前一条，所以流式更新、工具状态变化都用追加实现，不重写整个文件；末尾撕裂的半行在加载时忽略。
- 用户消息、系统消息在产生时立即追加；assistant 消息在回合结束、连接断开或应用退出时追加（流式 token 期间只在内存里合并，避免每次 token 都写盘）。删除对话会删除它的 jsonl 文件。
- 启动时只读取 `state.json` 中的对话元数据（含 `messageCount`），不读取各对话的 JSONL；选中对话时默认定位到最新消息，按页读取最近 50 条消息，滚动到顶部时自动加载更早一页（也可点「加载更早的消息」），被淘汰的对话历史会从文件中按需重新加载。
- 日志中重复快照过多或文件超过阈值（8 MiB）时自动压缩：原子改写为每个对话 id 只保留最新快照，并丢弃损坏/撕裂的行；压缩是幂等的，不影响最新快照语义。
- 工具调用展示字段做长度上限：`rawInput` 4000 字符、`summary`/`rawOutput` 20000 字符、标题 500 字符，超限会附加“内容过长已截断”提示。这仅影响界面与日志，不改变 Harness 原生会话/模型上下文。
- 旧版 `state.json` 里的 `messages` 在启动时自动迁移到对应 jsonl 并升级到 `version: 3`。

## 服务器 B 需要什么

- 客户端可以是 **Linux 或 Windows**（本版本按这两个平台设计；macOS 未作为目标平台验证）。下面要求针对服务器 B，与客户端平台无关。
- 已配置好的 SSH 登录（**密钥登录、非交互**；不支持密码登录），你可以在 `~/.ssh/config` 里定义一个 `Host` 别名，或直接填写 IP/端口/私钥路径。
- Node.js **>= 18**（服务器上 `command -v node` 能找到）。
- `sshfs` 与 `/dev/fuse`，用于把电脑 A 的工作区挂载到 B（仅“文件 A + 允许 B 环境”的会话需要；**仅 Linux 客户端可用**，Windows 客户端不支持共享挂载）。
- **服务器 B 本身要求是 Linux**；本版本不支持 Windows 服务器。
- 要使用的 Harness 命令已安装在服务器上并可直接运行；**Harness 条目全部由插件市场提供**（Host 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`）。在客户端的「设置 → 插件 → 插件市场」安装并启用对应官方插件后，条目才会出现；只安装命令不会自动出现 Harness。自动扫描本机 Harness 并安装插件/适配器只针对本机 Host；连接远程服务器 B 时，仍需在服务器上准备命令，并在插件设置里手动安装或填写命令路径。新版还可在插件的「Harness 设置」里查看目标 Host 的检测状态、一键安装 npm 分发的 CLI/ACP 适配器，并按 Host 覆盖启动命令、参数与环境变量（Host 0.6.0+；见 [docs/plugins.md](docs/plugins.md) §4.12）：
  - DSH：`dsh --profile acp`（服务器 PATH 或常见配置目录中能找到 `dsh`）← 插件 `official.harness-dsh`
  - Codex：`codex-acp`（官方适配器 `@agentclientprotocol/codex-acp`，自带兼容的 Codex 运行时；或手动安装后把 `codex-acp` 放入 PATH）← 插件 `official.harness-codex`
  - Claude：`claude-agent-acp`（官方适配器 `@agentclientprotocol/claude-agent-acp`，自带兼容的 Claude CLI；或手动安装后放入 PATH）← 插件 `official.harness-claude`
  - Antigravity：`agy acp --app-data-dir appdata --disable-telemetry` ← 插件 `official.harness-antigravity`
  - Gemini CLI：`gemini --acp` ← 插件 `official.harness-gemini`
  - Qwen Code：`qwen --acp` ← 插件 `official.harness-qwen`
  - Kimi CLI：`kimi acp` ← 插件 `official.harness-kimi`
  - OpenCode：`opencode acp` ← 插件 `official.harness-opencode`
  - Cursor CLI：`cursor-agent acp` ← 插件 `official.harness-cursor`
  - GitHub Copilot CLI：`copilot --acp` ← 插件 `official.harness-copilot`
  - Kiro CLI：`kiro-cli acp` ← 插件 `official.harness-kiro`
  - Goose：`goose acp` ← 插件 `official.harness-goose`
  - Cline：`cline --acp` ← 插件 `official.harness-cline`
  - Auggie CLI：`auggie --acp` ← 插件 `official.harness-auggie`
  - Mistral Vibe：`vibe-acp` ← 插件 `official.harness-mistral-vibe`
  - Factory Droid：`droid exec --output-format acp-daemon` ← 插件 `official.harness-factory-droid`
  - 适配器型插件 Harness：无需在服务器上单独安装，适配器文件由客户端在 `hello` 后通过 `harness.sync` 部署到服务器的 `~/.acp-remote/plugin-harnesses/<pluginId>/`，由服务器上的 Node 运行（Host 不会执行 `npm install`）；命令型插件 Harness（如上述 16 个官方 Harness 插件）仍需服务器上能运行其 `command`。
- **DSH 的 API 密钥**：Harness 进程继承远程 SSH 会话的环境。如果 `dsh` 在你的服务器上需要 `DEEPSEEK_API_KEY`，把它放到服务器的 `~/.acp-remote/env`（每行 `KEY=VALUE`，支持 `#` 注释和引号），例如：

  ```sh
  DEEPSEEK_API_KEY=sk-...
  ```

  该文件权限应为 `600`，Host 只在启动时加载。

### Harness 全部由插件提供

Host 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`；`hello` / `harness.list` 里的条目全部来自已启用插件的贡献（`source: "plugin"`）。插件在 `activate` 中调用 `ctx.harnesses.register(...)` 声明 Harness 描述符（命令型，或随插件打包的 Node ACP 适配器文件）；控制器在 `hello` 成功后总是调用 `harness.sync`，把当前所有已启用插件的贡献全量同步到每个已连接的 Host（本机或 SSH），不再按旧 Host 的能力位跳过。Host 把适配器文件部署到该 Host 用户的 `~/.acp-remote/plugin-harnesses/<pluginId>/`，注册表写到 `~/.acp-remote/plugin-harnesses.json`（只存描述符，不存文件内容和密钥值）。这些 Harness 以 `source: "plugin"` 出现在 `hello` / `harness.list` 中，自动进入现有 Harness 列表与新建会话流程。

```js
export default async function activate(ctx) {
  ctx.harnesses.register({
    id: "my-agent",
    kind: "my-agent",
    name: "My Agent",
    adapter: { entry: "adapter.mjs", files: ["adapter.mjs"] },
    args: ["--verbose"],
    env: { MY_AGENT_MODE: "acp" }, // 明文写到 Host，不要放密钥
    secrets: { MY_AGENT_API_KEY: "apiKey" }, // ENV 名 -> 插件密钥 key
    supportsOnlyA: true,
    onlyA: { args: ["--only-a"], env: { MY_AGENT_TOOLS: "bridge" } },
  });
}
```

- 带 `adapter` 时不能再写 `command`（两者互斥）；Host 用 Host 自己的 Node 启动适配器，参数为 `[适配器入口绝对路径, ...args]`。所有依赖文件都要列进 `adapter.files`，Host 不执行 `npm install`。
- 密钥不落 Host：`secrets` 只保存“环境变量 ← 插件密钥 key”的映射；创建/恢复会话前客户端按映射从插件密钥存储取值，随 `session.create` 的 `env` 发送。缺少密钥会阻止创建并提示 `插件 Harness 缺少密钥：<ENV>`。会话环境优先级：Host 环境 < `harness.env` < `onlyA.env`（仅 A 环境）< 会话 `env`。
- 仅 A 环境：插件 Harness 声明 `supportsOnlyA: true` 时必须提供非空的 `onlyA.args` 或 `onlyA.env`；`envAllow: "A"` 时 Host 先展开 `harness.args` 与 `onlyA.args` 中的 `$HOME` / `${HOME}` 再追加，并合并 `onlyA.env`，同时在启动前确保 `~/.acp-remote/patches/only-a.yml` 存在。Host 不按 `kind: "dsh"` 特判“仅 A”或自动追加 `only-a.yml`；官方 `official.harness-dsh` 已在 `onlyA.args` 中显式引用 `--patch $HOME/.acp-remote/patches/only-a.yml`。另外，Host 会对任何以 `dsh --profile acp` 启动的 CLI Harness 追加 `--patch ~/.acp-remote/patches/dsh-acp-model.yml`，让 DSH ACP 初始化时采用 profile 的默认模型（图片输入能力随之正确声明）。
- 限制：所有已启用插件合计最多 32 个 Harness；每个 Harness 最多 16 个文件、单文件 ≤1 MiB、合计 ≤8 MiB；`id`/`kind` 只需在本次 `harness.sync` 内唯一（不再有内置或 `harnesses.json` 的保留冲突；跨插件冲突仍由控制器校验）。
- 旧 Host（`0.5.0` 之前）不再是 Harness 同步的兼容目标：控制器在 `hello` 成功后总是调用 `harness.sync`，旧 Host 上该调用会失败并记录到该连接的 `harnessSyncError`（连接本身不中断，但不会出现插件 Harness）。客户端重连时会按现有 Host 上传逻辑把 `~/.acp-remote/host.mjs` 更新到当前版本。
- 已知限制：适配器只能用 Host 的 Node 运行；插件是可信代码，其 Harness/适配器会被同步到所有已连接的 Host，目前没有按插件选择 Host 的授权/白名单，也没有签名或沙箱；Harness 设置页由核心按 `setup` 元数据统一渲染（不接受插件提交任意 UI）；Host 只执行 `onlyA` 策略，无法验证适配器是否真的隐藏了原生工具。一键安装会运行 npm 并执行包内安装脚本，只应安装信任的包；托管到 `~/.acp-remote/harness-tools/` 的包不会被自动清理。

完整描述符字段、同步生命周期、`harness.sync` 协议与限制见 [docs/plugins.md](docs/plugins.md) §4.9 和 [docs/protocol.md](docs/protocol.md)。

## 界面

- 输入框下方显示会话轮数和工具调用次数。历史尚未加载完整时，计数带 `+`。Harness 上报上下文用量时，统计栏也会显示已用 token 和占比。
- 「设置」→「语言」支持跟随系统、简体中文和 English。切换立即生效，聊天记录保留原语言。
- 首次安装会先提供约 2 分钟的示例教程；示例只包含本地脚本数据，不连接服务器，也不会读写真实工作区或会话。完成后可直接进入真实的服务器配置，之后可在「设置」→「关于与更新」中重新查看。
- 「设置」→「插件」的已安装列表与市场列表都支持按分类、标签和搜索词筛选，卡片显示分类徽标与可点击的标签，列表每页显示 8 个插件。市场列表只显示尚未安装的插件；兼容的新版可在「已安装的插件」中直接更新。
- 安装桌宠插件后，窗口右下角会出现可拖动的悬浮宠物；点击宠物、回合开始/完成/失败/取消都会触发对应表情与气泡。
- 定时任务插件可从侧栏打开任务面板：支持一次性与 5 段 cron 计划，可向已有会话发送指令，或按模板会话首次新建后复用、每次新建会话；任务在 ACP Remote 运行期间执行。

## 工作区

- 对话右上角的“文件预览”按钮会打开右侧栏：列出当前会话工作区的文件树，支持多标签预览图片、代码、Markdown（可切换预览/源码）与 PDF（翻页、缩放）。打开文件列表后，点击预览区域会自动收起文件列表。图片预览可缩放和适应窗口（工具栏按钮、Ctrl+滚轮，或双击在适应窗口与实际大小间切换），放大后可直接滚动查看细节。对话或预览中的 Markdown 相对文件链接可以直接点击，点击后会在右侧栏打开对应的工作区文件；界面中的链接和可点击的文本项在悬停时会显示下划线，右键点击链接可弹出菜单复制链接地址或链接文字；右键点击工作区文件链接还可选择“打开对应文件夹”（文件不在本机时该选项不可用）。文件在 A 时直接读取本机；文件在 B 时通过 Host 读取；共享会话则向对方只读请求。预览不会修改文件，也不会复制文件。
- 窗口最小宽度为 320px。窄于 512px 时，打开的侧栏独占窗口宽度，左右每次只显示一侧，并带展开/收起动画；按 Esc 或点收起按钮返回对话。更宽时侧栏按分栏停靠，空间不足自动收起一侧；窗口不小于 1024px 时对话区至少保留 560px，并记住左右侧栏的展开偏好。
- 右下角「设置」→「外观」可以切换界面字体（默认 Inter，也可搜索系统已安装字体）与字号（12–18 px）；安装主题插件后还可选择「配色主题」（如过年主题色、SmartRouter 主题），每个主题包可按浅色/深色模式自动匹配变体。快捷键 `Ctrl+=` 放大、`Ctrl+-` 缩小、`Ctrl+0` 重置缩放（Ctrl+Shift+= 也可以放大）。
- 文件在 A、环境含 B：B 通过 SSHFS 挂载 A 的目录，只有一份文件，没有副本、没有同步；挂载依赖上面的反向隧道，SSH 连接断开后挂载点自动卸载。
- 文件在 B：文件只在 B 上（默认 `~/.acp-remote/workspaces/<conversation-id>`），没有本地副本。
- 文件在 A、仅 A 环境：文件只在 A 上，不复制到 B；B 上的 Harness 通过 `acp_remote_a` 桥接工具读写。
- 删除对话会结束远程会话并卸载对应挂载点，不删除 A 或 B 上的实际文件。
- 旧的“每轮同步 + 写回本地”已移除（`electron/lib/sync.mjs` 删除）。

## 电脑 A 桥接工具的工作方式

Host 在服务器 B 的 `127.0.0.1` 上启动一个临时的 MCP（Streamable HTTP）端点，每个 ACP 会话注册一个随机路径的端点，并在 `session/new` / `session/resume` 时通过 `mcpServers` 交给 Harness。Harness 调用这些工具时：

1. B 上的 Host 收到 MCP `tools/call`；
2. Host 通过已有的 SSH stdio JSON-RPC 通道向客户端 A 发一个 `{type:"rpc", id, method, params}` 请求；
3. 客户端 A 在对话的本地工作区中执行命令或读写文件，把结果原样返回；
4. Host 把结果作为 MCP 工具结果返回给 Harness。

整个过程不需要新的端口、反向隧道或 SSH 连接；任一端断开时挂起的桥接请求会被拒绝，Harness 会收到工具错误。Tool 卡片会把它们显示为「在电脑 A 上执行命令 / 读取电脑 A 上的文件」等。

### 模型列表从哪里来

客户端不直接访问模型网关，也不硬编码模型名。它显示的模型和推理强度选项来自 ACP `session/new`（以及运行中的 `config_option_update`）返回的 `configOptions`，也就是每个 Harness 自己报告的选项：

- DSH 的选项来自 DSH 的 provider/model 配置（服务器 B 上 `deepseek-flash` / `deepseek-v4-pro`）。
- Codex 的选项来自 Codex 的模型目录；不配置时是 Codex 内置列表（`gpt-5.5`、`gpt-5.2` 等），可能与你的网关不匹配。因此服务器 B 用上面的脚本把 Codex 的 `model_catalog_json` 切到网关 `/v1/models` 的结果。

模型是否能真正调用由服务器 B 上的 Harness 配置（base URL、密钥、模型名）决定；客户端只负责把 Harness 报告的选项呈现出来并通过 `session/set_config_option` 切换。

## 工具审批与提问卡片（ACP）

对话里会出现两类等待你决定的卡片，都来自标准 ACP 请求，经 Host 转发到客户端：

- **工具审批**：Harness 发 `session/request_permission` → Host 转成 `session.permission` 通知 → 界面显示允许/拒绝卡片（`PermissionCard`）。回复走 `session.permissionReply`，Host 再回 ACP 的 selected/cancelled 结果。
- **提问/表单**：Harness 发 `elicitation/create`（`mode: "form"`）→ Host 校验 schema 后转成 `session.question` 通知 → 界面显示 `QuestionCard`。支持单选（`oneOf`/`enum`）、多选（`array` + 选项）、文本、数字/整数、布尔和自由输入的数组字段；按钮为「提交回答」「跳过」「取消」，分别对应 ACP 的 `accept`/`decline`/`cancel`。回复走 `session.questionReply`，Host 校验动作与内容类型后写回 ACP 结果。

哪些 Harness 会用到提问卡片取决于它自己的 ACP 适配器：

- **Codex ACP**（`@agentclientprotocol/codex-acp` ≥ 2.17）：把 app-server 的 `request_user_input` 映射为 ACP form elicitation（`oneOf` 选项 + 备注字段），客户端声明 `clientCapabilities.elicitation.form` 后才会提问。
- **Claude Agent ACP**（`@agentclientprotocol/claude-agent-acp` ≥ 0.119）：把 `AskUserQuestion`、MCP 表单 elicitation 与拒绝回退确认映射为 ACP form elicitation；未声明 form 能力时会禁用 `AskUserQuestion`。
- **SmartRouter**（`official.smartrouter` 0.7.0 适配器）：把 SmartRouter 的 `AskUserQuestion` 转成 ACP form elicitation（单选用 `oneOf`，多选用 `array` + `items.anyOf`），回答写回 `chat.permission-response` 的 `updatedInput.answers`；跳过/取消对应 `decline`/`cancel`，客户端没有表单能力时降级为普通审批卡片。SmartRouter 的 `ExitPlanMode` 显示为「计划，等你确认」审批卡片（批准并执行 / 继续修改计划），`TodoWrite` 显示为任务计划而不是普通工具卡。
- **DSH**（`dsh --profile acp`，0.3.0-rc.4）：该配置目前不发送 ACP elicitation，也不把 `ask_user_question` 暴露给模型（只有 `session/request_permission` 审批），所以暂时看不到 DSH 的选择题卡片；需要等 DSH ACP 侧支持 elicitation 或在 DSH 组合里挂载相应的答题插件。
- **其它插件 Harness**：只要在 `initialize` 中按 ACP schema 发 form elicitation，且客户端声明了 `elicitation.form`，就会显示卡片。`url` 模式的 elicitation 暂不支持，Host 会回 `-32602` 让 Harness 降级。

能力协商：客户端的 `hello` 带 `clientCapabilities.elicitation.form: true`；Host 仅在此声明时向 Harness 的 `initialize` 传递 `elicitation: { form: {} }`。旧客户端不会收到 `session.question`，Harness 自行降级（Codex/Claude 返回空答案或跳过提问）。回合结束、失败、取消或 Harness 退出时，Host 会取消该回合残留的审批/提问并通知客户端收起卡片；Harness 用 `$/cancel_request` 收回请求时同样通过 `session.interactionClosed` 收起卡片。局域网共享会话里，提问卡片与审批卡片一样显示给访问方，回答权限受被访问方那台电脑的「对方可审批工具」设置控制。

## 局域网对等协同（附近电脑）

除“电脑 A ↔ 服务器 B”这条纵向主线外，本分支还支持同一局域网内两台电脑的**对等协同 MVP**，并且是**对称双工**的：每台电脑都可以共享本机的工作区与会话来让别人访问，也可以访问对方共享的工作区与会话——查看历史、接收实时事件、在授权范围内继续发消息与审批。配对一次，同一对电脑之间可以同时存在两个方向（`A→B` 与 `B→A`），各自有独立的 TCP 连接、握手、会话密钥、断开与审批策略；会话仍在被访问的那台电脑（或其连接的服务器 B）上执行，**不复制文件、记录归被访问方**，访问方不接触对方的 SSH 密钥与 API Key；Host 协议仍为 v2、不因对等协同改变。完整说明见 **[docs/peer-collaboration.md](docs/peer-collaboration.md)**。

- **发现与配对**：默认不监听、不广播；每台要“被访问/被扫描到”的电脑在「附近电脑与共享」里显式开启“允许配对与连接”（要被扫描到还需“允许被发现”）。任一方都可扫描局域网（UDP `45871`）或手动输入地址/端口；配对用被配对方屏幕上的 6 位一次性配对码 + 双方确认；之后用 Ed25519 设备身份 + 配对换取的 token + X25519/HKDF/AES-256-GCM 加密连接（独立协议 `peerProtocol: 1`，TCP `45872`）。**双方都开启监听时，配对完成即两个方向自动连接并自动同步对方共享的工作区与会话历史**，不需要再点“连接”或逐个手动同步；只有一方监听时只有“监听方被访问”这一个方向能建立。
- **共享模式（每台电脑自己的设置）**：打开“允许配对与连接”即共享（默认`可继续`，开关与模式点选即保存）；也可切到`只读`（对方可看工作区清单、浏览并只读预览文件、查看会话历史与实时事件，不能发消息/取消/改配置/写文件）或`可继续`（在只读基础上可发消息、取消回合、改模型选项、在本机授权时审批工具、在本机共享工作区新建会话）；只读等限制由被访问方校验并返回 `EPERM`，不只是界面禁用。这些设置只约束“别人访问我”，不影响“我访问别人”。
- **审批（每方向独立）**：每台电脑默认由本机确认“对方访问我”的工具审批；可在该电脑的“对方访问我”区块把某台已配对电脑改为“对方可审批工具”，只影响对方访问本机这个方向，可随时改回；本机访问对方时的审批权由对方决定（“我访问对方”区块只读显示“本机可审批工具 / 审批由对方确认”）。
- **按方向断开 / 重连 / 取消配对**：“断开”只切断对应方向并暂停该方向的自动回连，点对应方向“重新连接”或重启应用恢复；任一侧“取消配对”都会清理双方的记录、连接与共享镜像（对方完全离线时其旧记录会在重连时被拒绝）。`断开` 不是撤销——不再信任时请取消配对。
- **共享工作区镜像**：侧边栏分“我的工作区”和“共享工作区”（来自“我访问对方”方向，按对方 + 工作区归组，带只读/可继续/离线标识）；共享会话不能在本机删除；记录留在被访问方，镜像只在内存、不写入本机 `state.json`。对等连接独立于各自与服务器的连接。
- **第一版不做**：移交/接管、离线队列、文件同步/复制/写入、按工作区/会话的授权、多 active peer、公网中继、mDNS、TLS 证书。任一侧切服务器、退出或断网时，**该侧被访问**的共享就断开，另一方向不受影响；双工需要两台电脑都监听并放行入站端口（防火墙放行见 [docs/windows.md](docs/windows.md) 第八节）。真机记录：旧单向设计与双工版本（Linux↔Windows 各一台）见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4；两台物理 Windows 机器等未覆盖项见该节末尾。

## 架构

```
个人电脑 A（Electron 桌面）                        服务器 B（SSH 可登录）
┌───────────────────────────────┐               ┌──────────────────────────┐
│ React UI (src/)               │               │ ~/.acp-remote/host.mjs   │
│   ↕ IPC (preload.cjs)         │               │   Node 零依赖 Host       │
│ Controller (electron/lib/)    │  ssh stdio    │   ↕ JSON-RPC over stdio  │
│  - HostAgent ─────────────────┼──────────────▶│ ACP child process        │
│  - HostAgent (-R 反向端口) ───┼─ ssh 转发 ───▶│  sshfs 挂载 A 的目录     │
│  - ssh.mjs (OpenSSH)          │               │ ~/.acp-remote/workspaces │
└───────────────────────────────┘               └──────────────────────────┘
```

协议只有一条明确主线：

1. 客户端通过 `ssh <host> 'node ~/.acp-remote/host.mjs'` 启动 Host，Host 的标准输入/输出是换行分隔的 JSON-RPC。
2. `hello` / `harness.list` 让服务器返回它发现的 Harness 实例（全部来自已启用插件贡献；Host 不再有内置 Harness，也不再读取 `harnesses.json`）。
3. 插件贡献的 Harness/适配器由客户端在 `hello` 后通过 `harness.sync` 同步到每个已连接的 Host（Host `0.5.0` 起，不再按能力位跳过）；同步前会把该 Host 的启动覆盖（命令、附加参数、环境变量，见「Harness 设置」）合并进描述符。Host `0.6.0` 额外提供 `harness.install`，用于把 npm 分发的 CLI/ACP 适配器安装到 `~/.acp-remote/harness-tools/` 并前插 PATH；`session.create` 可带会话级 `env`（插件密钥映射结果），`envAllow: "A"` 时应用 `onlyA` 策略。
4. `session.create` 启动 Harness（如 `dsh --profile acp`），并转发标准 ACP 的 `initialize`、`session/new`、`session/prompt`、`session/update`、`session/request_permission`、`elicitation/create`（form）、`session/cancel`，以及 `$/cancel_request`。
5. 文件在 A 时，客户端通过 SSH `-R` 把 B 的临时端口转发到 A 的 sshd，Host 在 B 上 `sshfs` 挂载 A 的工作区；文件不在 A 时不挂载。

> 本分支把协议升级到 **v2**：`hello` 结果新增 `protocol: 2` 和 `capabilities`（`localExec`、`clientBridge`、`processTreeKill`、`mount`、`harnessInstall`）；Host `0.5.0` 提供 `harness.sync` 方法用于插件 Harness/适配器同步（控制器在 `hello` 后总是调用，不再通过 `capabilities.harnessSync` 门控；0.4.0 的 `harnessSync` 能力位已在 0.5.0 移除）；Host `0.6.0` 新增 `harness.install`，用于按用户操作安装 npm 分发的 Harness 依赖。客户端在 `hello` 里发送 `clientCapabilities`；旧 Host（无这些字段）按 legacy 兼容处理。完整的消息格式、方法清单、能力字段与兼容规则见 [docs/protocol.md](docs/protocol.md)。

上面这条纵向主线之外，还有局域网对等协同 MVP（见上一节与 [docs/peer-collaboration.md](docs/peer-collaboration.md)）；但**没有公网中继、多主机 fabric、会话移交/接管、文件同步、mDNS 或 TLS 证书**，对等协同支持对称双工但只按单对 peer 场景设计（真机验证记录与未覆盖项见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4）。除此之外，没有自研 FUSE、没有数据库。

应用不打包插件，Host 也不内置 Harness。独立仓库 `acp-remote-extensions` 维护插件源码与 `extension.hi55555.cn` 的静态市场。ACP Remote `0.1.0-beta.6` 对应的市场共 26 个插件。

- 16 个官方 Harness 插件提供 DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe 和 Factory Droid。可在「Harness 设置」中查看安装引导并按 Host 配置启动参数。
- 常用配色主题（Solarized、Catppuccin、Nord、Dracula、GitHub、Gruvbox、Tokyo Night、One Dark）、DSH 默认主题、Codex 默认主题、过年主题色与 SmartRouter 主题可随浅色/深色模式切换。
- 桌宠插件提供可拖动的小橘猫，并由会话回合状态驱动表情与气泡；定时任务插件提供持久化的 Automation tasks 页面（侧栏 + 任务管理面板），计划在 ACP Remote 运行期间触发。
- 会话自动标题、额度公社与 SmartRouter 接入。SmartRouter 0.7.0 需要 Beta.5 或更高版本，可在「新对话」表单选择项目。Linux 上不再在插件设置中展示全局远程控制；每个会话的「隔离运行」选项默认「隔离（仅 VPS）」，可选「完全放行（整个 Key）」。由于 SmartRouter 当前只支持 Key 级单目录放行，任一会话开启完全放行就会启动该 Key 的全局本机 SSH 通道，并持久化选择；插件重载或重启后会按会话选择恢复。使用前需在「项目」页用系统目录选择器绑定会话工作区，选项记录和通道状态保存在 `~/.acp-remote/smartrouter/isolation/`。

可信本地插件在独立扩展宿主运行，支持声明式设置页、插件面板、侧栏、密钥存储、Harness 与 ACP 适配器包同步、主题注册（`ctx.themes.register`）、桌宠注册（`ctx.pets.register`）、插件持久化存储（`ctx.storage`）以及按模板创建/发送会话（`ctx.conversations.create/send`）。连接方式插件化尚未实现。详见 [插件系统](docs/plugins.md) 与 [SmartRouter](docs/smartrouter.md)。

## 文件

| 路径 | 作用 |
| --- | --- |
| `host/host.mjs` | 部署到服务器上的零依赖 Host，发现 Harness（含插件部署的适配器）、同步插件 Harness 并代理 ACP 会话 |
| `electron/lib/ssh.mjs` | OpenSSH 参数构造、SSH 执行/探测 |
| `electron/lib/transport.mjs` | 连接抽象：`OpenSshConnection`（系统 ssh）/ `InProcessConnection`（本机）与 `createConnection` |
| `electron/lib/platform.mjs` | 平台相关纯函数：命令查找（PATH/PATHEXT）、shell 选择、进程树终止、工作区路径边界、客户端能力 |
| `electron/lib/host-client.mjs` | 上传 Host 脚本并通过 SSH stdio 运行它 |
| `electron/lib/sftp-key.mjs` | 生成/授权只允许 SFTP 的专用密钥（A 侧） |
| `electron/lib/controller.mjs` | 连接、对话、回合、权限与提问、挂载的状态机 |
| `electron/lib/plugins.mjs` / `plugin-host.mjs` / `plugin-protocol.mjs` / `theme-protocol.mjs` / `plugin-market.mjs` | 最小插件系统：插件发现、启停、扩展宿主进程、设置页/面板/侧栏与密钥调用、插件贡献 Harness 的归一化与密钥解析、主题贡献与 token 白名单、插件市场下载与更新 |
| `electron/lib/peer/` | 局域网对等协同（对称双工）：设备身份/加密帧（`peer-protocol.mjs`）、UDP 发现（`peer-discovery.mjs`）、配对与加密监听（`peer-gateway.mjs`）、连接端（`peer-client.mjs`）、信任与设置存储（`peer-store.mjs`）、请求处理/镜像同步/两方向状态（`peer-controller.mjs`） |
| `scripts/sync-codex-models.mjs` | 在运行 codex-acp 的服务器上从 `/v1/models` 生成 Codex 模型目录 |
| `scripts/build-apt-repo.sh` | 为单个 `.deb` 生成并签名 APT 仓库 tarball（release workflow 调用） |
| `scripts/after-pack.mjs` | electron-builder `afterPack` 钩子：把扩展宿主与共享 i18n/locale/协议模块复制到 `resources/plugin-host/`（不走 extraResources，避免被从 `app.asar` 中排除） |
| `scripts/check-asar-imports.mjs` | 打包产物校验（`pnpm check:package`）：检查 `app.asar` 内相对 import 无落空、外部资源齐全 |
| `scripts/peer-demo.mjs` | 局域网对等协同的一键手动演示（两台对称的模拟电脑：两个真实 Controller + 本地 Host + mock Harness + 回环 TCP/UDP，双向自动连接、同步、按方向断开/重连与取消配对） |
| `deploy/acp-remote-downloads/` | 下载站同步服务：镜像 GitHub Releases、切换 stable/beta 链接、发布 APT 仓库与签名公钥 |
| `signing/` | 发布公钥、指纹、下载物与 APT 仓库的签名验证说明 |
| `LICENSE` / `LICENSE-FAQ.md` / `COMMERCIAL.md` | 非商业学习许可、非约束性 FAQ、商业与组织使用入口 |
| `CONTRIBUTING.md` / `CLA.md` / `CLA-SIGNED.md` | PR 流程、贡献者许可协议与签署记录 |
| `THIRD-PARTY-NOTICES.md` / `scripts/generate-third-party-notices.mjs` | 第三方组件许可与版权清单及其生成脚本 |
| `docs/protocol.md` | 客户端 ↔ Host 协议（v2，Host 0.6.0）：分帧、消息、方法、能力协商、插件 Harness 同步、`harness.install` 与兼容规则 |
| `docs/windows.md` | Windows 客户端安装/使用/限制/排错/验证清单 |
| `docs/peer-collaboration.md` | 局域网对等协同（对称双工）：架构、工作区/会话与两方向视图、配对与发现、`peerProtocol: 1`、权限与安全模型、限制、测试与后续路线 |
| `docs/windows-support-plan.md` | Windows 支持计划与本分支实施状态 |
| `docs/plugins.md` | 插件系统设计、Harness 插件与适配器包、主题插件与 token、插件市场草案与统一供应商管理调研 |
| `docs/smartrouter.md` | SmartRouter 接入：`cf2.` Key、会话接入、协议映射、使用步骤与限制 |
| `src/` | React 界面（参考 Codeg 风格） |
| `tests/` | 回环 sshd + mock ACP 的纵向集成测试，以及单元测试（含 `platform`、`bridge-windows`、`host-platform`、`transport`） |

## 测试

```sh
pnpm test
```

- `tests/vertical.test.mjs`：用临时 sshd（只监听 `127.0.0.1`，独立 `HOME`，不动个人 SSH 配置）连接、发现 mock Harness、创建会话、发送消息、审批工具权限、流式回复。
- `tests/questions.test.mjs`：ACP form 提问端到端（本机 Host + mock Harness）：`session.question` 转发、提交/跳过/取消、无效内容校验、`$/cancel_request` 收回卡片，以及旧客户端未声明 `elicitation.form` 时不下发提问。
- `tests/mount.test.mjs`：SFTP 专用密钥的生成与幂等授权；通过 `-R` 反向隧道从 B 访问 A 的 sshd。
- `tests/unit.test.mjs`：SSH 参数、`~/.ssh/config` 解析、DSH 配置选项归一化。
- `tests/platform.test.mjs`、`tests/bridge-windows.test.mjs`、`tests/host-platform.test.mjs`、`tests/transport.test.mjs`：Windows 平台语义（命令查找、`cmd.exe` 启动 `.cmd`/`.bat`、PowerShell 桥接、win32 路径边界、进程树终止、协议 v2 握手与共享挂载拦截）。在 Linux 上通过注入平台语义运行；真实 Windows 机器的人工验证清单见 [docs/windows.md](docs/windows.md)。
- `tests/peer.test.mjs`：局域网对等协同端到端（回环 TCP/UDP，两个真实 `Controller` + 本地 Host + mock Harness）——单侧监听形态下的发现、6 位配对码配对、只读共享与历史镜像、可继续 + 审批委托（默认 owner，可切 peer）、离线缓存与取消配对；双方都监听时配对后两个方向自动连接并自动同步、镜像与本地历史一致；以及两方向独立性（只读只影响单方向、审批按方向生效、按方向断开/重连、手动暂停被尊重、任一侧取消配对双向清理）。`tests/peer-unit.test.mjs` 覆盖对等协议的加解密/签名/配对 proof、发现帧/目标选择/回环应答，以及 `PeerStore` 的监听即共享、`listen` 校验与旧 `role` 记录迁移。详见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10。
- `tests/harness-plugins.test.mjs`：插件贡献 Harness 端到端——插件运行时与 API 校验、适配器路径/大小/SHA-256 校验、跨插件 `id`/`kind` 冲突与全局上限、本机与回环 sshd 远端 `harness.sync` 部署/使用/停用清理、onlyA 策略与 `$HOME` 展开、插件密钥映射为会话环境变量。
- `tests/harness-setup.test.mjs`：Harness 安装引导与启动设置——`setup` 元数据校验、核心注入的「Harness 设置」页、Host 离线/缺失/就绪状态、命令/附加参数/环境变量按 Host 覆盖与 `state.json` 持久化、同步失败回滚，以及通过假 npm 的 `harness.install` 一键安装与托管 PATH 发现。
- `tests/harness-install-host.test.mjs`：直接启动 Host 子进程验证 `harness.install` 参数校验、假 npm 安装到 `~/.acp-remote/harness-tools/`、托管 PATH 前插、版本探测、失败输出截断/脱敏与新建目录清理。
- `tests/harness-market.test.mjs`：官方 Harness 插件（`official.harness-*`，见 [docs/plugins.md](docs/plugins.md) §4.11）的市场端到端——从已构建的 `acp-remote-extensions` 市场解析并本地托管、`0.1.0-beta.2` 下安装/启用/贡献 Harness 元数据、本机 Host 发现 `source: "plugin"` 的 Harness、`0.1.0-beta.1` 下标记不兼容并拒绝安装；市场构建缺失时跳过。
- `tests/themes.test.mjs`：主题插件支持——主题贡献校验、渲染层主题包收集与浅色/深色变体选择、token 白名单、根元素 CSS 变量写入与清除；`tests/plugins.test.mjs` 验证主题贡献进入插件列表、无效主题数据使插件加载失败。
- `tests/tutorial.test.mjs`：首次安装教程的五步状态机、允许/拒绝两条分支、首屏展示资格与本地标记，以及教程 feature 不依赖真实 App/桥接运行时的边界检查。
- `tests/smartrouter.test.mjs`：SmartRouter 插件端到端——连接栏/多 Key 切换、会话镜像与新建、模型/思考强度等会话选项、隔离运行选项在适配器重启后的持久化、额度面板与刷新、旧版本从「新对话」创建的会话按原生会话 ID 收编并保留工作区/标题、删除关联会话后归档网关会话且不再复活，以及从构建市场安装（0.7.0）。`tests/smartrouter-plugin-extra.test.mjs` 覆盖 0.7.0 插件功能：选中会话 `selectedHarness` 下的侧栏卡片/额度面板/项目设置目标、标题栏 `headerActions`、`new-session` 表单来源（选连接/对话类型/项目、创建项目并开会话、统一底部提交）、`projects` 设置页绑定本机文件夹（系统目录选择器；Linux 写 `linux-folders.json`、Windows 路径写网关）、按会话隔离运行选项的 Key 级聚合与插件重载后的恢复、重命名回写、回合结束后自动同步历史、移除连接、`TodoWrite`/`text.compact`/附件名历史导入。`tests/smartrouter-adapter-extra.test.mjs` 覆盖适配器能力：`AskUserQuestion` → 提问表单、`ExitPlanMode` 计划审批、普通 permission 带 `updatedInput`、`TodoWrite` → 任务计划、`usage_update`、`availableCommands`、附件上传与首次派发/重连的回合结束判定；SmartRouter Harness 由插件贡献，不再写 `~/.acp-remote/harnesses.json`。
- `tests/plugin-sidebar-refresh.test.mjs`：插件侧栏卡片刷新逻辑——会话运行状态识别（`starting`/`running`）、回合结束时触发刷新、流式期间不重复触发与空输入安全。

对等协同演示（无需真实 Harness，零第三方依赖；在临时目录用 mock Harness 模拟两台对称的电脑，覆盖双工自动连接/同步、按方向只读与审批、按方向断开/重连与取消配对）：

```sh
node scripts/peer-demo.mjs
```

真实 DSH 冒烟（可选，需要本地能跑 `dsh`，并且已构建扩展市场；构建缺失时该测试自动跳过）：

```sh
# 隔离 HOME：市场安装 DSH 插件 → 本机 Host → 真实 DSH 会话与仅 A 参数
node --test tests/harness-market.test.mjs
```

## 发布版本

- 推送到 `master` 或开 Pull Request 时，GitHub Actions 会在 Ubuntu 和 Windows 上运行类型检查、测试和前端构建（`.github/workflows/ci.yml`）。
- 发布流程：把 `package.json` 的 `version` 改成新版本并提交，然后打同名 tag 并推送，例如：

  ```sh
  git tag v0.1.0-beta.6
  git push origin v0.1.0-beta.6
  ```

  推送 tag 会触发 `.github/workflows/release.yml`：校验 tag 与 `package.json` 版本一致、运行测试、在 Windows 和 Linux 上分别构建 NSIS 安装包 / AppImage / deb，并自动创建 GitHub Release，上传安装包、自动更新所需的 `latest.yml` / `latest-linux.yml`、带 GPG 签名的 `SHA256SUMS.txt`、AppImage `.asc` 签名、APT 仓库 tarball 和发布公钥。版本号带 `-`（如 `-beta.1`）的 tag 会自动标记为预发布（prerelease）；正式版会同时生成 `stable` 和 `beta` 两个 APT 仓库，预发布版只生成 `beta`。
- **版本管理**：应用版本号以 `package.json` 的 `version` 为准，构建时写入安装包和 `app-update.yml`，发布 tag 必须与之一致（`v` 前缀）。目前没有自动递增版本号或自动生成变更日志的工具，发布前手动修改 `version`、提交、打 tag 并推送。版本号中是否带 `-` 决定应用使用 `beta` 还是 `stable` 更新通道。
- **应用内更新**：设置 → **关于与更新** 可查看当前版本、手动检查更新、下载并查看下载进度、立即重启安装。应用启动约 4 秒后也会自动检查更新服务器；发现新版本时仍会弹窗询问是否下载，下载完成后询问是否重启（选“稍后”会在下次退出应用时自动安装）。更新清单和安装包来自 `https://api.hi55555.cn/dl/acp-remote/<通道>/`，构建时 `publish` 配置为 generic provider；服务器上的 `acp-remote-downloads.timer` 每 5 分钟把 GitHub Release 的新产物同步到该目录。Windows 安装包和 Linux AppImage 支持自动更新；`.deb` 由系统包管理器升级，设置页会显示无法应用内更新的原因。设置环境变量 `ACP_REMOTE_DISABLE_UPDATER=1` 可关闭更新检查。
- **发布签名**：GPG 签名密钥只存在于 GitHub Actions Secret（`GPG_PRIVATE_KEY`、`GPG_PASSPHRASE`）和仓库外的离线备份中，公钥与验证方式见 [signing/README.md](signing/README.md)。签名密钥丢失或过期时按该文件的轮换步骤处理。
- 当前构建未做 Windows 代码签名。

## 许可证

本项目采用自定义的 **ACP Remote 非商业学习许可 1.1**（SPDX：`LicenseRef-ACP-Remote-NCL-1.1`），不是 OSI 认可的开源许可。完整条款以 [LICENSE](LICENSE) 为准；该文件提供中英文两个版本，如有不一致以中文版本为准。常见场景见 [LICENSE-FAQ.md](LICENSE-FAQ.md)（仅为说明，不构成许可条款）。

- **被许可人**：仅限自然人。公司、学校、非营利组织、政府机构等组织作为主体使用、部署、托管或分发，需要作者事先书面许可；老师在非商业课堂中教学、学生在课堂中学习、个人进行非商业学术研究不受此限。
- **允许**：为学习目的（个人学习、非商业课堂教学或学习、非商业学术研究）阅读、运行、复制、修改和分享；分享时须保留署名、名称和本许可。
- **禁止**：任何商业使用（出售、再许可、SaaS、付费支持、企业内部业务使用、集成进商业产品等）；学习之外的用途；对软件或分支改名；训练或微调 AI/ML 模型；删除或规避署名。
- **必须署名**：须保留版权声明和本许可，显著注明 **“ACP Remote by Hifive (https://github.com/Hifive55555)”**，保留 “ACP Remote” 名称，标注修改内容，不得暗示作者背书。
- **可撤销**：作者可随时撤销本许可（第 7 条）；撤销后须停止使用并删除副本。
- **用户内容**：你的工作区文件、对话、提示词、输出等内容归你所有，作者不因本许可取得权利。
- **第三方组件**：依赖项仍遵循各自许可证（如 MIT、Apache-2.0 等），本许可不对其重新授权；清单见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

商业授权与组织使用见 [COMMERCIAL.md](COMMERCIAL.md)。欢迎提交 PR，贡献流程与 CLA 见 [CONTRIBUTING.md](CONTRIBUTING.md)、[CLA.md](CLA.md)。本项目许可证以仓库中最新的 [LICENSE](LICENSE) 为准。

## 已知边界

- **Windows 客户端**：本版本共享挂载（文件在 A + A+B 共享环境）不可用；“仅 A 环境”目前由 DSH（需安装并启用 `official.harness-dsh` 插件）或声明了 `onlyA` 策略的插件 Harness 支持。已有 Windows 安装包（未做代码签名，但支持应用内自动更新），并已在真实 Windows 机器上做过人工验收（清单见 [docs/windows.md](docs/windows.md)）。
- **服务器 B**：仍需是 Linux（Node.js >= 18）；不支持 Windows 服务器 B。Android/Web 客户端、Rust 重写 Host 不在本期。
- 同一时刻只保持一个服务器连接（局域网对等协同的每个方向连接都独立于这条服务器连接，见 [docs/peer-collaboration.md](docs/peer-collaboration.md)）。
- **局域网对等协同（MVP，对称双工）**：只支持同一局域网直连，没有公网中继/多主机 fabric/移交/离线队列/文件同步/按工作区授权；哪一侧切服务器、退出或断网，该侧被访问的共享就断，另一方向不受影响；审批与回答提问默认由被访问本机确认；双方都监听才双工，且两台都要放行入站端口；手动“断开”仅暂停该方向自动回连、不是撤销；真机记录见 [docs/peer-collaboration.md](docs/peer-collaboration.md) §10.4——旧单向时期的 Windows 同机双实例、Linux↔Windows 跨机与 Windows 真实 DSH 跨机共享，以及双工版本 Linux↔Windows 真机双向自动连接/同步、按方向只读/审批/断开/重连、取消配对、重启重连与旧记录迁移；两台物理 Windows 机器之间的完整流程、真实 DSH 下的工具审批卡片、Codex、睡眠/切网重连、旧/新版本混用待实测。
- **提问卡片**：只支持 ACP `elicitation/create` 的 `form` 模式（不支持 `url` 模式、定时/后台提问或 DSH 的 `ask_user_question`）；Codex ACP 与 Claude Agent ACP 需要客户端声明 form 能力后才会启用；SmartRouter 会话由适配器 0.7.0 把 `AskUserQuestion` 转成 form 提问；真实 Codex / Claude 账号下的提问链路尚未在真机验证。
- 不支持 SSH 密码认证；只支持密钥或 `ssh-agent`（`BatchMode=yes`）。
- 文件在 A 而 B 要用时需要 A 的 sshd 与 TCP 转发（**仅 Linux 客户端**；Windows 客户端不支持该模式）；服务器不开端口到公网（只绑定 B 的 `127.0.0.1`），但 A 每次连接都会临时授权 B 的 `sshfs` 挂载该目录。取消授权可删除 `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 注释的行。
- SSHFS 是 SFTP 文件系统，对 A 的延迟敏感（每次元数据/读写都经两段 SSH）；大仓库遍历会比本地慢。
- “文件 A · 仅 A 环境”下 DSH 进程的本地工作目录仍是 B 上的占位目录（模型通过 `acp_remote_a` 工具的相对路径定位到 A 的工作区）；DSH（`official.harness-dsh` 插件）支持该受限模式，声明并实现 `onlyA` 策略的插件 Harness 也可支持，Codex 会明确拒绝。升级到 Harness 全面插件化的版本后，已有对话需要先安装并启用对应的 Harness 插件（DSH 为 `official.harness-dsh`）才能继续。
- **插件 Harness**：适配器必须用 Host 的 Node 运行；启用带 Harness 的插件后，其描述符/适配器会同步到所有已连接的 Host，目前没有按插件选择 Host 的授权/白名单，也没有适配器签名或沙箱。命令型 Harness 的安装引导、安装（Host 0.6.0+ 的 `harness.install`，npm 到 `~/.acp-remote/harness-tools/`）与按 Host 的启动设置由核心统一渲染。首次连接本机 Host 时，市场里声明了检测命令的官方 Harness 插件会自动安装；本机命令已存在但插件所需的 npm CLI/ACP 适配器缺失时，应用会自动调用 `harness.install`（默认 24 小时内不重复尝试失败的安装）。这会执行 npm 包内安装脚本并运行第三方代码，请只配置信任的插件市场。Cursor/Kiro 等没有 npm 一键安装的 Harness 仍需按文档手动安装或填写完整命令路径；安装的 npm 包不会自动清理。仅 A 的隐藏效果由插件的 `onlyA` 策略负责，Host 无法验证。旧 Host（`0.5.0` 之前）不是 Harness 同步的兼容目标，同步失败会记录到 `harnessSyncError`；不支持 `harness.install` 的 Host 只隐藏一键安装按钮，仍可手动安装并填写命令路径。
- 对话标题、工作区列表等保持最小化；没有文件浏览器、diff 视图和独立终端面板（需要终端时可让 Harness 调用 `a_shell`）。
- 远程 Harness 进程在 SSH 断开时会由 Host 结束；重新连接后发送消息会尝试用 `session/resume`（或 `session/load`）恢复该服务器上的原生会话，失败则自动新建；原生会话落后于对话日志时，发送时会按上面的规则补发缺失的历史。
- 取消对话只清理本机记录，不删除服务器上的工作区目录。
