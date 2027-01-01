# 本地内置 Issue 队列（Beta13 设计 + 实验）

Beta13 新增了一套离线可用的本地 Issue 队列，作为[自主迭代闭环](autonomous-iteration.md)中任务、缺陷和修复流程的规范数据源（canonical store）。它不依赖 GitHub 账号、网络或第三方服务，发布前 QA 的并行子智能体也直接用它上报问题、认领修复和记录复验。

实现位于 `electron/lib/issue-queue.mjs`（核心库，后续由主进程编排器复用）和 `scripts/issue-queue.mjs`（命令行与脚本客户端）。

## 为什么需要本地队列

| 维度 | 本地内置队列 | GitHub Issues |
| --- | --- | --- |
| 可用性 | 任何本地项目、完全离线、无需账号或 token | 需要远程仓库、凭据或 `gh` 登录 |
| 隐私 | 代码路径、测试输出和截图路径留本机 | 上传到 GitHub |
| 智能体身份 | 每个智能体使用独立的 `agent:<id>`，不需要为每个智能体注册账号 | 只能共用认证账号，在标题/正文里手工标注 |
| 工作流 | 状态机、指派、复验、审计日志由代码校验，结构稳定 | 受 API 限流、权限与组织策略影响 |
| 合并 | 后续由本地合并队列直接操作 A 侧仓库 | 走 PR、分支保护和 Actions checks |
| 协作 | 单机单人/单机多智能体 | 团队可见、评论、评审、跨设备 |

因此设计为**本地队列优先、GitHub 作为可选镜像适配器**：本地 Issue 保持稳定 ID（`local-0001`），后续可把选定 Issue 镜像到 GitHub，并在本地记录 `external` 映射；自动化状态（指派、修复、复验、关闭）以本地队列为准。

## 数据与持久化

默认位置与应用状态目录一致：

- 环境变量 `ACP_REMOTE_ISSUE_QUEUE_DIR` 指定队列目录；
- 否则使用 `ACP_REMOTE_STATE_DIR` 下的 `issue-queue/`；
- 未设置状态目录时：Linux 为 `~/.config/acp-remote/issue-queue/`，macOS 为 `~/Library/Application Support/acp-remote/issue-queue/`，Windows 为 `%APPDATA%\acp-remote\issue-queue\`。

一个队列目录包含：

| 文件 | 作用 |
| --- | --- |
| `issues.json` | 当前所有 Issue（含评论、证据、流程记录），原子替换写入，权限 0600 |
| `issues.json.bak` | 上一次成功写入的备份；主文件损坏时自动回退并提示 |
| `events.jsonl` | 仅追加的全局审计日志，每次创建/去重/指派/状态变化/评论都会写入操作者与时间 |
| `.lock` | 跨进程互斥锁（`O_EXCL` 创建，死进程或超时自动回收），支持多个智能体并发写入 |

不引入数据库或原生依赖；测试覆盖并发 CLI 写入、损坏恢复、死进程遗留锁回收。

## 数据模型

```json
{
  "id": "local-0001",
  "version": 1,
  "title": "设置页丢失未保存的修改",
  "body": "Steps:\n1. 打开设置\n2. 修改输入框\n\nActual: 关闭后重新打开为空",
  "status": "in_progress",
  "severity": "major",
  "area": "settings",
  "kind": "bug",
  "fingerprint": "qa:settings:unsaved-edit",
  "source": "qa",
  "reporter": "agent:qa-settings",
  "assignees": ["agent:fixer-settings"],
  "labels": ["beta13-qa"],
  "evidence": [
    { "type": "command", "value": "node scripts/sandbox-ctl.mjs text", "actor": "agent:qa-settings", "at": "..." },
    { "type": "log", "value": "...", "actor": "agent:qa-settings", "at": "..." }
  ],
  "links": { "branch": "fix/beta13-settings" },
  "occurrences": 1,
  "duplicateOf": null,
  "comments": [
    { "author": "agent:fixer-settings", "at": "...", "kind": "comment", "body": "已定位到状态恢复逻辑" }
  ],
  "history": [
    { "at": "...", "actor": "agent:qa-settings", "action": "created" },
    { "at": "...", "actor": "agent:lead", "action": "assigned", "assignees": ["agent:fixer-settings"] },
    { "at": "...", "actor": "agent:lead", "action": "status", "from": "open", "to": "in_progress" }
  ],
  "createdAt": "...",
  "updatedAt": "...",
  "fixedAt": null,
  "verifiedAt": null,
  "closedAt": null
}
```

### 智能体身份

操作者（actor）是显式的命名空间 ID：

- `agent:<id>`：智能体，例如 `agent:qa-chat`、`agent:fixer-settings`、`agent:lead`；
- `human:<name>`：人类用户；
- `system:<id>`：自动化任务。

裸名称（如 `--actor qa-chat` 或 `--session qa-chat`）默认归入 `agent:` 命名空间。也可以设置 `ACP_REMOTE_AGENT_ID`（或 `ACP_REMOTE_ACTOR`），这样每个子智能体只需在环境里声明自己的代号，无需在每个命令上重复传参；未声明时默认 `human:local`。所有 Issue 的 `reporter`、评论作者、指派对象和每条历史/审计事件都会记录 actor，便于区分不同智能体的行为。

多对多关系：`assignees` 是数组；一个 Issue 可以指派给多个修复智能体，一个修复智能体也可以同时负责多个 Issue。指派给 `open` 状态的 Issue 会自动进入 `in_progress`。

### 工作流状态机

```text
open ──assign/start──▶ in_progress ──fix──▶ fixed ──verify──▶ verified ──close──▶ closed
 ▲                          │                  │                  │                │
 └────────reopen────────────┴──────────────────┴──────────┐       └────reopen──────┘
                                                           ▼
                                                       duplicate ──reopen──▶ open
