# Windows 支持计划（草案，供审阅）

> 目标：让 ACP Remote 在 Windows 上成为一个正常可用的客户端（本机模式 + 连接 Linux 服务器）。
> 本期不做 Android 和 Web，也不改服务器 B 的运行时要求（仍是装了 Node.js 的 Linux 服务器）。
> 但代码结构要给它们留出接入位置，避免以后推倒重来。

---

## 一、目标与边界

**本期要交付的：**

| 场景 | 说明 | Windows 首版是否支持 |
| --- | --- | --- |
| 本机模式 | 客户端自己当服务器，Harness 直接跑在这台 Windows 上 | ✅ 完整支持 |
| 连接远程服务器 B | 通过 SSH 连到 Linux 服务器，发起对话、审批工具、看流式输出 | ✅ 完整支持 |
| 文件在 B · 仅 B 环境 | 工作区在服务器上，Harness 只用 B 的原生工具 | ✅ |
| 文件在 A · 仅 A 环境 | 文件在 Windows，命令也只在 Windows 上跑（目前由安装 `official.harness-dsh` 后的 DSH 支持） | ✅ |
| 文件在 A · A+B 共享 | 文件在 Windows，B 上的 Harness 通过挂载直接读写它 | ⏳ 放到第三阶段（原因见下） |
| 服务器 B 是 Windows | 把 B 也换成 Windows 服务器 | ❌ 本期不做 |

Android、Web 本期不写任何功能代码，只保留接口和文档。

---

## 二、为什么现在 Windows 跑不起来

先把"体检结果"列出来，后面每一步都是为了修这些点。每条都对应现有代码里的具体位置。

1. **找命令的方式是 Unix 的。**
   Host 查找 Harness（`dsh`、`codex-acp` 等）时，把 `PATH` 按冒号 `:` 切开逐个找，找不到再去叫 `bash` 或 `sh` 询问。
   Windows 的 `PATH` 用分号 `;` 分隔，而且默认没有 bash。所以 Windows 上会直接"找不到任何 Harness"。
   （`host/host.mjs` 里的 `whichSync`。）

2. **npm 装的命令在 Windows 上是个"壳"。**
   在 Linux 上 `npm i -g` 装出来的 `dsh` 是一个可以直接运行的文件；在 Windows 上它会变成 `dsh.cmd`。
   Node 的 `spawn` 默认不会执行 `.cmd`，必须经过 `cmd.exe` 转一手，或者在 `.exe`/`.cmd` 里按优先级找一个。不处理的话，Harness 启动会报"找不到文件"或"拒绝访问"。

3. **"在 A 上跑命令"写死了 bash。**
   桥接工具 `local_shell` 固定用 `bash -lc` 启动（`electron/lib/bridge-a.mjs`），工具描述也这么写。
   Windows 没有 bash，需要改用 PowerShell（或允许 Git Bash），而且超时杀掉进程时要连带子进程一起结束。

4. **文件共享依赖 A 上有 sshd。**
   现在"文件在 A 而 B 要用"的做法是：客户端在 B 上反向连回 A 的 SSH 服务（sshd），B 再用 sshfs 挂载。
   这要求 A 开了 SSH 服务、允许端口转发、还要把一把公钥写进 A 的 `authorized_keys`。
   在 Windows 上开 SSH 服务是个可选功能，通常需要管理员权限，`authorized_keys` 的位置和权限规则也不一样，普通用户很难搞定。
   所以这一块不能照搬到 Windows，需要换实现（见第四阶段）。

5. **路径校验有一套隐含假设。**
   判断"这个路径有没有越出工作区"时，代码用"相对路径是不是以 `..` 开头"来判断。
   Windows 有盘符：`C:\工作区` 到 `D:\别的` 的相对路径不是一个 `..`，而是一个完整路径，现有判断会漏掉这种情况。
   另外 Windows 文件名大小写不敏感，还有目录联接（junction）和符号链接，都要正确处理。

