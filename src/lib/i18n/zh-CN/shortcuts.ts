// Translations for the keyboard shortcuts settings page and shortcut actions.
const messages: Record<string, string> = {
  // Shortcut action labels and descriptions
  "Keyboard shortcuts": "键盘快捷键",
  "Start a new conversation": "开始新对话",
  "Find a conversation in the sidebar": "在左侧栏查找会话",
  "Stop current turn": "停止当前回合",
  "Stop the current reply": "停止当前回复",
  "Focus message input": "聚焦消息输入框",
  "Focus the message input": "聚焦消息输入框",
  "Toggle sidebar": "切换左侧栏",
  "Show or hide the sidebar": "显示或隐藏左侧栏",
  "Toggle file preview": "切换文件预览",
  "Show or hide the file preview": "显示或隐藏文件预览",
  "Toggle light/dark mode": "切换深色/浅色模式",
  "Switch between light and dark mode": "切换深色/浅色模式",
  "Open settings": "打开设置",
  "Open ACP Remote settings": "打开 ACP Remote 设置",
  "Open this keyboard shortcuts settings page": "打开此快捷键设置页",

  // Shortcut groups
  Conversation: "对话",
  View: "视图",
  Help: "帮助",

  // ShortcutsSettingsPage.tsx
  "Shortcuts work while the ACP Remote window is focused. Changes are saved immediately.":
    "快捷键在 ACP Remote 窗口聚焦时生效，修改会立即保存。",
  "Search shortcuts…": "搜索快捷键…",
  "Search shortcuts": "搜索快捷键",
  "Reset all": "全部恢复默认",
  "No matching shortcuts": "没有匹配的快捷键",
  "Already used by {action}": "已被「{action}」使用",
  "This shortcut is already in use.": "该快捷键已被占用。",
  "This shortcut is reserved by the app or system.": "该快捷键已被应用或系统保留。",
  "Shortcuts must include Ctrl or Alt.": "快捷键必须包含 Ctrl 或 Alt。",
  "This shortcut can't be used.": "无法使用该快捷键。",
  "Recording cancelled": "已取消录制",
  "Shortcut cleared": "已清除快捷键",
  "Shortcut set to {shortcut}": "快捷键已设置为 {shortcut}",
  "Shortcut reset to default": "已恢复默认快捷键",
  "All shortcuts reset to defaults": "已恢复全部默认快捷键",
  "Press a key combination for {action}": "为「{action}」按下组合键",
  "Change shortcut for {action}": "修改「{action}」的快捷键",
  "Press a key combination, Esc to cancel, Backspace to clear":
    "按下组合键；Esc 取消，Backspace 清除",
  "Click to record a new shortcut": "点击录制新的快捷键",
  "Press keys…": "请按键…",
  "Not set": "未设置",
  "Reset {action} to its default": "将「{action}」恢复为默认快捷键",
  "Reset to default": "恢复默认",
  "Fixed shortcuts": "固定快捷键",
  "Reset zoom": "重置缩放",
  "Enter, Esc, Tab, arrow keys, text editing keys, and input methods are handled by the focused control and can't be remapped here.":
    "Enter、Esc、Tab、方向键、文本编辑键和输入法相关按键由当前焦点控件处理，不能在此重映射。",
};

export default messages;
