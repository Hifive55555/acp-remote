# Git 图（Beta13 实验）

> **Beta13 实验**：Git 图是 Beta13 线的只读实验功能，界面会显示「Beta13 实验」徽标。当前实现位于 `experiment/beta13-git-graph` 分支，已完成第一阶段（只读 MVP）与第二阶段（自动刷新、本轮改动、引用过滤、缓存与分页优化），不提供任何写操作，后续接口与布局仍可能调整。

## 入口与界面

打开任意会话的右侧预览侧栏（`PreviewSidebar`），标签栏最左侧固定有「Git」标签页并带有「Beta13 实验」徽标；它与文件树、文件与附件预览标签页并列。窄屏或手机布局继续复用右侧栏的 fullscreen 与 fill 模式。

Git 视图由三部分组成：

1. **仓库状态**：当前分支（分离 HEAD 时显示 HEAD 短哈希）、上游分支、`ahead/behind`、dirty 状态、浅克隆提示与未提交更改数量。
2. **工作区更改**：按冲突、已暂存、未暂存、未跟踪分组。点击任意条目会在预览标签栏打开对应 diff 标签页；重命名会同时传入新旧路径以显示 `rename from/to`。
3. **提交历史图**：根据父提交关系计算 lane（不使用 `git log --graph` 的 ASCII 输出），显示分支线、提交摘要、refs（当前分支、分支、远程分支、标签、分离 HEAD）、作者与时间。每页 50 条，点击「加载更多」追加。历史标题栏可按本地分支、远程分支或标签过滤（默认显示全部分支和标签）。点击提交会打开提交详情标签页，展示完整提交信息、父提交、变更文件与补丁；点击变更文件打开该提交的逐文件 diff 标签页。

提交详情与 diff 都复用现有的预览标签页机制，可同时打开多个标签页并切换回 Git 总览；刷新按钮会同时刷新文件树、Git 状态/第一页历史与已打开的标签页。

**第二阶段补充：**

- **自动刷新**：当前会话从运行/启动状态回到空闲（回合结束）时，若 Git 视图已加载或当前打开了 Git 标签页，则自动刷新仓库状态、第一页历史和已打开的工作区 diff 标签页；窗口重新获得焦点时也会刷新（1.5 秒节流），不刷新静态的提交详情/本轮改动标签页。流式运行期间不会反复刷新。
- **本轮改动**：每轮开始时捕获工作区快照，回合完成且工作区确有变化时，在回合操作栏显示「查看本轮改动」按钮；点击后在右侧栏打开「本轮改动」标签页，展示文件列表、`+additions / -deletions` 统计和完整补丁。它只包含本轮期间的改动，不包含回合开始前已有的未提交修改；即使助手在回合中提交了 Git commit，内容差异仍会被记录。取消/失败或没有文件改动的回合不显示该按钮。详情持久化到应用状态目录的 `git-turn-diffs/`（按会话隔离，重启后仍可查看），删除会话时清理，Fork 会话不携带旧的 `turnChanges` 标记。
- **引用过滤**：`workspace.gitRefs` 列出分支、远程分支与标签；`workspace.gitLog` 的 `ref` 参数只返回该引用可达的提交，分页保持在所选引用内。引用不存在或格式非法会返回明确错误。
- **缓存与分页优化**：主进程按「工作区来源 + 路径」（`local:<root>` 或 `remote:<profileId>:<root>`）短期缓存状态、引用列表与日志页，多个会话共享同一工作区时复用；状态/日志缓存 5 秒、引用缓存 15 秒，手动刷新、回合结束自动刷新与窗口聚焦自动刷新都会携带 `fresh: true` 绕过并更新缓存。A/B 两侧的 Git 上下文解析（`rev-parse` 等）另有 5 秒内存缓存与并发请求合并，避免一屏内的多次调用重复探测仓库。分页仍为 `skip/limit`，每次最多 100 条。

## 支持范围

