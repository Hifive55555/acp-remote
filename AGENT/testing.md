# 测试与发布

## 测试

```sh
pnpm test
```

测试脚本通过 `tests/setup-env.mjs` 预加载固定 `ACP_REMOTE_LOCALE=zh-CN`（避免父环境变量覆盖 `tests/test.env`），并以 `--test-concurrency=4` 并行运行测试文件。排查单个文件时可先取消该环境变量或显式传入 `ACP_REMOTE_LOCALE=zh-CN` 再执行 `node --env-file=tests/test.env --test <file>`。

## 文档站

用户文档位于 `docs-site/`（VitePress），由 `.github/workflows/docs.yml` 构建并部署到 GitHub Pages（`https://hifive55555.github.io/acp-remote/`）。修改文档后本地检查：

```sh
cd docs-site
npm ci
npm run build
```

- `tests/vertical.test.mjs`：用临时 sshd（只监听 `127.0.0.1`，独立 `HOME`，不动个人 SSH 配置）连接、发现 mock Harness、创建会话、发送消息、审批工具权限、流式回复。
- `tests/questions.test.mjs`：ACP form 提问端到端（本机 Host + mock Harness）：`session.question` 转发、提交/跳过/取消、无效内容校验、`$/cancel_request` 收回卡片，以及旧客户端未声明 `elicitation.form` 时不下发提问。
- `tests/mount.test.mjs`：SFTP 专用密钥的生成与幂等授权；通过 `-R` 反向隧道从 B 访问 A 的 sshd。
- `tests/unit.test.mjs`：SSH 参数、`~/.ssh/config` 解析、DSH 配置选项归一化。
- `tests/speech.test.mjs`：Android 系统语音输入的桥接封装——草稿选区替换与边界、语言标签、中文错误文案、`acpSpeech` 回调与取消/监听器清理。Android smoke 是手动执行的 `scripts/android-smoke.mjs`（不在 `pnpm test` 内），通过模拟原生 `acpSpeech` 验证麦克风按钮插入草稿、停止、取消及不自动发送。
- `tests/platform.test.mjs`、`tests/bridge-windows.test.mjs`、`tests/host-platform.test.mjs`、`tests/transport.test.mjs`：Windows 平台语义（命令查找、`cmd.exe` 启动 `.cmd`/`.bat`、PowerShell 桥接、win32 路径边界、进程树终止、协议 v2 握手与共享挂载拦截）。在 Linux 上通过注入平台语义运行；真实 Windows 机器的人工验证清单见 [docs/windows.md](../docs/windows.md)。
- `tests/peer.test.mjs`：局域网对等协同端到端（回环 TCP/UDP，两个真实 `Controller` + 本地 Host + mock Harness）——单侧监听形态下的发现、6 位配对码配对、只读共享与历史镜像、可继续 + 审批委托（默认 owner，可切 peer）、离线缓存与取消配对；双方都监听时配对后两个方向自动连接并自动同步、镜像与本地历史一致；以及两方向独立性（只读只影响单方向、审批按方向生效、按方向断开/重连、手动暂停被尊重、任一侧取消配对双向清理）。`tests/peer-unit.test.mjs` 覆盖对等协议的加解密/签名/配对 proof、发现帧/目标选择/回环应答，以及 `PeerStore` 的监听即共享、`listen` 校验与旧 `role` 记录迁移。详见 [docs/peer-collaboration.md](../docs/peer-collaboration.md) §10。
- `tests/harness-plugins.test.mjs`：插件贡献 Harness 端到端——插件运行时与 API 校验、适配器路径/大小/SHA-256 校验、跨插件 `id`/`kind` 冲突与全局上限、本机与回环 sshd 远端 `harness.sync` 部署/使用/停用清理、同一 HOME 下多连接隔离、注册表和适配器损坏后自动恢复、onlyA 策略与 `$HOME` 展开、插件密钥映射为会话环境变量。
- `tests/harness-setup.test.mjs`：Harness 安装引导与启动设置——`setup` 元数据校验（含 `minVersion`）、核心注入的「Harness 设置」页、Host 离线/缺失/就绪状态、命令/附加参数/环境变量按 Host 覆盖与 `state.json` 持久化、同步失败回滚，以及通过假 npm 的 `harness.install` 一键安装与托管 PATH 发现。
- `tests/harness-auth-settings.test.mjs`：Harness 设置页引导式认证——`setup.auth` 元数据校验（含 `loopback`/`needsInput` 与浏览器/设备码登录方式）、API Key 表单保存/移除与 env 注入、登录任务输出/URL 动作/设备码解析与一键复制/验证码回填/取消、浏览器回环登录与远程 Host 临时 SSH 本地回调端口转发（本地回调端口不可用时提示回退设备码）、`needsInput` 控制的手动输入表单，以及 Host `harnessAuth` 能力门控与失败状态；真实浏览器授权与设备码回退的 Live Smoke 提示见下方。
- `tests/harness-profile-seed.test.mjs`、`tests/host-auth.test.mjs`：Host 隔离 Profile 的 Codex/DSH 非凭据配置播种，以及 Host `harness.auth`/`authInput`/`authCancel` 流式输出、ANSI 清理、密钥脱敏、stdin、取消、失败与 Profile 环境。
- `tests/host-credential-scope.test.mjs`：Host 共享凭据作用域——`~/.acp-remote/credentials/<digest>/`（0700）与 Codex `auth.json` / DSH `.credentials.yaml` canonical（0600）的创建和权限；每个隔离 Profile 的凭据路径链接到 canonical（符号链接优先，无法创建时回退独立 copy；不使用硬链接），canonical 更新后原子替换并重链同作用域所有 Profile；按 mtime 从已有 canonical、Host 用户 `~/.codex`/`~/.dsh` 与旧 Profile 普通凭据文件首次播种和迁移（同 mtime 保留已有 canonical、内容相同不重写）；已初始化作用域登出清空后不从旧 Host 文件复活；登录/API Key provision 成功后同步到 canonical 并链接同作用域 Profile；登出（`harness.auth` 退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）清空 canonical 并移除同作用域所有 Profile 凭据；显式 `CODEX_HOME`/`DSH_HOME` 不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。
- `tests/codex-credential-scope.test.mjs`：Codex 凭据作用域专用流程——登录/provision 写入的 `auth.json` 同步回 canonical、新建模型路由 Profile 复用最新登录而不从过期 Host 文件播种、会话内 `/logout` 与令牌失效自动 logout 清理同作用域、旧 Profile 迁移，以及「Harness 登录 + 新会话/切换模型后发送消息」的模拟闭环（登录后新建会话或切换模型创建的新路由 Profile 可正常发送消息，登出后发送返回认证错误与可读修正提示）。
- `tests/host-selection-memory.test.mjs`：新建会话与 Harness 设置页共享并持久化上次选择的 Host。
- `tests/config-options.test.mjs`、`tests/model-capabilities.test.mjs`：共享 ACP 配置项识别（模型/思考强度）、模型级输入模态元数据归一化、有效附件能力计算、推理强度随模型切换同步、附件按模型校验（Controller + Host）以及刷新目录时按元数据变化重连。
- `tests/harness-auto-setup.test.mjs`：本机自动引导与插件升级自动更新适配器——市场 `detection` 归一化、命令扫描、自动安装对应插件与缺失 ACP 适配器、Harness 版本检查（`minVersion`/带版本包要求）、插件升级时刷新过期或未固定版本的 ACP 适配器、重复运行不重复安装。
- `tests/harness-install-host.test.mjs`：直接启动 Host 子进程验证 `harness.install` 参数校验、假 npm 安装到 `~/.acp-remote/harness-tools/`、托管 PATH 前插、版本探测、失败输出截断/脱敏与新建目录清理。
- `tests/harness-market.test.mjs`：官方 Harness 插件（`official.harness-*`，见 [docs/plugins.md](../docs/plugins.md) §4.11）的市场端到端——从已构建的 `acp-remote-extensions` 市场解析并本地托管、`0.1.0-beta.2` 下安装/启用/贡献 Harness 元数据、本机 Host 发现 `source: "plugin"` 的 Harness、`0.1.0-beta.1` 下标记不兼容并拒绝安装；市场构建缺失时跳过。
- `tests/dsh-bridge.test.mjs`：DSH 内置增强 ACP 桥端到端（需要本机 `dsh`，缺失时跳过）——通过临时 `DSH_HOME` 与本地 mock OpenAI 兼容模型服务，验证斜杠命令（`/permission` 等）不经过模型直接执行、`permission` configOption 切换、子智能体过程折叠到父工具卡并在结束时携带子输出、`/compact` 的结构化压缩通知（`_meta["acp-remote.compaction"]`）以及失败请求与断线回合的上游继续（空提示词重试）；覆盖 `official.harness-dsh` 随插件打包的 `adapter.mjs`/`bridge.mjs`。
- `tests/themes.test.mjs`：主题插件支持——主题贡献校验、渲染层主题包收集与浅色/深色变体选择、token 白名单、根元素 CSS 变量写入与清除；`tests/plugins.test.mjs` 验证主题贡献进入插件列表、无效主题数据使插件加载失败。
- `tests/transcript-scroll.test.mjs`：会话流式跟随滚动与初始定位——判断用户向上滚动优先于持续续期的程序化滚动窗口，避免展开思考后想上滑却被拉回底部；验证打开会话时在排版、字体和图片稳定期间保持贴底，用户离开底部或会话结束后禁用自动吸附。`tests/turn-picker.test.mjs` 覆盖按轮次列表的用户消息提取（过滤附件行）、搜索过滤（不区分大小写并保持顺序）、焦点向外亮度递减、滚轮步进（单格一个轮次、快速/大增量多个轮次、慢速触控板累计）、滚动居中焦点判断和浮层边界定位；`tests/session-todo.test.mjs` 覆盖从消息计划块提取会话 TODO 列表（最新计划、空计划清空、进度统计）、默认折叠以及每个会话（区分本机/共享）的展开/收起状态缓存与损坏存储回退；`tests/sidebar-state.test.mjs` 覆盖收起工作区后重置会话展开数及状态持久化。
- `tests/tutorial.test.mjs`：首次引导资格、本地标记、教程目录与专题切换、进度恢复/完成逻辑（含 SSR store 渲染）。界面高亮位置、点击目标推进、Esc 退出及弹窗内滚动仍需按手动清单检查。
- `tests/shortcuts.test.mjs`：快捷键纯逻辑——默认绑定无冲突/无保留键、组合键解析与平台显示、物理键事件规范化、输入法与 AltGraph 忽略、保留键（含与主进程缩放判定交叉检查）、冲突校验、覆盖配置读写与损坏数据回退、单条/全部重置、可编辑目标判断及中英文目录。界面交互按 [快捷键研究草案](../docs/keyboard-shortcuts-plan.md) 的手动清单检查（录制 Esc 不关闭设置弹窗、输入框内触发、弹窗/菜单/遮罩拦截、重启持久化）。
- `tests/smartrouter.test.mjs`：SmartRouter 插件端到端——连接栏/多 Key 切换、会话镜像与新建、模型/思考强度等会话选项、隔离运行选项在适配器重启后的持久化、额度面板与刷新、旧版本从「新对话」创建的会话按原生会话 ID 收编并保留工作区/标题、删除关联会话后归档网关会话且不再复活，以及从构建市场安装（0.7.0）。`tests/smartrouter-plugin-extra.test.mjs` 覆盖 0.7.0 插件功能：选中会话 `selectedHarness` 下的侧栏卡片/额度面板/项目设置目标、标题栏 `headerActions`、`new-session` 表单来源（选连接/对话类型/项目、创建项目并开会话、统一底部提交）、`projects` 设置页逐行显示项目和工作区并通过行内目录选择动作绑定本机文件夹（Linux 写 `linux-folders.json`、Windows 路径写网关）、按会话隔离运行选项的 Key 级聚合与插件重载后的恢复、重命名回写、回合结束后自动同步历史、移除连接、`TodoWrite`/`text.compact`/附件名历史导入。`tests/smartrouter-adapter-extra.test.mjs` 覆盖适配器能力：`AskUserQuestion` → 提问表单、`ExitPlanMode` 计划审批、普通 permission 带 `updatedInput`、`TodoWrite` → 任务计划、`usage_update`、`availableCommands`、附件上传与首次派发/重连的回合结束判定；SmartRouter Harness 由插件贡献，不再写 `~/.acp-remote/harnesses.json`。
- `tests/plugin-sidebar-refresh.test.mjs`：插件侧栏卡片刷新逻辑——会话运行状态识别（`starting`/`running`）、回合结束时触发刷新、流式期间不重复触发与空输入安全。
- `tests/plugins.test.mjs` 的模型调用用例：插件通过 `ctx.models.complete` 启动临时 Harness 会话生成文本（默认使用会话当前模型，可指定模型），验证临时会话不进入会话列表、不向原会话追加消息，以及模型调用失败回落本地规则。
- `tests/plugins.test.mjs` 的插件市场批量更新用例：一键更新多个插件只重载扩展宿主一次，取消个别插件不触发额外重载，激活失败会回滚旧版本并统一再重载一次。
- `tests/plugin-dev.test.mjs`：内置插件开发工具包与"让 AI 帮我做插件"准备工作区——工具包结构/与 `acp-remote-extensions` 源码同步校验、安全解压、AGENTS.md/提示词、POSIX/Windows 包装脚本、托管 Node 回退、真实插件宿主 `check`/`dev` 断言（四个事件得到 2）、`open` 经 `ACP_REMOTE_APP` 传递目录。`tests/plugin-dev-ui.test.mjs` 覆盖开发者页按钮、IPC/preload/bridge 接线、新对话草稿预填与持久化、i18n 文案。
- `tests/issue-queue.test.mjs`：本地内置 Issue 队列——actor ID 规范化与默认目录、持久化/备份恢复/损坏报错、状态机与时间戳/历史/审计日志、多对多指派与 claim、指纹去重、筛选/统计/导出，以及 CLI 并发写入与死进程锁回收。
- `tests/git-workspace.test.mjs`：Beta13 实验性只读 Git 视图的后端与 Controller——`electron/lib/git.mjs` 与 Host 内联实现的固定 argv Git 查询、状态解析（分支跟踪/暂存/未暂存/重命名/未跟踪/冲突/分离 HEAD/空仓库/浅克隆/子目录工作区）、结构化提交图数据与分页、根提交/合并提交详情、各 scope diff、未跟踪合成 diff/二进制/补丁截断、路径与哈希注入拒绝、Host JSON-RPC `workspace.git*`、A 侧本地与 B 侧回环 sshd 远程 Controller、旧 Host `capabilities.workspaceGit` 降级、共享工作区提示及 IPC 校验（含 `workspaceGitLocations` 能力位与 `locationId` 参数）。详见 [docs/git-graph.md](../docs/git-graph.md)。
- `tests/git-locations.test.mjs`：多仓库工作区 Git 位置发现与切换——本地 `electron/lib/git.mjs` 与 Host `workspace.gitLocations` 的发现结果一致（单仓库/仓库子目录/链接工作树、父目录多仓库）；扫描边界（最大深度 3、最多约 32 个仓库/2000 个目录/5 秒截止与 `truncated`）、跳过隐藏/重型目录、已发现仓库不再下探（嵌套仓库/子模块不单列）、符号链接越界与循环跳过、裸仓库跳过；Controller 只按已发现位置解析 `locationId`（未知/跨工作区 id 拒绝）、接受跨平台远端绝对路径根、按有效位置根缓存与 `fresh` 刷新（位置缓存约 30 秒）；多仓库回合逐位置快照（16 个上限、并发 4、失败位置跳过）、聚合 `turnChanges` 与 sidecar v2 `locations` 明细、旧 sidecar（无 `locations`）兼容；旧 Host 缺少 `workspaceGitLocations` 时回退为工作区根单位置；Host RPC 与 IPC 校验。
- `tests/git-phase2.test.mjs`：Git 图第二阶段——`workspace.gitRefs` 与按分支/远程/标签过滤、所选引用内分页、非法引用拒绝；回合基线/结束工作区快照（既有未提交改动作为基线、新增/修改/删除、`additions/deletions`、不写入真实 index/对象库、无变化/丢弃/跨工作区 token 拒绝）；Controller 按来源+路径缓存状态/引用/日志并用 `fresh` 绕过、同工作区多会话共享；本地与远程 B 的回合完成 `turnChanges`、`git-turn-diffs` 持久化与重启恢复、删除会话清理、旧 Host `workspaceGitRefs`/`workspaceGitTurns` 能力降级；Host RPC 与 IPC 校验（含多仓库位置解析下的引用、缓存与快照回归）。
- `tests/git-graph.test.mjs`：Git 图前端与文档——lane 布局（线性/分支合并/octopus/分页前缀稳定）、更改分组与 diff 请求、日期与中英文标签、`groupTranscriptTurns` 对 `turnChanges` 的提取与过滤；中英文界面文案由 `tests/locale.test.mjs` 校验。
- `tests/tags-archive.test.mjs`：会话标签与归档的 Controller 生命周期——`system:archived` 播种/迁移与持久化、标签创建/更新/删除的重名/空白/系统标签保护与长度/颜色归一化、按会话设置标签、归档/取消归档（归档打系统标签、取消置顶、运行中拒绝、peer 会话拒绝）及 `conversation.tags.changed` 事件。
- `tests/locale-coverage.test.mjs`：`electron/lib` 与 `gateway/handlers.mjs` 中静态 `t("...")` 键的 zh-CN 目录覆盖检查、翻译占位符一致性及目录非空校验；`tests/locale.test.mjs` 保留 locale 选择、偏好与前后端翻译行为测试。
- `tests/host-mount.test.mjs`：Host `sftp.installKey` 成功路径（写入 0600 SFTP 专用密钥、重复安装替换）与 `mount.create` 参数校验/无 sshfs/假 sshfs 失败路径，不执行真实 FUSE 挂载。
- `tests/questions-logic.test.mjs`、`tests/renderer-logic.test.mjs`：渲染层纯逻辑——`src/lib/questions.ts` 表单 schema 归一化、初始草稿、提交内容构建与中英文校验；`src/lib/new-conversation.ts` 草稿 key/首条消息流程、`src/lib/preview.ts` 文件类型/语言/大小格式化、`src/lib/clipboard.ts` 剪贴板回退。
- `tests/gateway-local.test.mjs`：本机 Web/Android 网关桥——`createBridgeHandlers` 现有通道与错误包装、`serve()` HTTP/WS 安全边界（Host/Origin/路径/随机前缀/CSP/静态资源）、`local-client.js` 注入与 `acpBack` 返回键逻辑，以及 `relay.mjs` 路由/队列/TTL。
- `tests/check-asar.test.mjs`：`scripts/check-asar-imports.mjs` 的 asar 资源导入检查（合法/缺失/越界/未解析导入）与直接运行判断（含空格/Windows 路径语义）。
- `tests/plugin-secrets.test.mjs`、`tests/plugin-market-errors.test.mjs`：插件密钥存储（损坏恢复、校验、codec 加解密/失败回退、0600 权限、原型污染键）；插件市场索引/下载/校验和/大小限制与 tar 解包错误边界（pax/longname/越界/不支持类型/损坏/解压上限）。
- `tests/mock-agent-scenarios.test.mjs`：`tests/mock-acp-agent.mjs` 的 `minimal`、`auth-required`、`crash-on-prompt`、`disconnect-on-prompt`、`error-on-prompt` 场景在真实 Controller + 本地 Host 下的行为与持久化。

