# 工作区与权限

## 文件与环境：每个会话的两种选择

新建会话时选择两个独立维度：

1. **工作区文件放在哪里**：`我的电脑 A` 或 `服务器 B`。
2. **Harness 允许在哪台机器上执行命令**：`仅 A`、`仅 B`、`A 和 B`（共享）。

| 组合 | 工作区文件 | Harness 可用工具 | 文件共享方式 |
| --- | --- | --- | --- |
| 文件 A · 仅 B 环境 | A 的目录 | 仅 B 的原生工具（不挂载 A 桥接） | B 用 SSHFS 挂载 A 的目录（经反向隧道） |
| 文件 B · 仅 B 环境 | B 上的目录（默认 `~/.acp-remote/workspaces/<id>`，也可填已有绝对路径） | 仅 B 的原生工具（不挂载 A 桥接） | 文件只保存在 B |
| 文件 A · 仅 A 环境 | A 的目录，不复制到 B | 仅 A 的桥接工具；B 原生工具被隐藏（Harness 需由插件声明 `onlyA` 策略，DSH 由 `official.harness-dsh` 提供） | 文件只在 A，命令也只在 A |
| 文件 A · A+B 共享环境 | A 的目录 | B 原生工具 + A 桥接工具 | B 用 SSHFS 挂载 A 的目录（经反向隧道） |

“文件 B · 仅 B 环境”时 `cwd` 是 B 上的目录，Host 会在不存在时创建它（`mkdir -p` 语义）；`workspaceLocal` 为空。

## 文件在 A 而 B 要用：SSHFS 挂载（无副本、无同步）

当选择“文件在 A”且环境包含 B 时：

1. 客户端在连到 B 的那条 SSH 连接上追加 `-R 0:127.0.0.1:22`，OpenSSH 在 B 的 `127.0.0.1` 上分配一个临时端口，转回电脑 A 的 sshd（`ssh -V` 新版会在 stderr 打印 `Allocated port <n> for remote forward`，客户端读取该端口）。
2. 客户端生成一把专用 ed25519 密钥（存放在应用的 state 目录 `sftp_key`），并把它的公钥以 `restrict,command="internal-sftp"` 形式追加到电脑 A 的 `~/.ssh/authorized_keys`——只能做 SFTP，不能开 shell、不能转发端口。首次添加会在会话里显示一条系统消息。
3. Host 通过已建立的 stdio JSON-RPC 让 B 上的 `sshfs` 把 `user@127.0.0.1:<A 的目录>` 挂载到 B 上的会话目录（`~/.acp-remote/workspaces/<会话id>`），SSH 端口是隧道端口，私钥是刚上传的 `sftp_key`。
4. Harness 的 `cwd` 就是这个挂载点。B 的原生工具、A 上的编辑器、A 桥接工具看到的都是同一份文件：B 写文件会立刻出现在 A 上，不再需要任何复制或写回。

对话删除、Host 退出（SSH 断开、`bye`）时会自动 `fusermount3 -u` 卸载。

环境要求：电脑 A 运行 sshd 且允许 TCP 转发（本地 NixOS 的 `/etc/ssh/sshd_config` 默认允许）；服务器 B 安装 `sshfs`（`apt-get install sshfs`）且 `/dev/fuse` 可用（测试的服务器 B 已安装）。如果 A 的 sshd 不在 22 端口，用环境变量 `ACP_REMOTE_A_SSHD_PORT` 指定；用户名用 `ACP_REMOTE_A_USER` 覆盖（默认取当前系统用户）。

> **Windows 客户端注意**：以上共享挂载方案需要电脑 A 运行 sshd 并写入 `authorized_keys`，本版本在 Windows 客户端上**不支持**（新建会话时“A 和 B”选项会置灰并说明原因，控制器也会明确拒绝），`ACP_REMOTE_A_*` 环境变量仅在 Linux 客户端上生效。Windows 客户端请选“仅 A 环境”或把工作区放到服务器 B。详见 [docs/windows.md](windows.md)。

## 本机桥接工具

选择「仅 A」或「A 和 B」时，远程助手可通过 `acp_remote` 使用下列工具。

| 工具 | 作用 |
| --- | --- |
| `local_shell` | 在电脑 A 上以工作区为当前目录运行 shell 命令（Linux 用 `bash -lc`，Windows 用 PowerShell） |
| `local_read_file` | 读取电脑 A 上的工作区文件（支持行偏移/行数） |
| `local_write_file` | 写入/创建电脑 A 上的工作区文件 |
| `local_list_dir` | 列出电脑 A 上的工作区目录 |

文件工具会检查符号链接解析后的路径。`local_shell` 以工作区为当前目录启动，请在批准前检查命令。

## 挂载授权与限制

- 文件在 A 而 B 要用时需要 A 的 sshd 与 TCP 转发（**仅 Linux 客户端**；Windows 客户端不支持该模式）；服务器不开端口到公网（只绑定 B 的 `127.0.0.1`），但 A 每次连接都会临时授权 B 的 `sshfs` 挂载该目录。取消授权可删除 `~/.ssh/authorized_keys` 中带 `acp-remote-sftp` 注释的行。
- SSHFS 是 SFTP 文件系统，对 A 的延迟敏感（每次元数据/读写都经两段 SSH）；大仓库遍历会比本地慢。
- “文件 A · 仅 A 环境”下 DSH 进程的本地工作目录仍是 B 上的占位目录（模型通过 `acp_remote` 工具的相对路径定位到 A 的工作区）；DSH（`official.harness-dsh` 插件）支持该受限模式，声明并实现 `onlyA` 策略的插件 Harness 也可支持，Codex 会明确拒绝。升级到 Harness 全面插件化的版本后，已有对话需要先安装并启用对应的 Harness 插件（DSH 为 `official.harness-dsh`）才能继续。

- 删除对话会结束远程会话并卸载对应挂载点，不删除 A 或 B 上的实际文件。
