# 升级到 Beta14

本页面向从 **Beta13.1 升级到 Beta14** 的用户与验收人员，说明主要变化、Windows Node Agent 的 UDP 端口迁移、数据兼容性、下载/更新步骤和检查清单。

::: warning Beta14 仍处于快速演进阶段
Beta14 的重点是 **AI Execution Fabric / Windows 执行节点** 与 `acp_remote` MCP 工具接入；多节点管理、UDP 发现、旧端口迁移探测、定时任务/启动器自动化等仍标记为实验/演进中能力，接口与行为可能继续调整。请以发布说明和界面提示为准。
:::

## 从 Beta13.1 到 Beta14 的主要变化

相较 Beta13.1，Beta14 的主线变化集中在执行节点、多节点网络和 MCP 工具：

| 变化 | 说明 |
| --- | --- |
| **`acp_remote` MCP 服务与语义化工具命名** | 本地 Harness 通过 `acp_remote` MCP 看到语义化工具：本机 `local_*`（`local_shell`、`local_read_file`、`local_write_file`、`local_list_dir`）与执行节点 `execution_node_*`（`execution_node_list`、`execution_node_shell`、`execution_node_read_file`、`execution_node_write_file`、`execution_node_render`）。 |
| **本机工具与执行节点工具在同一会话共存** | 启用执行节点桥接的本地会话中，AI 可以在同一个 `acp_remote` MCP 服务里同时使用本机工具和执行节点工具，例如先 `local_read_file` 读取本机文档，再 `execution_node_write_file` 上传到 Windows 工作区，最后 `execution_node_render` 生成 PDF。 |
| **Windows 执行节点官方插件** | `official.ssh-node-transport` 随桌面应用内置并默认启用（「设置 → 插件 → SSH execution nodes」）。填写 SSH host、Windows 用户名和后可选密钥/known-hosts 后点击「连接并添加」，客户端会在 Agent 缺失时自动上传并启动官方 Node Agent。 |
| **Stable Node ID 与公钥锁定** | Node Agent 首次启动生成持久化 Ed25519 身份（`%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`），节点 ID 形如 `p_...`；首次添加后客户端自动保存并固定节点 ID 与公钥，后续连接拒绝身份变化。 |
| **多节点注册与去重** | 支持添加多个 Windows 节点、为每个节点保存多个 fallback endpoints、单独移除节点；重复添加同一节点会更新已有注册项（按 Stable Node ID 去重，并对用户名/主机名做大小写不敏感的路由去重）。 |
| **UDP 执行节点发现与旧端口迁移探测** | 执行节点发现改用独立 UDP 端口 **`45874`**；Beta14 客户端迁移期间同时探测旧端口 **`45871`**（该端口也是 Peer 共享的发现端口）。旧 Agent 通过 SSH 仍可继续工作。 |
| **SSH Bootstrap、Startup 启动器与计划任务** | 部署助手通过 SSH 上传 Agent、复用身份、注册登录时计划任务 `ACP Remote Windows Node`、创建启动文件夹启动器 `ACP Remote Windows Node.cmd`，并创建/更新入站 UDP `45874` 防火墙规则 `ACP Remote Node Discovery`。 |
| **文档与入门** | 新增/更新新用户入门文档、Windows 执行节点文档和节点网络架构说明。 |

Beta13.1 已提供的 Harness 隔离 Profile、共享凭据作用域、引导式认证、插件生态、主题、Git 只读预览、设置页与界面改动在 Beta14 中继续保留。

## 兼容性与数据影响

