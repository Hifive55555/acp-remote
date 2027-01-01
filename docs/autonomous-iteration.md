# 自主迭代闭环（Beta13 实验，阶段三设计草案）

> **状态：阶段三设计草案；Beta13 已落地首个可运行切片——本地内置 Issue 队列**（`electron/lib/issue-queue.mjs`、`scripts/issue-queue.mjs`，设计见 [docs/local-issue-queue.md](local-issue-queue.md)）。本文把 Git 图第一、二阶段之后的“AI 自行迭代产品功能 + 测试 → 发现问题 → 提交 → 指派修复 → 合并”闭环拆成可实现的架构、边界和任务清单，先对齐方案，再进入编码。

## 1. 背景与已确认决策

现有仓库已经具备闭环所需的大部分基础：

- 会话/Harness：本机与远程 Host、多轮 ACP 会话、工具审批、继续/中断恢复、Fork、用量统计。
- Git 图（Beta13 实验第一、二阶段）：只读状态/历史/详情/diff、引用过滤、缓存，以及每轮开始时的工作区快照和精确的「本轮改动」。
- QA 沙箱：`scripts/test-sandbox.mjs`、`scripts/sandbox-ctl.mjs`、`electron/lib/automation.mjs`，以及 [docs/qa-process.md](qa-process.md) 中已经跑通的人工/子智能体验收、Issue 上报、修复委派与复验流程。
- 插件系统：定时任务、模型调用、插件存储与密钥，但插件宿主拿不到工作区/Git 写权限，不适合承担核心编排。

本阶段（阶段三）要提供核心的 **自主迭代编排器（Iteration Orchestrator）**。已确认的产品边界：

| 决策项 | 结论 |
| --- | --- |
| 项目范围 | 支持任意用户项目（不限于 ACP Remote 自身） |
| 工作区范围 | 第三阶段先只支持 **A 侧本地工作区**；B 侧远程工作区留到后期，届时通过 Host 能力位与写 RPC 扩展 |
| Issue / 变更请求 | 同时支持 **本地内置 Issue/变更请求队列** 与 **GitHub**；核心先本地优先，GitHub 作为可选适配器接入 |
| 修复角色 | 指派给**独立的 AI Fixer 角色**（新会话、独立上下文，不复用实现者会话） |
| 合并策略 | 同时支持**自动合并**与**人工审批**；按任务策略和风险条件决定走哪条路径 |
| 沙箱 QA | 必须加入验收门禁；ACP Remote 自身复用现有沙箱自动化，任意项目通过项目配置的 QA 脚本/可选沙箱包装器执行 |
| Git 写操作 | 不把零散写按钮加进 Git 图；写操作只作为迭代编排器的受控能力，发生在任务 worktree/分支内 |

### 1.1 本地队列与 GitHub 的取舍

两者都做，但职责不同：

| 维度 | 本地内置队列 | GitHub Issues / PR |
| --- | --- | --- |
| 可用性 | 任何本地 Git 项目、离线可用、无需账号 | 需要 GitHub 远程仓库与凭据/`gh` 登录 |
| 隐私 | 代码、测试输出与 Issue 默认留在本机 | Issue/PR 内容与日志会上传 GitHub |
| 协作与评审 | 单机单人；由应用内审批与 Review 角色承担 | 团队可见、可指派给人、PR 评审、分支保护、Actions checks |
| 自动化能力 | 状态完全由编排器控制，结构稳定 | 受 GitHub API 限流、权限范围、组织策略影响 |
| 合并 | 本地合并队列，直接操作 A 侧仓库 | 由 GitHub PR 合并（遵守分支保护与 checks） |

**建议：本地内置队列作为规范数据源（canonical），GitHub 作为可选适配器。**

- 本地 Issue 有稳定 ID（如 `local-<id>`），GitHub Issue 映射为 `github:<owner>/<repo>#<number>`；本地记录保存 `external` 映射、同步时间和远端更新时间。
- 默认每个项目选择 `issueTarget: "local" | "github" | "both"`：
  - `local`：离线/个人/非 GitHub 项目默认；
  - `github`：从 GitHub Issue 拉取需求、把失败上报为 GitHub Issue、自动创建 Draft PR；
  - `both`：本地为队列与重试状态来源，把选定 Issue 与变更请求镜像到 GitHub。
