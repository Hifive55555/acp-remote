// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  "This environment cannot share Computer A's workspace with the Server (the Windows client or the Server lacks mount support)":
    "当前环境不支持把电脑 A 的工作区共享给服务器（Windows 客户端或服务器缺少挂载能力）",
  "This environment cannot share Computer A's workspace with the Server (the Windows client or the Server lacks mount support). Choose the “A-only environment” or put the workspace on Server B.":
    "当前环境不支持把电脑 A 的工作区共享给服务器（Windows 客户端或服务器缺少挂载能力）。请选择“仅 A 环境”，或把工作区放到服务器 B。",
  "{reason}, put the workspace on Server B.": "{reason}，请把工作区放到服务器 B。",
  "New Conversation": "新对话",
  "Create via": "创建方式",
  "Host Session": "Host 会话",
  "Loading the form…": "正在加载表单…",
  "Updating the form…": "正在更新表单…",
  "The form returned by the plugin is invalid": "插件返回的表单数据无效",
  "This source cannot create a conversation right now.": "当前来源暂时无法创建对话。",
  "Fill in the required fields": "请填写必填项",
  "No connected Hosts": "没有已连接的 Host",
  "Close": "关闭",
  "No Host is connected. Click the Server icon in the left connection bar, or connect a Server in “Settings → Servers”, then start a new Conversation.":
    "当前没有已连接的 Host。请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」中连接一个服务器后再新建对话。",
  "Failed to create Conversation": "创建对话失败",
  "Local (localhost)": "本机 (localhost)",
  "Server": "服务器",
  "Local (localhost): Harness and your workspace run on the same computer, so files and environment are unified":
    "本机（localhost）：Harness 和你的工作区在同一台电脑上运行，文件与环境统一",
  "Harness runs on {server}; choose where the workspace files live and which computer Harness may run commands on":
    "Harness 在 {server} 上运行；先选好工作区文件放在哪台机器、Harness 的命令允许在哪台机器上执行",
  "Cancel": "取消",
  "Creating…": "正在创建…",
  "Start Conversation": "开始对话",
  "Open draft": "打开草稿",
  "The conversation is created when you send your first message.": "发送第一条消息后才会创建会话。",
  "Loading Harness options…": "正在加载 Harness 选项…",
  "Updating Harness options…": "正在更新 Harness 选项…",
  "Could not load Harness options": "无法加载 Harness 选项",
  "Host (Server running Harness)": "Host（运行 Harness 的服务器）",
  "Host": "Host",
  "Only connected Hosts are listed. The Conversation is tied to this Host; to use another Server, click the Server icon in the left connection bar or connect it in “Settings → Servers”.":
    "只列出当前已连接的 Host。对话会固定在这个 Host 上；要使用其他服务器，请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」里连接它。",
  "Harness Instance": "Harness 实例",
  "Installed": "已安装",
  "Not installed": "未安装",
  "No Harness instances were found on this computer.": "本机上没有发现可用的 Harness 实例。",
  "No Harness instances were found on the Server.": "服务器上没有发现可用的 Harness 实例。",
  "No available Harness on this Host": "此 Host 上没有可用的 Harness",
  "Local service: workspace files, the Harness process, and Harness commands all run on this computer; no SSH, SSHFS, or bridge is required.":
    "本机服务：工作区文件、Harness 进程和 Harness 的命令都在这一台电脑上，不需要 SSH、SSHFS 或桥接。",
  "Where workspace files are stored": "工作区文件放在哪里",
  "Computer A": "我的电脑 A",
  "Server B": "服务器 B",
  "Which computer Harness may run commands on": "Harness 允许在哪台机器上执行命令",
  "This Harness cannot hide Server B's native tools": "该 Harness 无法隐藏服务器 B 的原生工具",
  "A only": "仅 A",
  "B only": "仅 B",
  "A and B": "A 和 B",
  "Only tools on Computer A are available (Server B's native tools are hidden). Files and commands stay on A.":
    "只有电脑 A 上的工具可用（服务器 B 的原生工具已隐藏）。文件与命令都在 A。",
  "Commands run only on Server B. Server B mounts Computer A's workspace via SSHFS (over a reverse tunnel through the existing SSH connection), so both sides see the same files without syncing. Computer A must run sshd and Server B must have sshfs installed.":
    "命令只在服务器 B 上执行。服务器 B 会用 SSHFS 挂载电脑 A 的工作区（经现有 SSH 连接的反向隧道），两侧看到同一份文件，无需同步。需要电脑 A 运行 sshd、服务器 B 安装 sshfs。",
  "Shared environment: Harness can use the remote host's native tools and the acp_remote tools to run commands and read/write files on the local computer. The remote host mounts the local workspace via SSHFS, so both sides see the same files without syncing.":
    "共享环境：Harness 既能使用远程主机的原生工具，也能通过 acp_remote 工具在本机执行命令和读写文件。远程主机通过 SSHFS 挂载本机工作区，两侧看到同一份文件，无需同步。",
  "Workspace files live directly on Server B and commands run on B; nothing is synced back locally, and Computer A's tools are unavailable.":
    "工作区文件直接放在服务器 B 上，命令也在 B 上执行；不再同步回本地，也没有电脑 A 的工具。",
  "(The current Harness does not support the A-only environment)": "（当前 Harness 不支持仅 A 环境）",
  "Workspace Directory": "工作区目录",
  "Local Workspace": "本地工作区",
  "Workspace path on Server B": "服务器 B 上的工作区路径",
  "Change": "更换",
  "Clear": "清除",
  "No local folder selected": "尚未选择本机文件夹",
  "No local file selected": "尚未选择本机文件",
  "No workspace directory selected yet": "还没有选择工作区目录",
  "Choose Directory": "选择目录",
  "Choose File": "选择文件",
  "Harness runs directly in this directory; there is only one copy of the files — no copying, mounting, or syncing.":
    "Harness 直接在这个目录里运行，文件只有一份，不复制、不挂载、不同步。",
  "Files stay on Computer A; no syncing is needed.": "文件直接留在电脑 A 上，不需要同步。",
  "Server B mounts this directory at {home}/.acp-remote/workspaces/<conversation id> (SSHFS over a reverse tunnel); files are stored only on your computer. On first use, an SFTP-only public key is appended to ~/.ssh/authorized_keys.":
    "服务器 B 会把这个目录挂载到 {home}/.acp-remote/workspaces/<会话 id>（SSHFS 经反向隧道），文件只保存在你的电脑上。首次使用会在 ~/.ssh/authorized_keys 追加一把只允许 SFTP 的公钥。",
  "Leave empty to create {home}/.acp-remote/workspaces/… automatically":
    "留空则自动创建 {home}/.acp-remote/workspaces/…",
  "Files are stored only on Server B (by default in {home}/.acp-remote/workspaces/<conversation id>, or an existing absolute path); no local copy is kept.":
    "文件只保存在服务器 B 上（默认在 {home}/.acp-remote/workspaces/<会话 id>，也可以是已存在的绝对路径）；本地不会保留副本。",
  "Conversation Title": "会话标题",
  "(Optional)": "（可选）",
  "Defaults to the workspace directory name": "默认使用工作区目录名",
  "Workspace path on server B must be absolute (starting with /)":
    "服务器 B 上的工作区路径必须是绝对路径（以 / 开头）",
  "Install Harness plugin": "安装 Harness 插件",
  "Open plugin market": "打开插件市场",
};

export default messages;
