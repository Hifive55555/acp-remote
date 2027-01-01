# Git 图（Beta13 实验）

> **Beta13 实验**：Git 图是 Beta13 线的只读实验功能，不提供任何写操作。当前实现位于 `feat/beta13-git-workspace-preview` 分支，已完成第一阶段（只读 MVP）、第二阶段（自动刷新、本轮改动、引用过滤、缓存与分页优化）以及工作区预览与多仓库工作区支持（统一标签栏与面包屑布局、多仓库发现与按仓库查看），后续接口与布局仍可能调整。界面在 Git 总览与多仓库总览的标题中显示「Beta13 实验」徽标。

## 入口与界面

打开任意会话的右侧预览侧栏（`PreviewSidebar`）。侧栏采用类似 VS Code 的单行标签栏与轻量面包屑布局：

- **单行标签栏**（`preview-tabbar`）：最左侧固定「Git」标签页（不再附带「Beta13 实验」胶囊徽标），与可关闭的文件、附件、提交、diff 与本轮改动标签页并列；右端是刷新、文件树开关与收起预览三个图标按钮。右键标签页仍可关闭全部/其他标签或在本机定位文件。窄屏或手机布局继续复用右侧栏的 fullscreen 与 fill 模式。
- **面包屑行**（`preview-breadcrumb`）：取代原先重复的顶部标题栏。左侧显示工作区来源徽标、工作区路径以及当前文件或当前 Git 仓库/总览；右侧放置 Markdown 预览/源码切换、复制内容，以及当前 diff 的范围、提交类型或本轮 `+additions / -deletions` 统计。diff 视图内原有的重复信息条与本轮改动顶部重复统计条已移除，改由面包屑与各仓库分组标题展示。
- **表面层次**：所有内容表面（代码、diff、Markdown、Git 总览、提交详情、本轮改动、图片与 PDF）统一使用从主题派生的语义 token `--preview-canvas`（等于主题的 `--background`）；标签栏使用 `--preview-chrome`（由 `--muted` 与 `--background` 混合派生）；面包屑使用 `--preview-breadcrumb` 画布色并带细分隔线。激活标签页与内容区同为画布色并连成一体，仅在行号栏、diff 增删行与卡片等局部使用浅色底。该层次兼容浅色、深色与主题插件。
- **Beta13 实验徽标**：从标签栏移到 Git 总览/多仓库总览的标题中，不占用标签栏空间。

Git 视图根据工作区的仓库数量分为两种入口：

- **单仓库工作区**（工作区根目录即仓库、仓库子目录或单个链接工作树）：直接进入 Git 视图，轻量显示仓库身份；链接工作树额外显示 `Worktree` 徽标与主仓库提示，不显示仓库切换器。
- **多仓库工作区**：首次打开先展示仓库总览，每个仓库一项，包含名称、相对路径、`repo`/`worktree` 类型与 `Worktree` 徽标、当前分支、dirty 状态、变更数量以及各自的加载/错误状态；扫描被截断时显示截断提示，没有发现仓库或发现失败时显示空状态/错误状态。点击仓库进入完整 Git 视图；仓库视图顶部提供返回仓库总览（`All repositories`）与仓库切换器。每个会话会在 `localStorage` 记住上次选择的仓库，返回总览时清除该记忆。多仓库下提交与 diff 标签页携带 `locationId`，标签页可见名称与悬浮提示、面包屑均显示所属仓库标签，面包屑还显示仓库相对路径。

Git 视图由以下部分组成：

1. **仓库总览与身份**：单仓库直接展示仓库身份，多仓库在总览与仓库视图中展示当前仓库的名称、路径与 `repo`/`worktree` 类型。
2. **仓库状态**：当前分支（分离 HEAD 时显示 HEAD 短哈希）、上游分支、`ahead/behind`、dirty 状态、浅克隆提示与未提交更改数量。
3. **工作区更改**：按冲突、已暂存、未暂存、未跟踪分组。点击任意条目会在预览标签栏打开对应 diff 标签页；重命名会同时传入新旧路径以显示 `rename from/to`。多仓库下请求携带当前仓库的 `locationId`，标签页与面包屑标注仓库。
4. **提交历史图**：根据父提交关系计算 lane（不使用 `git log --graph` 的 ASCII 输出），显示分支线、提交摘要、refs（当前分支、分支、远程分支、标签、分离 HEAD）、作者与时间。每页 50 条，点击「加载更多」追加。历史标题栏可按本地分支、远程分支或标签过滤（默认显示全部分支和标签），引用列表与过滤按当前仓库读取。点击提交会打开提交详情标签页，展示完整提交信息、父提交、变更文件与补丁；点击变更文件打开该提交的逐文件 diff 标签页。