6. **结束进程的方式不同。**
   Linux 用信号（SIGTERM/SIGKILL）结束进程；Windows 上 Node 的 `kill` 实际是直接终止，而且默认**只杀直接子进程**，孙子进程会留着。
   一条 `local_shell` 命令如果起了子进程，超时后可能残留。

7. **小问题一堆但都不难：**
   状态文件存到 `%APPDATA%`（Electron 会自动处理，只需确认路径显示正确）；
   文件权限 `0o600` 在 Windows 上不生效（意味着凭据保护要靠目录权限，后面可换系统凭据库）；
   现有测试和脚本里有些 `bash` 写法需要分平台；
   安装包、代码签名、SmartScreen 提示要处理。

---

## 三、核心思路：先装 4 个"插座"

为了以后接 Android 和 Web 时不用重做，现在就把四件事从"焊死"改成"插拔"。

### 插座 1：连接（传输层）

**现在：** 所有 SSH 操作直接调用系统自带的 `ssh` 程序，代码散在好几个文件里。
**以后：** 定义一个"连接"接口，只回答几个问题：怎么发请求、收通知、开流、做端口转发、认证。

```
Connect(profile) ──> Connection
                       ├─ request(method, params)   发一个请求等结果
                       ├─ onNotification(...)       收持续通知（流式输出）
                       ├─ openStream(...)           （预留给文件/大块数据）
                       └─ forwardPort(...)          在远端开一个回连端口
```

现在先提供两个实现：

- `OpenSshConnection`：包一层系统 `ssh`（桌面最稳，直接复用用户的 `~/.ssh/config`、密钥、known_hosts）。
- `InProcessConnection`：本地模式，不经过 SSH。

以后加 Android，就写一个基于 SSH 库的 `LibraryConnection`；
以后加 Web，就写一个 `GatewayConnection`（浏览器连到一台网关服务器，网关替它持 SSH）。
**上层逻辑（对话、审批、状态同步）一行都不用改。**

### 插座 2：文件服务（谁提供"电脑 A 的文件"）

**现在：** A 必须自己开 sshd，B 才能挂载。
**以后：** 客户端自己提供一个小型 SFTP 服务，**只监听本机回环地址**，B 通过已经存在的 SSH 反向隧道来访问它。
这样不需要 A 开 sshd，不需要管理员权限，不需要 `ssh-keygen`，也不碰 `authorized_keys`。

- 在电脑 A 上：这是一个绑定 `127.0.0.1` 的本地端口。
- 在电脑 B 上：通过 SSH 的 `-R` 反向转发，得到一个只有 B 能访问的本地端口。
- B 的 sshfs 连到这个端口，看到的就是 A 的工作区目录。

接口叫 `FileService`（能启动、能停、能给出一把访问凭据）。
桌面版用 Node 的 `ssh2` 库实现 SFTP 服务端；
以后 Android 用同一接口暴露用户授权的目录（系统 SAF 目录）；
Web 没有本地文件，就不提供这个实现——上层根据"有没有这个服务"决定按钮是否可用。

### 插座 3：能力协商（双方先对一下会什么）

**现在：** 界面靠零散的判断（比如 `supportsOnlyA`、平台判断）决定 Options 是否显示。
**以后：** 连接握手时，客户端和 Host 各自报一份"我会什么"：

```json
{
  "protocol": 2,
  "platform": "win32",
  "capabilities": {
    "localExec": { "shell": "powershell" },
    "fileService": false,
    "mount": false
  }
}
```

界面只显示双方都支持的选项；某台机器不支持就明确置灰并写原因，而不是报错。
旧版本 Host 返回的字段少，就按"不支持"处理，保证兼容。

### 插座 4：Host 运行时

**现在：** Host 是一个零依赖的 Node 脚本，桌面端用 Electron 自带的 Node 运行它（本机模式），远程模式则在 B 上执行 `node host.mjs`。

**本期保持 Node，不动。** 原因：它是纯文本协议（stdio 上的 JSON-RPC），继续用就等于零风险。

**但要写清一份协议文档**（消息清单、字段、版本），保证以后：

- 换成 Rust 写的 Host 或独立可执行文件，只要说同样的协议就行；
- Android 本地模式（没有 Node）将来走这个口子；
- Web 网关说的话也遵循同一份协议。

