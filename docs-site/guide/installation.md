# 安装与更新

ACP Remote 目前以 Beta 版本线发布（`0.1.0-beta.x`）。本页说明 Windows、Linux 与 Android 的安装方式、APT 仓库与签名校验、应用内自动更新与增量更新、Beta/Stable 通道，以及升级和卸载时的注意事项。

> **当前版本状态**：Beta14 仍属于预发布线，应用版本号带 `-beta.` 后缀，默认使用 `beta` 更新通道。正式版发布前，`stable` 通道和 `stable` APT 仓库可能为空或尚未生成。

## 获取安装包

- 下载页面：<https://api.hi55555.cn/dl/acp-remote/>（由项目服务器镜像 GitHub Releases，并提供 `stable/`、`beta/` 与 `latest/` 目录）
- GitHub Releases：<https://github.com/Hifive55555/acp-remote/releases>（保留发布记录和原始构建产物）
- 发布服务器按通道提供更新清单：`https://api.hi55555.cn/dl/acp-remote/stable/`（正式版）与 `https://api.hi55555.cn/dl/acp-remote/beta/`（预发布版）

| 平台 | 产物文件名 | 安装方式 |
| --- | --- | --- |
| Windows x64 | `acp-remote-<版本>-win-x64-setup.exe` | NSIS 安装包，双击运行 |
| Linux x64 | `acp-remote-<版本>-linux-x86_64.AppImage` | `chmod +x` 后直接运行，支持应用内自动更新 |
| Linux x64（Debian/Ubuntu） | `acp-remote-<版本>-linux-amd64.deb` | `sudo apt install ./acp-remote-<版本>-linux-amd64.deb` |
| Android | `acp-remote-<版本>-android.apk` | 侧载安装，支持应用内更新与增量更新 |

**平台与系统要求**

| 项目 | 要求 |
| --- | --- |
| 桌面客户端 | Linux x64 或 Windows x64（Windows 10 22H2 及以上 / Windows 11）；macOS 未作为目标平台验证 |
| 服务器 B（远程 Host） | Linux，建议 Node.js >= 18；首次连接时若服务器 `PATH` 没有 Node.js，客户端会通过 SSH 引导托管 Node.js |
| 远程连接 | 本机 OpenSSH 客户端（仅密钥或 ssh-agent 认证，不支持密码登录）；服务器 B 需支持 SSH 密钥登录 |
| 文件共享挂载 | 仅 Linux 客户端；电脑 A 运行 sshd 且允许 TCP 转发，服务器 B 安装 `sshfs` 且 `/dev/fuse` 可用 |
| Android | Android 8 及以上 ARM64 或 x86_64，支持现代 JavaScript 的 Android System WebView；使用测试签名 |

## Windows 安装

1. 运行 `acp-remote-<版本>-win-x64-setup.exe`。安装器是 NSIS 安装包，支持选择安装目录，默认按当前用户安装，本机模式不需要管理员权限。
2. 当前构建**没有代码签名**，首次运行时 Windows SmartScreen 可能提示“未知发布者”。请先核对下载来源、发布签名和校验和后再继续。
3. 本机模式不需要安装 OpenSSH 服务端、WSL 或管理员权限，也不需要 `~/.ssh`。
4. 如需连接远程 Linux 服务器：
   - 推荐安装 **Git for Windows**，应用会自动选用它自带的 `ssh.exe`（`C:\Program Files\Git\usr\bin\ssh.exe`）；也支持 MSYS2 / Cygwin 的 ssh。
   - Windows 自带的 Win32-OpenSSH 被 Node 以管道方式启动时可能挂起，应用检测到后会给出提示；此时请安装 Git for Windows，或用环境变量 `ACP_REMOTE_SSH_BIN` 指向其他可用的 `ssh.exe`，然后重启应用。
   - 连接使用 `BatchMode=yes`，只支持密钥或 ssh-agent；首次连接会自动接受主机指纹（`StrictHostKeyChecking=accept-new`）。服务器 B 仍必须是 Linux，不支持 Windows 作为服务器 B。

Windows 上相关目录：

