# 本机与远程连接

## 本机模式

默认服务是本机（**localhost**）：客户端自己作为自己的服务，不需要 SSH 配置，也不需要在别的机器上启动任何东西。应用会在本机启动 `host/host.mjs`（使用应用自带的 Node 运行时），工作区和 Harness 的运行环境是同一台电脑，所以没有“文件 A/B”“仅 A/仅 B”的选项——新建对话时只需选 Harness 和本地工作区目录。首次连接本机 Host 时，应用会自动扫描本机已安装的 Harness、安装对应官方插件（DSH、Codex、Claude、Antigravity、Gemini CLI 等 16 个，见 [docs/plugins.md](plugins.md) §4.11），并自动安装缺失的 CLI、npm 包或官方脚本安装器；市场插件安装后也会自动补齐必装组件。`auto` 默认优先 ACP Remote 托管目录，系统 PATH 只作为回退。也可以手动打开该插件的「Harness 设置」查看安装状态、运行健康检查、选择运行环境或填写启动参数与环境变量。插件贡献的 Harness 无需手动部署适配器，由客户端在 `hello` 后同步到本机 Host 的 `~/.acp-remote/harness-connections/host-<随机串>/plugin-harnesses/`，用应用自带的 Node 运行。如果本机没有 `~/.acp-remote/env`，Harness 会继承应用启动时的环境变量。

## 添加 SSH 服务器

也可以通过「服务器设置」添加 SSH 服务器。可以**同时连接多个 Host**（本机 localhost 以及多台 SSH 服务器），各 Host 的 SSH/Host 进程与会话互不影响；左侧以一行连接图标展示每个 Host（颜色、本机/服务器图标与右下角状态点区分各连接及在线/连接中/离线/错误状态），点击图标会打开其右侧菜单，可单独刷新 Harness 或断开连接；这一行最右侧的齿轮图标打开「服务器设置」。启动时会自动重连上次仍保持连接的 Host（`connectedProfileIds` 保存在应用状态里）。添加或连接一台服务器的步骤：

1. 选择 **SSH 配置别名**（读取 `~/.ssh/config`，例如 `Host buildbox`），或切换到 **手动连接**，填写服务器地址、端口、用户名和私钥文件。
2. 点击「保存并连接」。应用会通过 SSH 检查服务器、上传 `host/host.mjs` 到服务器 `~/.acp-remote/host.mjs` 并启动它。
3. 连接成功后，主页会按 Host 分组列出各服务器上可用的 Harness 实例。点击某个 Harness（安装对应 Harness 插件后可见 DeepSeek Harness / Codex / Claude / Antigravity / Gemini CLI 等 16 个），或在「新对话」里通过 Host 下拉框选择要创建 Agent 的服务器。如果某个 Harness 显示不可用，进入该插件的「Harness 设置」查看检测结果、安装引导，并可为不同 Host 分别覆盖启动命令、附加参数与环境变量。
4. 选择[工作区和执行环境](workspaces.md)，点击「开始对话」。这个对话默认关联到该 Host 上。
5. 在输入框里发送消息。需要审批的工具调用会出现在消息流里，直接点「允许/拒绝」。

## 服务器 B 需要什么

- 客户端可以是 **Linux 或 Windows**（本版本按这两个平台设计；macOS 未作为目标平台验证）。下面要求针对服务器 B，与客户端平台无关。
- 已配置好的 SSH 登录（**密钥登录、非交互**；不支持密码登录），你可以在 `~/.ssh/config` 里定义一个 `Host` 别名，或直接填写 IP/端口/私钥路径。
- 首次连接不要求服务器 PATH 中已有 Node.js。客户端会在 SSH 探测阶段按固定版本下载并校验 ACP Remote 托管 Node.js 到 `~/.acp-remote/runtimes/node/`。若网络策略阻止下载，也可以预先提供 Node.js **>= 18**。
- `sshfs` 与 `/dev/fuse`，用于把电脑 A 的工作区挂载到 B（仅“文件 A + 允许 B 环境”的会话需要；**仅 Linux 客户端可用**，Windows 客户端不支持共享挂载）。
- **服务器 B 本身要求是 Linux**；本版本不支持 Windows 服务器。
- Harness 条目全部由插件市场提供（Host 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`）。在客户端的「设置 → 插件 → 插件市场」安装并启用对应官方插件后，条目才会出现。官方插件可以选择 ACP Remote 托管运行环境，客户端会将 CLI 安装到服务器的 `~/.acp-remote/harness-tools/`，并把每个模型 Profile 的配置隔离到 `~/.acp-remote/profiles/`。兼容模式下仍可使用服务器 PATH 中的命令。新版还可在插件的「Harness 设置」里查看目标 Host 的检测状态、一键安装 npm 分发的 CLI/ACP 适配器，并按 Host 选择运行环境、覆盖启动命令、参数与环境变量（见 [docs/plugins.md](plugins.md) §4.12）：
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
  - 适配器型插件 Harness：无需在服务器上单独安装，适配器文件由客户端在 `hello` 后通过 `harness.sync` 部署到服务器的 `~/.acp-remote/harness-connections/host-<随机串>/plugin-harnesses/<pluginId>/`，由服务器上的 Node 运行（Host 不会执行 `npm install`）；命令型插件 Harness（如上述 16 个官方 Harness 插件）在 `managed` 模式下由客户端安装并维护对应 CLI，在 `system` 模式下仍需服务器上能运行其 `command`。
- **DSH 的 API 密钥**：Harness 进程继承远程 SSH 会话的环境。如果 `dsh` 在你的服务器上需要 `DEEPSEEK_API_KEY`，把它放到服务器的 `~/.acp-remote/env`（每行 `KEY=VALUE`，支持 `#` 注释和引号），例如：

  ```sh
  DEEPSEEK_API_KEY=sk-...
  ```

  该文件权限应为 `600`，Host 只在启动时加载。

## 插件安装与信任范围

适配器必须用 Host 的 Node 运行；启用带 Harness 的插件后，其描述符/适配器会同步到所有已连接的 Host，目前没有按插件选择 Host 的授权/白名单，也没有适配器签名或沙箱。命令型 Harness 的安装引导、安装（Host 0.6.0+ 的 `harness.install`，npm 到 `~/.acp-remote/harness-tools/`）与按 Host 的启动设置由核心统一渲染。首次连接本机 Host 时，市场里声明了检测命令的官方 Harness 插件会自动安装；本机命令已存在但插件所需的 npm CLI/ACP 适配器缺失时，应用会自动调用 `harness.install`（默认 24 小时内不重复尝试失败的安装）。这会执行 npm 包内安装脚本并运行第三方代码，请只配置信任的插件市场。Cursor/Kiro 等没有 npm 一键安装的 Harness 仍需按文档手动安装或填写完整命令路径；安装的 npm 包不会自动清理。仅 A 的隐藏效果由插件的 `onlyA` 策略负责，Host 无法验证。旧 Host（`0.5.0` 之前）不是 Harness 同步的兼容目标，同步失败会记录到 `harnessSyncError`；不支持 `harness.install` 的 Host 只隐藏一键安装按钮，仍可手动安装并填写命令路径。

[会话恢复与切换 Host](sessions.md) · [Windows 排错](windows.md)