---

## 四、分阶段计划

阶段划分的原则：每个阶段结束都能独立验收；越早的阶段越不涉及界面；先让 Linux 保持原样、再逐步支持 Windows。

### 阶段 0：搭环境、定基线（1–2 天）

- 准备一台 Windows 11 开发/测试机（或虚拟机），装好 Node、pnpm。
- 在现有测试里把"假定有 bash"的用例标出来，能跑先跑；失败的分平台跳过并记清单。
- CI 加一个 Windows runner（跑纯 Node 的单测、Host 本地模式测试）。
- 定下 Windows 最低版本（建议 Windows 10 22H2 及以上，OpenSSH 客户端可用）。

**验收：** Windows 上能把现有纯 Node 测试跑起来，清单列出哪些用例依赖 bash。

### 阶段 1：装插座（3–5 天）

- 把 `ssh.mjs` 里的直接调用收进 `OpenSshConnection`；调用方只认接口。
- 把 `host-client.mjs`、`sftp-key.mjs` 里与"系统命令、文本解析"有关的事收进传输实现里（例如：从 stderr 里认"分配到的端口号"）。
- 新建 `platform.mjs`：命令查找（Windows 按分号 + PATHEXT 找 `.exe/.cmd`）、默认 shell 选择、进程树终止、路径安全判断（补上跨盘符）。
- 握手加入 `protocol` 版本和 `capabilities`；旧 Host 兼容。
- 这些纯函数用 `path.win32` 就能在 Linux 上单测，不必等 Windows 机器。

**验收：** Linux 功能与测试全绿；新接口有对应单测；Windows 相关逻辑（找命令、路径判断、shell 选择）有单测覆盖。

### 阶段 2：Windows 客户端基本可用（5–8 天）

- **本机模式**：Host 在 Windows 上跑起来——能发现 `dsh` 等命令、能启动 `.cmd`、能写 only-A 覆盖文件、状态目录正常。
- **桥接工具**：`local_shell` 在 Windows 用 PowerShell，超时或取消能杀进程树；`local_read_file` 等按平台处理路径。
- **远程模式**：检测系统 OpenSSH 客户端；没有就引导安装（系统设置或 winget），并给出说明。用别名/手动连接都能连，反向隧道能拿到端口。
- **界面**：路径显示、目录选择、换行符、DPI、窗口尺寸、首次启动引导。
- **共享挂载**：Windows 上先明确不支持，按钮置灰并解释原因，等阶段 3。
- 凭据：本期沿用"状态目录里的密钥文件 + 当前用户权限"，文档里写清，不假装是加密存储。

**验收（一台真实 Windows 机器 + 一台 Linux 服务器）：**

1. 本机模式：发现 Harness → 新建对话 → 流式回复 → 审批工具 → 文件读写正常。
2. 远程模式：连接 B → 新建"文件在 B"对话 → 对话正常；新建"文件在 A · 仅 A 环境"对话（DSH）→ `local_shell` 在 Windows 上执行 PowerShell 命令、读写文件正常。
3. 断开/退出后没有残留的 Host、Harness 或桥接子进程。
4. 越界路径（`..`、跨盘符、符号链接指向工作区外）全部被拒绝。

### 阶段 3：文件共享不靠 sshd（8–12 天，可与阶段 2 后半段并行）

- 实现桌面端的 `FileService`：用 `ssh2` 起一个只监听 `127.0.0.1` 的 SFTP 服务，按会话生成凭据，路径限制在工作区内。
- B 端挂载流程改成：走已有 SSH 连接的反向隧道 → `sshfs` 连到隧道端口 → 不需要 A 的 sshd、不需要改 `authorized_keys`、不需要 `ssh-keygen`。
- 删除/保留旧路径：Linux 上先并行保留一个版本，验证稳定后删掉旧逻辑。
- 断线、Host 退出、应用崩溃后，B 端都能自动卸载挂载。
- 安全：服务只绑本机、每个会话单独凭据、用完即弃、工作区外路径拒绝。