- 同步方向：本地编排器创建/更新的 Issue 可推送到 GitHub；GitHub 侧关闭/合并的状态与评论可回拉；字段冲突以“本机队列负责自动化状态，GitHub 负责协作讨论/评审”为原则，避免双向覆盖。
- 对任意项目，先向导选择目标；单元测试覆盖本地 provider 与 GitHub provider 的同一接口，便于比较实际体验后再决定默认推荐哪个。

### 1.2 非目标（阶段三第一版）

- 不支持 B 侧远程工作区的写操作、测试与合并（后期增加 Host 写能力）。
- 不在 Git 图里开放通用 stage/commit/checkout 按钮。
- 不自动执行生产部署、发布 tag、更新插件市场或强制推送。
- 不允许插件注入任意 UI 或直接执行 Git 写操作；连接器通过核心受控 API 扩展。
- 不在当前运行中的 ACP Remote 实例上原地自修改；自迭代必须走独立 worktree、构建产物和沙箱 QA。

## 2. 总体架构

```text
用户目标 / 本地或 GitHub Issue
        │
        ▼
Iteration Orchestrator（核心主进程）
  ├─ IterationStore        任务、运行记录、Issue、变更请求、审批、预算、审计
  ├─ WorktreeManager       A 侧本地：worktree/branch/commit/merge 队列（仓库级锁）
  ├─ RoleRunner            复用 Controller/Host 会话与 Harness 执行各角色回合
  ├─ TestRunner            项目测试配置：lint/typecheck/test/build
  ├─ SandboxQaRunner       沙箱 QA：通用命令/包装器 + ACP Remote 专用配方
  ├─ Locator/IssueQueue    失败指纹、去重、本地 Issue 队列
  ├─ ForgeAdapter          本地 provider / GitHub provider（Issue、PR、checks、merge）
  ├─ PolicyEngine          风险分级、权限、自动合并/人工审批、预算与熔断
  └─ ChangeRequest + MergeQueue
        │
        ▼
Renderer「迭代」页面：任务列表、时间线、diff、测试/QA 证据、Issue、审批与合并
```

核心原则：

1. **编排器在主进程内实现**，不是插件：它需要工作区/Git 写权限、会话与审批控制、长任务持久化和系统级沙箱能力。
2. **所有 Agent 代码修改发生在任务 worktree 中**，用户当前工作区在实现阶段不被触碰；只有最终合并（且工作区干净、满足策略）才更新基线分支。
3. **每轮工作可追溯**：角色会话、回合 ID、`turnChanges` 摘要、完整 diff、测试日志、QA 证据、Issue 与审批都挂到 `taskId`/`runId` 下。
4. **确定性步骤优先**：测试执行、Issue 指纹去重、合并队列、风险路径检查由代码完成；AI 只负责规划、实现、修复、审查和文字总结。

## 3. 数据模型与持久化

不引入数据库/原生依赖，延续仓库现有风格：状态目录下原子写入 JSON、运行日志 JSONL、产物文件分目录存放。默认位置：`<stateDir>/iteration/`。

### 3.1 IterationTask

```json
{
  "id": "itask_<uuid>",
  "version": 1,
  "title": "修复工作区文件预览的滚动问题",
  "goal": "用户输入的目标或 Issue 摘要",
  "workspacePath": "/abs/path/to/repo",
  "baseBranch": "main",
  "baseCommit": "<sha>",
  "taskBranch": "acp-iter/itask_<uuid>",
  "worktreePath": "<stateDir>/iteration/worktrees/<repoKey>/<taskId>",
  "status": "queued | planning | implementing | testing | triaging | fixing | verifying | reviewing | awaiting_approval | merging | done | failed | cancelled | paused",
  "stageAttempt": 1,
  "issueTarget": "local | github | both",
  "harnessId": "dsh",
  "harnessProfileId": null,
  "roleSettings": { "fixerHarnessId": null, "reviewerHarnessId": null },
  "testProfile": { "commands": ["..."], "baseline": "passed" },
  "qaProfile": { "kind": "command | acp-remote-sandbox", "steps": ["..."] },
  "mergePolicy": {
    "mode": "manual | auto-if-green",
    "method": "merge | squash | rebase",
    "protectedPaths": ["electron/main.mjs", "..."]
  },
  "budget": { "maxStageAttempts": 3, "maxMinutes": 45, "maxTokens": 300000 },
  "issueIds": ["local-..."],
  "changeRequestId": "cr_<uuid>",
  "createdAt": "...",
  "updatedAt": "..."
}
```