提交详情与 diff 都复用现有的预览标签页机制，可同时打开多个标签页并切换回 Git 总览；刷新按钮会同时刷新文件树、仓库发现、Git 状态/第一页历史与已打开的标签页。

**第二阶段补充：**

- **自动刷新**：当前会话从运行/启动状态回到空闲（回合结束）时，若 Git 视图已加载或当前打开了 Git 标签页，则自动刷新仓库位置列表、当前仓库状态、第一页历史和已打开的工作区 diff 标签页；窗口重新获得焦点时也会刷新（1.5 秒节流），不刷新静态的提交详情/本轮改动标签页。流式运行期间不会反复刷新。多仓库时同时刷新仓库总览及当前仓库视图。
- **本轮改动**：每轮开始时捕获工作区快照。单仓库与多仓库回合完成且工作区确有变化时，在回合操作栏显示「查看本轮改动」按钮；点击后在右侧栏打开「本轮改动」标签页，展示文件列表、`+additions / -deletions` 统计和完整补丁；多仓库回合按仓库分组展示各仓库的文件与补丁，并保留聚合统计。它只包含本轮期间的改动，不包含回合开始前已有的未提交修改；即使助手在回合中提交了 Git commit，内容差异仍会被记录。取消/失败或没有文件改动的回合不显示该按钮。详情持久化到应用状态目录的 `git-turn-diffs/`（按会话隔离，重启后仍可查看），删除会话时清理，Fork 会话不携带旧的 `turnChanges` 标记。
- **仓库发现**：工作区根目录本身不是 Git 仓库但包含多个仓库或链接工作树时，通过受限扫描发现各仓库位置（见「边界情况」），多仓库总览逐个展示发现结果。发现由 Host 能力 `capabilities.workspaceGitLocations` 门控，旧 Host 回退为工作区根单仓库；结果短期缓存，手动/自动刷新携带 `fresh: true` 重新发现。
- **引用过滤**：`workspace.gitRefs` 列出分支、远程分支与标签；`workspace.gitLog` 的 `ref` 参数只返回该引用可达的提交，分页保持在所选引用内。引用不存在或格式非法会返回明确错误。
- **缓存与分页优化**：主进程按「工作区来源 + 路径」（`local:<root>` 或 `remote:<profileId>:<root>`）短期缓存状态、引用列表与日志页，多个会话共享同一工作区/位置时复用；多仓库时 `<root>` 使用解析后的有效位置根，仓库发现结果按工作区根单独缓存约 30 秒。状态/日志缓存 5 秒、引用缓存 15 秒，手动刷新、回合结束自动刷新与窗口聚焦自动刷新都会携带 `fresh: true` 绕过并更新缓存。A/B 两侧的 Git 上下文解析（`rev-parse` 等）另有 5 秒内存缓存与并发请求合并，避免一屏内的多次调用重复探测仓库。分页仍为 `skip/limit`，每次最多 100 条。

## 支持范围

- **电脑 A 本地工作区**（`filesSide: "A"`，含本机与会话工作区在 A 的远程会话）：主进程直接调用系统 `git`；支持单仓库、仓库子目录、链接工作树与多仓库工作区发现。
- **服务器 B 工作区**（`filesSide: "B"`）：客户端通过 Host RPC 读取；要求 Host 声明 `capabilities.workspaceGit === true`（Host 0.8.0+）。Host 0.8.0 的协议版本保持为 `2`，Host 版本仍为 `0.8.0`；第二阶段新增的引用列表与本轮改动分别由 `capabilities.workspaceGitRefs` 与 `capabilities.workspaceGitTurns` 门控，多仓库发现由 `capabilities.workspaceGitLocations` 门控，Host 侧发现逻辑与本地实现一致。
  - 旧 Host 缺少 `workspaceGit` 时界面显示「此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host」。
  - 旧 Host 有 `workspaceGit` 但缺少 `workspaceGitLocations` 时，回退为工作区根单仓库（`locationId: "."` 的伪位置），不发送 `workspace.gitLocations`，单仓库流程保持可用。
  - 缺少 `workspaceGitRefs` 时隐藏过滤入口并返回 `refs: []`（指定 `ref` 会明确报错）；缺少 `workspaceGitTurns` 时跳过本轮改动记录、不显示「查看本轮改动」。