**验收：** Windows 和 Linux 作为 A 都能完成"文件在 A · A+B 共享"；B 上写文件立刻出现在 A；关闭对话后 B 上没有残留挂载；不存在任何对 `~/.ssh/authorized_keys` 的写入。

### 阶段 4：打包与发布（3–5 天）

- Windows 安装包（两种选一：NSIS 安装版 / 便携版；建议都给）。
- 图标、版本号、卸载时清理状态目录的选项。
- 代码签名：没有证书就先接受 SmartScreen 提示并写进安装说明；有证书就签上。
- 自动更新：保留接口位置，本期不实现也行。
- 预览版/正式版的发布流程。

**验收：** 全新 Windows 机器上，从下载到第一次对话完成，不需要看文档。

### 阶段 5：补齐文档与预留位（2–3 天，可穿插）

- 协议文档：版本、消息、能力字段、握手流程。
- 一份"以后接 Android / Web 怎么接"的说明：哪些接口要实现、哪些不用、有哪些已知限制。
- Windows 排错指南（OpenSSH 缺失、权限、端口）。

---

## 五、关键技术，白话解释

**系统 ssh vs SSH 库**
系统 ssh 是随操作系统带的命令行程序（Windows 10/11 可选安装）。用它就像"用系统自带的打印机驱动"：好处是用户的 `~/.ssh/config`、密钥、跳板机配置都能直接用；坏处是每台机器版本不一样，出了问题只能看它的文字输出。
SSH 库（比如 Rust 的 `russh`、Node 的 `ssh2`）是"把驱动自带在应用里"：版本统一、不用装、不会出现"找不到 ssh 命令"，但 `~/.ssh/config`、known_hosts 这些要自己解析和实现。
**本期选择系统 ssh**，同时把接口抽出来。这样 Windows 上最稳、改动最小；以后 Android/Web 必须用库时，只换一个实现。

**SSH 反向隧道**
正常用 SSH 是"从 A 连到 B"。反向隧道是在这条已经建好的连接里，让 B 上也长出一个"只有 B 自己能访问的本地端口"，流量沿着这条连接回到 A。
现有代码已经这么做了（为了让 B 挂载 A 的文件）。新方案只是把它指向的"出口"从"A 的 sshd"换成"客户端自己起的小服务"。

**SFTP 服务端是什么**
SFTP 是"通过 SSH 传文件"的协议。B 上的 sshfs 需要的是一个会说 SFTP 的服务，而不是一个完整的 Linux SSH 登录环境。我们自己在客户端里实现这个说 SFTP 的服务（用现成库，不手写协议），所以不需要动 A 的系统设置。

**capability 协商**
就像两个人见面先对一下"你都会什么、工具带了哪些"，然后只安排双方都能做的事。这样界面不会给出"这台机器做不到"的选项，将来接新平台时也是加字段，而不是改一堆判断。

**Windows 上的 `.cmd` 和 PATHEXT**
`npm install -g` 在 Windows 上不是生成一个可执行文件，而是生成一个 `.cmd` 小脚本；系统根据扩展名找程序（`.exe`、`.cmd`、`.bat`……）。Node 直接启动时不会自动走这层转换，所以要自己按这些扩展名找到真正的入口，再交给 `cmd.exe` 去跑。

**PowerShell**
Windows 自带的命令行解释器，作用相当于 Linux 的 bash。桥接工具在 Windows 上用 `powershell -NoProfile -Command`（或 pwsh，如果装了）来执行。

**进程树 / Job Object**
Linux 上杀掉一个进程，通常只杀它自己；Windows 上要保证"杀父进程时连着它的子进程一起杀"，用系统的 Job Object 或 `taskkill /T`。不然工具调用超时后，后台会留下没人管的进程。

**路径跨盘符**
Linux 上所有路径都从 `/` 开始，任何两个路径都有共同的根；Windows 有 `C:`、`D:`，两个不同盘之间没有共同的"相对路径"可算。安全判断因此要多一条：相对路径如果本身是绝对路径，一律视为越界。

