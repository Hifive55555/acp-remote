// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  "The desktop bridge is unavailable. Please open this in the Electron app.":
    "桌面桥接不可用，请在 Electron 应用中打开",
  "My server": "我的服务器",
  "Command not found: codex-acp": "未找到命令 codex-acp",
  "Command not found: claude-agent-acp": "未找到命令 claude-agent-acp",
  "Command not found: agy": "未找到命令 agy",
  "Take a look at this project's structure and give me a brief summary.":
    "看看这个项目的结构，给我一个简要总结。",
  "Read file src/App.tsx": "读取文件 src/App.tsx",
  "This is a minimalist desktop client: **Sidebar** manages conversations, and **ConversationView** handles the message stream and input.\n\n- `electron/` handles SSH and remote host connections\n- `src/` contains the UI\n- The workspace is synced to the server with rsync and written back after each turn":
    "这是一个极简的桌面客户端：**Sidebar** 管理对话，**ConversationView** 负责消息流与输入。\n\n- `electron/` 负责 SSH 与远程 Host 连接\n- `src/` 负责界面\n- 工作区通过 rsync 同步到服务器并在回合结束后写回",
  "Xiaoming's computer": "小明的电脑",
  "Living room desktop": "客厅台式机",
  "Study Mac": "书房 Mac",
  "Show me what's in this directory.": "帮我看看这个目录里有什么。",
  "This is a conversation shared from Xiaoming's computer: **the conversation still runs on the other computer**; files are not copied, and the history belongs to the other computer.":
    "这是从小明的电脑共享过来的会话：**会话仍在对方电脑上执行**，文件不会复制，记录也归对方所有。",
  "My computer": "我的电脑",
  "Automatic conversation titles": "会话自动标题",
  "Automatically generates a conversation title from the first user message, without overwriting titles set manually.":
    "根据第一条用户消息自动生成会话标题，不覆盖用户手动设置的标题。",
  "Quota Commons": "额度公社",
  "Connect to Quota Commons (the gateway) to view your account balance, personal limits, and usage overview.":
    "连接额度公社（网关），查看当前账号的余额、个人限额与用量概览。",
  "Quota overview": "额度总览",
  "Personal limits": "个人限额",
  "DeepSeek · Personal limit · Today": "DeepSeek · 个人限额 · 今日",
  "Limit ¥10.00 · Used ¥2.50 · Remaining ¥7.50": "上限 ¥10.00 · 已用 ¥2.50 · 剩余 ¥7.50",
  "Today · Demo data": "今日 · 演示数据",
  "DeepSeek · Personal limit": "DeepSeek · 个人限额",
  "Remaining ¥7.50": "剩余 ¥7.50",
  "View your account balance, personal limits, and usage overview":
    "查看当前账号的余额、个人限额与用量概览",
  "API keys": "API 密钥",
  "Manage the API keys for your account": "管理当前账号的 API 密钥",
  "Today's usage and personal limits": "今日用量与个人限额",
  "Sign-in credentials": "登录凭据",
  "Configure your Quota Commons sign-in credentials": "配置额度公社登录凭据",
  "# ACP Remote preview demo": "# ACP Remote 预览示例",
  "This is an example of the **Markdown preview** in the right sidebar, with GFM tables, task lists, quotes, and code blocks.":
    "这是右侧栏的 **Markdown 预览** 示例，支持 GFM 表格、任务列表、引用和代码块。",
  "- [x] File tree": "- [x] 文件树",
  "- [x] Code preview": "- [x] 代码预览",
  "- [x] PDF preview": "- [x] PDF 预览",
  "| Type | Supported |": "| 类型 | 支持 |",
  "| Code | ✅ |": "| 代码 | ✅ |",
  "> Click a file in the file tree above to switch the preview content.":
    "> 点击上方文件树里的文件即可切换预览内容。",
  '        {open ? "Close preview" : "Open preview"}':
    '        {open ? "关闭预览" : "打开预览"}',
  "// The right sidebar supports code, Markdown, and PDF previews":
    "// 右侧栏支持代码、Markdown 与 PDF 预览",
  "  const title = `Current preview: ${kind}`;": "  const title = `当前预览：${kind}`;",
  '    <aside className="preview-sidebar" aria-label="File preview">':
    '    <aside className="preview-sidebar" aria-label="文件预览">',
  "# Usage guide": "# 使用说明",
  "The right sidebar lists the files in the current conversation workspace and chooses a preview mode by extension.":
    "右侧栏会把当前会话工作区中的文件列出来，并按扩展名选择预览方式。",
  "1. Click a folder to expand it": "1. 点击文件夹展开目录",
  "2. Click a file to open its preview": "2. 点击文件打开预览",
  "3. Click Refresh to reload the current directory": "3. 点击刷新重新读取当前目录",
  "Back to the project home: [README](../README.md)": "返回项目首页：[README](../README.md)",
  "Demo mode: no real nearby computer is connected": "演示模式：未连接真实附近电脑",
  "Conversation not found": "会话不存在",
  "An update is downloading. Please wait.": "更新正在下载中，请稍候。",
  "The update has been downloaded. Restart the app to finish installing.":
    "更新已下载，请重启应用完成安装。",
  "There is no update available to download.": "当前没有可下载的更新。",
  "The update has not finished downloading and cannot be installed.":
    "更新尚未下载完成，无法安装。",
  "Demo mode: this is a static UI preview with no real server connection":
    "演示模式：这是静态界面预览，未连接真实服务器",
  "Demo mode: not connected to a real server": "演示模式：未连接真实服务器",
  "Demo mode: New Conversation forms are unavailable.":
    "演示模式：新对话表单不可用。",
  "Demo mode: New Conversation forms are unavailable":
    "演示模式：新对话表单不可用",
  "Conversation title cannot be empty": "会话标题不能为空",
  "Shared conversations are managed by the other computer and cannot be renamed here":
    "共享会话由对方电脑管理，不能在这里重命名",
  "File not found": "文件不存在",
  "Demo mode: pairing nearby computers is unavailable": "演示模式：无法配对附近电脑",
  "Demo mode: this is the API key management page; no real gateway is contacted.":
    "演示模式：展示 API 密钥管理页，不会连接真实网关。",
  "Create API key": "新建 API 密钥",
  "Leave the key blank to generate one automatically. Separate channel and model group IDs with commas; leave them blank for no limit.":
    "密钥留空将自动生成；渠道和模型组 ID 用逗号分隔，留空表示不限。",
  "Create key": "创建密钥",
  "API key (optional)": "密钥（可选）",
  "Leave blank to generate": "留空自动生成",
  "Channel IDs (optional)": "渠道 ID（可选）",
  "e.g. 1, 2": "例如 1, 2",
  "Model group IDs (optional)": "模型组 ID（可选）",
  "e.g. 3, 4": "例如 3, 4",
  "Existing keys (1)": "已有密钥（1）",
  "Demo data; in the real app, click a key to view, reveal, edit, or delete it.":
    "演示数据；真实应用中点击密钥可查看、显示、编辑或删除。",
  "#101 · Channels 1, 2 · Model group 3 · Created 12/20 16:00":
    "#101 · 渠道 1, 2 · 模型组 3 · 创建 12/20 16:00",
  "Manage": "管理",
  "Demo mode: sign in to Quota Commons in the real app to manage API keys.":
    "演示模式：请在真实应用中登录额度公社后管理 API 密钥。",
  "Demo mode: shows sample quota data; no real gateway is queried.":
    "演示模式：展示示例额度数据，不会请求真实网关。",
  "Manage API keys": "管理 API 密钥",
  "Today": "今日",
  "Last 7 days": "近 7 天",
  "Last 30 days": "近 30 天",
  "Global usage (this period)": "全局用量（本周期）",
  "Total cost": "总费用",
  "Requests": "请求数",
  "Total Tokens": "总 Tokens",
  "Active members": "活跃成员",
  "My usage": "我的用量",
  "My cost": "我的费用",
  "My requests": "我的请求数",
  "My Tokens": "我的 Tokens",
  "My quota equivalent": "我的额度当量",
  "My share of cost": "我的费用占比",
  "My share of quota": "我的额度占比",
  "My share of quota equivalent": "我的额度当量占比",
  "Estimated from the unified quota equivalent: my share of site-wide usage this period":
    "按统一额度当量估算，我占全站本周期用量的比例",
  "Me": "我",
  "Other members": "其他成员",
  "Personal limits · remaining": "个人限额 · 剩余比例",
  "The colored ring shows the remaining quota; the gray part is used. The caption gives the amount and release time.":
    "彩色圆环为剩余额度比例，灰色部分为已用；说明文字给出金额与释放时间。",
  "DeepSeek · 5-hour rolling": "DeepSeek · 5 小时滚动",
  "Used ¥1.40 (28%) · Remaining ¥3.60 / Limit ¥5.00 · Releases 12/26 22:00":
    "已用 ¥1.40（28%） · 剩余 ¥3.60 / 上限 ¥5.00 · 释放 12/26 22:00",
  "DeepSeek · 24-hour rolling": "DeepSeek · 24 小时滚动",
  "Used ¥7.50 (75%) · Remaining ¥2.50 / Limit ¥10.00 · Releases 12/27 09:00":
    "已用 ¥7.50（75%） · 剩余 ¥2.50 / 上限 ¥10.00 · 释放 12/27 09:00",
  "Codex · 7-day rolling": "Codex · 7 天滚动",
  "Used ¥18.40 (92%) · Remaining ¥1.60 / Limit ¥20.00":
    "已用 ¥18.40（92%） · 剩余 ¥1.60 / 上限 ¥20.00",
  "Subscription quota · remaining": "订阅额度 · 剩余比例",
  "The colored ring shows the average remaining quota across accounts; the gray part is used. Uses the most recent snapshot.":
    "彩色圆环为账号平均剩余比例，灰色部分为已用；取最近一次快照。",
  "Kimi · 5-hour window": "Kimi · 5 小时窗口",
  "3 accounts · Resets 12/26 23:00": "3 个账号 · 重置 12/26 23:00",
  "Usage share by channel": "渠道用量占比",
  "DeepSeek · My share of cost": "DeepSeek · 我的费用占比",
  "Me ¥8.20 / Channel ¥68.30": "我 ¥8.20 / 渠道 ¥68.30",
  "Kimi · My share of cost": "Kimi · 我的费用占比",
  "Me ¥4.14 / Channel ¥11.83": "我 ¥4.14 / 渠道 ¥11.83",
  "API balance": "API 余额",
  "DeepSeek · API balance": "DeepSeek · API 余额",
  "Kimi · API balance": "Kimi · API 余额",
  "Pending update": "待更新",
  "Cost by model": "模型费用分布",
  "Share of cost by model in the reporting period": "统计周期内各模型的费用占比",
  "Top model share": "最高模型占比",
  "Other models": "其他模型",
  "Model usage": "模型用量",
  "Model": "模型",
  "Cost": "费用",
  "Demo mode: sign in to Quota Commons in the real app to see live quota.":
    "演示模式：请在真实应用中登录额度公社查看实时额度。",
  "Quota Commons settings": "额度公社设置",
  "Configure your Quota Commons sign-in credentials. Demo mode does not contact a real gateway.":
    "配置额度公社的登录凭据。演示模式不会连接真实网关。",
  "The password is stored in the local plugin secret store and is never written to conversations, config, or logs.":
    "密码保存在本机插件密钥存储中，不会写入会话、配置或日志。",
  "A small floating desktop pet contributed by a plugin.": "由插件贡献的悬浮桌宠。",
  Mochi: "麻薯",
  "A demo desktop pet": "演示桌宠",
  "Purr… {count} pats so far. Drag me anywhere!":
    "呼噜… 已经被摸 {count} 次了，可以把我拖到任意位置。",
  "Hi! I'm a demo desktop pet. Pat me or drag me around.":
    "你好！我是演示桌宠，可以摸摸我，也可以拖着我走。",
  Pat: "摸摸",
  "Save and sign in": "保存并登录",
  "Service URL": "服务地址",
  "Login name": "登录名",
  "Password": "密码",
  "Saved (leave blank to keep)": "已保存（留空保持不变）",
  "Plugin settings": "插件设置",
  "This plugin has no configurable settings.": "该插件没有可配置的设置。",
  "5-hour quota": "5 小时额度",
  "Weekly quota": "周额度",
  "Details": "详情",
  "Sidebar plugin": "侧栏插件",
  "Demo mode": "演示模式",
  "Please sign in": "请登录",
  "Demo mode: plugin installation is unavailable": "演示模式：无法安装插件",
  "Demo mode: plugin updates are unavailable": "演示模式：无法更新插件",
  "Demo mode: shared conversations cannot be created": "演示模式：无法创建共享会话",
  UI: "界面",
  Design: "设计",
};

export default messages;