### 3.2 IterationRun / StageAttempt

每条任务保存追加式运行日志（JSONL）与最新的阶段状态，记录：

- `role`: `planner | implementer | tester | triager | fixer | reviewer | qa | merger`
- `stage`: 当前状态与尝试次数
- `conversationId`、`turnId`、`assistantMessageId`（复用现有会话，便于查看完整对话与申请审批）
- `startedAt` / `finishedAt` / `stopReason` / token/费用
- `git`: 回合前后 commit、worktree 状态、`turnChanges` 摘要、变更文件与补丁（可复用 Git 读服务）
- `testResults` / `qaResults`：见 §5
- `issueIds`、`verdict`、`errors`

### 3.3 TaskIssue（本地 Issue 队列）

> Beta13 实验已实现本地队列第一版（`electron/lib/issue-queue.mjs` + `scripts/issue-queue.mjs`），字段与流程见 [docs/local-issue-queue.md](local-issue-queue.md)。当前实现使用 `id: "local-<四位序号>"`、`assignees: []` 多对多指派、`links`、`history` 与 `events.jsonl` 审计；`taskId`/`external` 等编排器字段在后续阶段接入。

```json
{
  "id": "local-<uuid>",
  "version": 1,
  "taskId": "itask_...",
  "title": "单元测试失败：GitPanel 渲染崩溃",
  "body": "预期/实际/复现步骤/日志摘要",
  "status": "open | in_progress | fixed | verified | closed | duplicate",
  "severity": "blocker | major | minor | polish",
  "area": "git-panel",
  "kind": "bug | enhancement | question",
  "fingerprint": "test:unit::GitPanel.test.tsx::renders commits::<error-hash>",
  "source": "test | qa | reviewer | user",
  "reporter": "agent:tester | agent:reviewer | human",
  "assignee": "agent:fixer | human | null",
  "evidence": { "logs": ["..."], "screenshots": ["..."], "diff": "..." },
  "external": { "provider": "github", "owner": "org", "repo": "proj", "number": 42 },
  "createdAt": "...",
  "updatedAt": "..."
}
```

- 指纹由测试命令、失败用例/步骤、错误签名、相关路径规范化后哈希得到；相同指纹的重复失败合并到已有 Issue，追加评论/证据，不创建重复 Issue。
- 本地状态同时由编排器与用户操作推进：`open → in_progress（指派 Fixer）→ fixed（修复后测试通过）→ verified（Reviewer/QA 复验）→ closed`。
- 删除任务时保留或清理 Issue 由用户选择；默认保留已关闭 Issue 记录以便追溯。

### 3.4 ChangeRequest（变更请求）

```json
{
  "id": "cr_<uuid>",
  "taskId": "itask_...",
  "title": "修复工作区文件预览滚动问题",
  "body": "关联 Issue、变更摘要、测试与 QA 结果、风险提示",
  "baseBranch": "main",
  "headBranch": "acp-iter/itask_...",
  "commits": [{ "sha": "...", "subject": "..." }],
  "files": [{ "path": "...", "status": "M", "additions": 10, "deletions": 2 }],
  "checks": { "tests": "passed", "qa": "passed", "review": "approved" },
  "risk": { "level": "low | medium | high", "reasons": ["protected path: ..."] },
  "status": "draft | open | approved | merged | rejected",
  "approvals": [{ "by": "human | reviewer-agent", "at": "...", "decision": "approve | reject", "note": "..." }],
  "external": { "provider": "github", "owner": "org", "repo": "proj", "number": 17 },
  "createdAt": "...",
  "updatedAt": "..."
}
```

## 4. 角色与闭环状态机

### 4.1 阶段流程

```text
queued
  → preflight（仓库/基线检查、基线测试）
  → planning（Planner）
  → implementing（Implementer）
  → testing（TestRunner）
      ├─ 失败 → triaging → 创建/合并 Issue → fixing（独立 Fixer 角色）→ verifying（重测）↺
      └─ 通过 → qa（SandboxQaRunner）
  → qa（SandboxQaRunner）
      └─ 失败 → 同上（生成 QA Issue 并进入 Fixer/验证循环）
  → reviewing（Reviewer）
      ├─ 请求修改 → fixing ↺
      └─ 通过 → awaiting_approval / auto-merge
  → merging（MergeQueue）
  → post_merge_check（可选/按策略）
  → done
```