- 客户端应用状态：通常位于 `%APPDATA%\ACP Remote`（可通过 `ACP_REMOTE_STATE_DIR` 覆盖）。
- Host 数据目录：`%USERPROFILE%\.acp-remote\`，包含 `env`、托管 Node.js 运行时、`harness-tools\`、`profiles\`、`credentials\`、`workspaces\` 等。

## Linux 安装

### AppImage

```sh
chmod +x acp-remote-<版本>-linux-x86_64.AppImage
./acp-remote-<版本>-linux-x86_64.AppImage
```

如果遇到 Electron 沙箱问题，可以用 `--no-sandbox` 启动：

```sh
./acp-remote-<版本>-linux-x86_64.AppImage --no-sandbox
```

AppImage 支持应用内自动更新（通过 `latest-linux.yml` 清单）。

### deb 包

```sh
sudo apt install ./acp-remote-<版本>-linux-amd64.deb
```

`.deb` 安装由系统包管理器更新，**不支持应用内自动更新**；设置页的「软件更新」会显示对应原因，请通过 APT 或重新下载 deb 升级。

## APT 仓库与签名校验

正式版仓库为 `https://api.hi55555.cn/dl/acp-remote/apt/stable`，预发布仓库为 `https://api.hi55555.cn/dl/acp-remote/apt/beta`。`beta` 始终包含最新版本（含预发布），`stable` 只包含正式版；当前尚未发布正式版，`stable` 仓库尚未生成。

**添加 APT 源**（stable 与 beta 二选一，只保留一条）：

```sh
curl -fsSL https://api.hi55555.cn/dl/acp-remote/apt/acp-remote-archive-keyring.asc \
  | sudo gpg --dearmor -o /usr/share/keyrings/acp-remote-archive-keyring.gpg

# Beta 通道（当前使用）
echo "deb [signed-by=/usr/share/keyrings/acp-remote-archive-keyring.gpg] https://api.hi55555.cn/dl/acp-remote/apt/beta beta main" \
  | sudo tee /etc/apt/sources.list.d/acp-remote.list

sudo apt update
sudo apt install acp-remote
```

如需切换到正式版，把上面的 `apt/beta beta` 换成 `apt/stable stable` 并重新执行 `sudo apt update`。

**发布密钥**

- UID：`ACP Remote Release <acp-remote@hi55555.cn>`
- 指纹：

```text
4726 C98F 6EBD C4BF 3611  75EA 1ABA 6E42 C6EF FF46
```

公钥文件 `acp-remote-archive-keyring.asc` 随仓库和 GitHub Release 发布，也保存在源码的 `signing/` 目录。APT 仓库的 `InRelease` / `Release.gpg` 使用同一把密钥签名。

**校验下载文件**

下载 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 和待校验文件到同一目录后执行（需要 GnuPG，Windows 上可在 WSL 或 Git Bash 等环境中操作）：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

AppImage 还提供分离签名 `*.AppImage.asc`，可单独验证：

```sh
gpg --verify acp-remote-<版本>-linux-x86_64.AppImage.asc \
  acp-remote-<版本>-linux-x86_64.AppImage
```

> 签名密钥轮换或主密钥/子密钥到期时，需要按仓库 `signing/README.md` 的流程更新公钥与指纹；过渡期发布清单会用旧密钥签名。

## Android 安装与更新

- 从下载页面或 GitHub Releases 获取 `acp-remote-<版本>-android.apk`。
- APK 适用于 Android 8 及以上的 ARM64 或 x86_64 设备，需要支持现代 JavaScript 的 Android System WebView。内置运行库按 4 KiB 页构建，尚未验证 16 KiB 页设备。
- 安装包使用**同一把本地测试签名**，用于联调与预览；首次安装可能需要在系统设置中允许此来源安装应用，并在安装时由 Android 系统确认。
- 手机端不是桌面客户端的完整替代：它没有内置桌面 SSH、本地 AI CLI、桌面插件宿主和桌面文件选择器；共享会话仍由电脑上的 Harness 执行。手机需通过同一网关（默认 `https://api.hi55555.cn/acp-peer`）或局域网与已开启共享的电脑配对。步骤见 [Android 与移动端](./mobile-android.md) 和[附近电脑共享](./peer-sharing.md)。

**Android 更新**：打开会话栏 →「设置」→「关于」→「检查更新」。手机固定使用下载站的 **beta 渠道**（包含正式版），按版本号判断是否有更新。发现新版后点击「下载更新」，完成校验后点击「安装更新」，最后在 Android 系统界面确认安装。

