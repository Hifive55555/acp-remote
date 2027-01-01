// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  "Unknown platform": "未知平台",
  "Operation failed": "操作失败",
  "Display name cannot be empty": "本机显示名不能为空",
  "Sharing settings saved": "共享设置已保存",
  "Scanned for nearby computers on the local network": "已扫描局域网上的附近电脑",
  "Enter the peer computer's address": "请输入对方电脑的地址",
  "Invalid port": "端口无效",
  "Pairing with {name}. Enter the 6-digit pairing code displayed on the other computer's screen.":
    "正在与 {name} 配对，请输入对方屏幕上显示的 6 位配对码",
  "Enter the 6-digit pairing code displayed on the other computer's screen":
    "请输入对方屏幕上显示的 6 位配对码",
  "Peer computer": "对方电脑",
  "Paired with {name} and connected automatically. Shared workspaces are synced.":
    "已与 {name} 完成配对并自动连接，共享工作区已同步",
  "Paired with {name}, but automatic connection failed: {error}. Click the computer icon on the left to reconnect.":
    "已与 {name} 完成配对，但自动连接失败：{error}；可点击左侧电脑图标重新连接",
  "Unknown error": "未知错误",
  "Approved {name}'s pairing request. Ask the peer to enter the pairing code above to finish pairing.":
    "已允许 {name} 的配对请求，请让对方输入上方配对码完成配对",
  "Pairing request rejected": "已拒绝配对请求",
  "Connected to {name}": "已连接到 {name}",
  "Sharing settings (this computer)": "共享设置（本机）",
  "Allow discovery": "允许被发现",
  "Other computers on the local network can see this computer when they scan.":
    "局域网内的其他电脑扫描时可以看到这台电脑",
  "Allow pairing and connections (start listening)": "允许配对与连接（启动监听）",
  "Allow other computers to pair with and connect to this computer to access and automatically sync the workspaces and conversations shared here. Turning this off only affects other computers accessing this computer; it does not affect this computer accessing other computers.":
    "允许其他电脑配对并连入本机，访问并自动同步这里共享的工作区与会话；关闭只影响别人访问本机，不影响本机访问其他电脑。",
  "Allow pairing and connections": "允许配对与连接",
  "Share mode": "共享模式",
  "Read-only": "只读",
  "Continue": "可继续",
  "The peer computer can only view shared workspaces and conversations and cannot send messages to continue them.":
    "对方只能查看工作区与会话记录，不能发送消息继续对话。",
  "The peer computer can attach to shared workspaces and send messages to continue conversations. Tool approvals are still confirmed on this computer by default.":
    "对方可以附着共享工作区并发送消息继续对话；工具审批默认仍由本机确认。",
  'When both sides enable "Allow pairing and connections", both directions (this computer accessing the peer and the peer accessing this computer) connect automatically and sync the workspaces and conversations shared by the other side.':
    "双方都开启「允许配对与连接」时，两个方向（我访问对方、对方访问我）会自动连接并自动同步对方共享的工作区与会话。",
  'After "Allow pairing and connections" is enabled, other computers can pair with and connect to this computer, and their workspaces and conversations are synced automatically after connecting. This does not affect this computer scanning and accessing other computers that have sharing enabled. Read-only / Continue can be switched at any time.':
    "打开「允许配对与连接」后，其他电脑才能配对并连入本机，连接后自动同步这里的工作区与会话；这不影响本机扫描并访问其他已开启共享的电脑。只读 / 可继续可随时切换。",
  "This computer's display name": "本机显示名",
  "e.g. My computer": "例如 我的电脑",
  "Listening port": "监听端口",
  "The listening port is determined by the controller (default 45872)": "监听端口由控制器决定（默认 45872）",
  "Display name has unsaved changes": "显示名有未保存的修改",
  "Save display name": "保存显示名",
  "Scan for nearby computers": "扫描附近电脑",
  "Scanning…": "扫描中…",
  "Scan": "扫描",
  'No nearby computers found yet. Make sure the peer has enabled "Allow discovery", then click "Scan". You can also enter an address manually below to pair.':
    "还没有发现附近电脑。请确保对方已开启「允许被发现」，然后点击「扫描」；也可以直接在下方手动输入地址配对。",
  "No nearby computers found yet.": "暂未发现附近的电脑。",
  "Paired": "已配对",
  "Unpaired": "未配对",
  "Connected (this computer can access the peer)": "已连接（本机可访问对方）",
  "Paired, but this computer is not currently connected to the peer. Click to reconnect.":
    "已配对但当前本机未连接对方，点击重新连接",
  "Connected": "已连接",
  "Connect": "连接",
  "Pair": "配对",
  "Manual pairing": "手动配对",
  "Peer computer address, e.g. 192.168.1.23": "对方电脑的地址，例如 192.168.1.23",
  "Peer computer address": "对方电脑地址",
  "Peer computer port": "对方电脑端口",
  'The pairing code is displayed on the peer computer\'s screen. Click "Pair" and enter the 6-digit code here to finish pairing.':
    "配对码会显示在对方电脑屏幕上，点击「配对」后在此输入 6 位配对码即可完成配对。",
  "Pairing requests": "配对请求",
  "No pending pairing requests.": "没有待处理的配对请求。",
  "Unknown computer": "未知电脑",
  "Approved": "已允许",
  "Waiting for your approval": "等待你确认",
  "Pairing request · {address}": "请求配对 · {address}",
  "Pairing code": "配对码",
  "Tell the peer this 6-digit pairing code; they enter it on their computer.":
    "请把这 6 位配对码告诉对方，由对方输入",
  "Allow": "允许",
  "Reject": "拒绝",
  "Waiting for the peer's pairing code": "等待输入对方配对码",
  "Pairing started · {address}": "已发起配对 · {address}",
  "Waiting for the peer to confirm": "等待对方确认",
  "Enter 6-digit pairing code": "输入 6 位配对码",
  "Confirm pairing": "确认配对",
  "Cancel this pairing": "取消这次配对",
  "Cancel": "取消",
  'When the peer starts pairing, the pairing code is displayed here. After clicking "Allow" on this computer, the peer enters this 6-digit code to finish pairing.':
    "对方发起配对后，配对码会显示在这里；本机点「允许」后，对方输入这 6 位配对码即可完成配对。",
  "To configure the connection direction, tool approvals, and unpairing for each paired computer, click that computer's icon in the left connection panel to open its popover. Shared workspaces and conversations are listed there as well.":
    "每台已配对电脑的连接方向、工具审批与取消配对，请点击左侧连接栏中该电脑的图标在悬浮窗口中设置；共享工作区与会话也会列在那里。",
  "Pairing and connections are disabled on this computer, so other computers cannot connect to it. You can still scan for and access other computers that have sharing enabled.":
    "当前本机未开启「允许配对与连接」，其他电脑无法连入本机；你仍然可以扫描并访问其他已开启共享的电脑。",
};

export default messages;