- **对等共享工作区**：当前仅提示「共享工作区暂不支持 Git 视图」，不向对方请求 Git 数据，也不支持多仓库发现。
- **不在本阶段范围**：按路径过滤、提交间比较、缓存持久化（重启后保留总览缓存）、checkout/commit/stage 等写操作，以及插件扩展入口。这些留待第三阶段及之后。

## 边界情况

- 未安装 `git` 或 `PATH` 找不到 `git`：提示「未安装 Git 或 PATH 中找不到 git」。
- 不是 Git 仓库：直接查询单个位置仍提示「当前文件夹不是 Git 仓库」；多仓库总览不再把「工作区根不是仓库」当作致命错误，而是通过发现扫描寻找子目录仓库，未发现任何仓库时显示空状态，文件树与普通预览不受影响。旧 Host 回退的单位置查询仍保持原有报错。
- 裸仓库：发现扫描跳过裸仓库，不将其列为位置；直接查询裸仓库仍提示「暂不支持裸 Git 仓库」。
- 工作区仓库发现边界：
  - 工作区根自身位于 Git 仓库、仓库子目录或为链接工作树时，只返回单个位置（`id: "."`），不向上/向下扫描；链接工作树 `kind: "worktree"` 并给出 `mainRepoRoot` 主仓库提示；子目录工作区保持原有「历史为整个仓库、更改与快照限制在子目录」的语义，`root` 为查询根，`repoRoot` 为仓库顶层目录。
  - 工作区根是普通目录时进行有界扫描：最大深度 3 层、最多约 32 个位置、最多约 2000 个目录、约 5 秒截止时间；命中任一预算会提前结束并返回 `truncated: true`，界面显示扫描截断提示。
  - 扫描跳过隐藏目录与重型目录（如 `.git`、`node_modules`、`dist`、`build`、`vendor`、`coverage` 等）；不进入已发现仓库内部，因此嵌套仓库与子模块不会单独列为位置（如需单独查看子模块，请以其目录作为工作区打开）。
  - 符号链接仅在真实路径仍位于真实工作区根内时跟随，并用已访问集合防止循环；指向工作区外的链接被跳过。发现结果中的 `root` 必须是工作区内的实际目录，Host 侧同样执行包含关系与边界校验。
  - 扫描未发现任何仓库：多仓库总览显示空状态并保留刷新入口，不阻塞文件树与普通文件预览。
