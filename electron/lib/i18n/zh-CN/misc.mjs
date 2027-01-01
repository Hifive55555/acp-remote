// Translations for this backend area. Keys are the English source strings.
export default {
  ".deb installs are updated by the system package manager; in-app automatic updates are only supported for AppImage.":
    ".deb 安装由系统包管理器更新，应用内自动更新仅支持 AppImage。",
  "ACP Remote Update": "ACP Remote 更新",
  "An update is downloading, please wait.": "更新正在下载中，请稍候。",
  "Cannot read computer A's SFTP public key": "无法读取电脑 A 的 SFTP 公钥",
  "Cannot recognize the Node.js version on the server{version}: Node.js >= {minimum} is required. Make sure node runs correctly on the server, or add Node.js to PATH.":
    "无法识别服务器上的 Node.js 版本{version}：需要 Node.js >= {minimum}。请确认服务器的 node 可正常运行，或把 Node.js 加入 PATH。",
  "Checking for updates, please wait.": "正在检查更新，请稍候。",
  "Choose a local workspace": "选择本地工作区",
  "Choose a local file": "选择本地文件",
  "Current version {current}. Download the update now? You will be prompted to restart the app after the download finishes.":
    "当前版本 {current}。是否现在下载更新？下载完成后会提示重启应用。",
  "Development mode: only packaged apps check for updates.":
    "当前为开发模式，只有打包后的应用会检查更新。",
  "Download update": "下载更新",
  "Downloading an update, please wait.": "正在下载更新，请稍候。",
  "electron-updater is unavailable": "electron-updater 不可用",
  "File or directory does not exist": "文件或目录不存在",
  "File too large ({size}); only text files up to {limit} can be previewed":
    "文件过大（{size}），仅支持预览不超过 {limit} 的文本文件",
  "Host connection closed (code={code}, signal={signal})": "Host 连接已断开 (code={code}, signal={signal})",
  "Host input buffer exceeded the limit ({maxBytes} bytes); disconnected":
    "Host 输入缓冲超过上限 ({maxBytes} 字节)，已断开连接",
  "Host input channel error: {message}": "Host 输入通道错误: {message}",
  "Host input channel unavailable": "Host 输入通道不可用",
  "Host is not connected": "Host 未连接",
  "Host output frame exceeded the limit ({maxBytes} bytes); disconnected":
    "Host 输出单帧超过上限 ({maxBytes} 字节)，已断开连接",
  "Host request failed": "Host 请求失败",
  "Host script installation failed: the remote side did not return a completion marker (make sure the server has a POSIX shell and sha256sum)":
    "安装 Host 脚本失败: 远端未返回完成标记（请确认服务器可用 POSIX shell 与 sha256sum）",
  "Host script installation failed: transferred content checksum mismatch (sha256), please retry":
    "安装 Host 脚本失败: 传输内容校验不一致（sha256），请重试",
  "Host script installation failed: {detail}": "安装 Host 脚本失败: {detail}",
  "In-app automatic updates are not supported on this platform.": "当前平台不支持应用内自动更新。",
  "Invalid Host script checksum": "无效的 Host 脚本校验和",
  "Invalid SFTP private key file format: {path} (delete the file and try again)":
    "SFTP 私钥文件格式无效：{path}（请删除该文件后重试）",
  "Invalid workspace directory": "工作区目录无效",
  Later: "稍后",
  "Local (localhost)": "本机 (localhost)",
  "Missing file path": "缺少文件路径",
  "Missing host address": "缺少主机地址",
  "New version {version} available": "发现新版本 {version}",
  "New version {version} downloaded": "新版本 {version} 已下载完成",
  "No permission to read this file or directory": "没有权限读取该文件或目录",
  "No system fonts were found": "没有读取到系统字体",
  "Node.js (>=18) was not found on the server. Install Node.js on the server, or add node to PATH.":
    "服务器上未找到 Node.js (>=18)。请先在服务器安装 Node.js，或把 node 加入 PATH。",
  OK: "好",
  "Path cannot be the workspace root": "路径不能是工作区根目录",
  "Path is a directory and cannot be previewed as a file": "路径是目录，不能作为文件预览",
  "Path is not a directory": "路径不是目录",
  "Path is not a valid directory": "路径不是有效的目录",
  "Path is outside the workspace: {input}": "路径超出工作区范围: {input}",
  "Path leaves the workspace through a symbolic link": "路径通过符号链接超出了工作区范围",
  "Path must be a string": "路径必须是字符串",
  "path must be a string": "path 必须是字符串",
  "PDF file too large ({size}); only files up to {limit} can be previewed":
    "PDF 文件过大（{size}），仅支持预览不超过 {limit} 的文件",
  "Image file too large ({size}); only files up to {limit} can be previewed":
    "图片文件过大（{size}），仅支持预览不超过 {limit} 的文件",
  "Path is not a file": "路径不是文件",
  "This workspace is on a remote server and cannot be shown in the local file manager":
    "此工作区位于远程服务器，无法在本机文件管理器中显示",
  "This workspace is on the other computer and cannot be shown in the local file manager":
    "此工作区位于另一台电脑，无法在本机文件管理器中显示",
  "Reveal in file manager is not available through the web gateway test.":
    "网页网关测试中无法在文件管理器中显示",
  "Preview is not supported for this file type": "不支持预览此类型的文件",
  "Attachment not found": "找不到附件",
  "Attachment file not found": "附件文件不存在",
  "Attachment is too large to preview": "附件过大，无法预览",
  "Missing attachment": "缺少附件",
  "Invalid attachment": "无效的附件",
  "Restart now": "立即重启",
  'Restart the app now to finish installing? Choosing "Later" installs automatically the next time the app quits.':
    "立即重启应用以完成安装？选择“稍后”会在下次退出应用时自动安装。",
  "Restarting and installing the update.": "正在重启并安装更新。",
  "SFTP private key file is empty: {path}": "SFTP 私钥文件为空：{path}",
  "SFTP private key file is too large ({bytes} bytes, limit 64 KB): {path}":
    "SFTP 私钥文件过大（{bytes} 字节，上限 64 KB）：{path}",
  "SSH client (ssh) not found. On Windows, install the OpenSSH Client in Settings → Apps → Optional features, or add ssh to PATH.":
    "未找到 SSH 客户端（ssh）。Windows 请在“设置 → 应用 → 可选功能”中安装 OpenSSH 客户端，或将 ssh 加入 PATH。",
  "SSH connection failed (code {code})": "SSH 连接失败 (code {code})",
  "The Node.js version on the server is {version}, below the required {minimum}. Upgrade to Node.js >= {minimum} before connecting.":
    "服务器上的 Node.js 版本为 {version}，低于要求的 {minimum}。请升级到 Node.js >= {minimum} 后再连接。",
  "The system is missing the font query tool": "系统缺少字体查询工具",
  "The update has been downloaded; restart the app to finish installing.":
    "更新已下载，请重启应用完成安装。",
  "The update has not finished downloading and cannot be installed yet.":
    "更新尚未下载完成，无法安装。",
  "The update service did not return a check result.": "更新服务未返回检查结果。",
  "There is no update available to download.": "当前没有可下载的更新。",
  "Timed out reading system fonts": "读取系统字体超时",
  "Update checks are disabled by the ACP_REMOTE_DISABLE_UPDATER=1 environment variable.":
    "已通过环境变量 ACP_REMOTE_DISABLE_UPDATER=1 关闭更新检查。",
  "Update download failed": "更新下载失败",
  "Update service unavailable": "更新服务不可用",
  "Detected the OpenSSH client bundled with Windows (ssh.exe): it hangs when launched from Node because of stdout pipe issues, so it cannot be used to connect to servers. Install Git for Windows (it includes a working ssh that is selected automatically), or set the ACP_REMOTE_SSH_BIN environment variable to another ssh.exe.":
    "检测到 Windows 自带的 OpenSSH 客户端（ssh.exe）：它从 Node 启动时会因标准输出管道问题挂起，无法用于连接服务器。请安装 Git for Windows（自带可用的 ssh，会被自动选用），或设置环境变量 ACP_REMOTE_SSH_BIN 指向其他 ssh.exe。",
  "Unknown size": "未知大小",
  "You can try again later: {error}": "可以稍后重试：{error}",
  "{method} timed out": "{method} 超时",
};