- 每个回环受 `maxStageAttempts`、总时长、token 预算和最大修复轮次约束；超限进入 `failed` 或 `awaiting_approval`（等待用户决定继续/终止），不允许无限循环。
- 任务可随时 `pause` / `cancel`；重启应用后，未完成的运行转为 `paused`/`interrupted`，由用户或策略选择恢复，不静默丢失状态。
- 同一仓库同时只允许一个“修改/合并类”任务（仓库级锁）；其他任务排队。不同仓库可并行。

### 4.2 角色定义

| 角色 | 独立性 | 职责 | 约束 |
| --- | --- | --- | --- |
| Planner | 新会话 | 阅读仓库与目标，输出实现计划、验收标准、测试/QA 建议 | 不修改仓库；输出解析为结构化计划，失败则重试一次或转人工 |
| Implementer | 新会话 | 在任务 worktree 内实现需求与新增测试 | 只能改 worktree；禁止触碰基线分支；每轮改动记录 `turnChanges` |
| TestRunner | 确定性代码 | 执行项目 test profile，收集退出码、日志、耗时、产物 | 不调用 AI；输出结构化结果；基线预检结果单独保存 |
| Triager | 确定性 + 可选 AI 摘要 | 归一化失败、计算指纹、去重、生成 Issue 描述与证据 | 相同指纹合并；日志截断与敏感信息脱敏 |
| Fixer | **独立新会话（另一个 AI 角色）** | 根据 Issue、失败日志、当前 diff 与验收标准修复问题，必要时补充回归测试 | 不复用 Implementer 会话；不得读取/修改测试完整性守卫禁止的内容；修改测试必须走标记与审批 |
| Reviewer | 新会话 | 审查 diff、测试完整性、验收标准、安全/风险路径，输出结构化 verdict | 只读审查；`approve` / `changes_requested`；可创建 Issue |
| QA Runner | 确定性代码 | 运行沙箱 QA 配方，产出证据与通过/失败 | 失败同样生成 Issue 并进入修复循环 |
| Merger | 确定性代码 | 合并队列、冲突处理、风险检查、人工审批门、Git 合并/PR 合并 | 只接受通过所有门禁且策略允许的变更请求 |

### 4.3 会话复用与隔离

- 每个角色尝试创建一个带 `iterationTaskId` / `iterationRole` 元数据的内部会话（或使用现有会话创建流程并标记），工作目录为该任务的 worktree；历史记录、工具审批与 token 用量仍由现有 Controller 管理。
- 角色会话不出现在普通聊天列表，或仅在任务详情中展示；任务详情可点击打开对应会话/回合，复用现有消息流与「本轮改动」查看能力。
- **权限策略**：编排器消费工具的权限请求：
  - 允许：worktree 内读写、项目 test/QA 配置中列出的命令、常规只读检查；
  - 需审批/升级：worktree 外路径、网络访问（除非测试/QA 步骤声明）、删除类命令、依赖安装、Git 网络操作、修改测试文件、写入受保护路径；
  - 始终拒绝：强制推送、访问宿主密钥/配置、写入任务工作区之外的仓库、修改当前运行中的应用状态。
  - 权限模式依赖 Harness 能发出 ACP 工具权限请求；对自动放行全部工具的 Harness 配置给出明确警告，并记录所有工具调用用于事后审计。

## 5. 测试与沙箱 QA

### 5.1 项目配置

项目级配置来自两份来源（后者覆盖前者）：

1. 仓库内可选的 `.acp-remote/iteration.json`（可随代码版本化，方便团队共享）；
2. ACP Remote 本地状态目录中按工作区保存的覆盖设置（避免为了配置而修改用户仓库）。

配置示例：