**CI runner**
持续集成里专门跑测试的机器。给项目配一个 Windows 的 runner，就能在 Linux 开发的同时自动验证 Windows 相关代码，不用每次手动开虚拟机。

---

## 六、主要风险和应对

| 风险 | 影响 | 应对 |
| --- | --- | --- |
| Windows 上的 OpenSSH 客户端缺失或版本太老 | 连不上远程 | 启动时检测并给出安装指引；文档写清；关键路径留好切换到 SSH 库的接口 |
| 靠解析 ssh 的文字输出拿隧道端口 | 版本一变就不灵 | 收进传输实现里；阶段 3 之后优先用库/显式端口；Windows 实测验证 |
| Windows 杀进程不彻底 | 残留进程、占用工作区 | 阶段 1 就做进程树终止，用测试验证 |
| 路径安全判断在 Windows 上有洞 | 文件工具越界 | 用 `path.win32` 单测覆盖跨盘符、大小写、符号链接；上线前人工验证 |
| Harness（如 DSH）本身在 Windows 上有差异 | 本机模式跑不起来 | 阶段 2 一开始就用真实 Harness 验证；不行就如实标"不支持 Windows 本机模式"并说明 |
| 共享挂载改造牵动核心流程 | 可能拖长工期 | 旧流程并行保留，新流程稳定后再删；单独成阶段，不阻塞"Windows 基本可用" |
| 没有 Windows 机器做人工验证 | 只能靠 CI | 明确需要一台 Windows 测试机（虚拟机也行）；验收清单逐条手测 |

---

## 七、测试与验收清单

**自动化：**
- 现有 Linux 测试全绿（回归）。
- 新增单测：命令查找（PATHEXT）、shell 选择、路径越界（win32）、进程树终止、能力协商握手（含旧 Host 兼容）。
- Windows runner：跑纯 Node 单测、Host 本地模式的端到端测试（用 Node 写的假 Harness，不依赖 bash）。
- 协议兼容测试：新客户端 + 旧 Host、旧客户端 + 新 Host。

**人工冒烟（Windows + Linux 服务器）：**
1. 全新机器：安装 → 首次启动 → 本机模式完成一次对话。
2. 选 SSH 别名连接 → 显示 Harness 列表 → "文件在 B"对话。
3. "文件在 A · 仅 A 环境"：PowerShell 命令、文件读写、取消长命令后无残留进程。
4. （阶段 3 后）"文件在 A · A+B 共享"：B 写文件 A 立即可见，关闭对话后 B 上无挂载残留。
5. 退出应用：无残留 Host / Harness / 挂载。
6. 越界访问尝试被拒绝。

---

## 八、需要你拍板的问题

1. **Windows 最低版本**：建议 Windows 10 22H2 / Windows 11。更低版本要额外处理 OpenSSH 缺失的问题。
2. **Windows 首版是否接受"文件在 A · A+B 共享"暂不可用？** 建议接受（等阶段 3），这样第一阶段交付更快、更稳。
3. **是否接受依赖系统 OpenSSH 客户端？** 建议接受，并做缺失检测与引导；库方案留到以后统一换。
4. **要不要同时支持 macOS？** 它的代码和 Linux 很像（也是 POSIX），成本可能只比只做 Windows 多几天；可以一并做，也可以以后。
5. **安装包形式**：NSIS 安装版、便携版，还是都要？
6. **代码签名证书**：现在有没有？没有的话首版接受 SmartScreen 提示。
7. **凭据存储**：首版沿用状态目录里的密钥文件是否可接受？（后续可以接 Windows 凭据管理器 / macOS 钥匙串）
8. **服务器 B 的范围**：确认本期只支持 Linux 服务器，不做 Windows 服务器。

---

## 九、本期明确不做

- Android 客户端、Web 客户端（只留接口和文档）。
- 把 Host 用 Rust 重写、替换 Node。
- 用 SSH 库替换系统 OpenSSH（留接口）。
- 性能/状态同步改造（上一轮讨论的增量快照、虚拟列表等是独立工作，可并行推进，不影响本计划）。
- 自动更新、崩溃上报、遥测。

---

## 实施状态（feature/windows-support）