- `locationId` 解析与错误：IPC 只接受可选的 `locationId` 字符串；Controller 只在当前工作区已发现的位置集合中解析（单仓库为 `"."`），未知、过期或属于其他工作区的 id 会返回明确错误，且绝不会被当作路径或直接作为 Host RPC 的 `root`。省略 `locationId` 时保留旧行为，以工作区根为查询根。刷新后仓库被删除或移动导致旧 id 失效时，返回总览或刷新仓库列表即可恢复。
- 尚无提交的空仓库：状态正常显示分支，历史列表为空；分离 HEAD 正常显示，历史通过 `HEAD` 与本地/远程分支、标签共同枚举。
- 工作区是仓库子目录时：只产生单个位置 `"."`（带 `repoRoot`），历史仍为整个仓库；工作区更改列表只包含该子目录下的变更（路径仍以仓库根为基准），未跟踪文件 diff 也限制在该工作区内；提交详情展示完整提交的变更文件；本轮改动的快照树只包含该工作区子目录下的内容。
- 链接工作树：作为工作区打开时仍按单仓库处理并显示 `Worktree` 徽标与主仓库提示；位于被扫描父目录中时作为独立位置列出并标记 `worktree`，主仓库位置与工作树位置互不嵌套。
- 浅克隆：状态中标记 `shallow` 并在界面显示「浅克隆」。
- 合并提交：文件列表与补丁按**第一父提交**比较；根提交使用 `--root` 展示全部新增内容。
- 超大输出：日志单页上限 100 条；提交详情与本轮改动最多返回前 1000 个变更文件；补丁、未跟踪文件 diff 与本轮改动补丁上限为 512 KiB，超出时截断并在界面标注「已截断」。多仓库本轮改动按仓库分别限制并在顶层聚合统计。二进制未跟踪文件返回 `binary: true`，不显示文本 diff。
- 工作区符号链接：未跟踪文件 diff 会解析真实路径，拒绝跳出当前工作区或仓库根目录的路径。
- 非 UTF-8 输出：按 UTF-8 解码，非法字节由 Node 替换为替换字符；命令环境固定 `LC_ALL=C`、`LANG=C`，日期使用 `%aI` ISO 8601。
- 本轮改动快照：多仓库工作区在回合开始时逐个位置捕获快照（最多 16 个位置、并发 4），单个位置超时、失败、不是仓库或旧 Host 未声明 `workspaceGitTurns` 时跳过该位置，不阻塞消息发送或回合完成；所有位置均无变化或全部被跳过时不显示「查看本轮改动」。快照临时资源有 30 分钟 TTL 与数量上限（64），Host 退出时清理；控制器也会在回合完成、取消或丢弃时清理对应位置的临时资源。快照会扫描对应位置的工作区（`git add -A` 到临时索引/临时对象目录），超大仓库可能因超时跳过该位置。
- 本轮改动 sidecar 兼容性：多仓库回合写入版本 2 结构（带 `locations` 逐仓库明细），顶层字段为聚合值；单仓库回合继续写旧的扁平格式（无 `locations`）。旧版 sidecar（无 `locations`）仍可读取并按单仓库展示。
- 引用过滤：选中的分支/标签被删除后再次刷新会出现「Git 引用不存在」错误；切回「全部分支和标签」即可恢复。旧 Host 缺少 `workspaceGitRefs` 时不显示筛选器；多仓库下过滤按当前所选仓库独立读取引用列表。

## 数据与协议

Host 0.8.0 将协议版本保持为 `2`，Host 版本仍为 `0.8.0`，仅新增能力位与只读方法（第一阶段增加 `workspaceGit` 与基础方法，第二阶段增加 `workspaceGitRefs` / `workspaceGitTurns` 与引用过滤/回合快照方法，多仓库工作区增加 `workspaceGitLocations` 与 `workspace.gitLocations`）。

`workspace.gitLocations` 由 `capabilities.workspaceGitLocations` 门控，用于发现工作区内的 Git 仓库与链接工作树。既有状态、日志、提交、diff、引用与回合快照方法都以位置根 `root` 作为查询根：多仓库时控制器把解析 `locationId` 后得到的 `location.root` 传给 Host（本地也使用同一有效位置根），省略 `locationId` 时保持传入工作区根。

| 方法 | params | 返回 |
| --- | --- | --- |
| `workspace.gitLocations` | `{root}` | `{locations: GitLocation[], truncated}` |
| `workspace.gitStatus` | `{root}` | `{branch, detached, head, upstream, ahead, behind, dirty, shallow, changes[]}` |
| `workspace.gitLog` | `{root, skip?, limit?, ref?}` | `{commits[], hasMore, nextSkip}` |
| `workspace.gitShow` | `{root, hash}` | 元数据 + `{files[], fileCount, filesTruncated, patch, patchTruncated}` |
| `workspace.gitDiff` | `{root, scope, path, oldPath?, hash?}` | `{scope, path, oldPath?, hash?, text, truncated, binary}` |
| `workspace.gitRefs` | `{root}` | `{refs: [{name, fullName, type, current?}]}` |
| `workspace.gitTurnBegin` | `{root}` | `{token, tree}`（捕获回合开始前的工作区树） |
| `workspace.gitTurnFinish` | `{root, token}` | `{files[], fileCount, filesTruncated, additions, deletions, patch, patchTruncated}` |
| `workspace.gitTurnDiscard` | `{token}` | `{ok: true, discarded}` |