```json
{
  "version": 1,
  "baseBranch": "main",
  "mergeMethod": "squash",
  "test": [
    { "id": "typecheck", "command": ["pnpm", "typecheck"], "timeoutSec": 300 },
    { "id": "unit", "command": ["pnpm", "test"], "timeoutSec": 600 }
  ],
  "qa": {
    "kind": "command",
    "steps": [
      {
        "id": "smoke",
        "command": ["node", "scripts/qa-smoke.mjs"],
        "timeoutSec": 600,
        "isolated": true
      }
    ]
  },
  "protectedPaths": ["electron/main.mjs", ".github/workflows/**"],
  "budget": { "maxStageAttempts": 3, "maxMinutes": 45 }
}
```

- 命令以 argv 数组存储、直接 `spawn`，默认不经过 shell；`cwd` 为任务 worktree。
- `isolated: true` 的命令注入临时 `HOME` / XDG / 数据目录和产物目录变量（`ACP_ITERATION_ARTIFACTS_DIR` 等），避免污染用户真实环境。
- **基线预检**：开始实现前先运行 test profile（可选 QA 基线），记录已有失败；基线不通过时不允许自动合并，Issue 标记为“基线既有”或阻止启动。
- 测试/QA 结果统一结构：
  `{ id, kind, command, exitCode, signal, timedOut, durationMs, status, stdoutTail, stderrTail, artifacts[] }`，日志尾部截断后保存，完整日志落盘到产物目录。

### 5.2 沙箱 QA

“沙箱 QA”分两层实现：

1. **ACP Remote 自身的内置配方**：
   - 运行 `pnpm build` / 打包 `release/linux-unpacked/acp-remote`（按当前分支代码构建）；
   - 通过 `scripts/sandbox-ctl.mjs` 在独立 HOME/XDG/市场/自动化端口启动应用；
   - 执行 `scripts/qa-*.mjs` 或任务声明的用户旅程脚本（后续把 `docs/qa-process.md` 的稳定用户旅程脚本化），读取 DOM/状态/日志/截图并归档；
   - 失败结果带复现命令与证据，直接进入 Issue/修复循环，复验时重新构建并重跑。
2. **任意项目的通用 QA 配方**：
   - `qa.kind: "command"`：运行项目提供的 QA 步骤（如 Playwright、Cypress、CLI 冒烟、测试容器脚本），默认隔离临时 HOME/环境变量与产物目录；
   - 真正的 OS 级网络/文件系统沙箱通过可选的 `sandbox.wrapper`（例如 `bwrap`、容器命令）执行；未配置 wrapper 时只承诺 worktree + 临时环境隔离，界面明确标注隔离级别，不夸大为内核级沙箱；
   - 若任务要求 `auto-if-green` 且没有配置 QA 步骤，则视为门禁缺失，禁止自动合并并提示人工确认。

### 5.3 测试完整性守卫

为了防止 AI 通过删测试、跳过测试或弱化断言来“变绿”：

- 保护基线测试文件集合；Fixer 修改已有测试文件、删除断言、添加 `skip`/`only`/条件跳过或大幅削减断言时，生成显式的 `test_integrity` 标记。
- 新增回归测试允许，但必须由 Reviewer 与/或人工检查；默认情况下删除已有测试或修改测试断言需要人工审批。
- Reviewer 必须单独审查测试 diff；自动合并条件包含“测试完整性无告警”。
- 基线测试结果与每次修复后的测试结果都保留，便于比较测试数量/用例列表变化。

## 6. 合并策略：自动合并 + 人工审批

每个任务在创建时选择 `mergePolicy.mode`，默认 **`manual`**：

- **`manual`**：所有测试、QA、Review 通过后进入 `awaiting_approval`，必须由人工点击批准合并。
- **`auto-if-green`**：满足全部条件时自动进入合并队列；任一条件触发风险标记时升级为人工审批。
- 两种模式都要求先创建/更新变更请求（本地 ChangeRequest 或 GitHub Draft PR），并记录完整审批轨迹。

### 6.1 自动合并的必要条件（全部满足）

1. 测试 profile 全部通过，沙箱 QA 全部通过，且结果对应当前提交（提交后重新运行，不接受旧结果）；
2. Reviewer 输出 `approve`，无未关闭的 blocker Issue；
3. 测试完整性守卫无告警（或告警已获人工批准）；
4. 未触碰受保护路径（默认包含：认证/密钥、发布与签名、CI/workflow、Host 协议与权限、依赖清单/锁文件、数据库迁移、版本号等，可由项目配置扩展）；
5. 未超过任务预算与重试次数；变更规模在策略阈值内（可配置最大文件数/行数）；
6. 基线分支没有分叉/冲突，仓库级合并锁可用；工作区干净且没有运行中的会话；
7. 没有待处理的人工审批项；GitHub 分支保护与必需 checks（如接入）满足。

