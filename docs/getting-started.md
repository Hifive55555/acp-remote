# ACP Remote 新用户入门

ACP Remote 把 AI 助手和实际工作环境分开管理。AI 可以运行在本机、Linux 服务器或其他受信任的执行节点上，而文件和渲染工作可以放在指定的电脑上。

## 1. 安装客户端

从 [GitHub Releases](https://github.com/Hifive55555/acp-remote/releases) 下载对应平台的安装包。Linux、Windows 和 Android 的安装说明见[安装与更新](install.md)。

首次启动时，应用会连接本机 Host。然后在「设置 → 插件 → 插件市场」安装一个 Harness 插件，例如 Codex、Claude 或 DSH。

## 2. 创建第一个会话

1. 打开「新对话」
2. 选择 Harness
3. 选择项目目录
4. 选择文件和命令所在的电脑
5. 点击开始对话

本机项目通常选择「文件在本机」。如果项目和运行环境都在服务器，选择「文件在服务器」。Windows 客户端暂不支持共享挂载模式，使用「仅本机」或「仅服务器」即可。

## 3. 接入 Windows 执行节点

Windows 执行节点适合 Word、Excel、PowerPoint、Windows 专用 CLI 和桌面渲染工具。B 电脑不需要安装完整 ACP Remote 客户端，只需要：

- Windows OpenSSH Server
- Node.js
- 可用的 Windows 用户会话
- 用于渲染的 Word、LibreOffice 或其他工具

在 A 电脑打开「设置 → 插件 → SSH execution nodes」，填写 B 的 SSH host 和 Windows 用户名，然后点击「连接并添加」。客户端会自动上传并启动官方 Node Agent，生成稳定节点身份，保存公钥，并显示节点能力。

节点配置字段说明见 [Windows 执行节点试验场](windows-node.md)。

## 4. 让 AI 同时使用两台电脑

创建会话时启用执行节点桥接。AI 会在同一个 `acp_remote` MCP 服务中看到：

- `local_*` 工具，用于本机
- `execution_node_*` 工具，用于执行节点

例如，AI 可以先用 `local_read_file` 读取本机文档，再用 `execution_node_write_file` 上传到 Windows 工作区，最后用 `execution_node_render` 生成 PDF。

## 5. 附近电脑与共享

「附近电脑与共享」用于两台 ACP Remote 客户端之间的配对、工作区共享和会话共享。它与 SSH execution node 是两个独立系统。只想让 AI 使用另一台电脑的 PowerShell 或文档渲染时，使用 SSH execution node，不需要打开 Peer 共享。

## 6. 安全建议

- 先确认 SSH host key，再添加节点
- 不要删除 Windows 节点的 `identity.json`
- 只把节点添加到可信局域网
- 给 renderer profile 配置固定命令
- 只给 AI 必需的工作区权限

遇到连接问题，先查看插件设置里的节点 ID、最近地址和节点在线状态，再检查 Windows OpenSSH、Windows 防火墙和 Node Agent 日志。
