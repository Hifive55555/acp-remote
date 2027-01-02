# Windows 使用指南

> 适用分支：`feature/windows-support`（Host `0.3.0`，协议 v2）。
> 本期支持：**Windows 客户端**（本机模式 + 连接 Linux 服务器 B）。服务器 B 仍要求是 Linux；共享挂载（文件在 A、A+B 共享环境）在 Windows 客户端上暂不支持。
> 相关文档：[README](../README.md) · [客户端 ↔ Host 协议](protocol.md) · [Windows 支持计划与实施状态](windows-support-plan.md)

## 一、先看结论

Windows 上有两种用法：

| 用法 | 需要什么 | 说明 |
| --- | --- | --- |
| **本机模式**（默认） | Windows 上装了 Node.js（从源码运行时）和要用的 Harness | 客户端自己当服务器，`host/host.mjs` 在本机运行，工作区和 Harness 都在同一台 Windows 上；不需要 SSH，也不需要 WSL 或管理员权限 |
| **远程模式** | Windows 上有系统 OpenSSH 客户端（`ssh`）；Linux 服务器 B 上有 Node.js >= 18 和 Harness | 通过 SSH 连到 B，在 B 上发现并运行 Harness；工作区可以在 B，也可以在 Windows 本机（仅 A 环境） |

**本分支没有 Windows 安装包**，需要通过源码运行（`pnpm`），详见下一节。

## 二、准备与启动

### 2.1 系统与工具

- Windows 10 22H2 及以上，或 Windows 11（x64）；这是本分支的目标平台，尚未在真机上验证。
- **Node.js >= 22.12**（建议 22 LTS 或更新版本）。说明：`host/host.mjs` 本身只要求 Node >= 18，服务器 B 也只需 >= 18；但从源码构建/运行时 Electron 45 要求 Node >= 22.12，Vite 8 要求 `^20.19.0 || >=22.12.0`。用 `node -v` 确认。
- **pnpm**（如 `corepack enable`，或 `npm i -g pnpm`）；用 `pnpm -v` 确认。
- 如连接远程服务器：系统 **OpenSSH 客户端**（`ssh`），见 2.3。

### 2.2 从源码运行（本机模式）

在 PowerShell 里执行：

```powershell
pnpm install
pnpm build
pnpm start
```

开发模式（Vite 热更新 + Electron）：

```powershell
pnpm dev
```

- 首次 `pnpm install` 会通过 `postinstall` 下载 Electron 二进制；如果没下载成功，执行一次 `node node_modules/electron/install.js`。
- `scripts/start.mjs` 只在 Linux 上追加 `--no-sandbox`；Windows 不需要这个参数。
- 应用状态（`state.json`、`conversations/`）默认在 Electron 的 userData 目录，Windows 上通常是 `%APPDATA%\ACP Remote`；可用环境变量 `ACP_REMOTE_STATE_DIR` 覆盖。
- Host 自身的配置目录在 `%USERPROFILE%\.acp-remote\`（即 `C:\Users\<用户名>\.acp-remote\`）：
  - `env`：可选，`KEY=VALUE` 每行一个，例如 `DEEPSEEK_API_KEY=sk-...`；支持 `#` 注释和引号；只有进程环境里没有该变量时才生效；Host 启动时读取一次。
  - `harness-connections/host-<随机串>/` 下的 `plugin-harnesses/` 和 `plugin-harnesses.json`：由 `harness.sync` 独占管理，部署插件贡献的 Harness 与适配器文件；不是用户配置入口（Host 不再读取 `harnesses.json`，也没有内置 Harness）。
  - `patches/only-a.yml`、`workspaces/`：由 Host 在用到时自动创建。

### 2.3 本机模式要装什么