### 6.2 需要人工审批的情形

- `manual` 策略；触碰受保护路径；测试完整性告警；修复/QA 反复失败接近预算；
- 合并冲突、需要变基/改写提交、依赖安装或网络操作；
- GitHub 分支保护要求人工 review、检查未通过或权限不足；
- 用户随时可以暂停自动合并、拒绝/撤回审批，或把任务切回人工模式。

### 6.3 合并执行

- **本地队列**：在仓库级锁内检查基线分支未变化（乐观锁），按配置的 `merge` / `squash` / `rebase` 方式把任务分支合入基线分支；用户当前工作区若检出基线分支，则必须干净且无运行中回合，否则暂停并提示/转人工，绝不在脏工作区上强行动 ref。
- **GitHub**：推送任务分支（需任务策略允许或人工确认）→ 创建/更新 PR → 等待必需 checks（可选）→ 通过 API/`gh` 合并（遵守分支保护，禁止 force push/修改保护分支）。
- 合并成功后记录合并提交/PR 编号，清理任务 worktree/分支（保留记录）；可选执行 `post_merge_check`（在基线分支干净状态重跑关键测试/QA），失败则停止后续自动任务并创建 blocker Issue，是否自动回滚由策略/人工决定（第一版不自动回滚）。

## 7. 安全、预算与审计

- **工作区隔离**：任务 worktree 放在 `<stateDir>/iteration/worktrees/...`，仅允许写任务分支；禁止修改用户未提交改动、跳过 hooks 仅在可配置策略允许时使用。
- **Git 写能力**：新增 A 侧本地 `electron/lib/git-write.mjs`，固定 argv、无 shell、路径/ref 校验、仓库级互斥锁、超时与输出上限；阶段三第一版不加入 Host 写 RPC（远程后期通过 `workspace.gitWrite*` 能力位设计）。
- **权限与密钥**：GitHub 凭据不写入任务日志/提示词；优先使用本机已有 `gh` 登录或通过设置页安全存储的细粒度 token（仅 repo/issues/pull_requests/checks 所需权限）；Issue/PR 正文与上传日志需脱敏（token、环境变量、私密路径）。
- **预算与熔断**：单任务最大阶段尝试次数、最大修复轮数、总时长、token 上限；检测到相同失败指纹连续重复时停止循环；全局/每仓库并发上限，防止同时跑多个任务耗尽机器资源。
- **审计**：所有角色回合、Git 写操作、测试/QA 命令、权限决策、审批、合并都带时间戳与操作者记录；任务可一键暂停/取消，界面展示当前所处阶段与阻塞原因。

## 8. 界面入口

- 左侧/主区域新增核心「迭代」页面（不放在插件侧栏位）：
  - 任务列表：按工作区/状态筛选，显示当前阶段、阻塞原因、预算消耗、Issue/PR 数量、最近更新时间；
  - 新建任务：选择 A 侧本地 Git 工作区、基线分支、目标描述/验收标准、Harness/角色模型、测试与 QA 配方、Issue 目标（本地/GitHub）、合并策略（manual/auto-if-green）、预算；
  - 任务详情：阶段时间线、规划与验收标准、角色回合/会话入口、Git diff（复用提交/工作区/本轮改动视图）、测试与 QA 日志/截图、Issue 列表与指派 Fixer 操作、变更请求与审批按钮（批准/拒绝/合并/重试/暂停/取消）。
- 复用现有通知中心与待审批状态展示；任务等待人工审批时触发应用通知。
- 定时任务/外部触发作为后续能力（可由插件或内置调度触发新任务），不在 3.1 范围。

## 9. 实施拆分

### 3.1 MVP：单任务闭环（A 侧本地，本地队列 + 人工审批合并）

目标：在 A 侧本地 Git 项目上跑通「目标 → 计划 → 实现 → 测试/QA → Issue → 独立 Fixer → 复验 → 审查 → 人工批准合并」；本地内置队列可用，GitHub 适配器先实现接口与最小接入（或放入 3.2）。

