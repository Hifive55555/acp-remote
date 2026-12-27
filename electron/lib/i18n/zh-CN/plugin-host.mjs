// Translations for the standalone extension host. Keys are the English source strings.
export default {
  "ctx.harnesses.register requires a plain object": "ctx.harnesses.register 需要一个普通对象",
  "Invalid harness id: {id} (must match {pattern})": "Harness id 无效：{id}（需匹配 {pattern}）",
  'Invalid kind for harness "{id}": {kind} (must match {pattern})':
    'Harness "{id}" 的 kind 无效：{kind}（需匹配 {pattern}）',
  'Harness "{id}" must provide a non-empty name': 'Harness "{id}" 必须提供非空 name',
  'Harness "{id}" cannot provide command when using adapter':
    'Harness "{id}" 使用 adapter 时不能同时提供 command',
  'Harness "{id}" must provide adapter or a non-empty command':
    'Harness "{id}" 必须提供 adapter 或非空 command',
  'Harness "{id}" must provide non-empty onlyA.args or onlyA.env when supportsOnlyA is true':
    'Harness "{id}" 声明 supportsOnlyA 为 true 时必须提供非空的 onlyA.args 或 onlyA.env',
  "Duplicate harness id: {id}": "Harness id 重复：{id}",
  "Core call timed out: {method}": "核心调用超时：{method}",
  "Core call failed": "核心调用失败",
  "ctx.{kind}.register requires a {label} object": "ctx.{kind}.register 需要一个{label}对象",
  "ctx.newConversations.registerForm requires a plain object":
    "ctx.newConversations.registerForm 需要一个普通对象",
  "ctx.newConversations.registerForm requires a renderForm function":
    "ctx.newConversations.registerForm 必须提供 renderForm 函数",
  "ctx.newConversations.registerForm requires an action function":
    "ctx.newConversations.registerForm 必须提供 action 函数",
  "Duplicate {label} id: {id}": "{label} id 重复：{id}",
  "{label} must provide a render function": "{label}必须提供 render 函数",
  "Unknown plugin event: {event}": "未知的插件事件：{event}",
  "Event handler must be a function": "事件处理器必须是函数",
  "ctx.effect requires a function": "ctx.effect 需要一个函数",
  "ctx.effect can only return a cleanup function or undefined":
    "ctx.effect 只能返回清理函数或 undefined",
  "Cleanup failed: {error}": "清理失败：{error}",
  "Invalid plugin entry": "无效的插件条目",
  "Plugin is missing an entry file": "插件缺少入口文件",
  "Plugin already loaded: {id}": "插件已加载：{id}",
  "The entry module must export an activate / apply function or a default function":
    "入口模块必须导出 activate / apply 函数或 default 函数",
  "activate can only return a cleanup function or undefined":
    "activate 只能返回清理函数或 undefined",
  "Plugin is not running: {pluginId}": "插件未运行：{pluginId}",
  "{label} not found: {pluginId}/{itemId}": "{label}不存在：{pluginId}/{itemId}",
  "{label} does not support actions: {pluginId}/{itemId}": "{label}不支持操作：{pluginId}/{itemId}",
  "Unknown plugin request: {method}": "未知的插件请求：{method}",
  "The page data returned by the plugin cannot be serialized": "插件返回的页面数据无法序列化",
  "Failed to handle event {event}: {error}": "事件 {event} 处理失败：{error}",
  "Plugin host is shutting down": "插件宿主正在关闭",
  Panel: "面板",
  "Sidebar component": "侧栏组件",
  "Settings page": "设置页",
  "Connection bar component": "连接栏组件",
  Contribution: "贡献",
};
