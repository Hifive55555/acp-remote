# 发布前用户视角验收流程（沙箱 + 并行子智能体）

本文记录 Beta12 起采用的发布前验收策略。目标是在推送版本与更新社区插件市场之前，从真实用户路径发现体验问题，并用可复现的命令行/脚本操作而不是“截图后再猜测点击坐标”完成验收。Beta13 起问题默认进入[本地内置 Issue 队列](local-issue-queue.md)，GitHub Issues 作为可选的同步渠道保留；后续会逐步把这套流程固化为 CI 流水线。

## 核心原则

1. **先构建，再验收**：每次发布前先用当前提交构建安装包（Linux 沙箱使用 `release/linux-unpacked/acp-remote` 或 AppImage），确认被测对象与将发布的代码完全一致。
2. **沙箱隔离**：每个验收会话拥有独立的临时 `HOME`、XDG 目录、Electron 用户目录、本地市场服务和随机调试端口，不读写用户的真实配置与真实 Profile。
3. **命令优先、脚本可复用**：AI 和开发者通过 `scripts/sandbox-ctl.mjs` 的命令行接口或脚本驱动应用，直接读取 DOM、应用状态、剪贴板与原生事件，不依赖人工截图定位。
4. **原生能力可控**：测试沙箱中的打开文件/目录选择器、确认对话框与错误弹窗进入待处理队列，由命令或脚本给出响应；`openExternal`、`showItemInFolder` 等原生外壳操作也会被记录而不是真的弹出外部应用。
5. **并行体验验收**：推送前按用户旅程拆分多个验收方向，启动并行子智能体分别验收，每个智能体使用独立的会话名称。
6. **问题必须进入本地 Issue 队列（可选镜像 GitHub）**：所有缺陷、体验问题和改进建议由发现问题的一方以 `--actor agent:<代号>` 写入本地队列，写明复现步骤、预期/实际、证据与改进意见；队列按指纹自动去重，并记录每个操作者的智能体 ID。需要对外协作时再用 `export --format github` 或 `gh issue create` 镜像到 GitHub；无法用子智能体代号单独创建 GitHub 账号时，使用认证账号创建并在标题/正文保留智能体代号。
7. **多对多修复委派**：负责人验收 Issue 后，不按“一个 Issue 一个智能体”机械拆分，而是按模块、根因和依赖关系把一组 Issue 委派给新的修复子智能体；合并后必须重新验收并关闭。
8. **审批无误后才发布**：全部验收通过且没有阻塞性问题后，才推送代码和标签、等待 Release、同步下载站并更新社区插件市场。

## 沙箱与命令行工具

### 启动与停止

```sh
cd /home/hifive/Projects/acp-remote-workspace/acp-remote-integration-beta10/acp-remote

# 在用户命名空间受限的 NixOS / 沙箱终端中使用解包后的 Electron：
node scripts/sandbox-ctl.mjs start \
  --session qa-<agent> \
  --artifact release/linux-unpacked/acp-remote \
  --locale zh-CN

node scripts/sandbox-ctl.mjs --session qa-<agent> status
node scripts/sandbox-ctl.mjs --session qa-<agent> stop
```

如果环境允许直接运行 AppImage，可以省略 `--artifact`（默认使用当前版本的 `release/acp-remote-<version>-linux-x86_64.AppImage`）；也可以显式指定 `--artifact`。`--keep` 保留沙箱现场，`--locale en` 用于英文界面验收。`test-sandbox.mjs` 会为每个会话分配随机 CDP 端口和自动化端口，并把本地扩展市场挂到 `ACP_REMOTE_PLUGIN_MARKET_URL`。

每个验收智能体必须使用自己的 `--session` 名称（例如 `qa-chat`、`qa-plugins`），避免状态文件、端口和窗口互相覆盖。

需要真实对话/工具流但不想准备模型凭据时，可以先构造带模拟 Harness 插件的临时市场：

```sh
pnpm qa:mock-market --output /tmp/acp-qa-market/public
node scripts/sandbox-ctl.mjs start --session qa-chat \
  --artifact release/linux-unpacked/acp-remote \
  --market /tmp/acp-qa-market/public --locale zh-CN
```

随后在应用的「设置 → 插件 → 发现插件」安装 `Mock Harness（QA）`，或通过市场安装流程完成。该插件只在临时市场副本中存在，不影响官方市场。

### 命令接口

