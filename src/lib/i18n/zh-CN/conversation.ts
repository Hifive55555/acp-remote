// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  // ConversationView — conversation status
  "Stopping": "正在停止",
  "Stopping…": "正在停止…",
  "Running": "运行中",
  "Starting": "启动中",
  "Syncing": "同步中",
  "Writing back": "写回中",
  "Error": "出错",
  "Cannot continue": "无法继续",
  "Waiting to resume": "待恢复",
  "Disconnected": "已断开",
  "Ready": "就绪",

  // Conversation metrics below the composer
  "Conversation statistics": "会话统计",
  "1 turn": "1 轮",
  "{count} turns": "{count} 轮",
  "Older messages are missing from these counts": "统计尚未计入更早的消息",
  "{tokens} context tok": "上下文 {tokens} tok",
  "Context usage unknown": "上下文占用未知",
  "No post-compaction context usage was reported; it will update when the Harness reports it.":
    "压缩后未收到新的上下文占用数据；等待 Harness 下次上报后会自动更新。",
  "Context: {used} / {size} tokens ({percent})": "上下文 {used} / {size} tokens（{percent}）",
  "Context: {used} tokens": "上下文 {used} tokens",

  // ConversationView — shared conversation and connection blocks
  "Peer computer ({peer}) is offline; this shared conversation is temporarily unavailable":
    "对方电脑（{peer}）当前离线，共享会话暂时无法使用",
  "This shared workspace is read-only; you can't send messages to continue the conversation":
    "该共享工作区为只读模式，不能发送消息继续对话",
  "Server not connected. Connect to a server first, or switch to another Host":
    "服务器未连接，请先连接服务器，或切换到其他 Host",
  "Peer computer ({peer}) is offline; tool requests can't be confirmed right now":
    "对方电脑（{peer}）离线，暂时无法确认工具请求",
  "This shared workspace is read-only; tool requests can't be confirmed":
    "该共享工作区为只读模式，不能确认工具请求",
  "Waiting for the peer computer to confirm the tool request (on the peer computer, set this computer to \"Allow peer to approve tools\" under \"Nearby computers\")":
    "等待对方电脑确认工具请求（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）",
  "Peer computer ({peer}) is offline; questions can't be answered right now":
    "对方电脑（{peer}）离线，暂时无法回答提问",
  "This shared workspace is read-only; questions can't be answered":
    "该共享工作区为只读模式，不能回答提问",
  "Waiting for the peer computer to answer the question (on the peer computer, set this computer to \"Allow peer to approve tools\" under \"Nearby computers\")":
    "等待对方电脑回答提问（可在对方电脑的「附近电脑」里把本机设为「对方可审批工具」）",
  "The remote conversation has ended and is paused. Sending a message will automatically resume this remote conversation; if it can't be resumed, a new conversation will be created automatically.":
    "远程会话已结束，当前处于暂停状态。发送消息会自动恢复这个远程会话；若无法恢复，将自动新建一个会话。",
  "The connection to the server was lost and this conversation is paused. Reconnect to the server on the left; after reconnecting, sending a message will automatically resume this remote conversation.":
    "与服务器的连接已断开，当前会话处于暂停状态。请在左侧重新连接服务器；重连后发送消息会自动恢复这个远程会话。",
  "There are no other online Hosts. Click the server icon in the left connection bar, or connect a server in \"Settings → Servers\".":
    "当前没有其他在线的 Host。请先点击左侧连接栏的服务器图标，或在「设置 → 服务器」中连接一个服务器。",

  // ConversationView — header, empty state and scrolling
  "Rename conversation": "重命名会话",
  "From {peer}": "来自 {peer}",
  "Shared · Read-only": "共享 · 只读",
  "Shared · Continue": "共享 · 可继续",
  "Offline": "离线",
  "Local · Workspace and environment both local": "本机 · 工作区与环境统一",
  "Files {side} · {env}": "文件 {side} · {env}",
  "Open file preview": "打开文件预览",
  "Window is too narrow to open the file preview": "窗口宽度不足，无法打开文件预览",
  "Loading earlier messages…": "正在加载更早的消息…",
  "Load earlier messages": "加载更早的消息",
  "Start a conversation with {harness}": "和 {harness} 开始对话",
  "Workspace for this conversation:": "本次会话的工作区：",
  "Explain this project's structure": "介绍一下这个项目的结构",
  "Find and fix a bug in the code": "找出代码里的一个 bug 并修复",
  "Write a README for this directory": "为这个目录补一份 README",
  "Thinking…": "思考中…",
  "Back to bottom": "回到底部",
  "New content · Back to bottom": "有新内容 · 回到底部",
  "Turn navigation": "按轮次查看",
  "Jump to turn": "跳转到该轮次",
  "Search turns": "搜索轮次",
  "No matching turns": "没有匹配的轮次",
  "Attachment": "附件",

  // ConversationView — host switching and action errors
  "Failed to send": "发送失败",
  "Failed to continue": "继续失败",
  "Failed to stop": "停止失败",
  "Failed to update setting": "设置失败",
  "Failed to reply to the permission request": "回复权限请求失败",
  "Failed to answer the question": "回答提问失败",
  "Select a Host to switch to": "选择要切换到的 Host",
  "Select a Host to switch to…": "选择要切换到的 Host…",
  "Local (localhost)": "本机 (localhost)",
  "Switch Host": "切换 Host",

  // Blocks — status labels and disclosure titles
  "Done": "完成",
  "Failed": "失败",
  "In progress": "执行中",
  "Waiting": "等待中",
  "Task plan": "任务计划",
  "Session TODO list": "会话 TODO 列表",
  "TODO list": "TODO 列表",
  "Thinking": "思考过程",
  "1 tool call": "1 个工具调用",
  "{count} tool calls": "{count} 个工具调用",
  "Activity": "过程",
  "1 tool call failed": "1 个工具调用失败",
  "{count} tool calls failed": "{count} 个工具调用失败",
  "Context compacted": "上下文已压缩",
  "Compacting context…": "正在压缩上下文…",
  "Context compaction failed": "上下文压缩失败",
  "Context compaction cancelled": "上下文压缩已取消",
  "1 history item compacted": "已压缩 1 条历史",
  "{count} history items compacted": "已压缩 {count} 条历史",
  "~{tokens} tokens": "约 {tokens} tokens",
  "{pre} → {post} tokens": "{pre} → {post} tokens",

  // Composer
  "Attachments aren't supported in shared conversations": "共享会话暂不支持附件",
  "This Host doesn't support attachments; update it first": "当前 Host 不支持附件，请先升级",
  "Failed to read attachments": "读取附件失败",
  "Remove {name}": "移除 {name}",
  "Mermaid flowchart": "Mermaid 流程图",
  "Unable to render this flowchart": "无法渲染此流程图",
  "Attachments will be sent to {target}": "附件内容将发给 {target}",
  "; text files are sent as regular messages": "，文本文件将作为普通消息发送",
  "; when embedded resources are unsupported, text files are sent as regular messages":
    "，不支持内嵌资源时文本文件将作为普通消息发送",
  "; some commands may ignore attachments": "，部分命令可能忽略附件",
  "Reading attachments…": "正在读取附件…",
  "Dismiss message": "关闭提示",
  "Send a message to {harness}": "给 {harness} 发送消息",
  "Send a message to {harness}… (Enter to send, Shift+Enter for a new line)":
    "给 {harness} 发送消息…（Enter 发送，Shift+Enter 换行）",
  "This conversation can't continue right now": "此会话当前无法继续",
  "Send a message to {harness}… (/ commands, @ to reference files, Shift+Enter for a new line)":
    "给 {harness} 发送消息…（/ 命令，@ 引用文件，Shift+Enter 换行）",
  "Not connected to a server. Connect first": "未连接服务器，请先连接",
  "Add attachment": "添加附件",
  "Add attachments (up to 4, 2 MiB total, images compressed to at most 256 KiB each, 256 KiB total for UTF-8 text)":
    "添加附件（最多 4 个，共 2 MiB；图片自动压缩至最长边 1024 px、最多 256 KiB/张；UTF-8 文本共 256 KiB）",
  "Stop generating": "停止生成",
  "Send": "发送",
  "Send message": "发送消息",
  "Queued ({count})": "排队中（{count}）",
  "Withdraw": "撤回",
  "Withdraw to input": "撤回到输入框",
  "Withdraw queued message": "撤回排队消息",
  "Search models…": "搜索模型…",
  "No matching models": "没有匹配的模型",
  "Refresh model list": "刷新模型列表",
  "Refreshing model list…": "正在刷新模型列表…",
  "Could not refresh model list": "无法刷新模型列表",
  "Continue conversation": "继续会话",

  // ComposerSuggestions
  "Couldn't list workspace files": "无法列出工作区文件",
  "Failed to resume conversation": "恢复会话失败",
  "Couldn't connect to Harness": "无法连接 Harness",
  "Workspace files": "工作区文件",
  "Commands": "命令",
  "Loading Harness commands…": "正在加载 Harness 命令…",
  "Connect session and load native commands": "连接会话并加载原生命令",
  "This DSH session doesn't provide native slash commands": "当前 DSH 会话未提供原生斜杠命令",
  "This session hasn't published native slash commands yet": "当前会话尚未发布原生斜杠命令",
  "Reading directory…": "正在读取目录…",
  "No matching files": "没有匹配的文件",

  // Per-turn actions and usage
  User: "用户",
  Assistant: "助手",
  "[Image]": "[图片]",
  "Copy this turn": "复制本轮消息",
  "Fork conversation from this turn": "从此轮 Fork 会话",
  "View this turn's usage": "查看本轮额度消耗",
  "View this turn's usage · {summary}": "查看本轮额度消耗 · {summary}",
  "Copied this turn": "已复制本轮消息",
  "Conversation forked": "已 Fork 会话",
  "Failed to fork conversation": "Fork 会话失败",
  "Forking conversation…": "正在 Fork 会话…",
  "The current turn is still running": "当前轮次仍在运行",
  "The current conversation is starting; please wait": "当前会话正在启动，请稍候",
  "Shared conversations are managed by the other computer and cannot be forked here":
    "共享会话由对方电脑管理，不能在这里 Fork",
  "Turn usage": "本轮额度消耗",
  "Detailed token consumption reported for this turn": "本轮上报的详细 Token 消耗",
  "Total tokens": "总消耗",
  "Cache hit": "缓存命中",
  "Uncached input": "未缓存输入",
  "Cached input": "缓存读取",
  "Cache write": "缓存写入",
  Output: "输出",
  "Thought tokens": "思考",
  " ({count} reasoning)": "（其中推理 {count}）",
  "{count} tok": "{count} tok",
  "Usage {total}": "用量 {total}",
  "Completed {time}": "完成于 {time}",
  "Took {duration}": "耗时 {duration}",
  "{seconds}s": "{seconds}秒",
  "{minutes}m {seconds}s": "{minutes}分{seconds}秒",
  "{hours}h {minutes}m {seconds}s": "{hours}小时{minutes}分{seconds}秒",
  "No usage was reported for this turn.": "本轮未上报消耗数据。",
  "This turn is still running; usage will appear when it finishes.":
    "本轮仍在运行，结束后会显示消耗情况。",

  // PermissionCard
  "Tool request pending confirmation": "工具请求等待确认",
  "Your approval is needed": "需要你的批准",
  "Harness requests to perform an action": "Harness 请求执行操作",
  "Cancel": "取消",

  // QuestionCard
  "Yes": "是",
  "No": "否",
  "Enter an integer": "输入整数",
  "Enter a number": "输入数字",
  "One item per line": "每行一项",
  "Enter your answer": "输入你的回答",
  "Waiting for an answer": "等待回答",
  "Agent has a question for you": "Agent 想请你回答",
  "Question": "提问",
  "Required": "必填",
  "This question card has no fields to fill in.": "这张提问卡片没有可填写的字段。",
  "Submitting…": "提交中…",
  "Submit answer": "提交回答",
  "Skip without an answer and let the Agent continue": "不提供答案，让 Agent 继续",
  "Working…": "处理中…",
  "Skip": "跳过",
  "Cancel this question": "取消这次提问",
};

export default messages;