```

- 合法转换见 `ISSUE_TRANSITIONS`：`open → in_progress/fixed/duplicate`、`in_progress → open/fixed/duplicate`、`fixed → in_progress/verified/duplicate`、`verified → fixed/closed/duplicate`、`closed → open`、`duplicate → open`。
- 非法转换默认被拒绝并返回可读错误；确需人工纠正时使用 `--force` / `force: true`，历史与审计日志会标记 `forced: true`。
- 状态变化自动维护 `fixedAt` / `verifiedAt` / `closedAt`；回退到更早状态时重置后续时间戳。

### 指纹去重

`create` 可以带 `--fingerprint <值>`（测试失败签名、错误哈希或人工约定键），未提供时根据 `kind + area + title` 规范化后自动生成 `auto:<sha256>`。创建时若存在相同指纹且状态不是 `closed`/`duplicate` 的 Issue，则不会新建，而是：

- 增加 `occurrences`，追加 `evidence`、标签和 `links`；
- 追加一条 `kind: "dedupe"` 的评论记录重复上报者和正文；
- 写入 `issue.deduplicated` 审计事件。

需要强制新建时使用 `--no-dedupe` / `{ dedupe: false }`。

## 命令行用法

```sh
cd /home/hifive/Projects/acp-remote-workspace/acp-remote-integration-beta10/acp-remote

# 指定队列目录；子智能体用 ACP_REMOTE_AGENT_ID 声明自己的代号
export ACP_REMOTE_ISSUE_QUEUE_DIR=/path/to/beta13-qa/issue-queue
export ACP_REMOTE_AGENT_ID=qa-chat

node scripts/issue-queue.mjs create \
  --title "设置页丢失未保存的修改" \
  --severity major --area settings --kind bug \
  --body "Steps: ...\nActual: ...\nExpected: ..." \
  --label beta13-qa \
  --evidence "command:node scripts/sandbox-ctl.mjs text" \
  --link branch=fix/beta13-settings

node scripts/issue-queue.mjs list --status open
node scripts/issue-queue.mjs show local-0001
node scripts/issue-queue.mjs stats
node scripts/issue-queue.mjs events --limit 20

# 修复智能体认领并推进流程
node scripts/issue-queue.mjs --actor agent:fixer-settings claim local-0001
node scripts/issue-queue.mjs --actor agent:fixer-settings fix local-0001 --note "恢复未保存草稿"
node scripts/issue-queue.mjs --actor agent:qa-chat verify local-0001 --note "沙箱复验通过"
node scripts/issue-queue.mjs --actor agent:qa-chat close local-0001

# 重复/失效问题
node scripts/issue-queue.mjs duplicate local-0002 --of local-0001
node scripts/issue-queue.mjs reopen local-0001 --note "回归"