1. 在 Windows 上安装要用的 Harness 命令，并确认它在 PowerShell 里能直接运行（例如 `dsh --profile acp`）。
   - Harness 条目全部由插件市场提供，Host 不再内置任何 Harness：需在应用内「设置 → 插件 → 插件市场」安装并启用对应官方 Harness 插件（`official.harness-*` 共 16 个：DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe、Factory Droid；完整 id 与启动命令见 [plugins.md](plugins.md) §4.11），并确认对应命令可运行；只安装命令不会出现 Harness 条目。
   - 首次连接本机 Host 时，应用会自动扫描 PATH 中已安装的 Harness 命令，安装对应的官方 Harness 插件，并自动安装插件声明且缺失的 npm CLI/ACP 适配器（装到 `%USERPROFILE%\.acp-remote\harness-tools\` 并自动加入 Host 的 PATH，不修改全局 npm）。未命中自动检测、或自动安装没有成功的 Harness，可打开该插件的「Harness 设置」查看检测状态、手动一键安装（Host 0.6.0+），或填写自定义命令路径（支持 `~` / `$HOME` 形式，由 Host 展开）。其他 Harness 按设置页里的官方命令/文档手动安装。
   - 通过 npm 全局安装的命令在 Windows 上是 `.cmd` 包装（例如 `%APPDATA%\npm\dsh.cmd`）。Host 会按 `PATH`（分号分隔）和 `PATHEXT`（`.COM;.EXE;.BAT;.CMD`）找到它，并通过 `cmd.exe /d /s /c` 启动，不需要手工处理。注意 npm 同时在同目录生成一个**无扩展名的 sh 脚本** `dsh` 和 Windows 包装 `dsh.cmd`；解析命令时**先按 `PATHEXT` 找 `.cmd`/`.exe`，再回退到同名无扩展名文件**（与 cmd.exe 的行为一致），否则会选中无法被 `CreateProcess` 启动的 sh 脚本。
   - 如果 Harness 的目录不在 `PATH` 里：优先在插件「Harness 设置」的启动设置里填写命令的完整路径（或 `~` / `$HOME` 展开路径），该覆盖按 Host 保存；也可以把目录加进用户 `PATH` 后重启应用。Host 不再读取 `harnesses.json`。
2. 如果 Harness 需要 API 密钥，放进 `%USERPROFILE%\.acp-remote\env`（见 2.2），或在启动应用前的终端里设置环境变量。
3. 不需要在 Windows 上安装 OpenSSH 服务端、不需要 `authorized_keys`、不需要 `~/.ssh`。

### 2.4 远程模式要装什么

**客户端（Windows）侧：**

1. **可用的 SSH 客户端**。真实 Windows 上已验证：Windows 自带的 Win32-OpenSSH（`System32\OpenSSH\ssh.exe` 和 `Program Files\OpenSSH\ssh.exe`，9.5p2 与 10.4p1）被 Node 以管道启动时，远程命令已输出结果但 `ssh.exe` 不会退出，导致连接挂起。因此应用在 Windows 上会优先选用 **Git for Windows 自带的 ssh**（`C:\Program Files\Git\usr\bin\ssh.exe`，MSYS2 版本，已验证可正常长期运行），也支持 `C:\msys64\usr\bin\ssh.exe`、`C:\cygwin64\bin\ssh.exe`；只有这些都不存在时才回退到系统 ssh，并在连接时给出明确提示。没有找到任何 ssh 时应用会提示：
   > 未找到 SSH 客户端（ssh）。Windows 请在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或将 ssh 加入 PATH。

   推荐做法（任选其一）：
   - 安装 **Git for Windows**（`winget install Git.Git` 或官网安装包），应用会自动发现它的 ssh，无需额外配置；
   - 或安装其他 MSYS2/Cygwin 风格的 ssh，并用环境变量 `ACP_REMOTE_SSH_BIN` 指向完整路径。

   如果只能使用 Windows 自带的 OpenSSH 客户端，连接时会看到这条提示（不要继续尝试，它会挂起）：
   > 检测到 Windows 自带的 OpenSSH 客户端（ssh.exe）：它从 Node 启动时会因标准输出管道问题挂起，无法用于连接服务器。请安装 Git for Windows（自带可用的 ssh，会被自动选用），或设置环境变量 ACP_REMOTE_SSH_BIN 指向其他 ssh.exe。

   设置 `ACP_REMOTE_SSH_BIN` 后请重启 ACP Remote。本机模式不需要 SSH。
2. SSH 配置与密钥：应用读取 `%USERPROFILE%\.ssh\config` 里的 `Host` 别名（如 `Host buildbox`）；手动连接时填服务器地址、端口、用户名和私钥文件（如 `C:\Users\<用户名>\.ssh\id_ed25519`）。
   - 连接使用 `BatchMode=yes`，**只支持密钥或 ssh-agent，不会弹出密码输入**；请先把公钥配到服务器 B 的 `~/.ssh/authorized_keys`，或先启动 ssh-agent 并 `ssh-add`。
   - 首次连接自动接受主机指纹（`StrictHostKeyChecking=accept-new`）。
3. 远程模式本身不需要在 Windows 防火墙上开入站端口：只有从 Windows 到 B 的出站 SSH；反向端口转发也走这条 SSH 连接内部。（如果这台 Windows 参与局域网对等协同并允许其他电脑连入——双工中被访问的那一侧——需要放行对等监听端口，见第八节。）

**服务器 B 侧：**

- Linux，已配置好密钥登录的 SSH（建议给 `~/.ssh/config` 起个别名）。
- Node.js >= 18，`command -v node` 能找到。
- 要用的 Harness 命令已安装并可直接运行（16 个官方 Harness 插件的启动命令：DSH `dsh --profile acp`；Codex `codex-acp`；Claude `claude-agent-acp`；Antigravity `agy acp --app-data-dir appdata --disable-telemetry`；Gemini CLI `gemini --acp`；Qwen Code `qwen --acp`；Kimi CLI `kimi acp`；OpenCode `opencode acp`；Cursor CLI `cursor-agent acp`；GitHub Copilot CLI `copilot --acp`；Kiro CLI `kiro-cli acp`；Goose `goose acp`；Cline `cline --acp`；Auggie CLI `auggie --acp`；Mistral Vibe `vibe-acp`；Factory Droid `droid exec --output-format acp-daemon`；插件 id 与命令的对应关系见 [plugins.md](plugins.md) §4.11）；Harness 条目全部由客户端插件市场的官方 Harness 插件提供（Host 不再内置任何 Harness）。
- 如需“文件在 A + A+B 共享”，还需要 B 上有 `sshfs` 和 `/dev/fuse`——但**这只对 Linux 客户端可用**；Windows 客户端不会走到这一步（见第四节）。
- 客户端会自动把 `host/host.mjs` 上传到 B 的 `~/.acp-remote/host.mjs` 并运行；不要手动修改服务器上的旧副本。

## 三、能做什么、暂不支持什么

| 场景 | 本分支状态 | 说明 |
| --- | --- | --- |
| Windows 本机模式 | ✅ 支持（代码层面） | 客户端自带 Host，发现/启动 Windows 上的 Harness，工作区就是本机目录；无需 SSH |
| Windows 客户端连接 Linux 服务器 B | ✅ 支持 | 通过系统 OpenSSH 连接；发现 Harness、创建会话、流式回复、工具审批、取消、切换模型 |
| 文件在 B · 仅 B 环境 | ✅ 支持 | 工作区在 B（默认 `~/.acp-remote/workspaces/<会话 id>`），Harness 只用 B 的原生工具 |
| 文件在 A（Windows）· 仅 A 环境 | ✅ 支持（Harness 支持 `supportsOnlyA` 时，如 `official.harness-dsh` 提供的 DSH） | 文件在 Windows，命令通过桥接工具在 Windows 上跑；`local_shell` 用 PowerShell，文件工具走 win32 路径校验 |
| 文件在 A（Windows）· A+B 共享环境 | ❌ 本分支禁用 | 界面置灰并解释原因，控制器也会明确拒绝；见第四节 |
| 服务器 B 是 Windows | ❌ 本期不做 | 服务器 B 仍需是 Linux |
| Android / Web 客户端 | ❌ 本期不做 | 只保留了传输层/协议接口与文档（见 [protocol.md](protocol.md)） |
| macOS 客户端 | ❌ 不在本期范围 | 未作为目标平台设计/验证 |
| 安装包、代码签名、自动更新 | ❌ 本期不做 | 本分支只能从源码运行；首次运行可能遇到 SmartScreen 提示（后续打包时处理） |

补充说明：

- **“仅 A 环境”** 依赖 Harness 能隐藏自己的原生工具：DSH（需安装并启用 `official.harness-dsh` 插件，`supportsOnlyA: true`）支持；其余 15 个官方 Harness 插件（`supportsOnlyA: false`，包括 Codex、Claude、Antigravity、Gemini CLI 等）会明确报错，不会悄悄退化成共享环境。只有声明并实现 `onlyA` 策略的插件 Harness 才支持仅 A；Host 不再有 `harnesses.json` 自定义入口。
- 桥接文件工具（`local_read_file` / `local_write_file` / `local_list_dir`）只处理 UTF-8 文本；单次读取上限 2 MB，`local_shell` 输出超过 60,000 字符会截断。二进制文件、超大文件请用 Harness 在 B 上或另行处理。
- 本机模式不启用桥接（`clientBridge: false`），Harness 直接使用同一台机器上的原生工具，因此没有 `a_*` 工具，也没有共享挂载选项。

## 四、为什么共享挂载在 Windows 上暂不支持

旧的“文件在 A、B 也要用”方案依赖三件事：

1. 客户端在 SSH 连接上追加 `-R 0:127.0.0.1:22`，把 B 的临时端口转回**电脑 A 的 sshd**；
2. 客户端用 `ssh-keygen` 生成专用密钥，并把公钥写入 **A 的 `~/.ssh/authorized_keys`**；
3. B 上运行 `sshfs`，通过反向隧道挂载 A 的目录。

在 Windows 上开 sshd 是可选功能、通常需要管理员权限，`authorized_keys` 的位置与 ACL 规则也不同，普通用户很难稳定完成。因此本分支**直接在客户端侧禁用共享挂载**：

- 新建/继续/迁移会话时，只要是非 localhost、文件在 A、环境包含 B，控制器会返回：
  > Windows 客户端暂不支持把电脑 A 的工作区共享给服务器 B（需要电脑 A 提供 SSH/SFTP 服务）；请选择“仅 A 环境”，或把工作区放到服务器 B。
- 新建会话界面里“A 和 B”选项置灰，并显示：
  > 当前环境不支持把电脑 A 的工作区共享给服务器（Windows 客户端或服务器缺少挂载能力）。请选择“仅 A 环境”，或把工作区放到服务器 B。
  （当所选 Harness 不支持“仅 A”时，界面会引导先把工作区放到服务器 B。）
- Linux 客户端保持原有行为：Linux 且 B 有 `sshfs` 时照常挂载；Linux 服务器 B 明确报告 `capabilities.mount: false`（例如没装 `sshfs`）时，新建共享会话会提前报错：
  > 服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）；请选择“仅 A 环境”，或把工作区放到服务器 B。
- 旧版 Host（0.2.0 及更早，没有 `capabilities`）连接 Linux 客户端时保持历史行为：仍然尝试挂载，失败后由 `sftp.installKey` / `mount.create` 返回原有错误（如“服务器 B 上没有安装 sshfs，请先安装（例如 apt-get install sshfs）”）。旧版 Host + Windows 客户端仍会被平台条件拦截。

**现在可以怎么用：**

- 选 **“仅 A 环境”**（Harness 为安装 `official.harness-dsh` 后的 DSH）：文件留在 Windows，命令和文件读写都由桥接工具在 Windows 上执行。
- 或把工作区放到 **服务器 B**（“文件在 B · 仅 B 环境”）：文件只在 B 上，Harness 用原生工具操作。

**说明：**

- 远程模式连到 B 时，客户端仍会带 `-R` 反向转发参数（为 Linux 的共享挂载路径保留）；Windows 上不会用它挂载。服务器 B 即使禁用 TCP 转发，也只是这条转发失败并打印提示，不影响其它功能。
- `ACP_REMOTE_A_SSHD_PORT`、`ACP_REMOTE_A_USER`、`ACP_REMOTE_AUTHORIZED_KEYS` 只对 **Linux 客户端**的共享挂载生效，Windows 上不需要设置，也不会使用。
- 后续计划（阶段 3）：客户端自己提供只监听 `127.0.0.1` 的 SFTP 服务，仍走现有 SSH 反向隧道，这样不需要 A 的 sshd、不需要管理员权限、也不写 `authorized_keys`，Windows 才能安全地支持共享挂载。详见 [Windows 支持计划](windows-support-plan.md) 阶段 3。

## 五、桥接工具在 Windows 上的行为

“文件在 A · 仅 A 环境”时，运行在 Linux 服务器 B 上的 Harness 会通过 `acp_remote` 工具操作 Windows 电脑 A。Host 通过已有的 stdio 连接向客户端发桥接 RPC（协议细节见 [protocol.md](protocol.md) 第 2.3 节）。

### 5.1 `local_shell`

- Linux 客户端：`bash -lc <command>`。
- **Windows 客户端**：`powershell.exe -NoLogo -NoProfile -NonInteractive -Command <command>`，工作目录是当前会话的本地工作区，环境变量额外带 `ACP_REMOTE_ON=A`（继承应用进程的环境），窗口隐藏。
- 每次调用都是**新的 PowerShell 进程**，不加载 profile，也不是持久终端：上一条命令里的 `cd`、变量、函数不会带到下一条。需要多步操作时写在同一条命令里（用 `;` 连接），或使用绝对路径。
- 超时：默认 60000 ms，可传 `timeoutMs`（夹在 1000–600000 之间）；超时后先杀掉整棵进程树（Windows：`taskkill /pid <pid> /T /F`），再返回 `isError: true` 和文本：
  ```
  命令超时（<limit> ms）
  --- stdout ---
  <已捕获的 stdout>
  --- stderr ---
  <已捕获的 stderr>
  ```
- 正常结束时返回 `exit: <code>`，以及非空的 `--- stdout ---` / `--- stderr ---` 段；输出超过 60,000 字符会截断并注明总长度。
- 启动失败（例如 PowerShell 不在 PATH）返回 `无法在电脑 A 上启动 powershell.exe: <原因>`。
- 注意：`local_shell` 只是把工作区设为当前目录，命令本身仍可访问工作区外的位置（与 Linux 上的 `local_shell` 相同）；越界限制只作用于文件工具。

**PowerShell 与 bash 的差异（Harness 写命令时需要注意）：**

| bash 习惯 | PowerShell 写法 |
| --- | --- |
| `export FOO=bar` | `$env:FOO = "bar"` |
| `a && b` | 用 `;`；或 `$ErrorActionPreference = "Stop"` 配合换行/`;`。Windows PowerShell 5.1 不支持 `&&` 和 `||` 连接符（PowerShell 7+ 才支持） |
| `grep pattern file` | `Select-String -Pattern "pattern" -Path file` |
| `cat file` / `ls` | `Get-Content file` / `Get-ChildItem`（`ls`、`cat` 等别名在交互式可用，但脚本中建议用完整名） |
| `$(...)` 命令替换 | `$(...)` 在 PowerShell 里同样可用，但语义是表达式，注意引号 |
| 路径 `~` | `$HOME` 或 `$env:USERPROFILE` |

- 中文输出乱码时，可在命令开头设置编码：`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; ...`。
- 执行 `.ps1` 脚本可能被 ExecutionPolicy 拦截；可显式调用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\script.ps1`。