> 本分支按上面的计划实现了“阶段 1 + 阶段 2”的核心部分，并做了阶段 5 的部分文档。**没有可用的真实 Windows 机器**：所有自动化测试都在 Linux 上运行，Windows 相关逻辑通过注入 `platform: "win32"`、伪造 `exists`/`taskkill` 等方式验证；真机验收清单仍待执行（见下文“仍需真机验证”和 [windows.md](windows.md) 第七节）。

### 已完成

**阶段 1（插座）**

- 传输层抽象：新增 `electron/lib/transport.mjs`，提供 `OpenSshConnection`（包系统 `ssh`）与 `InProcessConnection`（本机子进程）以及 `createConnection(profile, options)`；`HostAgent` 通过连接接口启动 Host。SSH 仍用系统 OpenSSH 客户端。
- 平台纯函数：新增 `electron/lib/platform.mjs`（`isWindows`、`defaultShellName`、`shellInvocation`、`resolveCommand`、`isPathInside`、`resolveWorkspacePath`、`terminateProcessTree`、`clientCapabilities`），可注入平台语义在任意系统单测。
- 能力协商：Host 新增 `protocol: 2` 与 `capabilities: { localExec, clientBridge, processTreeKill, mount }`；客户端在 `hello` 中发送 `clientCapabilities: { platform, localExec: { shell }, mount, fileService: false }`；旧 Host（无这两字段）仍可连接并保持原有行为。Host 版本升到 `0.3.0`。
- 协议文档：新增 [protocol.md](protocol.md)，写明换行 JSON 分帧、三类消息、`hello` v2 字段与能力、全部 12 个方法、通知与桥接 RPC、兼容规则，并附白话解释。

**阶段 2（Windows 客户端基本可用）**

- Host 在 Windows 上运行：命令查找按 `PATH` 分号与 `PATHEXT`（`.COM;.EXE;.BAT;.CMD`）；npm 安装的 `.cmd`/`.bat` 经 `cmd.exe /d /s /c` 启动（含 `--version` 探测）；Harness 进程树在单个会话关闭和 Host 整体退出时用 `taskkill /pid <pid> /T /F` 清理。
- 桥接工具（`electron/lib/bridge-a.mjs`）：`local_shell` 在非 Windows 平台用 `bash -lc`，在 Windows 用 `powershell.exe -NoLogo -NoProfile -NonInteractive -Command`；超时时终止进程树（Windows 用 `taskkill /T /F`）；文件工具路径校验支持 Windows 盘符、大小写与符号链接/junction 越界（跨盘符拒绝）。
- 远程模式：连接前用 `findSshBinary()` 检测系统 `ssh`，缺失时给出中文安装引导（`设置 → 应用 → 可选功能` 安装 OpenSSH 客户端或加入 `PATH`）；支持 `ACP_REMOTE_SSH_BIN` 覆盖 ssh 路径；SSH 参数、别名/手动连接、反向隧道逻辑保持原样。
- 共享挂载：Windows 客户端上禁用“文件在 A + A+B 共享环境”。新建会话界面把“A 和 B”选项置灰并说明原因，控制器在创建、继续、迁移会话时也按当前界面语言明确拒绝；服务器 B 报告 `capabilities.mount: false`（例如非 Linux 或没装 `sshfs`）时同样提前拦截；Linux 客户端保持原有行为，旧 Host 保持历史行为。
- 凭据：沿用状态目录里的密钥文件 + 当前用户目录权限，未引入系统凭据库（与计划一致，文档已写明）。

**阶段 5（部分文档）**

- 协议文档 [protocol.md](protocol.md)（含给未来 Rust Host / Android / Web 网关实现者的接入说明）。
- Windows 使用指南 [windows.md](windows.md)：准备与启动、能做什么/暂不支持什么、共享挂载为何不可用、PowerShell 桥接行为与差异、排错、真机验证清单。
- README 增加 Windows 章节，并更新“服务器 B 需要什么”“已知边界”中假定客户端是 Linux 的表述（sshd / `authorized_keys` / `ACP_REMOTE_A_*` 仅对 Linux 客户端的共享挂载生效）。
- 阶段 5 的“以后接 Android / Web 怎么接”没有单独文档：目前在 [protocol.md](protocol.md) 第 7 节给了一段接入口说明（协议边界、`transport.mjs` 两个现有实现、仍需收进连接接口的路径），列为后续工作。