| 项目 | Beta14 行为 |
| --- | --- |
| Host 协议与版本 | Host 协议仍为 **v2**，Host 版本保持 **`0.8.0`**（未发现协议破坏性变更）。连接远程服务器时客户端会校验并自动上传当前 `host/host.mjs`。 |
| 会话与消息记录 | 继续使用现有 `state.json`、`conversations/<id>.jsonl`、`drafts.json`、`attachments/`；无需手动迁移。 |
| Harness Profile 与凭据 | 现有 Profile（`~/.acp-remote/profiles/`）与共享凭据作用域（`~/.acp-remote/credentials/<digest>/`）格式保留，通常不需要重新登录；显式 `CODEX_HOME`/`DSH_HOME` 仍保持权威。 |
| 插件 | 官方 Harness 插件要求 `>=0.1.0-beta.13`，`official.ssh-node-transport` 要求 `>=0.1.0-beta.8`；升级后请在「设置 → 插件」检查更新并确认已启用。旧插件若未声明新元数据仍可能继续运行，但缺少安装引导/认证等增强；不兼容插件会被市场标注并拒绝安装。 |
| 附近电脑共享（Peer） | `peer-identity.json`、`peers.json` 与已配对关系保留；旧版 `role` 记录会在加载时自动迁移（更早版本升级时）。旧/新客户端混用仍可工作，但旧端会退化为单向行为，升级两端可获得完整双工同步。 |
| Windows 节点注册表 | 已注册节点配置保留；重复执行「连接并添加」会更新已有节点而不是生成重复项。**不要删除 `identity.json`**，否则节点会变成新身份，需要重新确认。 |
| 旧版 Windows Node Agent | 仍监听 UDP `45871` 的旧 Agent 在迁移期仍可被 Beta14 客户端探测到，也可以通过 SSH 正常使用；建议升级后使用部署助手重新部署（或删除旧 Agent 后重新「连接并添加」）把 Agent、防火墙和启动器迁移到 `45874`。 |
| Android 端 | 包名仍为 `cn.hi55555.acpremote`；发布需同步提升 `package.json` 版本与 `AndroidManifest.xml` 的 `versionName`/`versionCode` 并沿用测试签名。升级后保留配对与数据（旧客户端首次应用内更新需手动安装一次支持更新的 APK）。 |

## Windows Node Agent 迁移（UDP 45874）

Beta14 之前，执行节点发现使用 UDP `45871`，与 Peer 共享的发现端口重叠；Beta14 将其迁移到专用端口 **`45874`**。迁移期间：

- 新 Agent 在 UDP `45874` 监听并应答发现；
- Beta14 客户端在发现时同时探测 `45874` 和旧端口 `45871`，因此未迁移的旧节点仍可被发现（仅作连接提示）；
- 旧节点即使不迁移，已注册节点仍可通过 SSH 通道工作；
- 建议完成迁移，避免与 Peer 共享的 `45871` 冲突，并为后续移除旧端口探测做准备。

### 迁移步骤

1. **确认 B 端前提**：Windows OpenSSH Server、Node.js、可用的 Windows 用户会话；SSH 密钥登录可用；B 的主机密钥已写入 A 信任的 `known_hosts`（插件与部署助手使用 `StrictHostKeyChecking=yes`）。
2. **升级 A 端并打开插件设置**：在 A 上更新到 Beta14，打开「设置 → 插件 → SSH execution nodes」（官方 `official.ssh-node-transport` 的节点页）。
3. **重新部署 Node Agent（推荐使用下方部署助手；或先删除旧 Agent 后再「Connect and add」）**：
   - 注意：按当前插件实现，如果 B 上旧 Agent 仍存在并且能通过 SSH 回答 `node.hello`，点击「Connect and add」会直接复用并固定旧 Agent，**不会**触发重新上传；因此升级已有 Agent 时请使用部署助手强制覆盖，或先删除 `%USERPROFILE%\.acp-remote\windows-node-agent.mjs` 再点击「Connect and add」。
   - 部署助手会通过 SSH 上传新版 Agent 并重启：
   - 复用 B 上已有 `%USERPROFILE%\.acp-remote\windows-node-agent\identity.json`，**节点 ID 与公钥保持不变**；
   - 更新计划任务 `ACP Remote Windows Node` 为 `--listen --discovery-port 45874`；
   - 更新启动文件夹启动器 `ACP Remote Windows Node.cmd`；
   - 删除旧显示名的 `ACP Remote Node Discovery` 规则并在 UDP `45874` 上重建入站规则（Profile Any）；
   - 停止旧的 Agent 进程并启动新的监听进程。
4. **确认身份未变**：回到节点列表，确认节点 ID（`p_...`）和公钥仍是原值；重复添加同一节点只会更新已有项。若节点 ID 变化，说明 B 上的 `identity.json` 被删除或换成了新的用户目录，需要重新确认新设备。
5. **验证发现与执行**：在列表的「Nearby computers」中确认能看到该 Windows 节点（或等待自动刷新）；在配置为使用执行节点的会话中确认 `execution_node_list` 可用，并抽样测试文件读写、PowerShell 和文档渲染。
6. **检查防火墙**：确认 Windows 防火墙中 `ACP Remote Node Discovery` 规则允许 UDP `45874`（部署脚本使用 `-Profile Any`；如组织策略只允许专用网络，请按实际网络配置调整并验证）。SSH（默认 TCP 22）仍必须可从 A 访问。旧的手动节点规则（专门为 `45871` 添加的）可以清理，但**不要移除 Peer 共享使用的 TCP `45872`/UDP `45871` 规则**。

### 使用部署助手部署或升级（推荐）