对等协同演示（无需真实 Harness，零第三方依赖；在临时目录用 mock Harness 模拟两台对称的电脑，覆盖双工自动连接/同步、按方向只读与审批、按方向断开/重连与取消配对）：

```sh
node scripts/peer-demo.mjs
```

真实 DSH 冒烟（可选，需要本地能跑 `dsh`，并且已构建扩展市场；构建缺失时该测试自动跳过）：

```sh
# 隔离 HOME：市场安装 DSH 插件 → 本机 Host → 真实 DSH 会话与仅 A 参数
node --test tests/harness-market.test.mjs
```

Harness 登录与凭据作用域 Live Smoke（可选，不进默认 CI）：

- 默认测试用 mock Harness / 本机 Host 覆盖「Harness 登录 + 新会话/切换模型后发送消息」的模拟闭环：先通过 `harness.auth` 完成一次引导式登录或 API Key provision，再新建会话或切换模型创建同一凭据作用域下的新路由 Profile，确认其凭据链接到同一个 canonical 并能发送消息；随后触发登出，确认 canonical 与同作用域 Profile 凭据被清理，后续发送返回认证错误与可读提示。
- 登录 UI 与回环隧道的自动化测试覆盖浏览器回环登录（本机自动回调与远程 Host 临时 SSH 本地回调端口转发）、回调端口不可用时回退设备码的提示、设备码验证码解析与复制动作；真实浏览器授权步骤仍需人工确认，可选 Live Smoke 建议对 Codex 分别验证本机浏览器登录、远程回调端口转发、回退设备码登录并复制验证码，以及授权完成后的凭据同步与登出清理。
- 真实 Harness Live Smoke 需要真实厂商 CLI、账号凭据和网络，建议在发布前以人工执行或通过 Secrets 注入凭据的独立工作流运行：对 Codex、DSH 分别完成真实登录（或 API Key provision）→ 新建会话 → 切换模型/新建路由 Profile → 发送消息 → 登出（含 Codex 会话内 `/logout`）→ 确认同作用域 Profile 凭据被清理且后续请求提示认证错误。凭据只从受控 Secret/环境注入，不写入仓库、CI 缓存或日志。
- Live Smoke 是可选的人工/秘密注入发布门禁建议，不加入默认 PR CI；默认 CI 不依赖厂商账号或真实模型调用，保持稳定与可重复。