# 导出报告（可选 --output 写文件）
node scripts/issue-queue.mjs export --format markdown
node scripts/issue-queue.mjs export --format json
node scripts/issue-queue.mjs export --format github
```

全局选项 `--store <目录>`（等价于 `ACP_REMOTE_ISSUE_QUEUE_DIR`）、`--actor <id>`（等价于 `ACP_REMOTE_AGENT_ID`）和 `--json` 可以放在命令前后，便于脚本解析。`export --format github` 输出可直接用于 `gh issue create` 的标题/正文/标签结构，作为后续 GitHub 镜像适配器的输入。

## 与 QA 流程和迭代编排器的关系

- **发布前 QA（Beta13 起）**：并行验收子智能体用 `--actor agent:<id>` 把问题写入本地队列；负责人查看 `stats`/`list` 后把一组 Issue 指派给新的修复子智能体；修复后复验并 `verify`/`close`。详见 [docs/qa-process.md](qa-process.md)。GitHub Issues 作为可选的对外同步渠道保留，不再是离线验收的前置条件。
- **自主迭代编排器（阶段三）**：[docs/autonomous-iteration.md](autonomous-iteration.md) §3.3 的 `TaskIssue` 对应这里的本地 Issue；后续主进程可直接 `import { IssueQueue } from "./issue-queue.mjs"`，在任务 worktree、修复角色和合并门禁之间共享同一份队列，并通过 IPC/界面展示。
- **后续扩展**：应用内「迭代」页面与 Issue 面板、GitHub 双向镜像（`links.external` / 同步状态）、按仓库分库、把测试/QA 失败的指纹自动喂给 `create`、CI 中脚本化导出。

## Beta13 实验记录

Beta13 发布前实际把本地队列作为唯一问题来源跑通了「并行验收 → 去重分派 → 多对多修复 → 新构建复验 → 关闭」闭环，全程未创建 GitHub Issue，无阻塞项：

| 阶段 | 智能体身份 | 结果 |
| --- | --- | --- |
| 并行用户视角 QA | `agent:qa-onboarding`、`agent:qa-chat`、`agent:qa-sidebar-git`、`agent:qa-settings`、`agent:qa-plugins`、`agent:qa-native` | 6 个方向各自用独立沙箱会话验收；共创建 **24 个本地 Issue**（`local-0001`..`local-0024`）：0 blocker、2 major、19 minor、3 polish；55 条证据、6 条补充评论、154 条审计事件（24 created / 24 assigned / 100 status / 6 comment），24 个 Issue 的指纹均唯一 |
| 分派修复 | 按模块/根因分派给 8 个修复智能体：`agent:fixer-tooling`(3)、`agent:fixer-ui`(3)、`agent:fixer-tutorial`(3)、`agent:fixer-auth`(7)、`agent:fixer-chat`(2)、`agent:fixer-sidebar`(2)、`agent:fixer-plugins`(2)、`agent:fixer-ext-plugins`(2) | 一个修复智能体可处理多个 Issue（7 个 Issue 的认证/设置组），部分 Issue 也跨到扩展仓库（Quota Commons / SmartRouter）；修复在独立 worktree/分支完成并合并，期间不触碰用户当前工作区 |
| 独立复验 | 5 个新的复验智能体：`agent:verify-settings`、`agent:verify-auth`、`agent:verify-onboarding-chat`、`agent:verify-plugins`、`agent:verify-tooling-sidebar` | 使用重新构建的 Beta13 产物在全新沙箱重跑原始复现步骤；首轮 22/24 通过，2 项未过（`local-0005` 教程库 Esc 焦点未恢复、`local-0020` 无 `installInfo` 的旧市场插件仍显示本地来源）被退回修复、二次构建后 2/2 通过；最终 **24/24 verified + closed** |

实验中验证的关键收益：

- **身份可区分**：每个智能体的上报、修复、复验操作都由 `agent:<代号>` 记录在 Issue `reporter`、`assignees`、`comment`、`history` 和全局 `events.jsonl` 中，不依赖或混用用户 GitHub 账号；任务结束可从队列直接按 reporter/assignee 统计工作量。
- **离线与并发**：6 个 QA 智能体并行写入同一队列（文件锁 + 原子替换 + 备份），未出现 ID 冲突、丢失更新或损坏；事后把 `issues.json` 主文件破坏做故障注入也验证了 `.bak` 恢复。
- **工作流可审计**：`fixed` 必须经过 `verified` 才允许 `close`（除非显式 `--force`），非法跳转（如 `in_progress -> verified`）被拒绝；复验失败可明确退回 `in_progress` 并保留评论证据，不会把“已修但未过复验”误记为关闭。
- **多对多与证据链**：开发/复验按模块分组而非一 Issue 一智能体；Issue 的 `evidence`、`body`、复验 note 与提交/测试结果关联，导出 `markdown`/`json` 报告可作为发布门禁归档。

本轮队列数据保存在本地工作区 `beta13-qa/issue-queue/`（未纳入仓库），导出的验收报告为 `beta13-qa/issue-queue-report.md`。按本轮经验，后续固化为 CI 的步骤是：

1. 构建候选产物后并行启动按旅程划分的 QA job，每个 job 使用固定 `agent:qa-*` actor 写本地队列（或共享缓存目录）；
2. 门禁脚本检查 `open`/`in_progress` 数量、blocker 是否为 0，并按 `area`/根因生成修复委派清单；
3. 修复 job 在任务 worktree 中执行，提交后把 Issue 置 `fixed` 并附测试/提交信息；
4. 重建产物后启动独立复验 job 重跑复现步骤，失败自动回到 `in_progress` 阻塞发布，全部 `closed` 才允许打 tag/发布；
5. `export --format github` 可在需要公开协作时把选定 Issue 镜像到 GitHub，本地队列继续作为自动化状态源。