源码或安装包资源中提供 `scripts/deploy-windows-node.mjs`（打包后在 `resources/windows-node-agent/deploy-windows-node.mjs`）。它要求 `StrictHostKeyChecking=yes`，首次使用前先用系统 `ssh` 或 `ssh-keyscan` 将 B 的主机密钥写入受信任的 `known_hosts`：

```bash
node scripts/deploy-windows-node.mjs \
  --host 10.227.139.205 \
  --user Hifive \
  --known-hosts-file ~/.ssh/known_hosts
```

可选参数包括 `--port`、`--identity-file`、`--host-key-alias`、`--workspace`、`--discovery-port`（默认 `45874`）、`--no-service`（不安装登录计划任务/启动器）、`--dry-run`、`--no-hello`。命令完成后保存输出的 `nodeId` 与 `publicKey`；它们应与旧节点一致。

## 下载渠道与更新步骤

### 渠道

| 渠道 | 地址/说明 |
| --- | --- |
| 下载页面 | <https://api.hi55555.cn/dl/acp-remote/>（镜像 GitHub Releases） |
| GitHub Releases | <https://github.com/Hifive55555/acp-remote/releases>（发布记录与原始构建产物） |
| 下载站通道目录 | `stable/`（正式版）、`beta/`（预发布版）；Beta14 预发布包使用 `beta/` |
| Linux APT | `apt/stable`（正式版）与 `apt/beta`（最新版，含预发布）；公钥 `apt/acp-remote-archive-keyring.asc` |
| Android | 使用下载站 **beta 渠道（含正式版）**；APK 文件名为 `acp-remote-<版本>-android.apk`，配套 `.blockmap.json` 与 `SHA256SUMS.txt` |

正式 Beta14 发布产物版本应为 **`0.1.0-beta.14`**；如果「关于与更新」显示的不是该版本，请确认你使用的是正式发布包而不是旧包或开发树。

### 各平台更新步骤

**Windows（NSIS 安装包）**

1. 优先在应用内「设置 → 关于与更新」点击「检查更新」→「下载更新」→「立即重启并安装」；不重启时退出应用也会自动安装。
2. 增量更新会通过旧版 `.exe.blockmap` 只下载变化部分；缺少旧 blockmap 或校验失败时自动下载完整安装包。
3. 当前安装包没有代码签名，手动下载/安装时 SmartScreen 可能提示“未知发布者”，请先核对来源与哈希。
4. 手动下载：`acp-remote-<版本>-win-x64-setup.exe`。

**Linux AppImage**

1. 应用内「检查更新 → 下载更新 → 立即重启并安装」可用（仅 AppImage 支持应用内更新）。
2. 手动更新：下载新 `acp-remote-<版本>-linux-x86_64.AppImage`，`chmod +x` 后直接运行；如遇沙箱问题可用 `--no-sandbox` 启动。
3. 可选校验分离签名 `*.AppImage.asc`。

**Linux `.deb` / APT**

`.deb` 安装不支持应用内自动更新，由系统包管理器更新。若已配置 beta APT 源：

```sh
sudo apt update
sudo apt install acp-remote
```

手动安装下载的 `.deb`：

```sh
sudo apt install ./acp-remote-<版本>-linux-amd64.deb
```

**Android**

1. 打开会话栏 →「设置 → 关于」→「检查更新」→「下载更新」→「安装更新」；首次可能需允许此来源并在系统安装界面确认。
2. 旧客户端需先手动安装一次支持应用内更新的 APK；之后可应用内增量更新。
3. 系统会校验签名/包名/版本号递增；校验失败或签名不一致时不会安装，请回官方下载页重新下载。

**下载产物校验（推荐）**

下载 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 与待校验文件到同一目录后执行：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

发布密钥指纹：

```text
4726 C98F 6EBD C4BF 3611  75EA 1ABA 6E42 C6EF FF46
```

APT 仓库元数据 `Release`/`InRelease`/`Release.gpg` 使用同一把密钥签名；`stable` 只包含正式版，`beta` 始终包含最新版本（含预发布）。

## 发布前 / 升级后检查清单

### 维护者发布前清单

来自 Beta14 发布前清单，发布产物前应确认：