- **电脑 A 本地工作区**（`filesSide: "A"`，含本机与会话工作区在 A 的远程会话）：主进程直接调用系统 `git`。
- **服务器 B 工作区**（`filesSide: "B"`）：客户端通过 Host RPC 读取；要求 Host 声明 `capabilities.workspaceGit === true`（Host 0.8.0+）。第二阶段新增的引用列表与本轮改动分别由 `capabilities.workspaceGitRefs` 与 `capabilities.workspaceGitTurns` 门控：旧 Host 缺少 `workspaceGit` 时界面显示「此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host」；缺少 `workspaceGitRefs` 时隐藏过滤入口并返回 `refs: []`（指定 `ref` 会明确报错）；缺少 `workspaceGitTurns` 时跳过本轮改动记录、不显示「查看本轮改动」。
- **对等共享工作区**：当前仅提示「共享工作区暂不支持 Git 视图」，不向对方请求 Git 数据。
- **不在本阶段范围**：按路径过滤、提交间比较、缓存持久化（重启后保留总览缓存）、checkout/commit/stage 等写操作，以及插件扩展入口。这些留待第三阶段及之后。

## 边界情况

- 未安装 `git` 或 `PATH` 找不到 `git`：提示「未安装 Git 或 PATH 中找不到 git」。
- 不是 Git 仓库：提示「当前文件夹不是 Git 仓库」；裸仓库：提示「暂不支持裸 Git 仓库」。
- 尚无提交的空仓库：状态正常显示分支，历史列表为空；分离 HEAD 正常显示，历史通过 `HEAD` 与本地/远程分支、标签共同枚举。
- 工作区是仓库子目录时：历史仍为整个仓库；工作区更改列表只包含该子目录下的变更（路径仍以仓库根为基准），未跟踪文件 diff 也限制在该工作区内；提交详情展示完整提交的变更文件；本轮改动的快照树只包含该工作区子目录下的内容。
- 浅克隆：状态中标记 `shallow` 并在界面显示「浅克隆」。
- 合并提交：文件列表与补丁按**第一父提交**比较；根提交使用 `--root` 展示全部新增内容。
- 超大输出：日志单页上限 100 条；提交详情与本轮改动最多返回前 1000 个变更文件；补丁、未跟踪文件 diff 与本轮改动补丁上限为 512 KiB，超出时截断并在界面标注「已截断」。二进制未跟踪文件返回 `binary: true`，不显示文本 diff。
- 工作区符号链接：未跟踪文件 diff 会解析真实路径，拒绝跳出当前工作区或仓库根目录的路径。
- 非 UTF-8 输出：按 UTF-8 解码，非法字节由 Node 替换为替换字符；命令环境固定 `LC_ALL=C`、`LANG=C`，日期使用 `%aI` ISO 8601。
- 本轮改动快照：若工作区不是 Git 仓库、旧 Host 未声明 `workspaceGitTurns`、快照超时或失败，则静默跳过，不阻塞消息发送或回合完成；快照临时资源有 30 分钟 TTL 与数量上限（64），Host 退出时清理。快照会扫描工作区（`git add -A` 到临时索引/临时对象目录），超大仓库可能因超时跳过该轮记录。
- 引用过滤：选中的分支/标签被删除后再次刷新会出现「Git 引用不存在」错误；切回「全部分支和标签」即可恢复。旧 Host 缺少 `workspaceGitRefs` 时不显示筛选器。

## 数据与协议

Host 0.8.0 将协议版本保持为 `2`，仅新增能力位与只读方法（第二阶段在同一能力组下补充引用过滤与本轮改动快照方法）：

| 方法 | params | 返回 |
| --- | --- | --- |
| `workspace.gitStatus` | `{root}` | `{branch, detached, head, upstream, ahead, behind, dirty, shallow, changes[]}` |
| `workspace.gitLog` | `{root, skip?, limit?, ref?}` | `{commits[], hasMore, nextSkip}` |
| `workspace.gitShow` | `{root, hash}` | 元数据 + `{files[], fileCount, filesTruncated, patch, patchTruncated}` |
| `workspace.gitDiff` | `{root, scope, path, oldPath?, hash?}` | `{scope, path, oldPath?, hash?, text, truncated, binary}` |
| `workspace.gitRefs` | `{root}` | `{refs: [{name, fullName, type, current?}]}` |
| `workspace.gitTurnBegin` | `{root}` | `{token, tree}`（捕获回合开始前的工作区树） |
| `workspace.gitTurnFinish` | `{root, token}` | `{files[], fileCount, filesTruncated, additions, deletions, patch, patchTruncated}` |
| `workspace.gitTurnDiscard` | `{token}` | `{ok: true, discarded}` |

