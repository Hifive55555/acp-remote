// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  // App.tsx
  ", ": "、",
  "1 plugin update available: {names}. Update it in Settings → Plugins.":
    "发现 {count} 个插件可更新：{names}。可在「设置 → 插件」中更新。",
  "{count} plugin updates available: {names}. Update them in Settings → Plugins.":
    "发现 {count} 个插件可更新：{names}。可在「设置 → 插件」中更新。",
  "Connected to {server}": "已连接到 {server}",
  Server: "服务器",
  "Connection failed": "连接失败",
  "Conversation created. Remote Harness is ready.": "对话已创建，远程 Harness 已就绪",
  "Failed to create conversation": "创建对话时出错",
  "Shared conversations are managed by the other computer and cannot be deleted locally.":
    "共享会话由对方电脑管理，不能在本地删除",
  "Delete conversation “{title}”? Files in local workspaces will not be deleted.":
    "删除对话「{title}」？本机工作区文件不会删除。",
  "Failed to delete": "删除失败",
  "Conversation deleted": "已删除对话",
  "Enter comma-separated tags": "输入以逗号分隔的标签",
  "Failed to update tags": "更新标签失败",
  "Tags updated": "已更新标签",
  "Tag created": "已创建标签",
  "Tag updated": "已更新标签",
  "Tag deleted": "已删除标签",
  "Failed to create tag": "创建标签失败",
  "Failed to update tag": "更新标签失败",
  "Failed to delete tag": "删除标签失败",
  "Refreshed the Harness list on the server.": "已刷新服务器上的 Harness 列表",
  "Refresh failed": "刷新失败",
  "Shared conversations are managed by the other computer and cannot be renamed locally.":
    "共享会话由对方电脑管理，不能在本地重命名",
  "Rename failed": "重命名失败",
  "Conversation renamed": "已重命名会话",
  "Failed to disconnect": "断开失败",
  "Disconnected from {server}": "已断开 {server} 的连接",
  "Switched Host": "已切换 Host",
  "Failed to switch Host": "切换 Host 失败",
  "Cannot open this link: the file must be inside the current workspace.":
    "无法打开该链接：仅支持当前工作区内的文件（相对路径或绝对路径）",
  "The window is too narrow to open the file preview.": "窗口宽度不足，无法打开文件预览",
  "Skip to main content": "跳到主要内容",
  "Close notification": "关闭通知",
  // WindowTitleBar.tsx
  "Window controls": "窗口控制",
  Minimize: "最小化",
  Maximize: "最大化",
  Restore: "还原",
  "Close window": "关闭窗口",
  "Session interrupted: {title}": "会话已中断：{title}",
  "Session completed: {title}": "会话已完成：{title}",
  "{count} sessions finished": "{count} 个会话已结束",
  "Device ID: {id}": "设备 ID：{id}",
  "Link actions": "链接操作",
  "Open containing folder": "打开对应文件夹",
  "Copy link address": "复制链接地址",
  "Copy link text": "复制链接文字",
  "Copied link address": "已复制链接地址",
  "Copied link text": "已复制链接文字",
  "Failed to copy": "复制失败",
  "Copy failed": "复制失败",

  // AppSettingsModal.tsx
  Appearance: "外观",
  Conversations: "会话",
  Language: "语言",
  Network: "网络",
  "Proxy mode": "代理模式",
  "Manual proxy": "手动代理",
  "Direct (no proxy)": "直连（不使用代理）",
  "Proxy URL": "代理地址",
  "Enter a proxy URL": "请输入代理地址",
  "Only http:// and https:// proxy URLs are supported": "仅支持 http:// 和 https:// 代理地址",
  "Invalid proxy mode": "无效的代理模式",
  "proxy settings": "代理设置",
  "Follow the HTTP(S) proxy from ACP Remote's launch environment; connect directly when none is set.":
    "跟随 ACP Remote 启动环境中的 HTTP(S) 代理；未设置时直连。",
  "Enter an http:// or https:// proxy URL. The host's NO_PROXY list is preserved.":
    "输入 http:// 或 https:// 代理地址；宿主环境中的 NO_PROXY 列表会保留。",
  "Connect directly without a proxy.": "不使用代理，直接连接。",
  "These settings apply to the plugin host and the local Host on this computer. Remote Hosts use their own network and proxy settings.":
    "这些设置作用于本机的插件宿主和本机 Host。远端 Host 使用其自身的网络和代理设置。",
  "Save proxy settings": "保存代理设置",
  "Saving…": "保存中…",
  "Changes take effect after ACP Remote restarts.": "更改在重启 ACP Remote 后生效。",
  "Proxy settings saved. Restart ACP Remote to apply them.":
    "代理设置已保存。重启 ACP Remote 后生效。",
  "Failed to save proxy settings": "保存代理设置失败",
  "Interface language": "界面语言",
  "Follow system": "跟随系统",
  "Choose the language for ACP Remote menus and settings. Conversations keep their original language.":
    "选择 ACP Remote 菜单与设置的显示语言。会话内容保持原有语言。",
  "Nearby computer sharing": "附近电脑共享",
  Plugin: "插件",
  "About & updates": "关于与更新",
  "Failed to read system fonts": "读取系统字体失败",
  "ACP Remote Settings": "ACP Remote 设置",
  "Conversation organization": "会话组织方式",
  Workspaces: "工作区",
  "Workspaces · tags": "工作区 · 标签",
  "Tags · workspaces": "标签 · 工作区",
  "This controls how conversations are grouped in the sidebar.":
    "此选项控制侧栏中会话的分组方式。",
  "Show tags under conversation rows": "在会话行下方显示标签",
  "Show conversation tags": "显示会话标签",
  "When enabled, tags appear below each conversation in the sidebar. Tag filtering and grouping still work when hidden.":
    "开启后会在侧栏每个会话下方显示标签；关闭时仍可按标签筛选和分组。",
  "Conversation tags": "会话标签",
  "Tags are shown on conversation rows and can be used to filter or group the sidebar.":
    "标签会显示在会话行中，并可用于筛选或分组侧栏。",
  "No tags yet. Create one below.": "还没有标签，可在下方创建。",
  "No tags yet. Type a tag and press Enter to add one.":
    "还没有标签，输入标签后按回车添加。",
  "Type a tag and press Enter": "输入标签后按回车",
  "Add tag": "添加标签",
  "Remove tag “{name}”": "移除标签「{name}」",
  "Create tag": "创建标签",
  "Create a tag": "创建标签",
  "Tag name": "标签名称",
  "Tag color": "标签颜色",
  "Tag color for “{name}”": "标签「{name}」的颜色",
  "Tag name for “{name}”": "标签「{name}」的名称",
  "Delete tag “{name}”": "删除标签「{name}」",
  "Delete tag “{name}”?": "删除标签「{name}」？",
  "Confirm delete": "确认删除",
  Delete: "删除",
  System: "系统",
  "Manage tags…": "管理标签…",
  "New tags are selected for this conversation.": "新标签创建后会自动选中。",
  Done: "完成",
  "Settings categories": "设置分类",
  Theme: "主题",
  Light: "浅色",
  Dark: "深色",
  "Color theme": "配色主题",
  Default: "默认",
  "Current theme: {theme}": "当前主题：{theme}",
  "Current theme: {theme} · {variant}": "当前主题：{theme} · {variant}",
  "Theme plugins can provide light and dark variants; the app picks the variant matching the current appearance mode.":
    "主题插件可提供浅色与深色配色，应用会按当前外观模式自动选择对应配色。",
  "The selected theme is unavailable; using the default theme.":
    "所选主题当前不可用，已使用默认主题。",
  "You can also click the moon / sun icon at the bottom right of the sidebar to switch quickly.":
    "也可以点击左侧栏右下角的月亮 / 太阳图标快速切换。",
  Font: "字体",
  "Search and choose from installed system fonts, or use a preset. Code and logs still use a monospace font.":
    "从系统已安装的字体中搜索选择，也可使用预设项；代码和日志仍使用等宽字体。",
  "Font size": "字号",
  "Interface font size": "界面字号",
  "Harness marker in conversation list": "会话列表中的 Harness 标识",
  "Harness marker": "Harness 标识",
  "Color bars": "色条",
  "Official icons": "官方图标",
  "{size} px (Default)": "{size} px（默认）",
  "Scales interface text proportionally; window layout widths stay the same.":
    "按比例调整界面文字大小，窗口布局宽度保持不变。",

  // ui.tsx
  Close: "关闭",

  // ErrorBanner.tsx
  "Original error": "原始错误",

  // RenameConversationModal.tsx
  "Rename conversation": "重命名会话",
  Cancel: "取消",
  Save: "保存",
  "Conversation title": "会话标题",
  "Enter a conversation title": "输入会话标题",

  // EmptyState.tsx
  "No Harness instances were found on this Host. Install dsh or Codex/Claude ACP, then click Refresh.":
    "该 Host 上没有发现任何 Harness 实例。请安装 dsh 或 Codex/Claude ACP，然后点击刷新。",
  Custom: "自定义",
  "Connecting to the server…": "正在连接服务器…",
  "Connect to a server to get started with remote Harness": "连接服务器，开始远程 Harness",
  "Your personal computer keeps the workspace while Harness (such as DSH) runs on the server. You can connect to multiple Hosts at once (local or SSH servers); each conversation stays on one Host, and you can choose freely when creating a new conversation.":
    "个人电脑保留工作区，Harness（如 DSH）在服务器上运行。可以同时连接多个 Host（本机或 SSH 服务器），每个对话固定在一个 Host 上，新建对话时可以自由选择。",
  Local: "本机",
  Workspace: "工作区",
  "SSH tunnel": "SSH 通道",
  "Multiple Hosts": "多个 Host",
  "{server} connection failed": "{server} 连接失败",
  "Saved servers": "已保存的服务器",
  "Runs locally (localhost; workspace and environment are shared)":
    "本机运行（localhost，工作区与环境统一）",
  "Connecting…": "连接中…",
  Connected: "已连接",
  "Connection failed: {error}": "连接失败：{error}",
  "Not connected": "未连接",
  Connecting: "连接中",
  Retry: "重试",
  Connect: "连接",
  "Manage servers": "管理服务器",
  "Configure server": "配置服务器",
  "Connections use the local OpenSSH. You can pick an alias from ~/.ssh/config, or enter the address, port, username, and private key manually.":
    "连接使用本机的 OpenSSH。你可以选择 ~/.ssh/config 中的别名，或手动填写地址、端口、用户名和私钥。",
  "Select a Harness to start a conversation": "选择一个 Harness 开始对话",
  "1 Host connected. Each Harness runs on its own Host; after you select a Harness, a new conversation is pinned to that Host and will not automatically switch servers.":
    "已连接 {count} 个 Host。Harness 在各自 Host 上运行；选择某个 Harness 后，新建对话会固定在该 Host 上，不会自动换服务器。",
  "{count} Hosts connected. Each Harness runs on its own Host; after you select a Harness, a new conversation is pinned to that Host and will not automatically switch servers.":
    "已连接 {count} 个 Host。Harness 在各自 Host 上运行；选择某个 Harness 后，新建对话会固定在该 Host 上，不会自动换服务器。",
  "{available}/{total} Harness available": "{available}/{total} 个 Harness 可用",
  Refresh: "刷新",
  "No Harness instances were found on this Host. Install Harness plugins (DSH / Codex / Claude / Antigravity) in Settings → Plugins → Plugin market, make sure the corresponding command is installed and runnable on the Host (for example dsh, codex-acp), then click Refresh.":
    "该 Host 上没有发现任何 Harness 实例。请先到「设置 → 插件 → 插件市场」安装 Harness 插件（DSH / Codex / Claude / Antigravity），并确认该 Host 上已安装可运行的对应命令（例如 dsh、codex-acp），然后点击刷新。",
  "For each conversation, you can choose whether workspace files stay on Computer A or on the selected Host, and which machine is allowed to run commands.":
    "每个会话可以选择工作区文件放在电脑 A 还是所选 Host 上、以及命令允许在哪台机器上执行。",
  "Start a new conversation with {name}": "使用 {name} 新建对话",
  Unavailable: "不可用",
  Installed: "已安装",
  "Not installed": "未安装",

  // FontPicker.tsx
  "Interface font": "界面字体",
  "Search system fonts…": "搜索系统字体…",
  "Search system fonts": "搜索系统字体",
  Presets: "预设",
  "Loading system fonts…": "正在读取系统字体…",
  "Could not read system fonts; showing presets only.": "无法读取系统字体，仅显示预设选项",
  "System fonts ({count})": "系统字体（{count}）",
  "1 more font; type to narrow the list": "还有 {count} 个字体，输入关键字可缩小范围",
  "{count} more fonts; type to narrow the list": "还有 {count} 个字体，输入关键字可缩小范围",
  "No system fonts were found; showing presets only.": "没有读取到系统字体，仅显示预设选项",
  "No matching fonts": "没有匹配的字体",

  // UpdateSettingsPage.tsx
  "Unknown platform": "未知平台",
  "Checking for updates…": "正在检查更新…",
  "New version {version} available": "发现新版本 {version}",
  "New version available": "发现新版本",
  "Downloading update {version}": "正在下载更新 {version}",
  "Downloading update": "正在下载更新",
  "Update {version} downloaded": "更新 {version} 已下载",
  "Update downloaded": "更新已下载",
  "Restarting and installing…": "正在重启并安装…",
  "You are up to date": "已是最新版本",
  "Update check failed": "检查更新失败",
  "Cannot check for updates in the app": "无法在应用内检查更新",
  "Not checked yet": "尚未检查更新",
  "Connecting to the update server to fetch the latest version.":
    "正在连接更新服务器获取最新版本信息。",
  "You are on version {current}; version {available} is available to download.":
    "当前版本 {current}，可下载新版本 {available}。",
  "Once the download finishes, you can restart and install right away.":
    "下载完成后可以选择立即重启安装。",
  "Restart the app to finish installing; if you don't restart now, it installs automatically when you quit.":
    "重启应用即可完成安装；如果暂不重启，也会在退出应用时自动安装。",
  "The app will quit and restart shortly. Please wait.": "应用即将退出并重新启动，请稍候。",
  "Current version {version} is up to date.": "当前版本 {version} 已是最新版本。",
  "Check your network connection and try again, or download manually from the downloads page.":
    "请检查网络连接后重试，或前往下载页面手动下载。",
  "This version does not support automatic updates in the app.": "当前版本不支持应用内自动更新。",
  "The app checks the update server on startup, or you can check manually now.":
    "应用启动时会自动检查更新服务器，也可以立即手动检查。",
  "Download complete · {size}": "下载完成 · {size}",
  "Download complete": "下载完成",
  "Download failed: ": "下载失败：",
  "Install failed: ": "安装失败：",
  "Update check failed: ": "检查更新失败：",
  "Operation failed. Please try again later.": "操作失败，请稍后重试。",
  "Failed to read version information: {error}": "读取版本信息失败：{error}",
  "Loading version information…": "正在读取版本信息…",
  "Current version": "当前版本",
  "Version {version}": "版本 {version}",
  "Pre-release": "预发布",
  "Software updates": "软件更新",
  "Update download progress": "更新下载进度",
  "Retry download": "重试下载",
  "Download update": "下载更新",
  "Check for updates again": "重新检查",
  "Restart and install now": "立即重启并安装",
  "Checking…": "正在检查…",
  "Downloading…": "下载中…",
  "Restarting…": "正在重启…",
  "Retry update check": "重试检查",
  "Check for updates": "检查更新",
  "Last checked: {time}": "上次检查：{time}",
  "If in-app updates are unavailable, you can download the installer manually from the downloads page.":
    "无法在应用内更新时，可以前往下载页面手动下载安装包。",
  "Open downloads page": "打开下载页面",

  // ServerSettingsPage.tsx
  "Runs locally (no SSH needed; workspace and environment are shared)":
    "本机运行（不需要 SSH；工作区与环境统一）",
  "Harness sync failed: {error}": "Harness 同步失败：{error}",
  "To connect, disconnect, or refresh Harness, click the server icon in the connection bar on the left; per-connection settings are in its popover.":
    "连接、断开与刷新 Harness 请点击左侧连接栏中的服务器图标；每个连接的单独设置都在图标的悬浮窗口中。",
  "Add server": "添加服务器",
  "SSH config alias": "SSH 配置别名",
  "Manual connection": "手动连接",
  "SSH alias": "SSH 别名",
  "No Host aliases are available in ~/.ssh/config. Switch to Manual connection, or set up SSH in a terminal first.":
    "~/.ssh/config 中没有可用的 Host 别名。请切换到「手动连接」，或先在终端配置 SSH。",
  "Uses the local OpenSSH configuration, keys, and known_hosts.":
    "使用本机 OpenSSH 的配置、密钥与 known_hosts。",
  "Server address": "服务器地址",
  "e.g. 125.40.95.125 or server.example.com": "例如 125.40.95.125 或 server.example.com",
  Username: "用户名",
  "(Optional)": "（可选）",
  "Defaults to the SSH config / current user": "默认使用 ssh 配置/当前用户",
  Port: "端口",
  "Private key file": "私钥文件",
  "Leave empty to use the default SSH key, e.g. ~/.ssh/id_ed25519":
    "留空使用 ssh 默认密钥，例如 ~/.ssh/id_ed25519",
  "Add the public key to ~/.ssh/authorized_keys on the server first; passwordless authentication (BatchMode) is required.":
    "需要提前把公钥加入服务器的 ~/.ssh/authorized_keys，并且不需要输入密码（BatchMode）。",
  "No SSH aliases in ~/.ssh/config.": "~/.ssh/config 中没有可用的 SSH 别名。",
  "Display name": "显示名称",
  "e.g. My server": "例如 我的服务器",
  "Save and connect": "保存并连接",

  // AppSettingsModal.tsx
  "First steps": "新手教程",
  "Downloads": "下载",
  License: "许可证",
  "Licensed for personal, non-commercial learning only, including non-commercial classroom use and academic research by individuals. Commercial or organizational use requires written permission. See LICENSE for details.":
    "仅限个人非商业学习（含自然人的非商业课堂使用与学术研究）；商业或组织使用需另行取得书面许可。详情见 LICENSE。",
};

export default messages;
