# 架构与代码导航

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
4. `session.create` 启动 Harness（如 `dsh --profile acp`），并转发标准 ACP 的 `initialize`、`session/new`、`session/prompt`、`session/continue`（Host 按 Harness 原生继续能力发送空 `prompt: []` 或隐藏继续指令）、`session/update`、`session/request_permission`、`elicitation/create`（form）、`session/cancel`，以及 `$/cancel_request`。
5. 文件在 A 时，客户端通过 SSH `-R` 把 B 的临时端口转发到 A 的 sshd，Host 在 B 上 `sshfs` 挂载 A 的工作区；文件不在 A 时不挂载。

> 本分支把协议升级到 **v2**：`hello` 结果新增 `protocol: 2` 和 `capabilities`（`localExec`、`clientBridge`、`processTreeKill`、`mount`、`harnessInstall`、`sessionContinue`、`workspaceGit`、`workspaceGitRefs`、`workspaceGitTurns`、`workspaceGitLocations`）；Host `0.5.0` 提供 `harness.sync` 方法用于插件 Harness/适配器同步（控制器在 `hello` 后总是调用，不再通过 `capabilities.harnessSync` 门控；0.4.0 的 `harnessSync` 能力位已在 0.5.0 移除）；Host `0.6.0` 新增 `harness.install`，用于按用户操作安装 npm 分发的 Harness 依赖；Host `0.7.0` 新增 `session.continue`，用于继续模型被打断的工作（不新增用户消息）并在客户端声明支持时转发 ACP 标准压缩通知；Host `0.8.0` 新增只读 `workspace.gitLocations`（有界多仓库/链接工作树发现）与 `workspace.gitStatus` / `workspace.gitLog` / `workspace.gitShow` / `workspace.gitDiff`（Beta13 实验性 Git 视图），以及第二阶段的 `workspace.gitRefs` 与 `workspace.gitTurnBegin` / `workspace.gitTurnFinish` / `workspace.gitTurnDiscard`（引用过滤与回合工作区快照）；多仓库回合对每个发现位置分别快照并聚合本轮改动（sidecar v2 保留逐仓库明细，单仓库与旧记录兼容）。客户端在 `hello` 里发送 `clientCapabilities`；旧 Host（无这些字段）按 legacy 兼容处理。完整的消息格式、方法清单、能力字段与兼容规则见 [docs/protocol.md](../docs/protocol.md)。

上面这条纵向主线之外，还有局域网对等协同 MVP（见 [docs/peer-collaboration.md](../docs/peer-collaboration.md)）；但**没有公网中继、多主机 fabric、会话移交/接管、文件同步、mDNS 或 TLS 证书**，对等协同支持对称双工但只按单对 peer 场景设计（真机验证记录与未覆盖项见 [docs/peer-collaboration.md](../docs/peer-collaboration.md) §10.4）。除此之外，没有自研 FUSE、没有数据库。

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
| `electron/lib/workspace-files.mjs` / `electron/lib/git.mjs` | 工作区文件预览与 Beta13 实验性只读 Git 查询/多仓库位置发现/回合工作区快照（固定 argv、无 shell、输出上限、路径/哈希/引用/`locationId` 校验、发现扫描深度/数量/时间预算与真实路径包含、临时索引/对象目录隔离与多位置快照聚合） |
| `electron/lib/issue-queue.mjs` / `scripts/issue-queue.mjs` | 本地内置 Issue 队列（Beta13 实验）：离线 JSON 存储与备份/审计日志、跨进程锁、智能体 actor ID、多对多指派、指纹去重、状态机与 CLI/导出；后续供迭代编排器复用 |
| `electron/lib/plugins.mjs` / `plugin-host.mjs` / `plugin-protocol.mjs` / `theme-protocol.mjs` / `plugin-market.mjs` | 最小插件系统：插件发现、启停、扩展宿主进程、设置页/面板/侧栏与密钥调用、插件贡献 Harness 的归一化与密钥解析、主题贡献与 token 白名单、插件市场下载与更新 |
| `electron/lib/peer/` | 局域网对等协同（对称双工）：设备身份/加密帧（`peer-protocol.mjs`）、UDP 发现（`peer-discovery.mjs`）、配对与加密监听（`peer-gateway.mjs`）、连接端（`peer-client.mjs`）、信任与设置存储（`peer-store.mjs`）、请求处理/镜像同步/两方向状态（`peer-controller.mjs`） |
| `scripts/sync-codex-models.mjs` | 在运行 codex-acp 的服务器上从 `/v1/models` 生成 Codex 模型目录 |
| `scripts/build-apt-repo.sh` | 为单个 `.deb` 生成并签名 APT 仓库 tarball（release workflow 调用） |
| `scripts/after-pack.mjs` | electron-builder `afterPack` 钩子：把扩展宿主与共享 i18n/locale/协议模块复制到 `resources/plugin-host/`（不走 extraResources，避免被从 `app.asar` 中排除） |
| `scripts/check-asar-imports.mjs` | 打包产物校验（`pnpm check:package`）：检查 `app.asar` 内相对 import 无落空、外部资源齐全 |
| `electron/lib/automation.mjs` | 沙箱测试专用本地自动化桥：页面评估/状态/截图、原生对话框队列与响应、剪贴板、窗口控制、外壳动作记录 |
| `scripts/test-sandbox.mjs` / `scripts/sandbox-ctl.mjs` | 隔离沙箱启动器与命令行/脚本控制端：随机调试端口、本地市场、原生弹窗应答与用户视角验收命令 |
| `scripts/peer-demo.mjs` | 局域网对等协同的一键手动演示（两台对称的模拟电脑：两个真实 Controller + 本地 Host + mock Harness + 回环 TCP/UDP，双向自动连接、同步、按方向断开/重连与取消配对） |
| `deploy/acp-remote-downloads/` | 下载站同步服务：镜像 GitHub Releases、切换 stable/beta 链接、发布 APT 仓库与签名公钥 |
| `signing/` | 发布公钥、指纹、下载物与 APT 仓库的签名验证说明 |
| `LICENSE` / `LICENSE-FAQ.md` / `COMMERCIAL.md` | 非商业学习许可、非约束性 FAQ、商业与组织使用入口 |
| `CONTRIBUTING.md` / `CLA.md` / `CLA-SIGNED.md` | PR 流程、贡献者许可协议与签署记录 |
| `THIRD-PARTY-NOTICES.md` / `scripts/generate-third-party-notices.mjs` | 第三方组件许可与版权清单及其生成脚本 |
| `docs/protocol.md` | 客户端 ↔ Host 协议（v2，Host 0.8.0）：分帧、消息、方法、能力协商、插件 Harness 同步、`harness.install`、`session.continue`、压缩通知、只读 Git 方法与兼容规则 |
| `docs/git-graph.md` | Git 图（Beta13 实验）：右侧预览侧栏标签栏/面包屑布局与表面 token、多仓库工作区发现与仓库视图、只读范围、A/B 数据源、数据格式、边界情况与验证 |
| `docs/autonomous-iteration.md` | 自主迭代闭环（Beta13 实验阶段三设计草案）：任意 A 侧本地项目、本地 Issue/CR 队列与 GitHub 适配、独立 Fixer、自动合并/人工审批、测试与沙箱 QA、任务拆分 |
| `docs/local-issue-queue.md` | 本地内置 Issue 队列（Beta13）：设计取舍、存储与并发、actor/工作流/去重、CLI 用法与 QA/迭代集成 |
| `docs/windows.md` | Windows 客户端安装/使用/限制/排错/验证清单 |
| `docs/peer-collaboration.md` | 局域网对等协同（对称双工）：架构、工作区/会话与两方向视图、配对与发现、`peerProtocol: 1`、权限与安全模型、限制、测试与后续路线 |
| `docs/windows-support-plan.md` | Windows 支持计划与本分支实施状态 |
| `docs/plugins.md` | 插件系统设计、Harness 插件与适配器包、主题插件与 token、插件市场草案与统一供应商管理调研 |
| `docs/qa-process.md` | 发布前用户视角验收流程：沙箱自动化、测试矩阵、并行子智能体、本地 Issue 队列上报（GitHub 可选镜像）、多对多修复委派与 CI 路线 |
| `docs/smartrouter.md` | SmartRouter 接入：`cf2.` Key、会话接入、协议映射、使用步骤与限制 |
| `src/` | React 界面（参考 Codeg 风格）；预览侧栏采用单行标签栏与面包屑，表面层次由从主题派生的语义 token（`--preview-canvas` / `--preview-chrome` / `--preview-breadcrumb`）控制，兼容浅色/深色与主题插件 |
| `tests/` | 回环 sshd + mock ACP 的纵向集成测试，以及单元测试（含 `platform`、`bridge-windows`、`host-platform`、`transport`） |