- 支持增量更新：客户端读取设备上已安装的 APK，复用相同字节，只通过 HTTP Range 下载缺失部分，重建完整 APK 并校验 SHA-256，再交给系统安装器验证签名。
- 缺少分块清单、服务器不支持字节范围请求、节省有限或校验失败时，会自动回退为下载完整 APK。
- 签名不一致、包名不匹配、版本号未递增或校验失败时不会安装。
- 旧版客户端需要先手动安装一次 Beta12 或更新版本的 APK（从不带版本号的文件名 `ACP-Remote-Android.apk` 迁移到版本化文件名），之后才能使用新命名与增量更新路径。

## 应用内自动更新

Windows 安装包和 Linux AppImage 支持应用内自动更新；`.deb` 由系统包管理器升级；Android 在「关于」中更新。

- 入口：「设置 → 关于与更新 → 软件更新」。页面会显示当前版本、检查状态、下载进度和操作按钮（「检查更新」「下载更新」「立即重启并安装」「重新检查」「打开下载页面」等）。
- 应用启动约 4 秒后会自动检查更新服务器；发现新版本时会弹窗询问是否下载。下载完成后询问是否重启，选择「稍后」会在下次退出应用时自动安装。
- 更新清单和安装包来自 `https://api.hi55555.cn/dl/acp-remote/<通道>/`（`latest.yml` / `latest-linux.yml`）。下载服务器会定期从 GitHub Releases 同步新产物并原子切换通道目录。
- 更新通道由**当前安装版本**决定：版本号包含 `-`（如 `0.1.0-beta.14`）时使用 `beta` 通道；正式版本号使用 `stable` 通道。应用内没有手动切换通道的开关，想换通道请安装对应通道的构建。
- 当前不支持的场景会在设置页说明原因：
  - `.deb` 安装：由系统包管理器更新，应用内自动更新仅支持 AppImage。
  - 开发模式或未打包应用：只有打包后的应用会检查更新。
  - 平台不支持应用内更新时（如 macOS 未作为目标平台）。
- 设置环境变量 `ACP_REMOTE_DISABLE_UPDATER=1` 可以关闭更新检查。

### 增量更新

| 平台 | 增量机制 | 回退条件 |
| --- | --- | --- |
| Windows（NSIS） | 使用 electron-updater 增量下载：从当前用户的安装器缓存复制未变化的数据，通过 HTTP Range 只下载变化部分；发布产物保留 `.exe.blockmap`，下载站保留旧版块表 | 缺少本地安装器、块表不匹配或增量校验失败时，自动下载完整安装器 |
| Android | 读取已安装 APK 的分块，复用匹配数据块，只下载缺失字节；重建后校验完整 SHA-256，再由 Android 系统验证签名并安装；发布产物附带 `.blockmap.json` | 缺少块表、服务器不支持 Range、节省有限或校验失败时，自动下载完整 APK |
| Linux AppImage | 通过 `latest-linux.yml` 清单进行应用内自动更新 | 不支持的场景（如 `.deb`、非 AppImage 运行方式）由系统包管理器或手动升级 |

## Beta 与 Stable 通道

| 项目 | Beta 通道 | Stable 通道 |
| --- | --- | --- |
| 包含版本 | 预发布与最新测试版本 | 仅正式版本 |
| 下载站目录 | `.../dl/acp-remote/beta/` | `.../dl/acp-remote/stable/` |
| APT 仓库 | `.../apt/beta`（suite `beta`） | `.../apt/stable`（suite `stable`） |
| 适用构建 | 版本号带 `-beta.` 等预发布后缀的构建 | 正式版本号构建 |
| Android | 固定使用 beta 渠道 | 未单独提供 stable 渠道 |

> 当前 Beta14 的构建都属于 Beta 通道。Stable 通道、正式版下载页面和 stable APT 仓库将在正式版发布后可用。

## 升级注意事项