## 发布前用户视角验收

推送 Beta13 及之后版本前，先用当前提交构建打包产物，再在隔离沙箱中从用户视角验收，而不是只依赖无界面单元测试。完整的验收矩阵、Issue 上报规范、多智能体多对多修复委派与 CI 固化路线见 [docs/qa-process.md](../docs/qa-process.md)。

- 沙箱入口：`node scripts/sandbox-ctl.mjs start --session <name> --artifact release/linux-unpacked/acp-remote --locale zh-CN`（无法直接运行 AppImage 的 NixOS/受限环境使用解包可执行文件；普通桌面可直接运行 `pnpm sandbox`）。
- 命令接口：`text`、`state`、`eval`、`click`、`click-text`、`fill`、`type`、`key`、`dialogs`、`respond`、`clipboard-read/write`、`window`、`shell` 等；原生选择器/确认弹窗通过待处理队列由命令应答，不需要截图点击。
- 并行验收：按用户旅程拆分子智能体，每个智能体使用独立会话名称与 `--actor agent:<代号>`；Beta13 起发现的问题默认用 `scripts/issue-queue.mjs create` 写入本地内置 Issue 队列（见 [docs/local-issue-queue.md](../docs/local-issue-queue.md)），需要对外协作时再镜像到 GitHub（标题带 `[Beta13][agent:<代号>]`）。
- 修复与发布门禁：负责人按模块/根因把一组 Issue 委派给新的修复子智能体（多对多），修复后重新构建并复验；全部审批无误后才推送标签、发布 Release、同步下载站并更新社区插件市场。
- 凭据相关改动除默认 CI 外，发布前建议按上面的 Live Smoke 对 Codex/DSH 真实登录、切换模型/新建 Profile 后发送消息及登出清理做一次人工或 Secrets 注入验收（可选，不进默认 CI）。