**测试（Linux 上运行）**

- 新增 `tests/platform.test.mjs`、`tests/bridge-windows.test.mjs`、`tests/host-platform.test.mjs`、`tests/transport.test.mjs`：覆盖 PATH/PATHEXT 命令查找、`cmd.exe` 启动 `.cmd`/`.bat`、PowerShell 桥接与进程树终止、win32 路径边界（盘符/跨盘符/大小写/根目录/符号链接）、协议 v2 握手与旧 Host 兼容、缺失 ssh 的错误文案、共享挂载拦截（Windows 客户端 / `mount: false` 的 Host / legacy Host）。
- 现有测试（`unit`、`bridge`、`local`、`storage`、`mount`、`vertical`、`switch-server`）回归通过；`pnpm typecheck` 通过。
- 自动化测试全部在 Linux 上以注入平台语义方式运行，**不是**在 Windows 上运行的结果。

### 未完成 / 延后

**阶段 3（文件共享不靠 sshd）** — 未做：

- 桌面端 `FileService`（基于 `ssh2` 的本地回环 SFTP 服务）、经现有反向隧道让 B 的 sshfs 访问、移除 A 的 sshd / `authorized_keys` 依赖。
- 因此 Windows 客户端本分支仍不支持“文件在 A + A+B 共享环境”；`clientCapabilities.fileService` 固定为 `false`，为阶段 3 预留。

**阶段 4（打包与发布）** — 未做：

- Windows 安装包（NSIS / 便携版）、图标、卸载清理、代码签名、SmartScreen 说明、自动更新。
- 当前只能从源码用 `pnpm` 运行。

**其余延后项** — 未做：

- Android / Web 客户端；macOS 未作为目标平台验证。
- “以后接 Android / Web 怎么接”的完整说明文档（阶段 5；暂以 [protocol.md](protocol.md) 第 7 节的简述代替）。
- Rust Host 重写 / 独立可执行 Host（协议已文档化，`host/host.mjs` 仍是零依赖单文件参考实现）。
- 服务器 B 是 Windows（不支持）。
- 性能/状态同步改造、崩溃上报、遥测。
- 尚未收进连接接口的路径：`ensureHostScript` 的 Host 上传与 `probeServer` 的服务器探测仍直接调用系统 `ssh`；接 Android/Web 时需要一并收进连接抽象（详见 [protocol.md](protocol.md) 第 7 节）。

### 仍需真机验证

本分支**没有在真实 Windows 硬件上运行过**。合并/发布前必须在一台 Windows 10 22H2+ / Windows 11 机器上按 [windows.md](windows.md) 第七节逐项手测，重点是：

1. 源码启动（`pnpm install` / `pnpm build` / `pnpm start`）与 Electron 窗口、DPI/中文显示。
2. 本机模式：发现 npm 安装的 `.cmd` Harness（含版本号显示）、新建对话、流式回复、工具审批、文件读写。
3. 远程模式连接 Linux 服务器 B：SSH 别名/手动连接、Harness 列表、“文件在 B · 仅 B 环境”。
4. “仅 A 环境”（DSH）：PowerShell 命令语义与中文输出、`a_*` 文件工具、超时后无残留进程（`taskkill /T /F` 实际覆盖整棵 `cmd.exe → Harness → 子进程` 树）；另确认取消回合/断开连接对运行中 `local_shell` 的影响（当前只有超时路径会终止子进程树）。
5. 路径安全：`..`、跨盘符、工作区外绝对路径、符号链接/junction 越界全部被拒绝。
6. 共享挂载拦截：界面置灰与控制器拒绝文案；Linux 客户端回归不受影响。
7. OpenSSH 缺失/安装后的提示与恢复；`ACP_REMOTE_SSH_BIN` 覆盖。
8. 退出应用/断开/删除会话后无残留 Host、Harness、PowerShell、ssh 进程。

