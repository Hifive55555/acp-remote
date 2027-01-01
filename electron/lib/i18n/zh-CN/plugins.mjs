// Translations for this backend area. Keys are the English source strings.
export default {
  "Operation failed": "操作失败",
  "Activation failed": "激活失败",
  "This version was withdrawn.": "该版本已撤销。",
  "Market revoked {id} v{version}. Check the installed copy and disable it.": "市场已撤销 {id} v{version}，请核对并停用已安装的副本。",
  "Restore failed. Backup at {path}: {error}": "恢复失败。备份保存在 {path}，错误为 {error}",
  "Previous package restored. Update failed: {error}": "已恢复之前的插件包。更新失败，原因为 {error}",
  "Installed but failed to activate: {error}": "插件已安装但激活失败，原因为 {error}",
  "Run {id} {version} from a local folder?": "从本地目录运行 {id} {version}？",
  "Local plugins run without a sandbox. They can read files, execute commands and run harnesses on SSH hosts. Only continue if you trust the code.":
    "本地插件没有沙箱隔离，可以读取文件、执行命令，也可以在 SSH 主机上运行 Harness。请仅在信任代码时继续。",
  "Until detached or the app exits, saved changes in this folder will run automatically without further confirmation.":
    "在停止调试或退出应用前，保存到此目录的代码改动会自动执行，无需再次确认。",
  "The package will remain installed after the app exits.": "退出应用后仍会保留已安装的插件。",
  "Trust and watch folder": "信任目录并自动重载",
  "Choose a plugin folder": "选择包含 plugin.json 的插件目录",
  "Choose a plugin package": "选择插件包",
  "Plugin (.tar.gz)": "插件包 (.tar.gz)",
  // Harness adapter path / string array / env / secrets validation
  "{label} must be a non-empty string": "{label} 必须是非空字符串",
  "{label} cannot exceed {max} characters (currently {current})":
    "{label} 不能超过 {max} 个字符（当前 {current}）",
  "{label} can only use forward slashes / and must not contain backslashes: {value}":
    "{label} 只能使用正斜杠 /，不能包含反斜杠：{value}",
  "{label} must not contain NUL, CR, or LF characters": "{label} 不能包含 NUL、CR 或 LF 字符",
  "{label} must be a relative path without a drive letter: {value}":
    "{label} 必须是不带盘符的相对路径：{value}",
  "{label} must not start or end with /, or contain //: {value}":
    "{label} 不能以 / 开头或结尾，也不能包含连续的 //：{value}",
  "{label} must not contain . or .. path segments: {value}":
    "{label} 不能包含 . 或 .. 路径段：{value}",
  "{field} must be an array of strings": "{field} 必须是字符串数组",
  "{field} may contain at most {max} items (currently {current})":
    "{field} 最多 {max} 项（当前 {current}）",
  "{field}[{index}] must be a string": "{field}[{index}] 必须是字符串",
  "{field}[{index}] cannot exceed {max} characters": "{field}[{index}] 不能超过 {max} 个字符",
  "{field} must be an object": "{field} 必须是对象",
  "{field} may contain at most {max} entries (currently {current})":
    "{field} 最多 {max} 项（当前 {current}）",
  "{field} has an invalid environment variable name: {key} (must match {pattern})":
    "{field} 的环境变量名无效：{key}（需匹配 {pattern}）",
  "{field}.{key} must be a string, number, or boolean":
    "{field}.{key} 的值必须是字符串、数字或布尔值",
  "secrets must be an object mapping environment variable names to secret names":
    "secrets 必须是 { 环境变量名: 密钥名 } 对象",
  "secrets may contain at most {max} entries (currently {current})":
    "secrets 最多 {max} 项（当前 {current}）",
  "secrets has an invalid environment variable name: {key} (must match {pattern})":
    "secrets 的环境变量名无效：{key}（需匹配 {pattern}）",
  "secrets.{key} must be a non-empty secret name": "secrets.{key} 必须是非空密钥名",
  "secrets.{key} has an invalid secret name: {entry} (only letters, digits, . _ : - are allowed, up to 120 characters)":
    "secrets.{key} 的密钥名无效：{entry}（只允许字母、数字、. _ : -，最长 120 个字符）",

  // Harness setup metadata / built-in Harness settings page
  "Harness setup": "Harness 设置",
  "Install the Harness CLI or ACP adapter and customize its launch settings.":
    "安装 Harness CLI 或 ACP 适配器，并自定义启动设置。",
  "setup must be an object": "setup 必须是对象",
  "setup.docs must be a string": "setup.docs 必须是字符串",
  "setup.docs must be an http(s) URL": "setup.docs 必须是 http(s) 地址",
  "setup.docs cannot exceed {max} characters (currently {current})":
    "setup.docs 不能超过 {max} 个字符（当前 {current}）",
  "setup.envHint must be a string": "setup.envHint 必须是字符串",
  "setup.envTemplate must be a string": "setup.envTemplate 必须是字符串",
  "setup.envTemplate cannot exceed {max} characters (currently {current})":
    "setup.envTemplate 不能超过 {max} 个字符（当前 {current}）",
  "setup.envHint cannot exceed {max} characters (currently {current})":
    "setup.envHint 不能超过 {max} 个字符（当前 {current}）",
  "setup.install must be an array": "setup.install 必须是数组",
  "setup.install may contain at most {max} items (currently {current})":
    "setup.install 最多 {max} 项（当前 {current}）",
  "setup.install[{index}] must be an object": "setup.install[{index}] 必须是对象",
  "setup.install[{index}].id is invalid: {id} (must match {pattern})":
    "setup.install[{index}].id 无效：{id}（需匹配 {pattern}）",
  "Duplicate setup.install id: {id}": "setup.install 的 id 重复：{id}",
  "setup.install[{index}].label must be a non-empty string":
    "setup.install[{index}].label 必须是非空字符串",
  "setup.install[{index}].label cannot exceed {max} characters":
    "setup.install[{index}].label 不能超过 {max} 个字符",
  "setup.install[{index}].description must be a string":
    "setup.install[{index}].description 必须是字符串",
  "setup.install[{index}].description cannot exceed {max} characters":
    "setup.install[{index}].description 不能超过 {max} 个字符",
  "setup.install[{index}].required must be a boolean":
    "setup.install[{index}].required 必须是布尔值",
  "setup.install[{index}].minVersion must be a string":
    "setup.install[{index}].minVersion 必须是字符串",
  "setup.install[{index}].minVersion must be a valid semantic version":
    "setup.install[{index}].minVersion 必须是有效的语义化版本",
  "setup.install[{index}].minNodeVersion must be a string":
    "setup.install[{index}].minNodeVersion 必须是字符串",
  "setup.install[{index}].minNodeVersion must be a valid semantic version":
    "setup.install[{index}].minNodeVersion 必须是有效的语义化版本",
  "setup.install[{index}].{field} must be a string":
    "setup.install[{index}].{field} 必须是字符串",
  "setup.install[{index}].{field} cannot exceed {max} characters":
    "setup.install[{index}].{field} 不能超过 {max} 个字符",
  "setup.install[{index}].{field} must not contain NUL, CR, or LF characters":
    "setup.install[{index}].{field} 不能包含 NUL、CR 或 LF 字符",
  "setup.install[{index}].packages must be an array of strings":
    "setup.install[{index}].packages 必须是字符串数组",
  "setup.install[{index}].packages may contain at most {max} items (currently {current})":
    "setup.install[{index}].packages 最多 {max} 项（当前 {current}）",
  "setup.install[{index}].packages[{packageIndex}] must be a non-empty string":
    "setup.install[{index}].packages[{packageIndex}] 必须是非空字符串",
  "setup.install[{index}].packages[{packageIndex}] is not a valid npm package spec: {value}":
    "setup.install[{index}].packages[{packageIndex}] 不是有效的 npm 包名：{value}",
  "setup.install[{index}].packages has duplicate package: {value}":
    "setup.install[{index}].packages 包含重复的包：{value}",
  "setup.auth must be an object": "setup.auth 必须是对象",
  "setup.auth.methods must be an array": "setup.auth.methods 必须是数组",
  "setup.auth.methods may contain at most {max} items (currently {current})":
    "setup.auth.methods 最多 {max} 项（当前 {current}）",
  "setup.auth.methods[{index}] must be an object": "setup.auth.methods[{index}] 必须是对象",
  "setup.auth.methods[{index}].id is invalid: {id} (must match {pattern})":
    "setup.auth.methods[{index}].id 无效：{id}（需匹配 {pattern}）",
  "Duplicate setup.auth method id: {id}": "setup.auth 方法 id 重复：{id}",
  "setup.auth.methods[{index}].kind must be one of: api-key, login, host":
    "setup.auth.methods[{index}].kind 必须是 api-key、login 或 host 之一",
  "setup.auth.methods[{index}].label must be a non-empty string":
    "setup.auth.methods[{index}].label 必须是非空字符串",
  "setup.auth.methods[{index}].label cannot exceed {max} characters":
    "setup.auth.methods[{index}].label 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].description must be a string":
    "setup.auth.methods[{index}].description 必须是字符串",
  "setup.auth.methods[{index}].description cannot exceed {max} characters":
    "setup.auth.methods[{index}].description 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].docs must be a string":
    "setup.auth.methods[{index}].docs 必须是字符串",
  "setup.auth.methods[{index}].docs must be an http(s) URL":
    "setup.auth.methods[{index}].docs 必须是 http(s) URL",
  "setup.auth.methods[{index}].docs cannot exceed {max} characters":
    "setup.auth.methods[{index}].docs 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].recommended must be a boolean":
    "setup.auth.methods[{index}].recommended 必须是布尔值",
  "setup.auth.methods[{index}].env is invalid: {env} (must match {pattern})":
    "setup.auth.methods[{index}].env 无效：{env}（需匹配 {pattern}）",
  "Duplicate setup.auth api-key env: {env}": "setup.auth 的 API Key 环境变量重复：{env}",
  "setup.auth.methods[{index}].secretKey is invalid: {secretKey} (only letters, digits, . _ : - are allowed, up to 120 characters)":
    "setup.auth.methods[{index}].secretKey 无效：{secretKey}（只允许字母、数字及 . _ : -，最多 120 个字符）",
  "setup.auth.methods[{index}].placeholder must be a string":
    "setup.auth.methods[{index}].placeholder 必须是字符串",
  "setup.auth.methods[{index}].placeholder cannot exceed {max} characters":
    "setup.auth.methods[{index}].placeholder 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].{field} must be an object":
    "setup.auth.methods[{index}].{field} 必须是对象",
  "setup.auth.methods[{index}].{field}.command must be a non-empty string":
    "setup.auth.methods[{index}].{field}.command 必须是非空字符串",
  "setup.auth.methods[{index}].{field}.command cannot exceed {max} characters":
    "setup.auth.methods[{index}].{field}.command 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].{field}.command must not contain NUL, CR, or LF characters":
    "setup.auth.methods[{index}].{field}.command 不能包含 NUL、CR 或 LF 字符",
  "setup.auth.methods[{index}].{field}.args must be an array of strings":
    "setup.auth.methods[{index}].{field}.args 必须是字符串数组",
  "setup.auth.methods[{index}].{field}.args may contain at most {max} items":
    "setup.auth.methods[{index}].{field}.args 最多 {max} 项",
  "setup.auth.methods[{index}].{field}.args[{argIndex}] must be a string of at most {max} characters":
    "setup.auth.methods[{index}].{field}.args[{argIndex}] 必须是长度不超过 {max} 个字符的字符串",
  "setup.auth.methods[{index}].{field}.args[{argIndex}] must not contain NUL, CR, or LF characters":
    "setup.auth.methods[{index}].{field}.args[{argIndex}] 不能包含 NUL、CR 或 LF 字符",
  'setup.auth.methods[{index}].provision.stdin must be "secret"':
    'setup.auth.methods[{index}].provision.stdin 必须是 "secret"',
  "setup.auth.methods[{index}].deprovision.stdin is not supported":
    "setup.auth.methods[{index}].deprovision 不支持 stdin",
  "setup.auth.methods[{index}].command must be a non-empty string":
    "setup.auth.methods[{index}].command 必须是非空字符串",
  "setup.auth.methods[{index}].command cannot exceed {max} characters":
    "setup.auth.methods[{index}].command 不能超过 {max} 个字符",
  "setup.auth.methods[{index}].command must not contain NUL, CR, or LF characters":
    "setup.auth.methods[{index}].command 不能包含 NUL、CR 或 LF 字符",
  "setup.auth.methods[{index}].args must be an array of strings":
    "setup.auth.methods[{index}].args 必须是字符串数组",
  "setup.auth.methods[{index}].args may contain at most {max} items":
    "setup.auth.methods[{index}].args 最多 {max} 项",
  "setup.auth.methods[{index}].args[{argIndex}] must be a string of at most {max} characters":
    "setup.auth.methods[{index}].args[{argIndex}] 必须是长度不超过 {max} 个字符的字符串",
  "setup.auth.methods[{index}].args[{argIndex}] must not contain NUL, CR, or LF characters":
    "setup.auth.methods[{index}].args[{argIndex}] 不能包含 NUL、CR 或 LF 字符",

  // Harness descriptor validation
  Harness: "Harness",
  'Harness of plugin "{pluginId}"': '插件 "{pluginId}" 的 Harness',
  "{prefix} definition must be an object": "{prefix} 定义必须是对象",
  "{label} is invalid: {message}": "{label} 无效：{message}",
  "{prefix} id is invalid: {id} (must match {pattern})":
    "{prefix} id 无效：{id}（需匹配 {pattern}）",
  "kind is invalid: {kind} (must match {pattern})": "kind 无效：{kind}（需匹配 {pattern}）",
  "name must be a non-empty string": "name 必须是非空字符串",
  "name cannot exceed {max} characters (currently {current})":
    "name 不能超过 {max} 个字符（当前 {current}）",
  "description must be a string": "description 必须是字符串",
  "pluginConnectionId must be a non-empty string": "pluginConnectionId 必须是非空字符串",
  "pluginConnectionId cannot exceed {max} characters":
    "pluginConnectionId 不能超过 {max} 个字符",
  "pluginConnectionId must not contain control characters": "pluginConnectionId 不能包含控制字符",
  "version must be a string": "version 必须是字符串",
  "version cannot exceed {max} characters (currently {current})":
    "version 不能超过 {max} 个字符（当前 {current}）",
  "version must not contain NUL, CR, or LF characters": "version 不能包含 NUL、CR 或 LF 字符",
  "environment must be auto, system, or managed": "environment 必须是 auto、system 或 managed",
  "minNodeVersion must be a string": "minNodeVersion 必须是字符串",
  "minNodeVersion must be a valid semantic version": "minNodeVersion 必须是有效的语义化版本",
  "supportsOnlyA must be a boolean": "supportsOnlyA 必须是布尔值",
  "creatable must be a boolean": "creatable 必须是布尔值",
  "onlyA must be an object": "onlyA 必须是对象",
  "When supportsOnlyA is true, a non-empty onlyA.args or onlyA.env is required":
    "声明 supportsOnlyA 为 true 时必须提供非空的 onlyA.args 或 onlyA.env",
  "command cannot be provided when using adapter": "使用 adapter 时不能提供 command",
  "adapter must be an object": "adapter 必须是对象",
  "adapter.files must be an array of strings": "adapter.files 必须是字符串数组",
  "Adapter file count exceeds the limit of {max} (currently {current})":
    "适配器文件数超过上限 {max}（当前 {current}）",
  "Duplicate adapter file path: {path}": "适配器文件路径重复：{path}",
  "Missing plugin directory; cannot validate adapter files":
    "缺少插件目录，无法校验适配器文件",
  "Plugin directory does not exist: {dir}": "插件目录不存在：{dir}",
  "Adapter file path is outside the plugin directory: {path}":
    "适配器文件路径超出插件目录：{path}",
  "Adapter file does not exist: {path}": "适配器文件不存在：{path}",
  "Adapter file must be inside the plugin directory (symlinks pointing outside the plugin directory are not allowed): {path}":
    "适配器文件必须位于插件目录内（不允许符号链接指向插件目录之外）：{path}",
  "Adapter file must be a regular file: {path}": "适配器文件必须是普通文件：{path}",
  "Adapter file exceeds the single-file size limit ({max} bytes): {path}":
    "适配器文件超过单文件大小上限（{max} 字节）：{path}",
  "Unable to read adapter file {path}: {error}": "无法读取适配器文件 {path}：{error}",
  "Adapter file must be UTF-8 text: {path}": "适配器文件必须是 UTF-8 文本：{path}",
  "Adapter files exceed the total size limit ({max} bytes)":
    "适配器文件总大小超过上限（{max} 字节）",
  "Must provide an adapter or a non-empty command": "必须提供 adapter 或非空 command",

  // plugin.json manifest validation
  "plugin.json must be a JSON object": "plugin.json 必须是 JSON 对象",
  "Missing id": "缺少 id",
  "id may only contain letters, digits, . _ - @": "id 只能包含字母、数字、. _ - @",
  "Unnamed plugin": "未命名插件",
  "apiVersion must be an integer": "apiVersion 必须是整数",
  "Unsupported plugin API version {apiVersion}; currently supports {supported}":
    "不支持的插件 API 版本 {apiVersion}，当前支持 {supported}",
  "Missing main": "缺少 main",
  "main must be a path relative to the plugin directory": "main 必须是相对插件目录的路径",
  "main must be inside the plugin directory": "main 必须位于插件目录内",
  "Entry file does not exist: {main}": "入口文件不存在：{main}",
  "transportMain must be a path relative to the plugin directory":
    "transportMain 必须是相对插件目录的路径",
  "transportMain must be inside the plugin directory": "transportMain 必须位于插件目录内",
  "Transport entry file does not exist: {main}": "Transport 入口文件不存在：{main}",
  "engines must be an object": "engines 必须是对象",
  "engines.acpRemote must be a non-empty string": "engines.acpRemote 必须是非空字符串",
  "Requires acpRemote {required}, currently {version}": "需要 acpRemote {required}，当前为 {version}",
  "Missing host version; cannot check engines.acpRemote":
    "缺少宿主版本，无法检查 engines.acpRemote",
  "permissions must be an array of strings and was ignored": "permissions 必须是字符串数组，已忽略",
  "PluginManager requires stateDir": "PluginManager 需要 stateDir",

  // Plugin manager state / host lifecycle messages
  "Unable to read plugin state file: {error}": "无法读取插件状态文件：{error}",
  "Failed to save plugin state: {error}": "保存插件状态失败：{error}",
  "Failed to start plugin host: {error}": "插件宿主启动失败：{error}",
  "Unable to parse plugin.json: {error}": "无法解析 plugin.json：{error}",
  "Duplicate plugin id: {id} is already used by an earlier plugin":
    "插件 id 重复：{id} 已被前面的插件使用",
  "Missing plugin id": "缺少插件 id",
  "Plugin does not exist": "插件不存在",
  "Plugin configuration is invalid and cannot be enabled": "插件配置无效，不能启用",
  "Missing secret name": "缺少密钥名",
  "Missing panel id": "缺少面板 id",
  "Plugin is not enabled or failed to load": "插件未启用或未加载成功",
  "Plugin returned invalid page data": "插件返回的页面数据无效",
  "Plugin returned an invalid action result": "插件返回的操作结果无效",
  "Missing sidebar component id": "缺少侧栏组件 id",
  "Plugin returned invalid sidebar data": "插件返回的侧栏数据无效",
  "Missing connection bar component id": "缺少连接栏组件 id",
  "Plugin returned invalid connection bar data": "插件返回的连接栏数据无效",
  "Missing settings page id": "缺少设置页 id",
  "Plugin returned invalid settings page data": "插件返回的设置页数据无效",
  "Missing pet id": "缺少桌宠 id",
  "Plugin returned invalid pet data": "插件返回的桌宠数据无效",
  "Plugin pet count exceeds the limit of {max}": "插件桌宠数量超过上限 {max}",
  "Duplicate pet id: {id}": "桌宠 id 重复：{id}",
  "Plugin host is not running": "插件宿主未运行",
  "Plugin request timed out": "插件请求超时",
  "Plugin host has stopped": "插件宿主已停止",
  "Plugin host has exited": "插件宿主已退出",
  "Plugin core call is unavailable": "插件核心调用不可用",
  "Plugin host has restarted": "插件宿主已重启",
  "Plugin host startup timed out": "插件宿主启动超时",
  "Plugin host did not return a load result": "插件宿主未返回加载结果",
  "Plugin request failed": "插件请求失败",

  // Harness contribution conflicts and adapter verification
  'Harness id "{id}" conflicts with the harness from plugin "{pluginId}"':
    'Harness id "{id}" 与插件 "{pluginId}" 的 Harness 冲突',
  'Harness kind "{kind}" conflicts with the harness from plugin "{pluginId}"':
    'Harness kind "{kind}" 与插件 "{pluginId}" 的 Harness 冲突',
  'Plugin harness count exceeds the limit of {max}; ignoring "{id}"':
    '插件 Harness 总数超过上限 {max}，已忽略 "{id}"',
  'Plugin "{pluginId}" harness "{harnessId}" is missing adapter file metadata':
    '插件 "{pluginId}" 的 Harness "{harnessId}" 缺少适配器文件元数据',
  'Plugin "{pluginId}" harness "{harnessId}" cannot read the plugin directory':
    '插件 "{pluginId}" 的 Harness "{harnessId}" 无法读取插件目录',
  "Missing checksum: {path}": "缺少校验值：{path}",
  "Path is outside the plugin directory: {path}": "路径超出插件目录：{path}",
  "File is missing: {path}": "文件缺失：{path}",
  "File points outside the plugin directory: {path}": "文件指向插件目录之外：{path}",
  "Not a regular file: {path}": "不是普通文件：{path}",
  "File exceeds the size limit: {path}": "文件超过大小上限：{path}",
  "Unable to read {path}: {error}": "无法读取 {path}：{error}",
  "File contents have changed: {path}": "文件内容已变化：{path}",
  'Plugin "{pluginId}" harness "{harnessId}" adapter files are unavailable ({failure})':
    '插件 "{pluginId}" 的 Harness "{harnessId}" 适配器文件不可用（{failure}）',

  // Plugin host crash and exit details
  "Plugin host process exited unexpectedly (code={code}, signal={signal})":
    "插件宿主进程异常退出 (code={code}, signal={signal})",
  ": {stderr}": "：{stderr}",
  "Plugin host crashed repeatedly; automatic restart stopped. {detail}":
    "插件宿主连续崩溃，已停止自动重启。{detail}",
  "Plugin host exited unexpectedly; restarting. {detail}":
    "插件宿主异常退出，正在重启。{detail}",
  "Plugin host process exited (code={code}, signal={signal})":
    "插件宿主进程退出 (code={code}, signal={signal})",
  "Unknown plugin event: {event}": "未知的插件事件：{event}",
  "Failed to write to plugin host: {error}": "写入插件宿主失败：{error}",
  "Failed to write to the plugin host: {error}": "插件宿主写入失败：{error}",
  "Plugin host script not found: {path}": "找不到插件宿主脚本：{path}",
  "Unable to start plugin host: {error}": "无法启动插件宿主：{error}",
  "Plugin host process error: {error}": "插件宿主进程错误：{error}",

  // Plugin market compatibility / install / update
  "Expected plugin ID {id}. Reopen the folder to change it.": "插件 ID 应为 {id}。如需更改，请重新打开开发目录。",
  "Choose a development folder outside the installed plugins directory": "请选择与已安装插件目录互不包含的开发目录。",
  "Plugin manifest changed. Please try again.": "插件清单已变更，请重试。",
  "Plugin reloaded": "插件已重新加载",
  "Detach the development folder before installing from the market": "请先断开开发目录，再从市场安装。",
  "Development folders cannot be removed; stop debugging instead":
    "开发目录不能移除，请改用“停止调试”。",
  "Only plugins installed from the plugin market or a package can be removed":
    "只能移除从插件市场或插件包安装的插件。",
  "Removing a plugin requires confirmation": "移除插件需要用户确认",
  "Failed to remove plugin: {error}": "移除插件失败：{error}",
  "Remove {id} {version}?": "移除 {id} {version}？",
  "This stops the plugin and deletes its files from disk.":
    "这会停止插件并删除磁盘上的插件文件。",
  "Saved settings, secrets, and plugin data are kept so a later install can reuse them.":
    "已保存的设置、密钥和插件数据会保留，之后重新安装时可以继续使用。",
  Remove: "移除",
  "Plugin installation requires confirmation": "安装插件需要用户确认",
  "Unknown publisher": "未知发布者",
  "Update {id} from {current} to {version}?": "将 {id} 从 {current} 更新到 {version}？",
  "Install and enable {id} {version}?": "安装并启用 {id} {version}？",
  "Publisher ID (reported by market): {publisher}": "发布者 ID（由市场提供）：{publisher}",
  "Market: {origin}": "市场来源：{origin}",
  "Plugins run unsandboxed Node.js code with your account permissions. They can read files and execute commands. Harnesses can also run commands on connected SSH hosts. Continue only if you trust this publisher and market.":
    "插件会以你的账户权限运行未经沙箱隔离的 Node.js 代码，可以读取文件、执行命令。Harness 插件还可以在已连接的 SSH 主机上执行命令。请仅在信任该发布者和市场时继续。",
  "Cancel": "取消",
  "Trust this version": "信任此版本",
  "Requires plugin API version {required}, currently supports {supported}":
    "需要插件 API 版本 {required}，当前支持 {supported}",
  "Requires ACP Remote {required}, currently {version}":
    "需要 ACP Remote {required}，当前为 {version}",
  "Plugin requires API version {required}, currently supports {supported}":
    "插件需要 API 版本 {required}，当前支持 {supported}",
  "Plugin requires ACP Remote {required}, currently {version}":
    "插件需要 ACP Remote {required}，当前为 {version}",
  "This plugin is already being installed or updated": "该插件正在安装或更新中",
  "Plugin not found in the plugin market": "插件市场中不存在该插件",
  "A higher version is already installed: {version}": "已安装更高版本 {version}",
  "Already up to date": "已是最新版本",
  "Invalid plugin.json in plugin package: {error}": "插件包内 plugin.json 无效：{error}",
  "Invalid plugin package manifest: {errors}": "插件包清单无效：{errors}",
  "Plugin package id ({id}) does not match market entry ({marketId})":
    "插件包 id ({id}) 与市场条目 ({marketId}) 不一致",
  "Plugin package version ({version}) does not match market entry ({marketVersion})":
    "插件包版本 ({version}) 与市场条目 ({marketVersion}) 不一致",
  "A plugin with the same name already exists in another directory: {dir}":
    "同名插件已存在于其他目录：{dir}",
  "Plugin installation path is outside the user plugins directory":
    "插件安装路径超出用户插件目录",
  "Failed to install plugin: {error}": "安装插件失败：{error}",
  "Plugin is not installed yet": "插件尚未安装",

  // Plugin market index / package fetch and extraction
  "Market entry must be an object": "市场条目必须是对象",
  "Missing valid plugin id": "缺少有效的插件 id",
  "Plugin {id} has an invalid version": "插件 {id} 的 version 无效",
  "Plugin {id} is missing a valid apiVersion": "插件 {id} 缺少有效的 apiVersion",
  "Plugin {id} is missing a download URL": "插件 {id} 缺少下载地址",
  "Plugin {id} has an invalid download URL": "插件 {id} 的下载地址无效",
  "Plugin {id} download URL must be http(s)": "插件 {id} 的下载地址必须是 http(s)",
  "Plugin {id} is missing a valid sha256 checksum": "插件 {id} 缺少有效的 sha256 校验值",
  "Plugin market index must be a JSON object": "插件市场索引必须是 JSON 对象",
  "Plugin market index is missing the plugins array": "插件市场索引缺少 plugins 数组",
  "Duplicate plugin id {id} in plugin market index; later entries were ignored":
    "插件市场索引中 {id} 重复，已忽略后续条目",
  "Ignoring invalid market entry: {error}": "忽略无效的市场条目：{error}",
  'Plugin {id} has an invalid category and was placed in "other"':
    '插件 {id} 的分类无效，已归入 "other"',
  "Plugin {id} has invalid tags that were ignored or truncated":
    "插件 {id} 的标签无效，已忽略或截断部分标签",
  "Plugin {id} has invalid platforms and was treated as desktop-only":
    "插件 {id} 的 platforms 无效，已按仅桌面端处理",
  "Plugin {id} has invalid platforms that were ignored or truncated":
    "插件 {id} 的 platforms 无效，已忽略或截断部分值",
  "Network requests are not supported in this environment": "当前环境不支持网络请求",
  "Invalid plugin market URL: {url}": "插件市场地址无效：{url}",
  "Unable to connect to plugin market: {error}": "无法连接插件市场：{error}",
  "Plugin market returned HTTP {status}": "插件市场返回 HTTP {status}",
  "Plugin market index is not valid JSON": "插件市场索引不是有效的 JSON",
  "Failed to download plugin package: {error}": "下载插件包失败：{error}",
  "Failed to download plugin package: HTTP {status}": "下载插件包失败：HTTP {status}",
  "Plugin package is too large": "插件包过大",
  "Plugin package SHA-256 verification failed": "插件包 SHA-256 校验失败",
  "Plugin package size does not match the market index": "插件包大小与市场索引不一致",
  "Plugin package contains an absolute path": "插件包包含绝对路径",
  "Plugin package contains an unsafe path": "插件包包含不安全的路径",
  "Plugin package does not contain plugin.json": "插件包内没有 plugin.json",
  "Plugin package root directory is ambiguous: multiple directories contain plugin.json":
    "插件包根目录不明确：发现多个包含 plugin.json 的目录",
  "Unable to extract plugin package: {error}": "无法解压插件包：{error}",
  "Plugin package is too large after extraction": "插件包解压后过大",
  "Plugin package format is corrupted": "插件包格式损坏",
  "Plugin package contains an unsupported file type: {type}":
    "插件包包含不支持的文件类型：{type}",
  "Plugin package contains an out-of-bounds path": "插件包包含越界路径",

  // Secret store
  "SecretStore requires file": "SecretStore 需要 file",
  "Unable to read plugin secret store: {error}": "无法读取插件密钥存储：{error}",
  "Failed to save plugin secrets: {error}": "保存插件密钥失败：{error}",
  "Unable to decrypt plugin secret {key}: {error}": "无法解密插件密钥 {key}：{error}",
  "Invalid secret name: {key}": "无效的密钥名：{key}",
  "Failed to encrypt plugin secret; storing it in plaintext locally instead: {error}":
    "加密插件密钥失败，改为本地明文存储：{error}",

  // Per-plugin storage (ctx.storage)
  "PluginStorage requires dir": "PluginStorage 需要 dir",
  "Invalid plugin id: {pluginId}": "插件 id 无效：{pluginId}",
  "Invalid plugin storage key: {key} (must be 1-120 characters without control characters)":
    "插件存储 key 无效：{key}（必须为 1–120 个字符且不含控制字符）",
  "Plugin storage value must be JSON-serializable": "插件存储值必须可 JSON 序列化",
  'Plugin storage for "{pluginId}" exceeds the 1 MiB limit ({bytes} bytes)':
    "插件「{pluginId}」的存储超过 1 MiB 上限（{bytes} 字节）",
  "Unable to read plugin storage for {pluginId}: {error}": "无法读取插件「{pluginId}」的存储：{error}",
  "Invalid plugin storage file format": "插件存储文件格式无效",
  "Failed to save plugin storage for {pluginId}: {error}": "保存插件「{pluginId}」的存储失败：{error}",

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