## 发布版本

- 只构建内测包时，在 GitHub Actions 中手动运行 Release，选择目标分支并留空 `tag`。工作流按触发时的提交构建 Windows、Linux 和 Android 安装包，保存在 Actions 的 Artifacts 中，不创建 GitHub Release，也不更新下载通道。公开仓库的构建产物不保密。填写已有标签会重新发布该版本。

- 推送到 `master` 或开 Pull Request 时，GitHub Actions 会在 Ubuntu 和 Windows 上运行类型检查、测试和前端构建（`.github/workflows/ci.yml`）。
- 发布流程：把 `package.json` 的 `version` 改成新版本、把 `android/AndroidManifest.xml` 的 `versionName` 同步为新版本并递增 `versionCode`，提交后打同名 tag 并推送，例如：

  ```sh
  git tag v0.1.0-beta.7
  git push origin v0.1.0-beta.7
  ```

  推送 tag 会触发 `.github/workflows/release.yml`：校验 tag 与 `package.json` 版本一致、运行测试、在 Windows 和 Linux 上分别构建 NSIS 安装包 / AppImage / deb、在 Linux 上构建 Android APK（使用 `ANDROID_TEST_KEYSTORE_BASE64` secret 恢复同一测试签名密钥），并自动创建 GitHub Release，上传桌面安装包、`acp-remote-<version>-android.apk`（及其 `.blockmap.json`）、自动更新所需的 `latest.yml` / `latest-linux.yml`、带 GPG 签名的 `SHA256SUMS.txt`、AppImage `.asc` 签名、APT 仓库 tarball 和发布公钥。版本号带 `-`（如 `-beta.1`）的 tag 会自动标记为预发布（prerelease）；正式版会同时生成 `stable` 和 `beta` 两个 APT 仓库，预发布版只生成 `beta`。