`GitLocation` 字段为：`id`（位置 id，单仓库/工作区根为 `"."`，多仓库为其相对工作区的 POSIX 路径）、`name`（仓库或工作树目录名）、`relativePath`（相对工作区的 POSIX 路径，工作区根为 `""`）、`root`（该位置的绝对查询根目录）、`kind`（`"repo"` 或 `"worktree"`）、`mainRepoRoot?`（链接工作树对应的主仓库工作树路径）、`repoRoot?`（Git 仓库顶层目录，工作区为子目录时与 `root` 不同）。`truncated` 表示发现扫描命中深度/数量/目录数/时间预算而提前结束。

`scope` 为 `working`（未暂存）、`staged`、`untracked`、`conflict` 或 `commit`（配合 `hash`）。提交列表每项字段为 `hash`、`shortHash`、`parents`、`author {name, email}`、`date`、`refs [{name, type, current?}]`、`subject`、`body`。多仓库回合的每个位置分别调用 `workspace.gitTurnBegin` / `workspace.gitTurnFinish`，顶层 `turnChanges` 汇总仍为 `{turnId, fileCount, additions, deletions}` 聚合值。完整协议字段与兼容规则见 [protocol.md](protocol.md) §4.5。

本轮改动 sidecar 格式：多仓库回合使用版本 2 结构，顶层字段（`files`、`fileCount`、`filesTruncated`、`additions`、`deletions`、`patch`、`patchTruncated`）为聚合值，并增加 `locations: GitTurnDiffLocation[]`，每项字段为 `locationId`、`name`、`relativePath`、`kind?`、`files`、`fileCount`、`filesTruncated`、`additions`、`deletions`、`patch`、`patchTruncated`；单仓库回合保持旧的扁平格式（不写 `locations`），旧版 sidecar（无 `locations`）仍可读取并按单仓库展示。

IPC 通道为 `workspace:gitStatus`、`workspace:gitLog`、`workspace:gitShow`、`workspace:gitDiff`、`workspace:gitRefs`、`workspace:gitLocations`、`workspace:gitTurnDiff`，由 `electron/lib/ipc-input.mjs` 校验参数。新增 `workspace:gitLocations` 负载为 `{conversationId, fresh?}`；状态、日志、引用、提交与 diff 负载接受可选 `locationId`（提交与 diff 通过第三个 options 参数传入，兼容旧调用），preload 暴露 `getWorkspaceGitLocations` 并透传 `locationId`。`locationId` 须为安全的非空字符串，具体位置由 Controller 对照已发现位置解析。原有校验继续生效：提交哈希仅允许 7–64 位十六进制，路径必须是仓库相对路径且不含 `.`/`..` 段，分页 `skip` 为 0–1000000、`limit` 为 1–100，`ref` 必须形如 `refs/heads/*`、`refs/remotes/*` 或 `refs/tags/*` 且不含空白/通配/`..`/`@{` 等 Git 非法字符，`fresh` 必须为布尔值，`turnId` 仅允许安全字符集。`fresh` 同样是 IPC 参数而非 Host RPC 参数：Controller 按「工作区来源 + 工作区根」缓存仓库位置列表约 30 秒，`fresh: true`（手动刷新、自动刷新、窗口聚焦）时重新发现并更新缓存。本轮改动的全量差异按会话存放在 `stateDir/git-turn-diffs/<sha256(conversationId)>/<sha256(turnId)>.json`，每个会话保留最近 50 份。

## 安全与只读约束