任务清单（每项均需带单元/集成测试）：

1. **数据与存储**：`iteration/store.mjs`、任务/运行/Issue/CR/审批模型，原子写入、损坏恢复、重启恢复为暂停/中断。
2. **Git 写与 worktree 管理**：`iteration/git-write.mjs` + `WorktreeManager`，worktree 创建/清理、任务分支、提交、合并、仓库锁；A 侧路径与 ref 校验；本地测试覆盖脏工作区/冲突/基线分支被占用。
3. **项目配置与测试执行**：`.acp-remote/iteration.json` + stateDir 覆盖、`TestRunner`、基线预检、日志截断/归档、结构化结果。
4. **沙箱 QA**：`SandboxQaRunner` 接口、通用命令/隔离环境/可选 wrapper；ACP Remote 内置配方（构建 + `sandbox-ctl` + QA 脚本）与测试。
5. **角色执行器**：`RoleRunner` 创建/复用带标记的会话、角色 prompt 模板、回合等待/取消、用量统计；权限策略拦截工具审批。
6. **编排状态机**：阶段推进、重试与预算、暂停/恢复/取消、失败处理；复用 Git 读服务记录每轮 diff/`turnChanges`。
7. **Issue 队列与 Fixer**：失败指纹与去重、本地 Issue、指派独立 AI Fixer 会话、修复后复验闭环。
8. **测试完整性 + Reviewer + 风险策略**：保护路径/测试 diff 检查、Reviewer 结构化 verdict、人工审批项与合并门禁。
9. **本地合并队列**：基线分支干净检查、乐观锁/CAS、manual 模式与 auto-if-green 规则、冲突/失败处理。
10. **「迭代」UI 与 IPC**：任务列表/新建/详情/日志/证据/Issue/审批/合并/暂停取消；中英文文案。
11. **GitHub 适配器**（可在 3.2 完成，但接口在 3.1 预留）：`gh`/token 探测、Issue/PR/Draft PR/checks/merge、状态同步；用本地 mock HTTP 服务测试，不依赖真实 GitHub。
12. **端到端自测**：用示例仓库（含测试 + 一个故意引入的 bug + QA 命令）跑完整闭环；再对 ACP Remote 自身跑一次 worktree + 构建 + 沙箱 QA 的演练。

### 3.2 之后

- 3.2：GitHub 完整适配器与本地/GitHub 体验对比、分支保护/Actions checks、自动合并低风险任务。
- 3.3：定时/事件触发、通知渠道、更多 Forge（GitLab/Gitea）与插件连接器、策略模板、角色模型选择增强。
- 3.4：B 侧远程工作区（Host 写 RPC + 远程测试/沙箱）；高风险路径/自迭代 ACP Remote 的更完整自动合并与回滚。

## 10. 风险与待确认事项

已确定的大方向见 §1，开始编码前仍建议确认这些实现细节：

1. **GitHub 接入方式**：优先检测并使用本机 `gh` 登录，还是应用内设置页保存 token（safeStorage）？建议两者都支持，`gh` 优先。
2. **自动合并默认值**：建议 3.1 默认 `manual`，`auto-if-green` 必须由任务显式开启；受保护路径与测试完整性告警始终升级人工审批。
3. **任意项目的沙箱隔离级别**：默认 worktree + 临时 HOME/环境变量 + 可选包装器（bwrap/容器）；是否要求用户首次配置 QA 后才能启用自动合并（建议要求）。
4. **角色所用的 Harness/模型**：默认全部使用任务选择的同一个 Harness/模型，允许为 Fixer/Reviewer 单独选择；是否需要“不同角色必须不同 Harness”的强制限制（建议不强制，只保证会话独立）。
5. **提交与合并方式**：每个任务在任务分支上提交一次或多次？合并默认 squash 还是 merge commit（建议默认 squash，保留每次修复提交在任务分支/审计日志中）。
6. **自迭代 ACP Remote 的验收范围**：哪些用户旅程脚本纳入首批 `scripts/qa-*.mjs`；自动合并是否需要只允许低风险目录并强制人工确认核心/协议/发布改动。
7. **插件边界**：GitHub/通知/外部 Issue 连接器后续是否走插件 API；3.1 先由核心内置 `ForgeAdapter` 实现本地 + GitHub。
