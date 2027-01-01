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
  'Harness "{id}" has an invalid environment': 'Harness "{id}" 的 environment 无效',
  'Harness "{id}" must provide non-empty onlyA.args or onlyA.env when supportsOnlyA is true':
    'Harness "{id}" 声明 supportsOnlyA 为 true 时必须提供非空的 onlyA.args 或 onlyA.env',
  "Duplicate harness id: {id}": "Harness id 重复：{id}",
  "Core call timed out: {method}": "核心调用超时：{method}",
  "Core call failed": "核心调用失败",
  "Invalid plugin storage key: {key} (must be 1-120 characters without control characters)":
    "插件存储 key 无效：{key}（必须为 1–120 个字符且不含控制字符）",
  "Plugin storage value must be JSON-serializable": "插件存储值必须可 JSON 序列化",
  "Missing template conversation ID": "缺少模板会话 ID",
  "Conversation title must be a string": "会话标题必须是字符串",
  "Missing conversation ID": "缺少会话 ID",
  "Message content must be a string": "消息内容必须是字符串",
  "Model must be a string": "模型必须是字符串",
  "Harness must be a string": "Harness 必须是字符串",
  "ctx.{kind}.register requires an object": "ctx.{kind}.register 需要一个对象",
  "ctx.{kind}.register requires a {label} object": "ctx.{kind}.register 需要一个{label}对象",
  "ctx.{kind}.register requires a {method} function": "ctx.{kind}.register 必须提供 {method} 函数",
  "Invalid {kind} id: {id}": "{kind} id 无效：{id}",
  "ctx.newConversations.registerForm requires a plain object":
    "ctx.newConversations.registerForm 需要一个普通对象",
  "ctx.newConversations.registerForm requires a renderForm function":
    "ctx.newConversations.registerForm 必须提供 renderForm 函数",
  "ctx.newConversations.registerForm requires an action function":
    "ctx.newConversations.registerForm 必须提供 action 函数",
  "Duplicate {kind} id: {id}": "{kind} id 重复：{id}",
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
  "Desktop pet": "桌宠",
  "Settings page": "设置页",
  "Connection bar component": "连接栏组件",
  Contribution: "贡献",
  "Too many pets in one plugin (max {max})": "单个插件的桌宠过多（最多 {max} 个）",

  // Theme contributions
  "ctx.themes.register requires a plain object": "ctx.themes.register 需要一个普通对象",
  "Invalid theme pack id: {id} (must match {pattern})":
    "主题包 id 无效：{id}（需匹配 {pattern}）",
  'Theme pack "{id}" must provide a non-empty name': '主题包 "{id}" 必须提供非空 name',
  'Theme pack "{id}" name is too long (max {max} characters)':
    '主题包 "{id}" 的 name 过长（最多 {max} 个字符）',
  'Theme pack "{id}" description must be a string': '主题包 "{id}" 的 description 必须是字符串',
  'Theme pack "{id}" description is too long (max {max} characters)':
    '主题包 "{id}" 的 description 过长（最多 {max} 个字符）',
  'Theme pack "{id}" must provide a non-empty themes array':
    '主题包 "{id}" 必须提供非空的 themes 数组',
  'Theme pack "{id}" has too many themes (max {max})':
    '主题包 "{id}" 的 themes 过多（最多 {max} 个）',
  'Theme pack "{id}" has an invalid theme entry': '主题包 "{id}" 含有无效的主题条目',
  'Invalid theme id in pack "{id}": {themeId}': '主题包 "{id}" 中的主题 id 无效：{themeId}',
  'Theme pack "{id}" has duplicate theme id: {themeId}':
    '主题包 "{id}" 的主题 id 重复：{themeId}',
  'Theme pack "{id}" theme "{themeId}" must have mode "light" or "dark"':
    '主题包 "{id}" 的主题 "{themeId}" 的 mode 必须是 "light" 或 "dark"',
  'Theme pack "{id}" has more than one "{mode}" theme': '主题包 "{id}" 有多个 "{mode}" 主题',
  'Theme pack "{id}" theme "{themeId}" name must be a string':
    '主题包 "{id}" 的主题 "{themeId}" 的 name 必须是字符串',
  'Theme pack "{id}" theme "{themeId}" name is too long (max {max} characters)':
    '主题包 "{id}" 的主题 "{themeId}" 的 name 过长（最多 {max} 个字符）',
  'Theme pack "{id}" theme "{themeId}" must provide a non-empty colors object':
    '主题包 "{id}" 的主题 "{themeId}" 必须提供非空的 colors 对象',
  'Theme pack "{id}" theme "{themeId}" has an unknown color token: {token}':
    '主题包 "{id}" 的主题 "{themeId}" 含有未知的颜色 token：{token}',
  'Theme pack "{id}" theme "{themeId}" has an invalid value for color token: {token}':
    '主题包 "{id}" 的主题 "{themeId}" 的 token 值无效：{token}',
  "Duplicate theme pack id: {id}": "主题包 id 重复：{id}",
  "Too many theme packs in one plugin (max {max})": "单个插件的主题包过多（最多 {max} 个）",
  "Plugin theme pack count exceeds the limit of {max}": "插件主题包数量超过上限 {max}",
};
