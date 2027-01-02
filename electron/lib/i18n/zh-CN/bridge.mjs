// Translations for bridge-a.mjs. Keys are the English source strings.
export default {
  "\n… ({remaining} more entries not shown; {total} total)":
    "\n…（还有 {remaining} 个条目未显示，共 {total} 个）",
  "\n…(output truncated; total length {length} characters)": "\n…(输出已截断，共 {length} 字符)",
  "(empty directory)": "(空目录)",
  "(empty file)": "(空文件)",
  "Bridge workspace not found (the conversation may be closed)": "桥接工作区未找到（会话可能已关闭）",
  "Command timed out ({limit} ms)\n--- stdout ---\n{stdout}\n--- stderr ---\n{stderr}":
    "命令超时（{limit} ms）\n--- stdout ---\n{stdout}\n--- stderr ---\n{stderr}",
  "File too large ({size} bytes); at most 8 MB can be written":
    "文件过大（{size} 字节），最多写入 8 MB",
  "File too large ({size} bytes); only text files smaller than 2 MB can be read":
    "文件过大（{size} 字节），只支持读取小于 2 MB 的文本文件",
  "Invalid bridge request": "无效的桥接请求",
  "Node bridge is not enabled": "节点桥接未启用",
  "Path cannot be the workspace root": "路径不能是工作区根目录",
  "Path escapes the workspace through a symlink": "路径通过符号链接超出了工作区范围",
  "The path changed during validation; please try again": "路径在校验期间发生了变化，请重试",
  "Unable to resolve path": "无法解析路径",
  "Unable to start {file} on computer A: {error}": "无法在电脑 A 上启动 {file}: {error}",
  "Unknown bridge method: {method}": "未知的桥接方法: {method}",
  "Wrote file on computer A: {path} ({length} characters)":
    "已写入电脑 A 上的文件: {path} ({length} 字符)",
  "content must be a string": "content 必须是字符串",
};