- **版本管理**：应用版本号以 `package.json` 的 `version` 为准，构建时写入安装包和 `app-update.yml`，发布 tag 必须与之一致（`v` 前缀）。目前没有自动递增版本号或自动生成变更日志的工具，发布前手动修改 `version`、提交、打 tag 并推送。版本号中是否带 `-` 决定应用使用 `beta` 还是 `stable` 更新通道。
- **应用内更新**：设置 → **关于与更新** 可查看当前版本、手动检查更新、下载并查看下载进度、立即重启安装。应用启动约 4 秒后也会自动检查更新服务器；发现新版本时仍会弹窗询问是否下载，下载完成后询问是否重启（选“稍后”会在下次退出应用时自动安装）。更新清单和安装包来自 `https://api.hi55555.cn/dl/acp-remote/<通道>/`，构建时 `publish` 配置为 generic provider；服务器上的 `acp-remote-downloads.timer` 每 5 分钟把 GitHub Release 的新产物同步到该目录。Windows 安装包和 Linux AppImage 支持自动更新；`.deb` 由系统包管理器升级，设置页会显示无法应用内更新的原因。设置环境变量 `ACP_REMOTE_DISABLE_UPDATER=1` 可关闭更新检查。
- **发布签名**：GPG 签名密钥只存在于 GitHub Actions Secret（`GPG_PRIVATE_KEY`、`GPG_PASSPHRASE`）和仓库外的离线备份中，公钥与验证方式见 [signing/README.md](../signing/README.md)。签名密钥丢失或过期时按该文件的轮换步骤处理。
- 当前构建未做 Windows 代码签名。