```sh
Q="node scripts/sandbox-ctl.mjs --session qa-<agent>"

$Q text                       # 读取当前页面文本
$Q state                      # 读取控制器渲染快照
$Q eval '...'                 # 在页面上执行 JavaScript
$Q click '<css selector>'     # 真实鼠标点击（CDP）
$Q click-text '新对话'         # 按可见文本点击
$Q fill '<selector>' '内容'   # 填入输入框并触发 input/change
$Q type '文本'                # 向当前焦点输入文本
$Q key 'Control+K'            # 发送真实按键
$Q wait 300
$Q wait-for '<selector>'
$Q wait-for-text '会话'
$Q dialogs                    # 查看待处理的原生对话框/错误弹窗
$Q respond <id> --path /tmp/workspace   # 回应目录/文件选择器
$Q respond <id> --button 1              # 回应确认对话框（0=取消，1=信任/确认）
$Q respond <id> --cancel
$Q clipboard-write '文本'
$Q clipboard-read
$Q window setSize 390 844
$Q window focus
$Q shell -- node /path/to/script.mjs
$Q screenshot /tmp/shot.png   # 仅作为视觉兜底；无合成器表面时可能超时
$Q logs 80
```

`shell` 命令运行在沙箱的隔离环境中，并把 `HOME`、XDG 目录、`ACP_REMOTE_QA_SESSION`、`ACP_REMOTE_AUTOMATION_URL`、`ACP_REMOTE_CDP_PORT`、`ACP_REMOTE_SANDBOX_ROOT` 传入子进程。脚本也可以通过 `scripts/sandbox-ctl.mjs` 导出的 `startSession` / `connectSession` / `stopSession` 直接复用同一套客户端 API。

### 原生弹窗与外部动作

沙箱内设置 `ACP_REMOTE_AUTOMATION_PORT` 时，`electron/lib/automation.mjs` 会在 `127.0.0.1` 上启动仅测试环境可用的自动化桥：

- `dialog.showOpenDialog` / `showSaveDialog` / `showMessageBox` 不再阻塞在真实系统窗口，而是进入待处理队列；`dialogs` 查看内容，`respond` 返回 `filePaths`、按钮序号或取消结果。
- `dialog.showErrorBox` 被记录为 `kind: "error"` 的待处理弹窗，可通过 `respond --cancel` 或 `respond <id>` 关闭记录。
- `shell.openExternal` / `shell.showItemInFolder` 被记录为事件，可用 `events` 查看，避免验收时真的打开浏览器或文件管理器。
- 剪贴板读写由 `clipboard-read` / `clipboard-write` 直接驱动，不依赖 xdotool/xclip。

如果某个系统弹窗来自应用之外的桌面环境，先确认它是否由我们的原生调用触发；由应用触发的弹窗应通过上述队列处理并记录到 Issue 中（包括弹窗文案、按钮和可点击性），而不是依赖截图点击。

## 用户视角测试矩阵

每个验收方向至少覆盖正常路径、空态、错误态、取消/返回路径和窄窗口布局：

1. **首次启动与本机 Host**：全新 HOME 启动、语言/主题初始状态、Host 自动连接、空态引导、跳过/完成引导、刷新检测。
2. **入门引导与 Harness 设置**：引导步骤、官方 Harness 插件安装、CLI/ACP 适配器检测与安装、运行时优先级（自动/系统 PATH/托管环境）、凭据与登录提示、错误恢复。
3. **对话核心**：新建对话与工作区选择器、模型与选项刷新、首条消息、流式回复、取消/继续、上下文压缩、Tool 卡片、todo 列表、回合操作（复制/Fork/用量/耗时）、轮次选择器搜索、Markdown/LaTeX 渲染、图片与附件上传及预览、通知。
4. **侧栏与会话管理**：新建/重命名/置顶/归档/删除、标签创建/编辑/筛选、归档视图、插件会话标记、搜索、窄屏折叠与移动布局。
5. **设置与个性化**：语言切换（中/英）、主题浅色/深色、字体、缩放快捷键、快捷键自定义与冲突、会话视图设置、网络代理、关于与更新状态。
6. **插件与连接**：插件市场列表/搜索/分类、安装/启用/停用/卸载确认弹窗、批量更新、SmartRouter/Quota Commons/自动标题/定时任务/桌宠、插件设置页与凭据表单、插件日志与错误提示。
7. **原生交互与弹性**：目录/文件选择器、插件确认弹窗、删除确认、复制到剪贴板、外链拦截记录、窗口缩放/最小尺寸、重启后状态保持、SIGINT 后沙箱清理。
8. **协同与移动端（按改动范围）**：配对弹窗、共享工作区与会话镜像、Android/移动布局与网关场景；可用双沙箱和回环地址验证，必要时配合 `scripts/android-smoke.mjs`。