### 5.2 `local_read_file` / `local_write_file` / `local_list_dir`

- 均为 UTF-8 文本：`local_read_file` 支持 `offset`（1-based 起始行）与 `limit`，返回带行号文本，最大 2 MB；`local_write_file` 自动创建父目录；`local_list_dir` 每行 `dir <名称>` 或 `file <名称>`。
- 路径相对工作区解析，也可写工作区内的绝对路径。Windows 上：
  - 正确处理 `C:\` 这类盘符路径；**跨盘符**（如工作区在 `C:\Work`、请求 `D:\other`）一律拒绝；
  - 路径比较不区分大小写；
  - `..` 穿越、工作区外的绝对路径会被拒绝，错误文本为 `路径超出工作区范围: <输入>`；访问工作区根目录但工具不允许时会报 `路径不能是工作区根目录`；
  - `local_read_file` / `local_write_file` / `local_list_dir` 还会用 `realpath` 检查符号链接/目录联接（junction）：解析后落在工作区外时拒绝，错误文本为 `路径通过符号链接超出了工作区范围`。
- 这些判断在 Linux 上通过注入 `platform: "win32"` 的纯函数测试覆盖；真实 Windows 上的 junction/符号链接行为和权限边界仍需真机验证（见第七节）。

### 5.3 进程清理

- 新建会话的 Harness 若通过 `.cmd`/`.bat` 启动，Host 会经 `cmd.exe /d /s /c` 拉起；普通 `.exe` 直接启动。版本探测（`--version`）也走同一套启动方式，因此 npm 安装的 `.cmd` Harness 同样能显示版本号。
- `local_shell` 超时会用 `taskkill /pid <pid> /T /F` 杀掉进程树。
- Host 清理 Harness 进程统一使用同一个终止函数：**Windows 上执行 `taskkill /pid <pid> /T /F`（整棵进程树）**，POSIX 上发 `SIGTERM`、1.5 秒后发 `SIGKILL`。以下时机都会触发：
  - 关闭单个会话（`session.close` / 删除对话，以及 `session.create` 失败后的回滚）；
  - Host 整体退出（`bye`、SSH 断开/管道关闭、SIGTERM/SIGINT、stdout 出错）。

## 六、排错

### 1. 连接服务器时提示找不到 SSH 客户端

提示文本：

> 未找到 SSH 客户端（ssh）。Windows 请在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或将 ssh 加入 PATH。

处理：

1. 在 PowerShell 里执行 `ssh -V`，确认能输出版本；没有就按 2.4 安装 OpenSSH 客户端，然后**重启 ACP Remote**（应用只在连接时检测）。
2. 如果 `ssh` 装了但不在 `PATH`：找到 `ssh.exe` 的实际路径（常见 `C:\Windows\System32\OpenSSH\ssh.exe`），设置环境变量 `ACP_REMOTE_SSH_BIN` 指向它后重启应用。
3. 本机模式不需要 SSH，不必安装。

### 1b. 连接服务器时提示“检测到 Windows 自带的 OpenSSH 客户端……会因标准输出管道问题挂起”

Win32-OpenSSH 的 `ssh.exe` 从 Node（Electron）以管道方式启动时，远程命令输出完后进程不会退出（已在 Windows 11 + OpenSSH 9.5p2 / 10.4p1 上复现）。处理：

1. 安装 **Git for Windows**，应用会自动改用 `C:\Program Files\Git\usr\bin\ssh.exe`；
2. 或设置 `ACP_REMOTE_SSH_BIN` 指向一个可用的 ssh（MSYS2/Cygwin 版本），重启应用后重连。

### 2. 本机模式列表里看不到 Harness / 显示“未找到命令 dsh”

先排除插件因素：Host 不再内置任何 Harness，DSH 需在「设置 → 插件 → 插件市场」安装并启用 `official.harness-dsh`（其他 Harness 对应各自的 `official.harness-*` 插件，16 个官方 Harness 插件见 [plugins.md](plugins.md) §4.11）；若插件未安装/未启用，列表里根本不会有对应条目（与 `PATH` 无关）。若 DSH 条目显示 `未找到命令 dsh`，原因通常是 Windows 的 `PATH`/`PATHEXT` 或 `.cmd` 包装没被找到：

1. 在**同一个终端**里验证命令本身：`Get-Command dsh`、`where.exe dsh`、`dsh --version`。
2. 检查 npm 全局目录是否在 `PATH` 里：npm 全局命令一般在 `%APPDATA%\npm`（例如 `C:\Users\<用户名>\AppData\Roaming\npm\dsh.cmd`）。运行 `$env:PATH -split ';'` 查看；把该目录加入用户 `PATH` 后重启应用（应用继承启动时的环境变量）。
3. `.cmd`/`.bat` 是正常形式：Host 会自动按 `PATHEXT`（`.COM;.EXE;.BAT;.CMD`）找到并交给 `cmd.exe` 启动；不需要自己改成 `.exe`。
   - 如果新建会话报 `无法启动 C:\Users\<用户>\AppData\Roaming\npm\dsh: spawn ... ENOENT`：旧版本解析命令时先命中了 npm 同目录下的无扩展名 sh 脚本 `dsh`，Windows 无法直接启动它。更新到包含“PATHEXT 优先”修复的版本后，会解析到 `dsh.cmd`（Host 侧 `host/host.mjs` 与客户端侧 `electron/lib/platform.mjs` 都已修复）。
4. 找不到但实际装在别处：在插件「Harness 设置」的启动设置里填写命令的完整路径并保存（支持 `~` / `$HOME` 展开；按 Host 覆盖，不需要改插件源码）；也可以把该命令所在目录加入用户 `PATH` 后重启应用。Host 不再读取 `%USERPROFILE%\.acp-remote\harnesses.json`。设置页还可追加参数与环境变量，并查看目标 Host 的检测结果（见 [docs/plugins.md](plugins.md) §4.12）。
5. 本机模式的 `env` 变量放在 `%USERPROFILE%\.acp-remote\env`；已经存在于应用进程环境的同名变量优先，不会被覆盖。修改后需重启应用（Host 只在启动时加载一次）。

### 3. Harness 可用但启动失败

- 现象：会话创建报 `无法启动 <命令>: ...`，或 Harness 启动后立刻退出。
- 先在 PowerShell / `cmd.exe` 里直接跑同样的命令与参数，确认它本身能启动。
- 若命令是 `.ps1`（而不是 `.cmd`/`.exe`）：Node 不能直接执行 `.ps1`；请用 npm 生成的 `.cmd` 包装，或在 Harness 插件描述符里把 `command` 指向 `powershell.exe`、`args` 写成 `["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "C:\\path\\agent.ps1", ...]`。
- 启动参数由 Host 转交：`.cmd`/`.bat` 走 `cmd.exe /d /s /c`（`%ComSpec%` 或 `cmd.exe`），带空格/特殊字符的参数会被引号包住；特殊情况下若 `ComSpec` 被改坏，恢复系统默认的 `cmd.exe`。
- 若条目可用但版本号显示为空：`--version` 已通过 `cmd.exe /d /s /c` 执行；版本为空说明该命令没有 `--version` 输出、输出格式特殊（例如报错行被过滤），或需要走 `packageVersionNear` 的 package.json 探测。不影响启动；真机验证时请确认具体 Harness。

### 4. 在 A 上执行命令/读写文件失败

- **bash 语法报错**：Windows 的 `local_shell` 是 PowerShell，不是 bash；按 5.1 的对照表改写命令。
- **`&&` 报错**：Windows PowerShell 5.1 不支持 `&&`；用 `;` 或分开执行。
- **执行脚本被策略拦截**：显式用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\script.ps1`，或改用 `.cmd`。
- **中文乱码**：在命令开头设置 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;` 再执行；文件内容本身按 UTF-8 读写。
- **`命令超时（... ms）`**：确认是否是长命令；可以调大 `timeoutMs`（上限 600000 ms），或拆成多段。超时后客户端已用 `taskkill /pid <pid> /T /F` 杀掉进程树；若仍有残留，按第 8 条排查。
- **`路径超出工作区范围` / `路径通过符号链接超出了工作区范围`**：请求的路径不在当前会话的本地工作区内；确认工作区目录选对了，且没有从工作区里指向外部的符号链接/junction。如果确认路径合法却被拒，请记录具体路径反馈。
- **`路径不能是工作区根目录`**：`local_read_file`/`local_write_file` 不允许直接读写工作区根目录，改传工作区内的文件路径。

### 5. 共享挂载相关提示

- 看到“当前环境不支持把电脑 A 的工作区共享给服务器…”或“Windows 客户端暂不支持把电脑 A 的工作区共享给服务器 B…”：这是本分支的预期行为（Windows 客户端不提供共享挂载）。改成：
  - “仅 A 环境”（Harness 选安装 `official.harness-dsh` 后的 DSH），或
  - “文件在 B · 仅 B 环境”。
- 看到“服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）…”：在 Linux 服务器 B 上安装 `sshfs`（如 `apt-get install sshfs`）并确认 `/dev/fuse` 可用，然后重新连接；或用“仅 A 环境 / 文件在 B”。
- 看到“服务器 B 上没有安装 sshfs，请先安装（例如 apt-get install sshfs）”或“尚未安装 SFTP 私钥”：这是旧版 Host（0.2.0 及更早）在 Linux 客户端上的原有提示；按提示在 B 安装 `sshfs`、重新连接即可。
- 旧版 Host 不会返回 `capabilities`；只要客户端是 Linux，仍按老流程尝试挂载（在 `sftp.installKey` / `mount.create` 阶段失败才报错）。Windows 客户端则始终被平台条件拦截。

### 6. 连接远程服务器失败 / 超时

1. 在 PowerShell 里直接试：`ssh -v <别名或 user@host>`。应用使用 `BatchMode=yes`，不会提示输密码；如果终端里需要输密码/口令，说明还没配好密钥或 ssh-agent。
2. 检查 `%USERPROFILE%\.ssh\config` 的别名、`HostName`、`User`、`Port`、`IdentityFile`；手动连接时确认私钥路径存在、权限正常。
3. 确认能连到服务器 B 的 SSH 端口（默认 22；云服务器安全组/防火墙要放行）。Windows 这一侧不需要开放入站端口。
4. 确认 B 上 `node -v` 输出 >= 18，且 Harness 命令在 B 上可运行（登录 B 后 `command -v dsh` 等）。
5. 若刚升级了客户端：应用会自动比对校验和并重新上传 `host/host.mjs`；上传失败请检查 B 的 `~/.acp-remote/` 写权限和 SSH 用户主目录。
6. 连接失败后应用会显示错误并断开；修正后重新点“保存并连接”。

### 7. 应用启动或界面问题

- Electron 没下载成功：执行 `node node_modules/electron/install.js`，再 `pnpm start`。
- 没先 `pnpm build` 就 `pnpm start`：会加载不到 `dist/index.html`，先 `pnpm build`；或用 `pnpm dev`。
- 想启动时不自动连接上次的服务器，便于排查：设置环境变量 `ACP_REMOTE_NO_AUTOCONNECT=1` 再启动。
- 状态目录没有写权限：设置 `ACP_REMOTE_STATE_DIR` 指向可写目录后重启应用。
- 默认是 localhost 本机模式；如果之前保存过远程服务器，应用会按上次选择自动连接。
- **本机 localhost 连不上 / 界面一直“未连接”**：本机模式不需要 SSH，也不使用防火墙端口；Host 是应用拉起的本地子进程（Electron 通过 `ELECTRON_RUN_AS_NODE=1` 复用它作为 Node）。先确认状态目录可写、`node -v`/Harness 命令在启动应用的终端里可用，并在「服务器设置」的已保存服务器里点“本机 (localhost)”对应的“连接”。如果连接报错，先看 Harness 列表是否为空（回到 6.2），再看错误文本；本机模式不会因为 Windows 防火墙拦截入站而失败（唯一的本地 HTTP 端点只监听 `127.0.0.1`，且本机模式不启用桥接）。

### 8. 退出后仍有残留进程

- 先看任务管理器里残留的是 `node`/Harness 还是 `ssh`/`cmd`/`powershell`；关掉应用后等待几秒（Host 会尽力清理）。
- 本分支在 `local_shell` 超时、单个会话关闭/删除、Host 退出（`bye`/断开/信号）这些路径上都用 `taskkill /pid <pid> /T /F` 清理进程树（见 5.3）。若仍可复现残留，记录操作步骤与进程树反馈。

## 七、如何验证

### 7.1 在 Linux 上可以自动验证的部分

Windows 相关的纯逻辑都做成可注入 `platform`/`exists`/伪 `taskkill` 的纯函数，不需要 Windows 机器即可在 Linux 上跑：

```sh
node --test tests/platform.test.mjs tests/bridge-windows.test.mjs \
  tests/host-platform.test.mjs tests/transport.test.mjs
node --test tests/bridge.test.mjs tests/unit.test.mjs tests/local.test.mjs tests/storage.test.mjs
```

或跑完整套件（本机需要 `sshd`、`ssh-keygen` 供回环 SSH 用例使用）：

```sh
pnpm test
```

覆盖点：

- `tests/platform.test.mjs`：`resolveCommand` 在 win32 下按 `;` 拆 PATH、按 PATHEXT 顺序找 `.COM/.EXE/.BAT/.CMD`、处理相对/绝对路径；`isPathInside` / `resolveWorkspacePath` 的盘符、跨盘符、大小写、`..`、根目录拒绝；`clientCapabilities`；`terminateProcessTree`（真实 POSIX 子进程 + 伪造 win32 `taskkill` 参数、超时、回退）。
- `tests/bridge-windows.test.mjs`：`runShellOnA` 在 win32 下指向 `powershell.exe` 及参数、POSIX 下 `bash -lc`（POSIX 用例在 win32 上跳过）；文件工具的穿越/绝对路径/符号链接越界；win32 工作区辅助函数。
- `tests/host-platform.test.mjs`：`HOST_PROTOCOL === 2`、`resolveCommandOnPath`（win32 PATH/PATHEXT/纯函数）、`buildSpawnSpec`（`.cmd`/`.bat` 走 `cmd.exe /d /s /c`、参数引号）、`hostCapabilities`（`mount` 只在 Linux 且有 sshfs 时为 true）。
- `tests/host-platform.test.mjs`（续）：`killProcessTree`（win32 下 `taskkill /pid … /T /F` 的参数、POSIX 发 `SIGTERM`、无 pid/异常时安全返回）。
- `tests/transport.test.mjs`：`createConnection` 选择、`InProcessConnection`、`normalizeHostCapabilities`（v2 / legacy / 字段异常）、`sharedMountUnavailableReason`（win32 / 无 mount 能力的 Host / legacy）、`findSshBinary`、`ACP_REMOTE_SSH_BIN`、缺失 ssh 的错误文案、控制器拦截共享挂载。
- 已有测试（`bridge`、`local`、`storage`、`unit`、`mount`、`vertical`、`switch-server`）回归通过。

### 7.2 已在真实 Windows 上完成的部分

在真实 Windows 11（10.0.26300，Node v24.16.0，OpenSSH 9.5p2/10.4p1，Git for Windows 2.54.0）上执行过：

- `node --test tests/*.test.mjs`：53 项通过、0 失败、18 项按平台跳过（跳过的是需要 POSIX sshd/bash 的用例）；新增的 `tests/windows-local.test.mjs` 验证了 npm 风格 `.cmd` Harness 的发现、版本探测和本机对话。
- `tests/bridge-windows.test.mjs`：PowerShell 执行、超时杀进程树（验证孙子进程确实被终止）、junction 越界拒绝。
- `tests/platform.test.mjs`：真实 win32 `taskkill /T /F` 杀进程树。
- **跨机器验证**（Windows 客户端 → Linux 服务器 B）：`scripts/win-remote-e2e.mjs` 使用真实控制器完成：SSH 连接与 v2 握手（`protocol: 2`、`clientCapabilities.platform: "win32"`、`mount: false`）；“文件在 B · 仅 B”对话；共享挂载被控制器拒绝；“仅 A 环境”下 `local_shell` 在 Windows 上以 PowerShell 执行且 `local_read_file`/`local_write_file`/`local_list_dir` 正常、越界路径被拒绝。
- 该验证同时发现了上面 2.4 提到的 Win32-OpenSSH 管道挂起问题，并据此加入了“优先 Git ssh + 自检提示”的修复。

### 7.3 仍建议在真实 Windows 上补充手测的清单

以上验证使用 mock Harness 和本地临时 sshd（服务器 B 为 Linux 主机上的临时 sshd，端口 8937）。以下项目仍需在正式环境人工确认：

1. **全新环境**：装 Node 22+ 与 pnpm → `pnpm install` → `pnpm build` → `pnpm start` 能打开 Electron 窗口（需桌面会话），默认连上本机 localhost。
2. **本机模式**：使用真实的 Harness（如 DSH，而非 mock）确认在 Windows 上可启动、流式回复、工具审批、文件写入/读取；版本号显示是否正常。
3. **远程模式**：配好 SSH 别名/手动连接 → 连接 Linux 服务器 B → 显示 Harness 列表 → “文件在 B · 仅 B 环境”对话正常。
4. **仅 A 环境（DSH）**：Windows 工作区 + 远程 B → `local_shell` 执行 PowerShell 命令（含 `Get-ChildItem`、`$env:`、中文输出、超时）；`local_read_file` / `local_write_file` / `local_list_dir` 正常；超时后任务管理器无残留子进程（客户端走 `taskkill /T /F`）。另观察取消回合或断开连接时正在运行的 `local_shell` 的表现：当前只有超时路径会终止子进程树。
5. **共享挂载**：新建会话界面“A 和 B”置灰并显示原因；直接调用控制器创建共享会话被明确拒绝；Linux 客户端连同一个 B 仍能正常共享挂载（回归）。
6. **OpenSSH 缺失**：在没装 OpenSSH 客户端的环境（或临时改 `ACP_REMOTE_SSH_BIN` 指向不存在路径）下点连接，确认显示中文引导提示；安装后重启应用可连。
7. **路径边界**：`..`、工作区外绝对路径、跨盘符（`C:` 工作区访问 `D:`）、指向工作区外的符号链接/junction 全部被拒绝；工作区内合法路径正常。
8. **退出清理**：关闭应用/断开服务器后，任务管理器中无残留 Host、Harness、PowerShell 进程；删除会话不残留文件。
9. **其他界面项**：中文显示、换行符（CRLF 文件读写）、高分屏 DPI、窗口尺寸等在本分支没有专项改动，需一并确认。

## 八、局域网对等协同（Windows）

本分支的局域网对等协同 MVP（见 [docs/peer-collaboration.md](peer-collaboration.md)）使用同一套跨平台代码：UDP 发现（`node:dgram`）+ 局域网 TCP（`node:net`）+ X25519/HKDF/AES-256-GCM 应用层加密（`node:crypto`），不依赖 SSH 或平台专有 API。

对等协同是**对称双工**的：Windows 可以是任意一侧，也可以同时是两侧——既共享本机工作区供对方访问，也访问对方共享的工作区；同一配对可同时有两条方向相反的独立连接，各自握手、会话密钥、断开与审批策略。每台电脑自己的共享模式与审批设置只约束“别人访问我”，不影响“我访问别人”。

**历史验证（旧单向设计，保留作历史）**：以下真机记录来自“共享方 C / 附着方 A”的旧单向设计，只用于保留单向行为与 Windows 发现/防火墙问题的历史依据，**不能当作双工已验证**。已在真实 Windows 11（10.0.26300，Node v24.16.0）上验证过：

- **同机双实例**（两个独立 state 目录的 Electron 窗口）：发现、6 位码配对、连接、共享工作区/历史、继续发消息、默认由 C 审批（A 端禁用并提示等待）、C 允许后双方一致、A 本地不产生会话记录。
- **Linux ↔ Windows 跨机**（192.168.1.10 ↔ 192.168.1.11，Controller 级）：两个方向都完成发现/手动地址配对、连接、共享会话、继续对话与审批委托，消息一致。
- **Windows 作为 C 的入站**：加防火墙规则前 Linux 连不上 TCP 45872；加规则后 TCP/UDP 均正常。

**尚未验证（单向时期）**：两台物理 Windows 机器之间的完整 GUI 流程（测试环境只有一台 Windows 主机）、Windows 上的 Codex、需要人工确认的工具审批卡片、睡眠/切网后的重连（真实 DSH 已在 Windows-PC 上跑通，见 [docs/peer-collaboration.md](peer-collaboration.md) §10.4 的历史记录）。

**双工真机复测（2026-12-25，Windows 11 192.168.1.12「Windows-PC」↔ Linux 192.168.1.10「Linux-PC」，Node v24.20.0 / v26.15.0，真实 DSH 0.2.0-rc.2 / 0.3.0-rc.4）**：Windows 端作为真实共享方与访问方同时在线；Linux 端手动填 Windows `192.168.1.12:45872` 发起配对、Windows 端「配对请求」点允许、Linux 输入配对码确认后，**没有点“连接”**，两侧卡片“我访问对方 / 对方访问我”均在线，双方各自自动同步对方的工作区与会话。Windows 在 Linux 共享会话发消息由 Linux 真实 DSH 执行并读写工作区文件；Linux 在 Windows 共享会话发消息由 Windows 真实 DSH 执行并写入 `C:\Users\user\peer-workspace\duplex-from-linux.txt`；两侧 transcript 逐条一致。按方向独立验证：Windows 切只读只影响 Linux 访问 Windows；Windows 把 Linux 的审批设为“对方可审批工具”只影响 Linux 访问 Windows 的 `canApprove`；Linux 断开“我访问对方”/“对方访问我”只断对应方向（Windows 侧对应方向 `paused`/`incoming` 相应变化），重新连接均恢复；Windows 取消配对后两侧记录与镜像清空。重启 Linux 后自动重连并把 Windows 回连拉起，双向恢复。旧 `peers.json` 自动迁移（无需重新配对）；Linux 侧因 NixOS 防火墙只放行 `8931–8940` 入站，监听端口设为 `8932`，Windows 自动回连成功；Windows 上确认两条方向相反的已建立 TCP 连接（`45872` 入站 + 目标 `8932` 出站）。详见 [docs/peer-collaboration.md](peer-collaboration.md) §10.4。**仍未验证**：两台物理 Windows 机器之间的完整 GUI 流程、真实 DSH 工具审批卡片、Codex、睡眠/切网重连、旧/新版本混用、Windows 扫描 Linux（Linux 侧未开放 UDP 发现，测试由 Linux 侧手动地址发起）。

### 8.1 防火墙

- **双工要求**：任何一台要被对方连入（或想让双向自动连接）的电脑都要放行入站 TCP 监听端口与（开启发现时的）入站 UDP 端口；**双方都开启“允许配对与连接”时两台都要放行入站**。旧单向设计只需共享方放行；只访问对方、不被对方访问的一侧仅需出站，但那样只有“被访问方被访问”的单向。
- **允许其他电脑连入（监听方，Windows 可作为任一侧或同时作为两侧）**：在「附近电脑与共享」打开“允许配对与连接”后，应用在 `0.0.0.0:45872`（TCP，默认端口；被占用时会自动换临时端口，以设置里显示的“监听端口”为准）监听；再打开“允许被发现”时还会在 UDP `45871` 上监听并应答探测。首次监听时 Windows 安全中心会弹出“是否允许 Node.js/Electron 访问网络”的提示，勾选**专用网络**并允许。如果当时点了取消，到“Windows 安全中心 → 防火墙和网络保护 → 允许应用通过防火墙”里找到运行应用的 `node.exe`/Electron，为“专用”重新勾选。
- **WLAN 被识别为“公用网络”时**：实测首次弹窗即使在“公用”下勾选允许，入站仍会被静默丢弃（Linux 发起 TCP 连接超时、UDP 探测收不到）。这时要么在「设置 → 网络和 Internet → WLAN → 属性」把该网络改为**专用网络**，要么用管理员 PowerShell 显式放行（推荐只对专用网络放行；下面的 `-Profile Private` 可换成 `-Profile Any`）：

  ```powershell
  New-NetFirewallRule -DisplayName "ACP Remote Peer TCP" -Direction Inbound -Protocol TCP -LocalPort 45872 -Profile Private -Action Allow
  New-NetFirewallRule -DisplayName "ACP Remote Peer UDP" -Direction Inbound -Protocol UDP -LocalPort 45871 -Profile Private -Action Allow
  ```

  删除规则：`Remove-NetFirewallRule -DisplayName "ACP Remote Peer TCP","ACP Remote Peer UDP"`。若监听端口被占用换成了临时端口，需按设置里显示的实际端口放行。
- **访问其他电脑（连接方）**：扫描时从本机向 UDP `45871` 发探测，并在一个临时 UDP 端口收单播应答；连接时向对方的 TCP `45872`（或对方实际端口）发起出站连接。出站通常不需要额外放行；若扫描不到，同样检查应用防火墙条目。**手动配对**（直接填对方地址与端口）可绕过 UDP 发现，只需对方的 TCP 端口可达。如果这台 Windows 也要被对方访问，还需要按上一条放行入站。
- 只对**专用网络**放行，不要对“公用网络”放开：对等协同按设计只用于可信局域网（发现包是明文、没有 TLS 证书，详见 [docs/peer-collaboration.md](peer-collaboration.md) §7.5）。
- **UDP 广播与单播扫描**：Windows 上必须先在 socket 上启用 `SO_BROADCAST` 才能向 `255.255.255.255`/子网广播地址发包（代码在 `bind` 之后调用 `setBroadcast(true)`，Linux 上 `bind` 前调用会报 `EBADF`）。此外扫描同时会向本机所在 /24（或更小）子网做单播探测，所以即使广播应答被防火墙/连接跟踪丢弃，只要对方在同一个 /24 内且 UDP 45871 放行，仍能被发现。探测会分摊到多个 socket 发送（`planProbeBatches`，每个 socket ≤64 个探测），避免单个 socket 的 UDP 发送队列被 500+ 个探测撑满、导致靠后地址的探测延迟或丢失（Linux 扫描端曾因此在 192.168.1.10 上发现不了 192.168.1.11）。

### 8.2 其他说明

- 对等协同默认不监听、不广播；需要在「附近电脑与共享」里由用户显式开启。
- Windows 作为被访问方、且自己的会话工作区在服务器 B 时，Windows 仍走现有 SSH/Host 路径；对等监听端口与 SSH 无关。Windows 访问对方时走本机 `PeerClient` 出站连接，也与它连服务器 B 的 SSH 互不影响。
- 按方向断开/重连、共享模式、审批方式、取消配对等与 Linux 走同一套代码；Windows 上 `peers.json`/`peer-identity.json` 的 `0600` 权限语义不生效，请依赖 Windows 用户账户隔离，不要共享同一个 Windows 用户账号。
- 多网卡（如 Hyper-V 的 vEthernet）存在时，发现结果可能返回任一可达的本机地址（同机双实例时可能是 `172.24.x.x`），按返回的地址连接即可；跨机时返回的是对方收到探测那块网卡的地址。
- 尚未在真实 Windows 上验证：双工版本的真机复测（双向自动连接/同步、按方向断开与重连、任一侧取消配对）、两台物理 Windows 机器之间的完整 GUI 流程、睡眠/切网后的自动重连、WSL/VPN 等虚拟网卡下的广播目标选择。遇到问题先改用手动地址，并按 [docs/peer-collaboration.md](peer-collaboration.md) §5.4 排查。

## 九、相关文档与已知限制

- [项目首页](../README.md) · [连接步骤与服务器 B 要求](remote.md)
- [客户端 ↔ Host 协议（Protocol v2）](protocol.md)：stdio 换行 JSON、消息类型、`hello` 与能力字段、全部方法、兼容规则；用白话解释协议。
- [局域网对等协同（Peer Collaboration）](peer-collaboration.md)：附近电脑、对称双工配对与发现、两方向视图与共享会话、`peerProtocol: 1`、权限与安全模型、限制与路线。
- [Windows 支持计划（含实施状态）](windows-support-plan.md)：分阶段计划、每阶段验收、本分支已做/未做清单。

**已知限制（本分支）：**

- 没有 Windows 安装包、代码签名、自动更新；只能从源码用 pnpm 运行；首次运行可能遇到 SmartScreen 提示。
- 服务器 B 必须是 Linux；不支持 Windows 服务器 B。
- Windows 客户端不支持共享挂载（文件在 A + A+B 共享环境）；计划在阶段 3 用客户端 SFTP 服务替代 sshd 方案后支持。
- Android/Web 客户端、Rust/独立可执行 Host 尚未实现；macOS 未验证。
- 凭据（应用状态目录里的 `state.json`、`sftp_key` 等）沿用当前用户目录的访问控制，不是系统凭据库加密存储；Windows 上 `chmod 0600` 的语义也不生效，不要共享 Windows 用户账号。
- 真实 Windows 上已验证 `taskkill /T /F` 覆盖整棵进程树、`.cmd` Harness 的发现与启动；Electron 图形界面、真实 Harness（DSH）本机运行仍需人工确认。
- Win32-OpenSSH 的 `ssh.exe` 不能用于从 Node 启动的长连接（见 2.4）；需要 Git for Windows 的 ssh 或通过 `ACP_REMOTE_SSH_BIN` 指定。
- 局域网对等协同（附近电脑）是 MVP、对称双工：不放公网中继、不做移交/接管、不复制文件、没有文件浏览与审计；仅在可信局域网使用。双工需要两台电脑都监听并放行入站端口；Windows 上已验证旧单向时期的同机双实例与 Linux↔Windows 跨机（Controller 级），以及双工版本与 Linux 真机互为两端（双向自动连接/同步、按方向只读/审批/断开/重连、取消配对、重启重连、旧记录迁移）；两台物理 Windows 机器之间的完整流程与真实 DSH 工具审批卡片仍待实测；防火墙与发现行为见第八节。