- [ ] 已将 `package.json` 版本提升到 `0.1.0-beta.14`，并同步 Android `AndroidManifest.xml` 的 `versionName`/`versionCode`。
- [ ] 重新部署正在使用的 Windows Node Agent，使其监听 UDP `45874`（并更新防火墙与 Startup 启动器/计划任务）。
- [ ] Linux 和 Windows CI 通过 typecheck、完整测试与 renderer build；locale 断言与预期文案一致。
- [ ] 完成真实局域网验收：新增节点、重复添加同一节点、修改 DHCP 地址后重新连接、删除并重新添加节点、本机工具与执行节点工具同会话调用、执行节点文件读写与 renderer profile、另一台电脑同时运行 Peer 共享时不发生 UDP 端口冲突。
- [ ] 验证 Windows 防火墙规则在专用网络和公用网络下都可用。
- [ ] 生成 Linux、Windows、Android 构建产物，校验 SHA256 与签名。
- [ ] 创建 GitHub Release，附变更说明、升级提示与文档链接。
- [ ] 更新下载站 beta 通道、APT beta 仓库与（如适用）Android 下载产物。
- [ ] 从全新用户视角走一遍[新用户入门](./getting-started.md)。

### 用户升级后检查清单

- [ ] 打开「设置 → 关于与更新」，确认版本为 Beta14 发布版本并显示「预发布」徽标。
- [ ] 连接本机 Host 与常用 SSH 服务器，确认 Harness 列表正常；远程 Host 重连后会自动更新 `host/host.mjs`。
- [ ] 检查「设置 → 插件」：更新官方 Harness、主题、SmartRouter 等插件，确认状态为「运行中」。
- [ ] 打开已有会话，确认历史记录、草稿、模型/思考强度选择与登录状态保留；如提示认证错误，进入 Harness 设置重新登录或保存 API Key。
- [ ] 检查附近电脑共享：已配对电脑在线、共享模式符合预期、扫描与双工连接正常；确认没有旧执行节点占用 `45871` 与 Peer 冲突。
- [ ] 对每台已注册 Windows 节点重新部署 Agent（部署助手，或删除旧 Agent 后重新「连接并添加」），确认节点 ID/公钥未变、UDP `45874` 规则生效、文件/PowerShell/渲染能力可用。
- [ ] 若在同一台电脑同时运行 Peer 共享和执行节点，确认 Peer 使用 `45871`（或自动回退 `45873`），执行节点使用 `45874`。
- [ ] 如使用 Android：更新 APK，确认配对关系、会话与草稿保留；检查通知与语音权限。
- [ ] 如使用 APT：确认 beta 源指向 `apt/beta beta main` 且 `apt update` 成功。

## 已知边界与迁移注意事项

- **迁移期旧端口探测是临时兼容**：Beta14 客户端会探测 `45874` 与旧端口 `45871`，这是为让未重新部署的 Agent 仍可被发现；不要依赖旧端口长期运行，后续版本可能移除。旧端口 `45871` 也是 Peer 发现端口，未迁移的旧节点与 Peer 同机运行时可能冲突。
- **节点身份不可迁移**：`identity.json` 丢失会生成新节点 ID，需要重新确认；DHCP 地址变化不会改变节点 ID，建议在路由器为 B 做 DHCP 保留，并可在插件中为节点配置 fallback hosts。
- **执行节点仍是实验能力**：当前原型已完成文件、PowerShell、渲染结果元数据与 Grant 闭环；artifact 上传/下载、持久 `artifactId`、流式进度、取消和健康检查仍在后续切片。仅将节点接入可信局域网。
- **Windows 客户端共享挂载仍不支持**：Windows 客户端不能使用“文件在 A + A+B 共享环境”，请选“仅 A 环境”（需支持 `onlyA` 的 Harness，如 `official.harness-dsh`）或“文件在 B · 仅 B 环境”。
- **Peer 旧/新混用**：旧版对端不支持 `listen` 公告、`peer.endpoint`/`peer.reconnect` 等，混合时退化为单向；升级两端并重新连接可获得双工同步，已配对记录无需重新配对（更早版本会在加载时自动迁移 `role`）。
- **Host 协议不变**：Beta14 不需要升级服务器上的 Harness CLI，也不会破坏现有 Host 协议 v2；但如果远程服务器 Host 仍是更早版本，部分依赖新 Host 能力的功能（如 Git 视图、Harness 安装/认证、workspace Git 能力）会按旧 Host 能力降级。
- **Android 更新签名**：APK 仍使用测试签名；不同签名无法覆盖安装，只能卸载重装（会丢失应用私有数据，包括配对与草稿）。请始终从官方渠道更新并保留同签名旧包。
- **验证失败时不要绕过**：签名、SHA-256 或 Android 安装校验失败时不要继续安装；先核对下载来源，再参考[故障排查](./troubleshooting.md)。

相关阅读：[Windows 执行节点](./windows-node.md) · [MCP 与多节点网络](./execution-network.md) · [安装与更新](./installation.md) · [安全与权限](./security.md) · [故障排查](./troubleshooting.md)