`scope` 为 `working`（未暂存）、`staged`、`untracked`、`conflict` 或 `commit`（配合 `hash`）。提交列表每项字段为 `hash`、`shortHash`、`parents`、`author {name, email}`、`date`、`refs [{name, type, current?}]`、`subject`、`body`。完整协议字段与兼容规则见 [protocol.md](protocol.md) §4.5。

IPC 通道为 `workspace:gitStatus`、`workspace:gitLog`、`workspace:gitShow`、`workspace:gitDiff`、`workspace:gitRefs`、`workspace:gitTurnDiff`，由 `electron/lib/ipc-input.mjs` 校验参数：提交哈希仅允许 7–64 位十六进制，路径必须是仓库相对路径且不含 `.`/`..` 段，分页 `skip` 为 0–1000000、`limit` 为 1–100，`ref` 必须形如 `refs/heads/*`、`refs/remotes/*` 或 `refs/tags/*` 且不含空白/通配/`..`/`@{` 等 Git 非法字符，`fresh` 必须为布尔值，`turnId` 仅允许安全字符集。本轮改动的全量差异按会话存放在 `stateDir/git-turn-diffs/<sha256(conversationId)>/<sha256(turnId)>.json`，每个会话保留最近 50 份。

## 安全与只读约束

- 所有 Git 命令通过固定 argv 数组直接 `spawn("git", ...)`，不经过 shell，也不拼接命令字符串；`C` 路径单独传参，ref 只接受受限哈希或经过校验的完整 `refs/...` 名称。
- 固定设置 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_LITERAL_PATHSPECS=1`、`--no-pager`，禁用 `core.fsmonitor`、外部 diff、textconv 与颜色/分页器。
- 主流程只调用只读子命令：`rev-parse`、`status --porcelain=v2`、`for-each-ref`、`log`、`show -s`、`diff`、`diff-tree`、`rev-list`；不执行 checkout、commit、reset、fetch、pull 等仓库写操作或网络操作。
- **本轮改动快照的写隔离**：回合开始时在系统临时目录创建独立对象库与临时索引，通过 `GIT_INDEX_FILE`、`GIT_OBJECT_DIRECTORY`、`GIT_ALTERNATE_OBJECT_DIRECTORIES` 执行 `git add -A -- .` 与 `git write-tree` 生成工作区树快照；真实 `.git/index` 与 `.git/objects` 不会被写入，临时目录在回合完成、取消、丢弃或 TTL 到期后删除，Host 退出时清理所有活动快照。快照命令为 `add` / `write-tree` / `diff` / `--numstat`，不改变工作区文件或暂存区。
- 所有命令有超时与输出上限（20 秒 / 16 MiB 常规输出，补丁 512 KiB；快照 `add` 6 秒、`write-tree` 4 秒）；超时或超限会终止子进程并返回明确错误或截断标记。
- 工作区路径继续沿用 `workspaceReadContext` 的会话来源判断；A 侧在本地直接读取，B 侧只通过已连接的 Host 读取。

## 验证

```sh
node --env-file=tests/test.env --test tests/git-workspace.test.mjs tests/git-phase2.test.mjs tests/git-graph.test.mjs
```

- `tests/git-workspace.test.mjs`：本地 `electron/lib/git.mjs` 与 Host 实现、Host JSON-RPC 进程、Controller 本地/离线/共享/远程 B（经回环 sshd）流程、旧 Host 降级、IPC 参数校验，以及状态分组、分页、根提交/合并提交、重命名、未跟踪/二进制/截断与冲突 diff。
- `tests/git-phase2.test.mjs`：第二阶段——`workspace.gitRefs` 与按分支/远程/标签过滤、分页保持在所选引用内、非法引用拒绝；回合前后工作区快照（含既有未提交改动作为基线、新增/修改/删除、不改写真实 index/对象库、无变化/丢弃/跨工作区 token 拒绝）；Controller 按来源+路径缓存与 `fresh` 绕过、多会话共享；本地与远程 B 的回合完成 `turnChanges`、`git-turn-diffs` 持久化、重启后读取、删除会话清理、旧 Host 能力降级；Host RPC 与 IPC 校验。
- `tests/git-graph.test.mjs`：lane 布局（线性、分支合并、octopus、分页前缀稳定性）、更改分组/diff 请求/日期与中文标签、本轮改动汇总提取、Beta13 实验 UI 接线与文档标记。