## 插件市场

应用不打包插件，Host 也不内置 Harness。独立仓库 `acp-remote-extensions` 维护插件源码与 `extension.hi55555.cn` 的静态市场。ACP Remote `0.1.0-beta.7` 对应的市场共 26 个插件。

- 16 个官方 Harness 插件提供 DSH、Codex、Claude、Antigravity、Gemini CLI、Qwen Code、Kimi CLI、OpenCode、Cursor CLI、GitHub Copilot CLI、Kiro CLI、Goose、Cline、Auggie CLI、Mistral Vibe 和 Factory Droid。可在「Harness 设置」中查看安装引导并按 Host 配置启动参数。
- 常用配色主题（Solarized、Catppuccin、Nord、Dracula、GitHub、Gruvbox、Tokyo Night、One Dark）、DSH 默认主题、Codex 默认主题、过年主题色与 SmartRouter 主题可随浅色/深色模式切换。
- 桌宠插件提供可拖动的小橘猫，并由会话回合状态驱动表情与气泡；定时任务插件提供持久化的 Automation tasks 页面（侧栏 + 任务管理面板），计划在 ACP Remote 运行期间触发。
- 会话自动标题、额度公社与 SmartRouter 接入。SmartRouter 0.7.0 需要 Beta.7 或更高版本，可在「新对话」表单选择项目。Linux 上不再在插件设置中展示全局远程控制；每个会话的「隔离运行」选项默认「隔离（仅 VPS）」，可选「完全放行（整个 Key）」。由于 SmartRouter 当前只支持 Key 级单目录放行，任一会话开启完全放行就会启动该 Key 的全局本机 SSH 通道，并持久化选择；插件重载或重启后会按会话选择恢复。使用前需在「项目」页通过行内「更换」/「选择」打开系统目录选择器绑定会话工作区，选项记录和通道状态保存在 `~/.acp-remote/smartrouter/isolation/`。

可信本地插件在独立扩展宿主运行，支持声明式设置页、插件面板、侧栏、密钥存储、Harness 与 ACP 适配器包同步、主题注册（`ctx.themes.register`）、桌宠注册（`ctx.pets.register`）、插件持久化存储（`ctx.storage`）、按模板创建/发送会话（`ctx.conversations.create/send`）以及通过临时 Harness 会话调用模型（`ctx.models.complete`）。连接方式插件化尚未实现。详见 [插件系统](../docs/plugins.md) 与 [SmartRouter](../docs/smartrouter.md)。