- 所有 Git 命令通过固定 argv 数组直接 `spawn("git", ...)`，不经过 shell，也不拼接命令字符串；`C` 路径单独传参，ref 只接受受限哈希或经过校验的完整 `refs/...` 名称。
- 固定设置 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_LITERAL_PATHSPECS=1`、`--no-pager`，禁用 `core.fsmonitor`、外部 diff、textconv 与颜色/分页器。
- 主流程只调用只读子命令：`rev-parse`、`status --porcelain=v2`、`for-each-ref`、`log`、`show -s`、`diff`、`diff-tree`、`rev-list`；不执行 checkout、commit、reset、fetch、pull 等仓库写操作或网络操作。
- **locationId 解析**：Controller 只把 `locationId` 对照当前工作区已发现的位置集合解析，渲染进程传入的 id 绝不当作任意路径或直接作为 Host 的 `root`；解析出的有效位置根才用于缓存键与 Host RPC，未知 id 返回明确错误。省略 `locationId` 时仍使用工作区根。
- **多仓库发现边界**：扫描限定在真实工作区根内（按真实路径校验包含关系），跳过隐藏目录、重型目录、裸仓库与指向工作区外的符号链接，并用已访问集合避免符号链接循环；深度 3 层、约 32 个位置、约 2000 个目录与约 5 秒截止时间等预算防止超大目录树拖慢主进程或 Host；已发现仓库不再向内扫描。Host 侧与本地实现同一套边界与预算。
- **本轮改动快照的写隔离**：回合开始时在系统临时目录为每个位置创建独立对象库与临时索引，通过 `GIT_INDEX_FILE`、`GIT_OBJECT_DIRECTORY`、`GIT_ALTERNATE_OBJECT_DIRECTORIES` 执行 `git add -A -- .` 与 `git write-tree` 生成工作区树快照；真实 `.git/index` 与 `.git/objects` 不会被写入，临时目录在回合完成、取消、丢弃或 TTL 到期后删除，Host 退出时清理所有活动快照。多仓库位置各自使用独立 token 与临时目录，最多 16 个位置、并发 4，单个位置失败不影响其他位置；跨工作区或跨位置的 token 不可复用。快照命令为 `add` / `write-tree` / `diff` / `--numstat`，不改变工作区文件或暂存区。
- 所有命令有超时与输出上限（20 秒 / 16 MiB 常规输出，补丁 512 KiB；快照 `add` 6 秒、`write-tree` 4 秒）；超时或超限会终止子进程并返回明确错误或截断标记。
- 工作区路径继续沿用 `workspaceReadContext` 的会话来源判断；A 侧在本地直接读取，B 侧只通过已连接的 Host 读取。

## 验证

```sh
node --env-file=tests/test.env --test tests/git-workspace.test.mjs tests/git-locations.test.mjs tests/git-phase2.test.mjs tests/git-graph.test.mjs
```

- `tests/git-workspace.test.mjs`：本地 `electron/lib/git.mjs` 与 Host 实现、Host JSON-RPC 进程、Controller 本地/离线/共享/远程 B（经回环 sshd）流程、旧 Host 降级、IPC 参数校验（含 `locationId` 与 `workspace:gitLocations`），以及状态分组、分页、根提交/合并提交、重命名、未跟踪/二进制/截断与冲突 diff。
- `tests/git-locations.test.mjs`：多仓库工作区发现与位置切换——本地与 Host 发现结果一致（单仓库、仓库子目录、链接工作树、父目录多仓库）；深度/数量/目录数/时间预算与 `truncated`、跳过隐藏/重型目录、不进入已发现仓库（嵌套仓库/子模块不单列）、符号链接越界与循环跳过、裸仓库跳过；Controller 只按已发现位置解析 `locationId`、未知 id 拒绝、按来源+有效位置根缓存及 `fresh` 刷新（位置缓存约 30 秒）；多仓库回合逐位置快照（16 个位置上限、并发 4、失败跳过）、聚合 `turnChanges`、sidecar v2 `locations` 明细与旧 sidecar（无 `locations`）兼容；旧 Host 缺少 `workspaceGitLocations` 时回退单位置；Host RPC 与 IPC 校验。
- `tests/git-phase2.test.mjs`：第二阶段——`workspace.gitRefs` 与按分支/远程/标签过滤、分页保持在所选引用内、非法引用拒绝；回合前后工作区快照（含既有未提交改动作为基线、新增/修改/删除、不改写真实 index/对象库、无变化/丢弃/跨工作区 token 拒绝）；Controller 按来源+路径缓存与 `fresh` 绕过、多会话共享；本地与远程 B 的回合完成 `turnChanges`、`git-turn-diffs` 持久化、重启后读取、删除会话清理、旧 Host 能力降级；多仓库位置解析下的缓存/快照回归；Host RPC 与 IPC 校验。
- `tests/git-graph.test.mjs`：lane 布局（线性、分支合并、octopus、分页前缀稳定性）、更改分组/diff 请求/日期与中文标签、本轮改动汇总提取、Scheme A 标签栏/面包屑与语义表面 token 源码断言、多仓库 Git 总览/仓库切换/分组本轮改动 UI 接线、Beta13 实验 UI 接线与文档标记；界面中英文文案由 `tests/locale.test.mjs` 一并校验。
