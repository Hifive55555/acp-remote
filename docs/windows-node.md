# Windows 执行节点试验场

这套接入把 Windows 电脑作为 `Node`，它不运行 ACP Harness，也不把 Windows IP 当作设备身份。

## 当前闭环

- A 上的本地 Harness 通过 `acp_remote_fabric` MCP 看到 `node_list`、`node_shell`、`node_read_file`、`node_write_file` 和 `node_render`
- Controller 把调用放进当前 conversation 对应的 Network Session
- NetworkService 为目标节点绑定能力槽位并签发 60 秒 Grant
- SSH transport 启动 B 上的 `windows-node-agent.mjs`
- B 校验 A 的 Ed25519 签名、subject、resource 和过期时间后才执行能力

## B 节点安装

B 需要 Node.js 和 Windows OpenSSH Server。把 `scripts/windows-node-agent.mjs` 上传到 B，并为它指定持久化状态文件和工作区。

### 自动部署

A 端提供部署助手。它会通过当前 SSH 凭据上传 Agent，创建持久化目录，启动一次 `node.hello`，并打印官方 SSH 节点插件需要的 Node ID、公钥和配置片段。

源码仓库使用 `scripts/deploy-windows-node.mjs`。发行包会把它和 Agent 一起放到 `resources/windows-node-agent/`。

```bash
node scripts/deploy-windows-node.mjs \
  --host 10.227.139.205 \
  --user Hifive \
  --known-hosts-file ~/.ssh/known_hosts
```

部署助手要求 `StrictHostKeyChecking=yes`。首次使用时，先通过系统 `ssh` 或 `ssh-keyscan` 将 B 的主机密钥写入受信任的 `known_hosts` 文件，再执行部署。需要指定密钥时追加 `--identity-file ~/.ssh/id_ed25519`。

命令完成后保存输出的 `nodeId` 和 `publicKey`。它们是 B 的稳定应用身份，后续 IP 变化时继续复用。重复部署会复用原有 `identity.json`，不会生成新的节点身份。

```powershell
New-Item -ItemType Directory -Force "$env:USERPROFILE\.acp-remote\windows-node-agent" | Out-Null
New-Item -ItemType Directory -Force "$env:USERPROFILE\ACP Remote Workspace" | Out-Null
```

Agent 第一次启动会生成 Ed25519 身份。以后启动必须复用同一个 `identity.json`，否则会被 A 识别为新设备。

## A 端配置

`official.ssh-node-transport` 现在随桌面应用内置并默认启用。开发环境的源码位于 `official-plugins/official.ssh-node-transport`。打开插件设置页后填写：

- `nodeId`，来自 Agent 的 `node.hello`
- `publicKey`，用于固定 B 的应用身份
- 一个或多个 SSH endpoint
- `knownHostsFile` 或 `hostKeyAlias`，用于固定 SSH host key

节点 ID 是稳定主键。IP、主机名和端口都是可轮换的 endpoint。插件会优先使用上次成功且身份匹配的 endpoint，再尝试配置中的候选地址。

局域网环境建议在路由器上为 B 的 Wi-Fi MAC 做 DHCP reservation。这个设置改善可达性，但不会代替 Node ID、SSH host key 或 Grant 校验。

## 文档渲染

`document.render` 只接受 Agent 配置的 renderer profile。模型不能把任意 PowerShell 直接塞进 renderer 命令模板。真实 Office、LibreOffice、Typst 或 PDF 工具应在 B 上以 profile 形式注册，输入和输出文件都限制在 Node workspace 内。

当前原型已经完成文件、PowerShell、渲染结果元数据和 Grant 闭环。artifact 上传下载、渲染结果的持久 `artifactId`、流式进度、取消和健康检查仍在后续垂直切片中。