## Harness 真实 Live Smoke（发布前可选门禁）

真实 Codex/DSH 登录与模型调用依赖厂商账号、网络和真实凭据。**默认 CI（推送与 PR）不运行 Live Smoke，也不依赖任何真实凭据**；它属于发布前的人工执行或通过 Secrets 注入凭据的门禁。默认测试继续用 mock Harness 覆盖「Harness 登录 + 新建会话/切换模型后发送消息」的模拟闭环。

涉及凭据作用域、Harness 登录/登出或模型路由的改动，发布前至少在沙箱或隔离 `HOME` 中对 Codex（并按改动范围扩展到 DSH）执行：

1. 在隔离 `HOME` 或临时沙箱中通过「Harness 设置」完成引导登录或保存 API Key，并确认 Harness 健康检查可用。
2. 新建会话并选择模型，发送一条最小消息（例如要求只回复短文本且不要修改文件），等待回合结束。
3. 切换模型或新建第二个路由 Profile 会话再发送一条最小消息，确认共享凭据作用域生效且不需要重复登录；按改动范围对 DSH 做同样验证。
4. 若改动涉及登出或凭据失效链路，再执行登出，确认同作用域 Profile 凭据被清理且后续请求提示需要认证。

Codex 0.4.1 起提供「ChatGPT 订阅登录（浏览器，推荐）」与「ChatGPT 订阅登录（设备码，备用）」，验收时额外检查：

- **浏览器登录**：在沙箱「Harness 设置」页选择浏览器登录，确认本机 Host 给出授权链接并在浏览器授权后自动回调完成登录（无需复制验证码）；远程 Host 场景确认临时 SSH 本地回调端口转发建立成功且回调后登录状态更新；本地回调端口不可用时确认界面提示改用设备码登录。
- **设备码登录（备用）**：确认该方式保留且可用，Host 输出验证链接和一次性验证码，客户端解析验证码并提供一键复制（与剪贴板内容一致）；在任意设备打开链接并输入验证码即可完成登录，不依赖浏览器或端口转发。
- **人工确认**：真实浏览器授权页面与账号登录步骤仍需人工确认，并记录是否因回调端口或端口转发不可用而回退设备码；登录成功后的凭据同步与登出清理仍按上方步骤 3、4 验证。

Codex 可直接调用仓库内的烟雾脚本，对已登录的隔离 Profile 走一遍最小 ACP 流程（`initialize` → `session/new` → 可选选模型 → `session/prompt` → `session/close`）：

```sh
node scripts/codex-live-smoke.mjs --codex-home <登录后的隔离 Profile 目录>
```

- 未传 `--codex-home` 时，脚本依次使用环境变量 `CODEX_HOME`、`ACP_REMOTE_CODEX_HOME`，再自动选择 `~/.acp-remote/profiles/*/auth.json` 中最新的可用 Profile；不会隐式读取或修改 `~/.codex`。`--codex-acp <path>` 指定真实 `codex-acp`（默认使用托管目录 `~/.acp-remote/harness-tools/official.harness-codex/codex/node_modules/.bin/codex-acp` 或 PATH），`--model <id>` 验证模型切换，`--timeout-ms` 控制总超时，`--json` 输出单行机器可读摘要。
- 失败时脚本非零退出，并提示重新登录或配置 API Key；摘要只包含 `status`、`sessionId`、`model`、`prompt`、`assistantTextTail`、`durationMs` 以及失败时的 `errorCode`/`errorMessage`，错误与日志中的 token/Key 会被脱敏，`auth.json` 内容不会被打印或保存。
- 每次执行在验收记录中写明：执行的命令（不含真实 Key/token）、输出摘要、失败截图或日志位置，以及是否因凭据失效需要重新登录。日志、截图和 Issue 证据不得包含 token、API Key 或 `auth.json` 内容。
- 该门禁需要真实账号/网络或 Secrets 注入，失败不计入默认 CI 阻断，但发布前必须确认通过；确实无法执行时，在发布说明或 Issue 中明确记录环境限制。

## 本地 Issue 队列（Beta13 起）

发布前验收统一使用本地队列，无需账号、可离线、并发安全。队列的存储格式、状态机、去重和 CLI 详见 [docs/local-issue-queue.md](local-issue-queue.md)。

