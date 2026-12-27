// Translations for this UI area. Keys are the English source strings.
const messages: Record<string, string> = {
  // PluginSettingsPage
  Running: "运行中",
  Disabled: "已停用",
  Loading: "加载中",
  "Failed to load": "加载失败",
  "Invalid configuration": "配置无效",
  Official: "官方",
  "Local source": "本地",
  "Operation failed": "操作失败",
  "Failed to reload plugins": "重新加载失败",
  "Failed to load the plugin market": "获取插件市场失败",
  "Updated to v{version}": "已更新到 v{version}",
  "Installed v{version}": "已安装 v{version}",
  "Operation complete": "操作完成",
  "Back to plugins": "返回插件",
  "Plugin settings": "插件设置",
  "This plugin does not exist or has been uninstalled.": "该插件不存在或已被卸载。",
  "This plugin has no configurable settings.": "该插件没有可配置的设置。",
  "The plugin has not loaded successfully. Reload it or check the error message.":
    "插件尚未加载成功，请重新加载或查看错误信息。",
  "The plugin is disabled. Enable it to open its settings.": "插件已停用，启用后可打开设置。",
  Plugins: "插件",
  "Plugins are trusted local code that runs in a separate extension host process. Make sure the source is trustworthy before enabling one; disabling a plugin immediately unregisters its event listeners and cleanup hooks.":
    "插件是可信的本地代码，运行在独立的扩展宿主进程中。启用前请确认来源可信；禁用插件会立即卸载它注册的事件监听和清理钩子。",
  "Reload plugins": "重新加载插件",
  "Installed plugins": "已安装的插件",
  "Enable plugins only from sources you trust.": "请只启用来自可信来源的插件。",
  "No plugins installed yet. You can install them from the plugin market below.":
    "尚未安装插件。可以从下方插件市场安装。",
  "Update available": "可更新",
  "Permissions: {permissions}": "权限声明：{permissions}",
  "Contributed harnesses: {harnesses}": "贡献的 Harness：{harnesses}",
  "Contributed themes: {themes}": "贡献的主题：{themes}",
  "{name} (adapter)": "{name}（适配器）",
  "Invalid harness contributions: {errors}": "Harness 贡献无效：{errors}",
  Settings: "设置",
  Disable: "停用",
  Enable: "启用",
  "Plugin market": "插件市场",
  "Download and update plugins from the extension source.": "从扩展源下载和更新插件。",
  "Source:": "扩展源：",
  Refresh: "刷新",
  "Search by plugin name, ID, or description": "搜索插件名称、ID 或描述",
  "Search the plugin market": "搜索插件市场",
  "Clear search": "清空搜索",
  "{count} plugin update available: {names}.": "有 {count} 个插件可更新：{names}。",
  "{count} plugin updates available: {names}.": "有 {count} 个插件可更新：{names}。",
  "Market warnings: {warnings}": "市场提示：{warnings}",
  "Loading the plugin market…": "正在获取插件市场…",
  "No plugins are available in the plugin market yet.": "插件市场暂时没有可用插件。",
  "All market plugins are installed.": "市场中的插件均已安装。",
  "No matching plugins found.": "没有找到匹配的插件。",
  "Incompatible with this version": "当前版本不兼容",
  "Update to v{version}": "更新到 v{version}",
  Install: "安装",
  "Up to date": "已是最新",

  // PluginPanelView
  Submit: "提交",
  "Failed to load the plugin page": "加载插件页面失败",
  "Failed to save": "保存失败",
  "Plugin action failed": "插件操作失败",
  "Loading the plugin page…": "正在加载插件页面…",

  // PluginConnectionEntries
  "Failed to load the connection bar": "加载连接栏失败",
  "Connection failed": "连接失败",
  "Current workspace": "当前工作区",

  // PluginVisuals
  "No share data yet": "暂无占比数据",
  "Largest share": "最高占比",
};

export default messages;
