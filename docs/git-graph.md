# Git 图（Beta13 实验）

> **Beta13 实验**：Git 图是 Beta13 线的只读实验功能，界面会显示「Beta13 实验」徽标。当前实现位于 `experiment/beta13-git-graph` 分支，不提供任何写操作，后续接口与布局仍可能调整。

## 入口与界面

打开任意会话的右侧预览侧栏（`PreviewSidebar`），标签栏最左侧固定有「Git」标签页并带有「Beta13 实验」徽标；它与文件树、文件与附件预览标签页并列。窄屏或手机布局继续复用右侧栏的 fullscreen 与 fill 模式。

Git 视图由三部分组成：

1. **仓库状态**：当前分支（分离 HEAD 时显示 HEAD 短哈希）、上游分支、`ahead/behind`、dirty 状态、浅克隆提示与未提交更改数量。
2. **工作区更改**：按冲突、已暂存、未暂存、未跟踪分组。点击任意条目会在预览标签栏打开对应 diff 标签页；重命名会同时传入新旧路径以显示 `rename from/to`。
3. **提交历史图**：根据父提交关系计算 lane（不使用 `git log --graph` 的 ASCII 输出），显示分支线、提交摘要、refs（当前分支、分支、远程分支、标签、分离 HEAD）、作者与时间。每页 50 条，点击「加载更多」追加。点击提交会打开提交详情标签页，展示完整提交信息、父提交、变更文件与补丁；点击变更文件打开该提交的逐文件 diff 标签页。

提交详情与 diff 都复用现有的预览标签页机制，可同时打开多个标签页并切换回 Git 总览；刷新按钮会同时刷新文件树、Git 状态/第一页历史与已打开的标签页。

## 支持范围

- **电脑 A 本地工作区**（`filesSide: "A"`，含本机与会话工作区在 A 的远程会话）：主进程直接调用系统 `git`。
- **服务器 B 工作区**（`filesSide: "B"`）：客户端通过 Host RPC 读取；要求 Host 声明 `capabilities.workspaceGit === true`（Host 0.8.0+）。旧 Host 未声明该能力时，界面显示「此服务器的 Host 暂不支持 Git 视图，请重新连接以更新 Host」，不会发送 RPC。
- **对等共享工作区**：当前仅提示「共享工作区暂不支持 Git 视图」，不向对方请求 Git 数据。
- **不在本阶段范围**：自动刷新（回合结束/窗口聚焦）、按分支或路径过滤、提交间比较、缓存持久化、checkout/commit/stage 等写操作，以及插件扩展入口。这些留待后续阶段。

## 边界情况

- 未安装 `git` 或 `PATH` 找不到 `git`：提示「未安装 Git 或 PATH 中找不到 git」。
- 不是 Git 仓库：提示「当前文件夹不是 Git 仓库」；裸仓库：提示「暂不支持裸 Git 仓库」。
- 尚无提交的空仓库：状态正常显示分支，历史列表为空；分离 HEAD 正常显示，历史通过 `HEAD` 与本地/远程分支、标签共同枚举。
- 工作区是仓库子目录时：历史仍为整个仓库；工作区更改列表只包含该子目录下的变更（路径仍以仓库根为基准），未跟踪文件 diff 也限制在该工作区内；提交详情展示完整提交的变更文件。
- 浅克隆：状态中标记 `shallow` 并在界面显示「浅克隆」。
- 合并提交：文件列表与补丁按**第一父提交**比较；根提交使用 `--root` 展示全部新增内容。
- 超大输出：日志单页上限 100 条；提交详情最多返回前 1000 个变更文件；补丁与未跟踪文件 diff 上限为 512 KiB，超出时截断并在界面标注「已截断」。二进制未跟踪文件返回 `binary: true`，不显示文本 diff。
- 工作区符号链接：未跟踪文件 diff 会解析真实路径，拒绝跳出当前工作区或仓库根目录的路径。
- 非 UTF-8 输出：按 UTF-8 解码，非法字节由 Node 替换为替换字符；命令环境固定 `LC_ALL=C`、`LANG=C`，日期使用 `%aI` ISO 8601。

## 数据与协议

Host 0.8.0 将协议版本保持为 `2`，仅新增能力位与只读方法：

| 方法 | params | 返回 |
| --- | --- | --- |
| `workspace.gitStatus` | `{root}` | `{branch, detached, head, upstream, ahead, behind, dirty, shallow, changes[]}` |
| `workspace.gitLog` | `{root, skip?, limit?}` | `{commits[], hasMore, nextSkip}` |
| `workspace.gitShow` | `{root, hash}` | 元数据 + `{files[], fileCount, filesTruncated, patch, patchTruncated}` |
| `workspace.gitDiff` | `{root, scope, path, oldPath?, hash?}` | `{scope, path, oldPath?, hash?, text, truncated, binary}` |

`scope` 为 `working`（未暂存）、`staged`、`untracked`、`conflict` 或 `commit`（配合 `hash`）。提交列表每项字段为 `hash`、`shortHash`、`parents`、`author {name, email}`、`date`、`refs [{name, type, current?}]`、`subject`、`body`。完整协议字段与兼容规则见 [protocol.md](protocol.md) §4.5。

IPC 通道为 `workspace:gitStatus`、`workspace:gitLog`、`workspace:gitShow`、`workspace:gitDiff`，由 `electron/lib/ipc-input.mjs` 校验参数：提交哈希仅允许 7–64 位十六进制，路径必须是仓库相对路径且不含 `.`/`..` 段，分页 `skip` 为 0–1000000、`limit` 为 1–100。

## 安全与只读约束

- 所有 Git 命令通过固定 argv 数组直接 `spawn("git", ...)`，不经过 shell，也不拼接命令字符串；`C` 路径单独传参，ref 只接受受限哈希。
- 固定设置 `GIT_OPTIONAL_LOCKS=0`、`GIT_TERMINAL_PROMPT=0`、`GIT_LITERAL_PATHSPECS=1`、`--no-pager`，禁用 `core.fsmonitor`、外部 diff、textconv 与颜色/分页器。
- 只调用只读子命令：`rev-parse`、`status --porcelain=v2`、`log`、`show -s`、`diff`、`diff-tree`、`rev-list`；不执行 checkout、commit、add、reset、fetch、pull 等写操作或网络操作。
- 所有命令有超时与输出上限（20 秒 / 16 MiB 常规输出，补丁 512 KiB）；超时或超限会终止子进程并返回明确错误或截断标记。
- 工作区路径继续沿用 `workspaceReadContext` 的会话来源判断；A 侧在本地直接读取，B 侧只通过已连接的 Host 读取。

## 验证

```sh
node --env-file=tests/test.env --test tests/git-workspace.test.mjs tests/git-graph.test.mjs
```

- `tests/git-workspace.test.mjs`：本地 `electron/lib/git.mjs` 与 Host 实现、Host JSON-RPC 进程、Controller 本地/离线/共享/远程 B（经回环 sshd）流程、旧 Host 降级、IPC 参数校验，以及状态分组、分页、根提交/合并提交、重命名、未跟踪/二进制/截断与冲突 diff。
- `tests/git-graph.test.mjs`：lane 布局（线性、分支合并、octopus、分页前缀稳定性）、更改分组/diff 请求/日期与中文标签、Beta13 实验 UI 接线与文档标记。