```sh
# 所有验收智能体共享同一个队列目录，各自声明自己的代号
export ACP_REMOTE_ISSUE_QUEUE_DIR=/path/to/beta13-qa/issue-queue
cd /home/hifive/Projects/acp-remote-workspace/acp-remote-integration-beta10/acp-remote

# 验收智能体上报问题（--actor 或 ACP_REMOTE_AGENT_ID 只需二选一）
node scripts/issue-queue.mjs --actor agent:qa-chat create \
  --title "会话流式输出时切换会话会闪烁" \
  --severity major --area chat --kind bug \
  --body "Steps: ...\nActual: ...\nExpected: ...\nSuggested fix: ..." \
  --label beta13-qa \
  --evidence "command:node scripts/sandbox-ctl.mjs --session qa-chat text" \
  --fingerprint "qa:chat:switch-streaming-flicker"

node scripts/issue-queue.mjs list --status open
node scripts/issue-queue.mjs stats
node scripts/issue-queue.mjs show local-0001
```

每个智能体使用独立的 `--actor agent:<代号>`（或设置 `ACP_REMOTE_AGENT_ID=<代号>`），队列会把上报者、指派对象、评论者、每次状态变化写入 Issue 历史和 `events.jsonl`。同一问题重复上报由指纹合并到已有 Issue（追加证据/评论），不会产生重复条目。

## 问题上报模板

子智能体发现可复现问题时，使用 `scripts/issue-queue.mjs create` 写入本地队列（需要公开协作时再用 `export --format github` 或 `gh issue create --repo Hifive55555/acp-remote` 镜像到 GitHub）：

- 标题：`--title "<简短问题描述>"`（GitHub 镜像标题为 `[Beta13][agent:<代号>] <简短问题描述>`）
- 严重级别：`--severity blocker|major|minor|polish`
- 模块与类型：`--area <用户旅程或模块> --kind bug|enhancement|question`
- 标签：`--label beta13-qa`；缺陷可另加 `bug`，体验改进加 `enhancement`，无障碍问题加 `accessibility`
- 正文：
  - `Reporter: agent:<代号>`（CLI 自动记录，建议正文也写明）
  - `Steps:` 可复现的命令或操作步骤
  - `Actual:` 实际结果（附文本/状态/日志路径）
  - `Expected:` 预期结果
  - `Evidence:` 关键命令输出、日志行、截图路径（如有），用 `--evidence log:<内容>` / `--evidence command:<命令>` 记录
  - `Suggested fix:` 改进意见

同一次验收会话中无法稳定复现但值得记录的问题标为 `question`/`enhancement`，并在正文注明复现条件。不要直接修改仓库源码或提交修复；只负责发现、复现和上报。

## 多对多修复与复验

1. 负责人先用 `issue-queue.mjs list`/`stats` 查看队列，合并重复项并确认每个 Issue 的根因。
2. 按模块与根因把多个 Issue 组成修复包，用 `assign <id> --assignee agent:fixer-<模块>` 指派新的修复子智能体（多对多，一个智能体可以负责多个 Issue，一个跨模块 Issue 也可以由多个智能体协作）；修复智能体用 `claim <id>` 认领，提交修复后用 `fix <id> --note "<说明>"` 标记。
3. 修复提交后重新构建沙箱产物；原验收智能体或新的复验智能体使用同一份复现步骤回归，用 `verify <id> --note "<复验结果>"` 记录，再 `close <id>` 关闭；未通过则 `reopen` 或 `transition <id> in_progress`。
4. 阻塞性 Issue 必须全部关闭；轻微体验建议可保留在队列中跟踪进入后续版本，并在发布说明中注明。用 `export --format markdown` 归档验收报告。
5. 所有验收审批通过后，执行最终推送/Release/下载站同步/社区市场更新（Beta13 起社区市场中的 Harness 插件要求 `>=0.1.0-beta.13`）。

## 后续固化为 CI 的路线

- **阶段 1（当前）**：人工/子智能体按本文流程使用沙箱 CLI 与脚本验收，本地 Issue 队列作为质量门禁记录（GitHub 可选镜像）。
- **阶段 2**：把稳定的用户旅程脚本化，放入 `scripts/qa-*.mjs` 或 `tests/`，由 CI 在打包后对 `release/linux-unpacked` 运行无头沙箱验收；产物日志与失败截图归档。
- **阶段 3**：把原生弹窗协议、应用状态断言的稳定子集接入 GitHub Actions，按模块并行拆分 job；Windows/macOS 复用同一自动化桥。
- **阶段 4**：将本地 Issue 队列状态、发布门禁和社区插件市场部署纳入自动化发布流水线，形成“构建 → 并行体验验收 → 修复复验 → 发布 → 市场同步”的完整 CI/CD 流程。