### 真机验证进展（192.168.1.11，Windows 11，Node v24.16.0）

已在真实 Windows 主机上执行（使用 mock Harness + 临时 Linux sshd 作为服务器 B）：

- 完整测试套件：53 通过 / 0 失败 / 18 按平台跳过；`tests/windows-local.test.mjs`（新增，仅 win32 运行）验证 `.cmd` 包装的 Harness 发现、版本探测、本机对话。
- 真实 `taskkill /T /F` 杀进程树（孙进程确认退出）、PowerShell 桥接与中文输出、junction 越界拒绝。
- 跨机器端到端（`scripts/win-remote-e2e.mjs`）：Windows 客户端连 Linux 服务器 B，v2 握手、`clientCapabilities`、文件在 B 对话、共享挂载被明确拒绝、仅 A 环境下 `local_shell` 走 PowerShell 且文件工具正常。

真机测试发现并已修复的问题：

- `host.mjs` 的入口判断用 `` `file://${process.argv[1]}` `` 在 Windows 上不成立（`C:\...` 与 `file:///C:/...` 不匹配），本机模式 Host 不启动——改为 `realpathSync(fileURLToPath(import.meta.url))` 比较。
- `.cmd` Harness 经 `cmd.exe /d /s /c` 启动时必须传 `windowsVerbatimArguments: true`，否则 Node 重新加引号导致命令解析失败。
- 测试中 `new URL(...).pathname` 在 Windows 上得到 `/C:/...`；统一改用 `fileURLToPath`。
- Win32-OpenSSH（9.5p2 / 10.4p1）的 `ssh.exe` 从 Node 以管道启动时，远程命令输出完后不会退出（stdout 为管道时复现）；Git for Windows 的 MSYS2 ssh 正常。因此客户端在 Windows 上优先选用 Git/MSYS2/Cygwin ssh，缺失时给出明确提示，并保留 `ACP_REMOTE_SSH_BIN` 覆盖；`sshExec` 在 Windows 上额外使用临时文件重定向作为兜底。

仍需人工确认：Electron 窗口与真实 Harness（DSH）在 Windows 本机运行、浏览器/界面交互（见 [windows.md](windows.md) 7.3）。当前状态：**阶段 1+2 的自动化与真机 CLI 级验证完成**。

### 局域网对等协同真机验证（Windows 11，192.168.1.11，旧单向设计时期）

> 以下为旧单向设计（共享方 C / 附着方 A）时期的历史验证；双工版本的实现现状与真机复测见 [docs/peer-collaboration.md](peer-collaboration.md) §10.4 与 [docs/windows.md](windows.md) 第八节。

- **同机双实例（Electron 界面）**：两个独立 state 目录的窗口完成发现→6 位码配对→连接→共享工作区/历史→继续对话→默认由 C 审批（A 端禁用并提示等待）→C 允许后双方消息一致；A 本地不产生会话记录。
- **Linux ↔ Windows 跨机（192.168.1.10 ↔ .214，Controller 级）**：两个方向均完成发现/手动地址配对、连接、共享会话、继续对话与审批委托，消息与块类型一致。
- 真机发现并修复：Windows 扫描端需在 bind 后 `setBroadcast(true)` 才能向广播地址发包（Linux 上不能在 bind 前调用）；Windows 防火墙在 WLAN 为“公用网络”时需显式放行入站 TCP 45872 / UDP 45871；扫描增加 /24 内单播兜底探测（部分网络下广播探测的单播应答会被 Linux 端防火墙丢弃）；A 侧共享会话的 `running` 状态同步自 C 的会话摘要，避免 C 正在运行时 A 还能发送消息；复测中修复 Linux 扫描端单 socket 发送队列溢出导致靠后地址（192.168.1.11）探测延迟/丢失的问题（`planProbeBatches` 把探测分摊到多个 socket，每个 ≤64 个探测）。
- 尚未验证：两台物理 Windows 机器之间的完整 GUI 流程、Windows 上的真实 DSH/Codex、睡眠/切网重连。