- **客户端原地升级**：Windows 运行新版安装包或使用应用内更新；Linux AppImage 使用应用内更新或替换文件；deb 使用 `sudo apt update && sudo apt upgrade`；Android 使用应用内更新。升级不会自动迁移或删除你的工作区文件。
- **Host 自动更新**：重新连接远程服务器时，客户端会比对新版 `host/host.mjs` 的校验和并在需要时重新上传启动；若上传失败，请检查服务器 `~/.acp-remote/` 的写权限和 SSH 用户主目录权限。不要手动修改服务器上的旧 Host 副本。
- **Harness 插件化后的旧会话**：所有 Harness 都由插件贡献。升级后，旧会话需要其对应 Harness 插件（同 `id`/`kind`，例如 DSH 对应 `official.harness-dsh`）已安装并启用，才能继续；`official.harness-dsh` 0.5.0 及以上会复用已有的 `~/.dsh` profile 与 `sessions` 目录。
- **Beta14 Windows 执行节点**：升级到 Beta14 后，建议在「设置 → 插件 → SSH execution nodes」页面重新执行一次「连接并添加」，让 Windows 侧的 Node Agent、防火墙规则和 Startup 启动器迁移到 UDP 端口 `45874`。Beta14 客户端仍会探测旧端口，已有节点可以继续通过 SSH 工作。详见 [升级到 Beta14](./upgrading.md) 与 [Windows 执行节点](./windows-node.md)。
- **Android 旧版本**：从旧的不带版本文件名升级到版本化 APK 时，需要先手动安装一次支持更新的版本（Beta12 及以上），之后才能走增量更新。

## 卸载与清理

**卸载应用**

- Windows：在「设置 → 应用 → 安装的应用」中卸载 ACP Remote，或运行安装目录中的卸载程序。
- Linux AppImage：删除 AppImage 文件即可。
- Linux deb：`sudo apt remove acp-remote`；如果不再使用 APT 源，同时删除 `/etc/apt/sources.list.d/acp-remote.list` 和 `/usr/share/keyrings/acp-remote-archive-keyring.gpg`。
- Android：在系统应用管理中卸载；手机端只在应用私有目录保存会话与身份。

**需要手动检查的残留目录与配置**（默认不会随卸载自动清理）：

| 位置 | 内容 |
| --- | --- |
| 客户端状态目录（Windows 通常 `%APPDATA%\ACP Remote`，Linux 通常 `~/.config/ACP Remote`，或 `ACP_REMOTE_STATE_DIR`） | `state.json`、`drafts.json`、`conversations/` 会话日志、`attachments/`、`git-turn-diffs/`、`plugin-secrets.json`、插件目录、`sftp_key`、对等协同身份与共享记录等 |
| `~/.acp-remote/`（本机 A 与每台运行过 Host 的服务器 B） | `host.mjs`、`env`、托管 Node.js 运行时、`harness-tools/`（npm 安装的 CLI/ACP 适配器）、`profiles/`（隔离 Profile）、`credentials/`（共享凭据作用域）、`workspaces/`（服务器 B 默认工作区）、`patches/` 等 |
| `~/.ssh/authorized_keys`（电脑 A，若使用过共享挂载） | 带 `acp-remote-sftp` 注释、仅允许 SFTP 的公钥行；删除该行即可撤销授权 |
| `~/ACP Remote Plugins` | 插件开发工作区（由「让 AI 帮我做插件」准备） |
| `%USERPROFILE%\.acp-remote\windows-node-agent\` 与 `%USERPROFILE%\ACP Remote Workspace`（Windows 执行节点） | Node Agent 程序、`identity.json` 节点身份和默认节点工作区 |

> **清理前注意**：删除 `~/.acp-remote/` 会移除托管 Harness、隔离 Profile、共享凭据和默认工作区；删除 Windows 节点上的 `identity.json` 会让该节点被视为新设备，需要重新确认信任；删除客户端状态目录会清除草稿和会话记录（不会删除工作区文件）。已安装到 `harness-tools/` 的 npm 包不会自动清理，可按需手动删除对应子目录。删除某个会话只会结束会话并卸载挂载点，不会删除 A 或 B 上的实际文件。

## 从源码运行

需要 Node.js >= 22.12 和 pnpm 12。首次安装并启动：

```sh
pnpm install
pnpm build
pnpm start
```

开发模式（Vite 热更新 + Electron）：

```sh
pnpm dev
```

- 首次 `pnpm install` 会通过 `postinstall` 下载 Electron 二进制；如未下载成功，可执行 `node node_modules/electron/install.js`。
- Linux 上首次运行会自动为 Electron 沙箱问题追加 `--no-sandbox`；Windows 不需要该参数。
- 从源码运行属于开发模式，不参与应用内自动更新检查。

## 相关文档

- [新用户入门](./getting-started.md)
- [升级到 Beta14](./upgrading.md)
- [核心概念](./concepts.md)
- [Harness 与登录](./harnesses.md)
- [故障排查](./troubleshooting.md)
- [常见问题](./faq.md)
