# 安装与更新

## 下载安装包

下载页面：<https://api.hi55555.cn/dl/acp-remote/>（由本机服务器镜像 GitHub Releases，见 [deploy/acp-remote-downloads](../deploy/acp-remote-downloads/README.md)）。[GitHub Releases](https://github.com/Hifive55555/acp-remote/releases) 仍保留发布记录与原始构建产物。

Android 预览版也在下载页和 GitHub Releases 提供。APK 使用测试签名，支持 Android 8 及以上的 ARM64 和 x86_64 设备。通过共享网关连接电脑会话的步骤见 [跨网络共享](peer-gateway.md)。

- **Windows x64**：`acp-remote-<版本>-win-x64-setup.exe`（NSIS 安装包）。当前没有代码签名，首次运行 SmartScreen 可能提示“未知发布者”，请先核对来源和签名。
- **Linux x64**：`acp-remote-<版本>-linux-x86_64.AppImage`（`chmod +x` 后直接运行）或 `acp-remote-<版本>-linux-amd64.deb`（`sudo apt install ./acp-remote-<版本>-linux-amd64.deb`）。
- 下载服务器按通道提供目录：`https://api.hi55555.cn/dl/acp-remote/stable/`（正式版）和 `https://api.hi55555.cn/dl/acp-remote/beta/`（预发布版）。
- **APT 源**：`https://api.hi55555.cn/dl/acp-remote/apt/stable`（正式版）和 `https://api.hi55555.cn/dl/acp-remote/apt/beta`（最新版，含预发布）。

安装包不包含 Harness 或插件，本机 Host 使用应用自带的运行时；首次连接本机 Host 时，应用会自动扫描本机 PATH 中已安装的 Harness 命令，安装对应的官方 Harness 插件，并补齐插件声明的 CLI 或 ACP 适配器。市场插件安装后也会对在线 Host 自动执行同一安装流程。默认 `auto` 会优先使用 ACP Remote 托管目录，系统 PATH 只作为回退，因此系统版本过旧或不支持时可以切换到托管运行时。npm 依赖安装在 `~/.acp-remote/harness-tools/`，官方脚本安装器则按其官方路径执行。Harness 配置按 Profile 隔离。也可以到「设置 → 插件 → 插件市场」安装插件，并在该插件的「Harness 设置」中选择 `auto`、`system` 或 `managed`。远程 Host 首次连接时，即使服务器 PATH 没有 Node.js，客户端也会通过 SSH 引导托管 Node.js。Linux 上 AppImage 如遇沙箱问题可用 `--no-sandbox` 启动。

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

公钥保存在 [signing/acp-remote-archive-keyring.asc](../signing/acp-remote-archive-keyring.asc)，也会随 Release 发布。下载 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 与待校验文件到同一目录后：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

AppImage 另有分离签名 `*.AppImage.asc`；APT 仓库的 `InRelease` / `Release.gpg` 也用同一把密钥签名。详见 [signing/README.md](../signing/README.md)。

## 界面语言

界面语言在启动时跟随系统：系统语言为中文时显示简体中文，其他语言、缺少语言信息或无法匹配时显示英文。可用环境变量 `ACP_REMOTE_LOCALE=zh-CN` 或 `ACP_REMOTE_LOCALE=en` 临时覆盖。界面文案、主进程错误与远程 Host 提示都按同一语言输出，详见 [docs/i18n.md](i18n.md)。

## Windows 客户端

Windows 客户端支持本机模式 + 连接 Linux 服务器 B；可以直接下载上面的 Windows 安装包，也可以从源码运行：

- 需要 Windows 10 22H2 及以上 / Windows 11、Node.js >= 22.12、pnpm 12；在 PowerShell 里执行 `pnpm install`、`pnpm build`、`pnpm start`（开发模式 `pnpm dev`）。
- **本机模式**：首次连接本机 Host 时，应用会自动检测本机已安装的 Harness 并安装对应官方插件（DSH、Codex、Claude、Antigravity、Gemini CLI 等 16 个，见 [docs/plugins.md](plugins.md) §4.11；Harness 条目全部由插件提供），还会自动安装插件声明且缺失的 npm CLI/ACP 适配器。也可以手动到「设置 → 插件 → 插件市场」安装插件，并在该插件的「Harness 设置」中安装或定位对应 CLI/ACP 适配器（npm 安装的一键安装会装到本机 Host 的 `~/.acp-remote/harness-tools/`；npm 安装的 `.cmd` 包装也可由 Host 自动找到并经 `cmd.exe` 启动）；打开应用默认即连本机 localhost；不需要 SSH、WSL 或管理员权限。
- **连接远程服务器 B**：需要系统 OpenSSH 客户端（`ssh`，可在“设置 → 应用 → 可选功能”安装 OpenSSH 客户端）；缺失时应用会按当前界面语言给出安装提示。服务器 B 仍需是 Linux（Node.js >= 18）。
- **桥接工具**：`local_shell` 在 Windows 上通过 PowerShell（`powershell.exe -NoLogo -NoProfile -NonInteractive -Command`）执行，超时会杀掉进程树；文件工具按 Windows 路径规则（盘符、大小写、符号链接/junction）限制在工作区内。
- **共享挂载（文件在 A + A+B 共享）在 Windows 客户端上暂不支持**；请选“仅 A 环境”（安装并启用 `official.harness-dsh` 后的 DSH，或声明了 `onlyA` 策略的插件 Harness）或“文件在 B · 仅 B 环境”。Linux 客户端保持原有行为。

完整步骤、PowerShell 差异、排错与验证清单见 **[docs/windows.md](windows.md)**；协议与能力协商见 [docs/protocol.md](protocol.md)。

[从源码运行](../AGENT/README.md) · [设置服务器](remote.md)