### Windows 和 Android 增量更新

- Windows 使用 electron-updater 的 NSIS 增量下载。客户端从当前用户的安装器缓存复制未变化的数据，并通过 HTTP Range 下载变化的部分。发布需保留安装器及其 `.exe.blockmap`。下载站还需让通道路径访问已镜像的旧块表。缺少本地安装器、块表不匹配或增量校验失败时，客户端自动下载全量安装器。
- Android 发布流程从最终签名的 APK 生成 `acp-remote-<version>-android.apk.blockmap.json`，并将它和版本化 APK 一起纳入 `SHA256SUMS.txt`。客户端读取设备上已安装的 APK，复用匹配的数据块并下载其余字节，最后校验重建文件的 SHA-256。完成后仍由系统安装器验证签名并安装。缺少块表、减量不足或增量下载失败时，自动下载全量 APK。客户端仍兼容读取旧版的 `ACP-Remote-Android.apk` 名称；旧版客户端需要先手动安装一次 Beta12（从旧的不带版本文件名迁移到版本化文件名），之后才能使用新命名和增量更新路径。
- 上线验证可选两份应用改动较小的相邻发行包。Windows 在同一账户安装旧版后通过设置下载新版，确认下载站对旧块表返回 200，对安装器的 Range 请求返回 206。Android 从带有增量更新代码的版本发起更新，确认 APK 请求使用 Range 并完成应用内安装。再单独模拟块表缺失或 Range 请求失败，确认全量回退仍可安装。
