// Translations for controller.mjs. Keys are the English source strings.
export default {
  "Recovered the conversation index from backup.": "已从备份恢复会话索引。",
  "Cannot read the conversation index. Saving is disabled: {error}": "无法读取会话索引，已暂停保存：{error}",
  "Could not save conversations. Retrying: {error}": "会话保存失败，将重试：{error}",
  Ready: "就绪",
  "Unsupported interface language": "不支持的界面语言",
  "\n… (content too long and was truncated; original length {length} characters)":
    "\n…（内容过长已截断，原文 {length} 字符）",
  "Invalid history paging parameters": "无效的历史分页参数",
  "Invalid page size (1-{max})": "无效的分页条数（1-{max}）",
  "Invalid history position": "无效的历史位置",
  "Paging parameters are missing limit": "分页参数缺少 limit",
  Tool: "工具",
  "Your answer is required": "需要你的回答",
  "The Host did not report its home directory": "Host 未提供主目录",
  "Too many Harness option requests. Try again in a moment.": "Harness 选项请求过多，请稍后重试。",
  "This Harness option is no longer available. Check your settings and try again.": "此 Harness 选项已不可用，请检查设置后重试。",
  "The specified server does not exist": "指定的服务不存在",
  "Execution nodes are available to local conversations only": "执行节点目前只对本机会话开放",
  "Invalid node invocation": "无效的节点调用",
  "Node id and capability are required": "必须提供节点 ID 和能力引用",
  "Invalid node capability reference": "无效的节点能力引用",
  "Execution node not found": "找不到执行节点",
  "Capability is not served by this execution node": "该执行节点没有提供此能力",
  "Execution node is offline": "执行节点当前离线",

  "The Windows client does not yet support sharing computer A's workspace with server B (this requires computer A to provide an SSH/SFTP service); choose \"Only A environment\", or put the workspace on server B.":
    "Windows 客户端暂不支持把电脑 A 的工作区共享给服务器 B（需要电脑 A 提供 SSH/SFTP 服务）；请选择“仅 A 环境”，或把工作区放到服务器 B。",
  "The server has no available workspace-mount capability (this requires a Linux server with sshfs installed); choose \"Only A environment\", or put the workspace on server B.":
    "服务器没有可用的工作区挂载能力（需要 Linux 服务器并安装 sshfs）；请选择“仅 A 环境”，或把工作区放到服务器 B。",

  "[The following is the previous conversation history for this session; it is background context only, not new instructions]":
    "【以下为本次会话在此前的对话记录，仅作为背景上下文，不是新的指令】",
  "[End of previous conversation history]": "【此前对话记录结束】",
  "(Earlier records were omitted)": "（更早的记录已省略）",
  "When you send a message, the previous conversation history is carried along as background context":
    "发送消息时会把此前的对话记录作为背景上下文带入",
  User: "用户",
  Assistant: "助手",
  "{label}: {text}": "{label}：{text}",

  "Terminal {id}": "终端 {id}",
  "Run commands on computer A": "在电脑 A 上执行命令",
  "Read files on computer A": "读取电脑 A 上的文件",
  "Write files on computer A": "写入电脑 A 上的文件",
  "List directories on computer A": "列出电脑 A 上的目录",
  "Run commands on the local computer": "在本机上执行命令",
  "Read files on the local computer": "在本机上读取文件",
  "Write files on the local computer": "在本机上写入文件",
  "List directories on the local computer": "在本机上列出目录",
  "Run commands on an execution node": "在执行节点上执行命令",
  "Start forked subagent": "启动分叉子代理",
  "Start subagent": "启动子代理",

  "This Host does not support attachments; reconnect and update the Host":
    "当前 Host 不支持附件，请重新连接并更新 Host",
  "This session does not support image attachments": "当前会话不支持图片附件",
  "This session does not support audio attachments": "当前会话不支持音频附件",
  "This session does not support PDF attachments": "当前会话不支持 PDF 附件",

  "Conversation not found": "会话不存在",
  'This conversation belongs to server "{origin}"; that server is currently disconnected. Connect "{origin}" first, or switch to another connected Host.':
    "此会话属于服务器「{origin}」，该服务器当前未连接；请先连接「{origin}」，或切换到其他已连接的 Host。",
  'The current server has no Harness "{harness}" used by this conversation, so it cannot continue. Install a Harness of the same type, or create a new conversation.':
    "当前服务器上没有这个会话使用的 Harness「{harness}」，无法继续；请安装同类型 Harness，或新建会话。",
  'Harness "{name}" on the current server is unavailable: {error}, so this conversation cannot continue.':
    "当前服务器上的 Harness「{name}」不可用：{error}，无法继续这个会话。",
  "Command not found": "未找到命令",
  "The Harness CLI or adapter dependencies are not ready on {host}. Install the CLI/ACP adapter below, or check the installation and click Recheck.":
    "当前 Host「{host}」上的 Harness CLI 或适配器依赖尚未就绪。请在下方安装 CLI/ACP 适配器，或检查安装后点击“重新检测”。",
  'Harness "{name}" on the current server does not support "Only A environment", so this conversation cannot continue.':
    "当前服务器上的 Harness「{name}」不支持“仅 A 环境”，无法继续这个会话。",
  "Original server": "原服务器",
  "This computer (localhost)": "本机 (localhost)",

  'This conversation\'s workspace files are stored on server "{origin}", and the current server "{target}" cannot access them, so it cannot be switched. Switch back to the original server, or create a new conversation.':
    "此会话的工作区文件保存在服务器「{origin}」上，当前服务器「{target}」无法访问这些文件，因此不能切换；请切回原服务器，或新建会话。",
  'This conversation\'s local workspace directory does not exist: {workspace}. It cannot continue on "{target}"; restore the directory, or create a new conversation.':
    "此会话的本地工作区目录不存在：{workspace}，无法在「{target}」上继续；请恢复该目录，或新建会话。",
  "(not set)": "(未设置)",
  'The current server "{target}" has no Harness of the same type ({kind}) as this conversation, so it cannot be switched. Switch back to the original server, or create a new conversation.':
    "当前服务器「{target}」上没有与这个会话相同类型（{kind}）的 Harness，无法切换；请切回原服务器，或新建会话。",
  Unknown: "未知",
  'Harness "{name}" on the current server "{target}" is unavailable: {error}, so the conversation cannot be switched. Switch back to the original server, or create a new conversation.':
    "当前服务器「{target}」上的 Harness「{name}」不可用：{error}，无法切换；请切回原服务器，或新建会话。",
  'Harness "{name}" on the current server does not support "Only A environment", so this conversation cannot be switched. Switch back to the original server, or create a new conversation.':
    "当前服务器上的 Harness「{name}」不支持“仅 A 环境”，无法切换这个会话；请切回原服务器，或新建会话。",
  "(Only A environment)": "（仅 A 环境）",
  "(Only B environment)": "（仅 B 环境）",
  "(A+B shared environment)": "（A+B 共享环境）",
  "will resume the existing native session on that server": "会恢复该服务器上已有的原生会话",
  "will create a new native session on the new server": "会在新服务器上新建原生会话",
  'Switched from "{origin}" to "{target}" and continuing this conversation with Harness "{harness}"{envNote}; {sessionNote}, {note}.':
    "已从「{origin}」切换到「{target}」，使用 Harness「{harness}」继续此会话{envNote}；{sessionNote}，{note}。",

  "Please select an SSH alias": "请选择 SSH 别名",
  "Please enter the server address": "请填写服务器地址",
  "This server is already connecting": "该服务器正在连接中",
  "Connection cancelled": "连接已取消",
  "SSH connection failed": "SSH 连接失败",
  "Not connected to a server": "尚未连接服务器",
  "Connection changed": "连接已变化",
  "Plugin Harness is missing secrets: {secrets}": "插件 Harness 缺少密钥：{secrets}",
  "Host disconnected before sign-in completed": "Host 在登录完成前断开连接",
  "Sign-in in progress": "正在登录",
  "Signed in": "已登录",
  "Sign-in failed": "登录失败",
  "Sign-in cancelled": "登录已取消",
  "Not started": "尚未开始",
  "Unknown authentication method": "未知的认证方式",
  "A sign-in is already in progress": "已有登录正在进行",
  "Failed to start sign-in": "无法开始登录",
  "Failed to start sign-in: {error}": "无法开始登录：{error}",
  "Sign-in started": "已开始登录",
  "Sign-in job is not running": "登录任务未在运行",
  "Cancel sign-in failed: {error}": "取消登录失败：{error}",
  "Send sign-in input failed: {error}": "发送登录输入失败：{error}",
  Sent: "已发送",
  "The connected Host does not support sign-in commands; reconnect to update the Host":
    "已连接的 Host 不支持登录命令；请重新连接以更新 Host",
  "Authentication is not configured yet. Save an API key or use a sign-in method below before starting a conversation.":
    "尚未配置认证。请先保存 API Key 或使用下方的登录方式，再开始会话。",
  "Authentication is not configured yet. Use a sign-in method below before starting a conversation.":
    "尚未配置认证。请先使用下方的登录方式，再开始会话。",
  "Authentication is not configured yet. Save an API key below before starting a conversation.":
    "尚未配置认证。请先在下方保存 API Key，再开始会话。",
  "No API key or completed sign-in in ACP Remote yet. You can reuse the Host's existing CLI login/config, sign in below, or save an API key.":
    "ACP Remote 中还没有 API Key 或已完成的登录。你可以复用 Host 上已有的 CLI 登录/配置、在下方登录，或保存 API Key。",
  "No completed sign-in in ACP Remote yet. You can reuse the Host's existing CLI login/config, or sign in below.":
    "ACP Remote 中还没有已完成的登录。你可以复用 Host 上已有的 CLI 登录/配置，或在下方登录。",
  "No API key in ACP Remote yet. You can reuse the Host's existing CLI login/config, or save an API key.":
    "ACP Remote 中还没有 API Key。你可以复用 Host 上已有的 CLI 登录/配置，或保存 API Key。",
  Authentication: "认证",
  "Next step": "下一步",
  "Connect the Host first": "请先连接 Host",
  "Finish installing the Harness first": "请先完成 Harness 安装",
  "Run Check health, then create a conversation and choose a model":
    "先运行“检查健康状态”，再新建会话并选择模型",
  "Create a conversation and choose a model": "新建会话并选择模型",
  "Not configured": "未配置",
  "API key configured": "已配置 API Key",
  "Host login/config available": "可使用 Host 登录/配置",
  "Choose a sign-in method or API key below, or reuse the Host CLI login/config.":
    "在下方选择登录方式或填写 API Key，或复用 Host 上已有的 CLI 登录/配置。",
  "Choose a sign-in method or API key below.": "在下方选择登录方式或填写 API Key。",
  "Choose a sign-in method below, or reuse the Host CLI login/config.":
    "在下方选择登录方式，或复用 Host 上已有的 CLI 登录/配置。",
  "Choose a sign-in method below.": "在下方选择登录方式。",
  "Save an API key below, or reuse the Host CLI login/config.":
    "在下方保存 API Key，或复用 Host 上已有的 CLI 登录/配置。",
  "Save an API key below.": "在下方保存 API Key。",
  "Reuse the Host CLI login/config.": "复用 Host 上已有的 CLI 登录/配置。",
  "Reuse the Host's existing CLI login/config.": "复用 Host 上已有的 CLI 登录/配置。",
  "Open sign-in page": "打开登录页面",
  "Injected as {env}.": "将注入为 {env}。",
  "Remove API key": "移除 API Key",
  "Command: {command}": "命令：{command}",
  "Cancel sign-in": "取消登录",
  "Sign in again": "重新登录",
  "Sign in": "登录",
  "Host login/config": "Host 登录/配置",
  Recommended: "推荐",
  "Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host; API keys are stored encrypted and injected only when this Harness starts.":
    "选择一种认证方式。订阅登录会在 Host 上运行厂商 CLI；API Key 会加密保存，并仅在此 Harness 启动时注入。",
  "Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host, or reuse the Host CLI login/config.":
    "选择一种认证方式。订阅登录会在 Host 上运行厂商 CLI；也可以复用 Host 上已有的 CLI 登录/配置。",
  "Choose one authentication method. Subscription sign-in runs the vendor CLI on the Host.":
    "选择一种认证方式。订阅登录会在 Host 上运行厂商 CLI。",
  "Choose one authentication method. API keys are stored encrypted and injected only when this Harness starts, or reuse the Host CLI login/config.":
    "选择一种认证方式。API Key 会加密保存，并仅在此 Harness 启动时注入；也可以复用 Host 上已有的 CLI 登录/配置。",
  "Choose one authentication method. API keys are stored encrypted and injected only when this Harness starts.":
    "选择一种认证方式。API Key 会加密保存，并仅在此 Harness 启动时注入。",
  "Save an API key. API keys are stored encrypted and injected only when this Harness starts.":
    "保存 API Key。API Key 会加密保存，并仅在此 Harness 启动时注入。",
  "Sign-in output": "登录输出",
  "Copy code": "复制验证码",
  "One-time code": "一次性验证码",
  "Preparing local browser callback port…": "正在准备浏览器登录回调端口…",
  "Local browser callback port {port} is already in use. Switch to device-code sign-in instead.":
    "本地浏览器回调端口 {port} 已被占用，请改用设备码登录。",
  "Could not establish the local browser callback tunnel: {error}. Switch to device-code sign-in instead.":
    "无法建立本地浏览器登录回调隧道：{error}，请改用设备码登录。",
  "Unknown error": "未知错误",
  "setup.auth.methods[{index}].{field} must be a boolean":
    "setup.auth.methods[{index}].{field} 必须是布尔值",
  "setup.auth.methods[{index}].{field} is only supported for login methods":
    "setup.auth.methods[{index}].{field} 仅支持 login 方法",
  "Complete sign-in": "完成登录",
  "Open the sign-in page from the output or the button above. If the CLI asks you to paste a code or confirmation here, send it below.":
    "请根据输出内容或上方按钮打开登录页面。如果 CLI 要求在此粘贴验证码或确认文本，请在下方发送。",
  Send: "发送",
  "Verification code or response": "验证码或确认文本",
  "Paste the code printed by the CLI": "粘贴 CLI 输出的验证码",
  "Sign-in completed. Click Check health to verify, then start a conversation.":
    "登录已完成。请点击“检查健康状态”验证，然后开始会话。",
  "The key is encrypted in the plugin secret store and injected as {env} when this Harness starts.":
    "密钥会加密保存在插件密钥库中，并仅在此 Harness 启动时注入为 {env}。",
  "Replace API key": "替换 API Key",
  "Save API key": "保存 API Key",
  "API key": "API Key",
  "Paste the API key": "粘贴 API Key",
  "Credential saved": "凭据已保存",
  "Credential removed": "凭据已移除",
  "Connect the Host to configure this API key": "请先连接 Host 再配置此 API Key",
  "Connect the Host to remove this API key": "请先连接 Host 再移除此 API Key",
  "Failed to configure API key: {error}": "配置 API Key 失败：{error}",
  "Failed to clear API key on the Host: {error}": "清除 Host 上的 API Key 失败：{error}",
  "Saving this API key also configures it for this Harness on the target Host.":
    "保存此 API Key 时也会在目标 Host 上为这个 Harness 完成配置。",
  "Enter the verification code or confirmation text": "请输入验证码或确认文本",
  "Host is not connected; reconnect to the server first": "Host 未连接，请先重新连接服务器",
  "Reverse tunnel unavailable: the server may have disabled TCP port forwarding, or computer A's SSH connection does not allow remote forwarding":
    "反向隧道不可用：服务器可能禁用了 TCP 端口转发，或电脑 A 的 SSH 连接未允许远程转发",
  "sshfs is not installed on server B; install it first (for example, apt-get install sshfs)":
    "服务器 B 上没有安装 sshfs，请先安装（例如 apt-get install sshfs）",
  "Please select the Host to switch to": "请选择要切换到的 Host",
  "The target Host is not connected; connect to that server first": "目标 Host 未连接，请先连接该服务器",
  "The current turn is still running; cannot switch Host": "当前回合仍在运行，无法切换 Host",
  "The current conversation is starting; cannot switch Host": "当前会话正在启动，无法切换 Host",
  "Not connected to the target server; connect to this computer or a server first":
    "尚未连接目标服务器，请先连接本机或服务器",
  "The selected Harness instance does not exist": "选择的 Harness 实例不存在",
  "Harness unavailable: {reason}": "Harness 不可用: {reason}",
  "Harness is not available on the Host": "Host 上没有可用的 Harness",
  "The specified harness instance is unavailable": "指定的 Harness 实例不可用",
  "The specified Harness instance is unavailable": "指定的 Harness 实例不可用",
  'Harness "{name}" only creates conversations through its plugin, not through New Conversation':
    "Harness「{name}」只能通过插件创建会话，不能用于通用「新对话」",
  'When workspace files are on server B, only "Only B environment" is currently supported':
    "工作区文件在服务器 B 时，目前只支持“仅 B 环境”",
  'This Harness ({name}) cannot hide server B\'s native tools, so "Only A environment" is not supported':
    "该 Harness（{name}）无法隐藏服务器 B 的原生工具，不支持“仅 A 环境”",
  "Please select a workspace directory": "请选择工作区目录",
  "Please select a local workspace directory": "请选择本地工作区目录",
  "Workspace does not exist: {path}": "工作区不存在: {path}",
  "Local workspace does not exist: {path}": "本地工作区不存在: {path}",
  "Workspace path on server B must be absolute (starting with /)":
    "服务器 B 上的工作区路径必须是绝对路径（以 / 开头）",
  "New conversation": "新会话",
  "Starting Harness…": "正在启动 Harness…",
  "Added an SFTP-only public key to ~/.ssh/authorized_keys on computer A; server B mounts computer A's workspace through SSHFS instead of copying it.":
    "已在电脑 A 的 ~/.ssh/authorized_keys 添加只允许 SFTP 的公钥；服务器 B 通过 SSHFS 挂载电脑 A 的工作区，不再复制同步。",
  "Conversation deleted": "会话已删除",
  "Conversation disconnected": "会话已断开",
  "Resuming conversation…": "正在恢复会话…",
  "The old session could not be resumed, so a new remote session was created; {note}.":
    "旧会话无法恢复，已新建一个远程会话；{note}。",
  "Shared conversations are managed by the other computer": "共享会话由对方电脑管理",
  "Shared conversations do not support attachments yet": "共享会话暂不支持附件",
  "Message cannot be empty": "消息不能为空",
  "Conversation is being deleted": "会话正在删除",
  Continue: "继续",
  "The current turn is still running": "当前回合仍在运行",
  "The current conversation is starting; please wait": "当前会话正在启动，请稍候",
  "Startup cancelled": "已取消启动",
  "The current DSH session does not provide /{operation}; the draft was kept and not sent to the model.":
    "当前 DSH 会话未提供 /{operation}，已保留草稿，未发送给模型。",
  "Running…": "正在执行…",
  "Generation stopped for this turn.": "已停止本轮生成。",
  "Internal error (Harness internal error; a common cause is that the server gateway does not support the currently selected model. Switch models below the input box, or create a new conversation)":
    "Internal error（Harness 内部错误；常见原因是当前所选模型不被服务端网关支持，可在输入框下方切换模型，或新建会话）",
  "Remote execution failed: {message}": "远程执行失败：{message}",
  "The previous request cannot be continued automatically. Send a new message or start a new conversation.":
    "上次请求无法自动继续，请直接发送新消息或新建对话。",
  "Tool call": "工具调用",
  "Harness process exited (code={code}, signal={signal})": "Harness 进程已退出 (code={code}, signal={signal})",
  "Stopping…": "正在停止…",
  "No session is running": "没有正在运行的会话",
  "Session is not connected": "会话未连接",
  "Invalid answer action": "无效的回答动作",
  "The question request does not exist or has ended": "提问请求不存在或已结束",
  'Shared conversations are managed by the other computer and cannot be deleted here; unpair from "Nearby computers".':
    "共享会话由对方电脑管理，不能在这里删除；可在「附近电脑」里取消配对",
  "Shared conversations are managed by the other computer and cannot be renamed here":
    "共享会话由对方电脑管理，不能在这里重命名",
  "Shared conversations are managed by the other computer and cannot be forked here":
    "共享会话由对方电脑管理，不能在这里 Fork",
  "The selected turn was not found": "未找到所选的回合",
  "{title} (fork)": "{title}（副本）",
  "Conversation title cannot be empty": "会话标题不能为空",
  "Conversation title cannot exceed 120 characters": "会话标题不能超过 120 个字符",
  'This conversation\'s workspace is on server "{origin}", which is currently disconnected; reconnect before viewing files':
    "此会话的工作区在服务器「{origin}」上，服务器当前未连接；请重新连接后再查看文件",
  "This conversation has no readable workspace directory": "此会话没有可读取的工作区目录",
  "Missing conversation": "缺少会话",
  "Missing workspace": "缺少工作区",
  "Missing file path": "缺少文件路径",
  "Missing secret name": "缺少密钥名",
  "Secret value must be a string": "密钥值必须是字符串",
  "Unknown plugin core call: {method}": "未知的插件核心调用：{method}",
  "Missing harnessId": "缺少 harnessId",
  "Target Host does not exist": "目标 Host 不存在",
  "Plugin-linked conversations currently only support the local Host":
    "插件关联会话目前只支持本机 Host",
  "Linked conversation workspace path must be absolute": "关联会话的工作区路径必须是绝对路径",
  "Unable to create linked conversation workspace: {error}": "无法创建关联会话工作区：{error}",
  "Unable to connect to the local Host": "无法连接本机 Host",
  "Local Host is not connected": "本机 Host 未连接",
  'Harness "{harness}" is not registered locally': "本机没有注册 Harness「{harness}」",
  'Harness "{name}" is unavailable: {error}': "Harness「{name}」不可用：{error}",
  "Untitled conversation": "未命名会话",
  "This computer": "本机",
  "Shared conversations are managed by the other computer and cannot be renamed by plugins":
    "共享会话由对方电脑管理，不能由插件重命名",
  "Shared conversations are managed by the other computer and cannot be removed by plugins":
    "共享会话由对方电脑管理，不能由插件移除",
  "Plugins can only remove conversations they manage": "插件只能移除自己管理的会话",
  "Plugins cannot remove conversations created by the user": "插件不能移除用户创建的会话",
  "The conversation title was set by the user or another plugin; plugins cannot overwrite it":
    "会话标题已由用户或其他插件设置，插件不能覆盖",
  "Missing template conversation ID": "缺少模板会话 ID",
  "Invalid conversation ID": "会话 ID 无效",
  "Shared conversations cannot be used as templates": "共享会话不能用作模板",
  "Template conversation not found": "模板会话不存在",
  "Template conversation is being deleted": "模板会话正在删除中",
  "Template conversation has no Harness": "模板会话没有关联的 Harness",
  "Conversation title must be a string": "会话标题必须是字符串",
  "Conversation title cannot exceed 500 characters": "会话标题不能超过 500 个字符",
  "Conversation title contains invalid characters": "会话标题包含无效字符",
  "Unable to create the conversation": "无法创建会话",
  "Missing conversation ID": "缺少会话 ID",
  "Message content must be a string": "消息内容必须是字符串",
  "Message content is too long": "消息内容过长",
  "Message content contains invalid characters": "消息内容包含无效字符",
  "Model prompt cannot exceed {max} characters": "模型提示词不能超过 {max} 个字符",
  "Model ID cannot exceed {max} characters": "模型 ID 不能超过 {max} 个字符",
  "Invalid Harness ID": "Harness ID 无效",
  "The model returned no text": "模型没有返回任何文本",
  "The model call timed out": "模型调用超时",
  "The model call was cancelled": "模型调用已取消",
  "The selected Harness does not expose a model option": "所选 Harness 没有提供模型选项",
  'The selected Harness does not support model "{model}"; using its default model':
    "所选 Harness 不支持模型「{model}」，已改用其默认模型",
  "The conversation has no Harness": "会话没有关联的 Harness",
  "Model prompt must not be empty": "模型提示词不能为空",
  "No saved servers": "没有已保存的服务器",
  "Connection failed": "连接失败",

  // Harness setup / launch settings
  Unknown: "未知",
  Offline: "离线",
  Online: "在线",
  Ready: "就绪",
  Required: "必装",
  Optional: "可选",
  "Target Host": "目标 Host",
  "Default command": "默认命令",
  "Resolved command": "解析到的命令",
  Version: "版本",
  Status: "状态",
  "Not synced on this Host": "此 Host 尚未同步该 Harness",
  "Not available": "不可用",
  "Launch settings": "启动设置",
  "Execution environment": "运行环境",
  "Automatic (ACP Remote managed tools first, system PATH fallback)": "自动（优先使用 ACP Remote 托管环境，找不到时回退到系统 PATH）",
  "System PATH": "系统 PATH",
  "System PATH only": "仅使用系统 PATH",
  "ACP Remote managed tools": "ACP Remote 托管环境",
  "ACP Remote managed tools only": "仅使用 ACP Remote 托管环境",
  "Node.js runtime": "Node.js 运行时",
  "ACP Remote managed runtime": "ACP Remote 托管运行时",
  "System runtime": "系统运行时",
  "Will be downloaded automatically when needed": "需要时会自动下载",
  "Automatic uses the ACP Remote managed tools directory first, then a compatible executable on the Host PATH. Managed mode ignores the system PATH.":
    "自动模式优先使用 ACP Remote 托管目录，再回退到 Host PATH 中的可用程序。托管模式不会使用系统 PATH。",
  "Managed profiles": "托管 Profile",
  "Created automatically after selecting a model": "选择模型后自动创建",
  "Health": "健康状态",
  Healthy: "健康",
  Degraded: "降级",
  Unavailable: "不可用",
  Checking: "检查中",
  "Not checked yet": "尚未检查",
  "Healthy": "健康",
  "Degraded": "降级",
  "Unavailable": "不可用",
  "Checking": "检查中",
  "Node.js runtime {version} does not satisfy the required Node.js {required} for this Harness. Open Harness settings and install or recheck the Harness so ACP Remote can use its managed Node.js runtime.":
    "Node.js 运行时 {version} 不满足此 Harness 所需的 Node.js {required}。请打开 Harness 设置并安装或重新检测该 Harness，以便 ACP Remote 使用托管 Node.js 运行时。",
  "The ACP Remote managed Node.js runtime is not available on this Host. Open Harness settings and install or recheck the Harness component so ACP Remote can download it.":
    "此 Host 上无法使用 ACP Remote 托管 Node.js 运行时。请打开 Harness 设置并安装或重新检测 Harness 组件，以便 ACP Remote 下载它。",
  "The Harness runtime is not compatible with this Harness CLI. Open Harness settings and install or recheck the Harness so ACP Remote can use its managed Node.js runtime.":
    "当前 Harness 运行时与该 Harness CLI 不兼容。请打开 Harness 设置并安装或重新检测该 Harness，以便 ACP Remote 使用托管 Node.js 运行时。",
  "Created after choosing a model in the first conversation": "在第一次会话中选择模型后创建",
  "The first model/provider choice creates an isolated Profile for this Host and Harness.": "第一次选择模型或供应商后，会为此 Host 和 Harness 创建隔离的 Profile。",
  "Check health": "检查健康状态",
  "Profiles": "Profile 列表",
  "Profiles are isolated by Host, plugin, Harness and provider/model route. The active Profile is used for new sessions.": "Profile 按 Host、插件、Harness 和供应商/模型路由隔离。活动 Profile 用于新会话。",
  "Active": "活动",
  "Use for new sessions": "用于新会话",
  "Edit": "编辑",
  "Profile metadata": "Profile 元数据",
  "Credential reference is a label only. Secret values stay in the plugin secret store or Host environment and are never written to Profile state.": "凭据引用只是标签。密钥值仍保存在插件密钥存储或 Host 环境中，不会写入 Profile 状态。",
  "Save Profile": "保存 Profile",
  "Profile": "Profile",
  "Profile name": "Profile 名称",
  "Credential reference": "凭据引用",
  "Optional reference such as openai-main or deepseek-team. It does not contain the key.": "可填写 openai-main 或 deepseek-team 等引用名称，不包含密钥本身。",
  "Missing Profile": "缺少 Profile",
  "Profile does not exist": "Profile 不存在",
  "Profile name is invalid": "Profile 名称无效",
  "Credentials are not configured: {secrets}. Save them below before starting a conversation.": "尚未配置凭据：{secrets}。请先在下方保存凭据，再开始对话。",
  "Credentials": "凭据",
  "Configured": "已配置",
  "Missing": "缺少",
  "Harness credentials": "Harness 凭据",
  "Secret values are encrypted in the plugin secret store and injected only when this Harness starts. They are never written to Profile state or Host logs.": "密钥值会加密保存在插件密钥存储中，仅在 Harness 启动时注入，不会写入 Profile 状态或 Host 日志。",
  "Save credential": "保存凭据",
  "Credential type": "凭据类型",
  "API key or secret": "API Key 或密钥",
  "Required before the first conversation": "首次对话前必须填写",
  "Enter a new value to replace the saved credential": "输入新值以替换已保存的凭据",
  "Unknown credential type": "未知凭据类型",
  "Credential value is required": "必须填写凭据值",
  "Profiles found on Host": "Host 上发现的 Profile",
  "These are isolated ACP Remote Profile directories detected on this Host.": "这是在此 Host 上检测到的隔离 ACP Remote Profile 目录。",
  Customized: "已自定义",
  "Plugin defaults": "插件默认值",
  "Managed tools directory": "托管安装目录",
  "Harness status": "Harness 状态",
  "Install CLI / ACP adapter": "安装 CLI / ACP 适配器",
  "Install {label}": "安装 {label}",
  "Install {harness}": "安装 {harness}",
  Recheck: "重新检测",
  "Installation docs": "安装文档",
  "Reset launch settings": "恢复默认设置",
  "Command path": "命令路径",
  "Extra arguments": "附加参数",
  "Environment variables": "环境变量",
  "Save launch settings": "保存启动设置",
  "Command path cannot exceed {max} characters": "命令路径不能超过 {max} 个字符",
  "Command path must not contain NUL, CR, or LF characters":
    "命令路径不能包含 NUL、CR 或 LF 字符",
  "Extra arguments may contain at most {max} items (plugin defaults use {base})":
    "附加参数最多 {max} 项（插件默认值已占用 {base} 项）",
  "Each argument cannot exceed {max} characters": "每个参数不能超过 {max} 个字符",
  "Invalid environment line {line}: expected KEY=value or a comment": "环境变量行无效（第 {line} 行）：应使用 KEY=value 或 # 注释",
  "Environment variable {key} cannot exceed {max} characters":
    "环境变量 {key} 不能超过 {max} 个字符",
  "Environment variable {key} is duplicated": "环境变量 {key} 重复",
  "Environment variables may contain at most {max} items (plugin defaults use {base})":
    "环境变量最多 {max} 项（插件默认值已占用 {base} 项）",
  "Host is offline. You can still save launch settings; installation and detection require a connected Host.":
    "目标 Host 当前离线。仍可保存启动设置；安装与检测需要先连接 Host。",
  "The Host does not list this Harness yet. Run Recheck; if you just enabled or updated the plugin, reconnect the Host.":
    "目标 Host 尚未列出此 Harness。请点击“重新检测”；如果刚启用或更新了插件，请重新连接 Host。",
  "Harness sync failed: {error}": "Harness 同步失败：{error}",
  "Command {command} was not found on {host}. Install the CLI/ACP adapter below, or enter a custom command path and save.":
    "在 {host} 上未找到命令 {command}。请安装下面的 CLI/ACP 适配器，或填写自定义命令路径后保存。",
  "{harness} is not ready on {host}. ACP Remote can install the required component from this Harness page. If installation has already run, use Recheck.":
    "{host} 上的 {harness} 尚未就绪。ACP Remote 可以从此 Harness 页面安装所需组件。如果已经安装过，请点击“重新检测”。",
  "{harness} command {command} was not found on {host}. ACP Remote will install the required component when the plugin provides an installer.":
    "{host} 上未找到 {harness} 命令 {command}。插件提供安装器时，ACP Remote 会自动安装所需组件。",
  "Custom command {command} was not found on {host}. Fix it under Launch settings, or reset to the plugin defaults.":
    "在 {host} 上未找到自定义命令 {command}。请在“启动设置”中修正，或恢复插件默认值。",
  "This Host does not support one-click installation. Reconnect to update the Host, or run the install command manually.":
    "当前 Host 不支持一键安装。请重新连接以更新 Host，或按下面的命令手动安装。",
  "No installation guide is provided by this plugin. Install a CLI that provides {command} on the Host, or set a custom command path below.":
    "该插件没有提供安装说明。请在 Host 上安装提供 {command} 的 CLI，或在下方填写自定义命令路径。",
  "One-click install runs the official installer on {host} and keeps npm packages under the ACP Remote managed tools directory.":
    "一键安装会在 {host} 上运行官方安装器，并将 npm 包保存在 ACP Remote 托管目录。",
  "A custom command is set, so one-click install is hidden. Fix or reset the command path above, or install the component manually.":
    "当前设置了自定义命令，因此不显示一键安装。请先修正或恢复上面的命令路径，或手动安装组件。",
  "Install the following components on {host}, then click Recheck. Some components can also be installed in one click when the Host supports it.":
    "请在 {host} 上安装以下组件，然后点击“重新检测”。Host 支持时，部分组件也可一键安装。",
  "Install the following components on {host}, then click Recheck.":
    "请在 {host} 上安装以下组件，然后点击“重新检测”。",
  "Manual install command: {command}": "手动安装命令：{command}",
  "One-click install uses the managed tools directory and does not modify the global npm prefix.":
    "一键安装使用托管目录，不会修改全局 npm 前缀。",
  "Values are stored in plaintext; do not put API keys or tokens here.":
    "这些值会明文保存，请不要填写 API Key 或 Token。",
  "Launch settings are stored in plaintext; do not put API keys or tokens here.":
    "启动设置会明文保存在本机状态与 Host 注册表中，请不要填写 API Key 或 Token。",
  "Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.":
    "这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  "Use the template in the field as a starting point. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.":
    "可以以字段中的模板作为起点。这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  "Use the template in the field as a starting point. One KEY=value per line; lines starting with # are ignored. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.":
    "可以以字段中的模板作为起点。每行一个 KEY=value；以 # 开头的行为注释。这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  "# Example for a non-secret variable\n# BASE_URL=https://api.example.com\n# LOG_LEVEL=info":
    "# 非密钥变量示例\n# BASE_URL=https://api.example.com\n# LOG_LEVEL=info",
  "One KEY=value per line; lines starting with # are ignored. Values are stored in plaintext; do not put API keys or tokens here.":
    "每行一个 KEY=value；以 # 开头的行为注释。这些值会明文保存，请不要填写 API Key 或 Token。",
  "One KEY=value per line; lines starting with # are ignored. Values are stored in plaintext; do not put API keys or tokens here. Environment values are passed as-is; shell variables such as $HOME are not expanded.":
    "每行一个 KEY=value；以 # 开头的行为注释。这些值会明文保存，请不要填写 API Key 或 Token。环境变量的值会原样传给 Harness，不会展开 $HOME 等 shell 变量。",
  "These settings apply only to {host}. Leave a field empty to use the plugin defaults.":
    "这些设置只作用于 {host}；留空则使用插件默认值。",
  "Resolved on the target Host. Enter a command name or full path (~ and $HOME are expanded); leave empty for the plugin default.":
    "在目标 Host 上解析。可填写命令名或完整路径（支持 ~ 与 $HOME 展开）；留空使用插件默认值。",
  "Resolved on the target Host. Enter a command name or path to an executable file (~ and $HOME are expanded); leave empty for the plugin default.":
    "在目标 Host 上解析。可填写命令名或可执行文件的路径（支持 ~ 与 $HOME 展开）；留空使用插件默认值。",
  "One argument per line; appended after the default arguments.":
    "每行一个参数，追加在默认参数之后。",
  "{plugin}: install the Harness CLI or ACP adapter and customize how it starts on each Host.":
    "{plugin}：安装 Harness CLI 或 ACP 适配器，并自定义它在各 Host 上的启动方式。",
  "Missing Host": "缺少 Host",
  "Host is not connected": "Host 未连接",
  "Package installation is not supported by this Host": "当前 Host 不支持包安装",
  "Missing install component": "缺少安装组件",
  "This component has no one-click installer": "该组件没有一键安装方式",
  "Installation failed": "安装失败",
  "Installation failed: {error}": "安装失败：{error}",
  "The packages were installed, but refreshing the Harness list failed: {error}":
    "包已安装，但刷新 Harness 列表失败：{error}",
  "Unsupported Harness settings action": "不支持的 Harness 设置操作",
  "Failed to sync Harness settings to the Host": "同步 Harness 设置到 Host 失败",
  "This plugin does not provide a configurable Harness": "该插件没有可配置的 Harness",
  "Failed to load plugin market": "加载插件市场失败",
  "Automatic Harness plugin installation failed: {error}":
    "自动安装 Harness 插件失败：{error}",
  "Automatic Harness dependency installation failed: {label}":
    "自动安装 Harness 依赖失败：{label}",
  "Archived": "已归档",
  "已归档": "已归档",
  "Failed to continue": "继续失败",
  "A running conversation cannot be archived": "运行中的会话无法归档",
  "Tag name must be a string": "标签名称必须是字符串",
  "Tag name cannot be empty": "标签名称不能为空",
  "A tag with this name already exists": "已存在同名标签",
  "Tag not found": "标签不存在",
  "This tag is managed by the system": "该标签由系统管理",
};
