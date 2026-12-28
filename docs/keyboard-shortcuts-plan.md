# 快捷键与配套管理（研究草案）

> 状态：首期已按本方案实现；缩放可配置、插件快捷键等后续阶段仍为计划。
> 分支：`feat/keyboard-shortcuts`；工作区：`acp-remote-wt-shortcuts`。
> 目标：为 ACP Remote 桌面客户端建立一套统一、可配置的应用内快捷键，并在「设置」中提供对应的快捷键管理页；不改 Host、远程协议或插件运行时。

## 一、结论摘要

1. **现状没有统一的快捷键系统。** 渲染层只有各组件零散的 `keydown` 处理（Esc、Enter、方向键、输入法保护等）；应用级只有主进程的 3 组缩放动作（`Ctrl+=` / `Ctrl+-` / `Ctrl+0`，以及小键盘等价键）。
2. **建议在渲染层做集中式命令注册表。** 用纯函数模块统一描述动作、规范化组合键、匹配键盘事件、检测冲突和读写覆盖配置；`App.tsx` 只安装一个全局监听，复用已有回调（新对话、搜索、设置、侧栏切换等）。
3. **配套管理落在「设置 → 键盘快捷键」。** 新增设置页支持按组查看动作、搜索、录制新组合键、单条重置、全部恢复默认、冲突/保留键提示；配置存 `localStorage`，与外观、字体、语言的偏好存储方式一致，不经过 Host。
4. **区分「可配置的全局命令」与「固定的局部按键」。** 全局命令默认必须带 `Ctrl`/`Alt` 修饰键；Enter、Esc、Tab、方向键、输入法组合、文本编辑键、缩放键以及弹窗/下拉菜单的交互键不进入可配置列表，避免破坏输入、焦点管理和无障碍。
5. **需要顺带处理 Electron 默认菜单。** 当前窗口只设置了 `autoHideMenuBar: true`，没有显式清空应用菜单；默认菜单的隐藏加速键（重载、开发者工具等）仍可能先于渲染层抢键。建议实现时显式移除默认菜单（必要时只在开发环境保留一个精简菜单）。
6. **初始建议 8 个默认快捷键**（详见第四节）：新对话 `Ctrl+N`、搜索会话 `Ctrl+K`、停止当前回合 `Ctrl+.`、聚焦输入框 `Ctrl+L`、切换左栏 `Ctrl+B`、切换文件预览 `Ctrl+Shift+B`、打开设置 `Ctrl+,`、打开快捷键设置 `Ctrl+/`。主题切换先作为未绑定动作，后续再考虑上一/下一个会话、关闭预览标签页等。

## 二、现状盘点

### 2.1 主进程

| 位置 | 现状 | 影响 |
| --- | --- | --- |
| `electron/main.mjs` `createWindow()` | `autoHideMenuBar: true`，没有 `Menu.setApplicationMenu(...)` | Electron 默认菜单仍然存在；隐藏的菜单加速键（`Ctrl+R` 重载、`Ctrl+Shift+I` 开发者工具等）仍会生效，可能抢在渲染层之前处理按键 |
| `electron/main.mjs` `before-input-event` | 调用 `zoomActionForInput()` 拦截 `Ctrl/Cmd + =/+/-/0` 及小键盘对应键，阻止默认行为并修改缩放级别 | 缩放键在主进程被消费，渲染层收不到；若要可配置，必须和主进程同步配置或继续保留为固定键 |
| `electron/lib/zoom-shortcuts.mjs` | `Ctrl+=`、`Ctrl++`、`Ctrl+-`、`Ctrl+0`，带 `control` 或 `meta` 且不带 `alt`；缩放级别限制在 `-4..4`，步长 `0.5` | 现有行为已由 `tests/zoom-shortcuts.test.mjs` 覆盖，文档 `docs/sessions.md` 也有说明 |
| `electron/preload.cjs` | 暴露 `platform: process.platform` | 渲染层可直接拿到 `linux` / `win32` / `darwin`，用于显示 `Ctrl` 或 `⌘`；demo bridge 也提供了 `platform` 字段 |
| 全局快捷键 | 没有使用 Electron `globalShortcut` | 维持现状：快捷键只在窗口聚焦时生效，不抢占操作系统其他应用的按键 |

### 2.2 渲染层的按键处理

| 位置 | 现有按键行为 | 注意点 |
| --- | --- | --- |
| `src/App.tsx` | 窄窗全屏侧栏打开时，`Escape` 关闭侧栏；会检查 `event.defaultPrevented` 以及 `.modal-overlay` / `.dropdown-menu` / `.conn-menu` | 目前唯一接近应用级快捷键的监听；仅管 Esc |
| `src/components/ui.tsx` `Modal` | `Escape` 关闭弹窗（Dropdown 打开时让给 Dropdown）；`Tab` / `Shift+Tab` 焦点循环；关闭后恢复打开前焦点 | 全局快捷键在弹窗打开时应暂停；录制快捷键时不能让 Esc 关闭设置弹窗 |
| `src/features/tutorial/TutorialExperience.tsx` | 捕获阶段监听 `Escape` 退出教程并停止传播 | 教程打开时全局快捷键应暂停 |
| `src/components/ReplyImage.tsx` | 捕获阶段监听 `Escape` 关闭图片预览遮罩 | 遮罩打开时应暂停全局快捷键 |
| `src/components/PreviewSidebar.tsx` | 标签右键菜单 `Escape` 关闭；宽度拖拽条用方向键调宽；文件树拖拽条支持 `Home` / `End` / 方向键 | 未来若要加「关闭预览标签页」「切换标签」需要把标签操作暴露给 App 或上提状态 |
| `src/components/Sidebar.tsx` | 连接菜单 `Escape` 关闭；搜索输入框 `Escape` 先清空再关闭搜索 | 输入框内的局部处理应优先于全局快捷键 |
| `src/components/Composer.tsx` | `Enter` 发送、`Shift+Enter` 换行；忽略输入法组合态（`isComposing` / `keyCode === 229`） | 全局快捷键不能在输入法组合期间触发 |
| `src/components/ComposerSuggestions.tsx` | 建议列表打开时拦截方向键、`Tab`、`Enter`、`Escape`；带 `Ctrl/Meta/Alt/Shift` 时不拦截 | 带修饰键的全局快捷键仍能正常工作，这符合预期 |
| `src/components/Dropdown.tsx` / `FontPicker.tsx` / `ContextMenu.tsx` / `TooltipLayer.tsx` | `Escape` 关闭菜单/浮层，方向键/`Home`/`End` 导航或 `Escape` 隐藏提示 | 浮层打开时应暂停全局快捷键 |
| `src/components/NewConversationModal.tsx` / `RenameConversationModal.tsx` / `PeerSettingsPage.tsx` | 单行输入框 `Enter` 提交 | 属于控件局部行为，不应被全局快捷键覆盖 |
| `src/components/ImagePreview.tsx` | `Ctrl/Meta + 滚轮`缩放图片 | 与窗口缩放不冲突，保留 |

现状有两个结构性问题：

- 各组件各自在 `document` / `window` 上挂监听，捕获和冒泡阶段混用，只有少数地方检查 `event.defaultPrevented`；再增加应用级快捷键容易互相抢先。
- 所有监听都散落在组件内，没有动作清单，也没有统一的组合键格式化、冲突检测和持久化位置。

### 2.3 设置页、存储与文案

- `src/components/AppSettingsModal.tsx` 当前有 7 个设置页：外观、语言、网络、服务器、附近电脑共享、插件、关于与更新。页面组件位于 `src/components/*SettingsPage.tsx`，外观/主题/字体/语言偏好通过 props 从 `App.tsx` 传入。
- 偏好主要存在 `localStorage`（`acp-remote-theme`、`acp-remote-font-family`、`acp-remote-language`、侧栏状态等），键名统一以 `acp-remote-` 开头；只有需要主进程/Host 参与的状态才走 IPC 或 `state.json`。
- `App.tsx` 已经集中持有新对话、搜索、设置、侧栏、预览、主题、取消回合等动作的入口，适合直接作为快捷键动作的落点。
- 文案遵循「英文源字符串 + `t(...)`」：中文目录在 `src/lib/i18n/zh-CN/` 按区域拆分，由 `index.ts` 合并；新增快捷键页应增加独立分组文件。
- 现有测试主要是 Node 纯函数测试、少量 React `renderToString` 和模块边界检查；没有浏览器端 E2E 框架。纯逻辑模块非常适合用 `node:test` 覆盖，界面交互以手动清单和少量渲染测试补充。

### 2.4 插件与平台

- 插件系统目前提供设置页、面板、侧栏卡片、连接栏、桌宠、主题、Harness 等声明式贡献，没有「命令 / 快捷键」贡献 API。因此首期只管理核心动作；动作 ID 预留命名空间，后续再扩展插件命令。
- 桌面客户端当前主要面向 Linux 和 Windows，代码里已有 `platform` 字段并兼容 `darwin` 分支；用逻辑修饰键 `Mod` 表示「Linux/Windows 的 Ctrl，macOS 的 Command」成本很低，也为以后留出空间。
- Android 端是 WebView 壳，没有 Electron preload 的完整 bridge；快捷键管理页仍可渲染，但优先级和验收以桌面窗口为主。

## 三、范围与设计原则

### 3.1 首期范围

**做：**

- 渲染层统一的快捷键注册表、组合键解析/格式化/匹配、冲突与保留键校验、覆盖配置持久化。
- `App.tsx` 一个应用级键盘监听，驱动已有操作。
- 设置中新增「键盘快捷键」页，支持搜索、录制、单条重置、全部恢复默认、冲突提示和固定键说明。
- 界面文案中英文、必要的按钮 tooltip 提示、用户文档和测试。

**不做（首期）：**

- 多键序列（例如先按 `G` 再按 `I`）、命令面板、按键次数统计。
- 插件贡献的快捷键。
- 按 Host / 会话 / 工作区切换的快捷键方案。
- 云同步或跨设备配置同步。
- 把窗口缩放改成可配置（先保持主进程固定键，管理页只读展示）。

### 3.2 原则

1. **只在应用窗口聚焦时响应**，不使用 Electron `globalShortcut`。
2. **不破坏输入。** 全局动作默认必须包含 `Ctrl`/`Mod` 或 `Alt`；裸字母、裸数字、空格、Tab、Enter、Esc 不作为全局快捷键。
3. **局部控件优先。** 输入框、建议列表、弹窗、下拉菜单、右键菜单、教程、图片遮罩中的按键先由局部处理；全局监听在冒泡阶段响应并检查 `event.defaultPrevented`。
4. **动作仍可点击到达。** 快捷键只是已有按钮/操作的加速入口，不引入只能靠快捷键完成的功能。
5. **无障碍优先于可配置性。** 焦点循环、下拉导航、输入法组合、文本编辑键不可重映射。
6. **配置即改即生效。** 设置页没有单独「保存」按钮，修改后立即写入本地并更新当前窗口；重置立即恢复默认。

## 四、默认快捷键与固定按键

### 4.1 首期建议默认值

`Mod` 在 Linux / Windows 显示并匹配为 `Ctrl`，macOS 为 `⌘`。下表的「现有入口」都已在代码中存在。

| 分组 | 动作 ID | 显示名称 | 默认键 | 行为与现有入口 | 可用条件 |
| --- | --- | --- | --- | --- | --- |
| 对话 | `conversation.new` | 新对话 | `Mod+N` | 打开「新对话」弹窗：`openNewConversation(null, null, null)` | 有在线 Host 且不处于 `busy`；否则不触发或给出轻量提示 |
| 对话 | `conversation.search` | 搜索会话 | `Mod+K` | 展开左侧栏并聚焦搜索：`openSidebarSearch()` | 始终可用 |
| 对话 | `conversation.stop` | 停止当前回合 | `Mod+.` | 取消当前会话回合：`api.cancelTurn(selected.id)` | 有选中会话且正在运行、未在取消中 |
| 对话 | `conversation.focusComposer` | 聚焦消息输入框 | `Mod+L` | 聚焦当前会话的输入框 | 有选中会话且输入框已挂载 |
| 视图 | `view.toggleSidebar` | 切换左侧栏 | `Mod+B` | 宽窗展开/收起，窄窗切换全屏左栏：`toggleLeftSidebar()` | 始终可用 |
| 视图 | `view.togglePreview` | 切换文件预览 | `Mod+Shift+B` | 切换右侧预览：`togglePreview()` | 有选中会话；宽窗且空间不足时给出与打开工作区链接一致的提示 |
| 视图 | `theme.toggle` | 切换深色/浅色模式 | 未绑定（可自行设置） | `setTheme(current => ...)` | 始终可用 |
| 设置 | `settings.open` | 打开设置 | `Mod+,` | `openSettings("appearance")` | 始终可用 |
| 帮助 | `shortcuts.open` | 打开键盘快捷键设置 | `Mod+/` | `openSettings("shortcuts")` | 始终可用 |

默认键的选择理由与避让：

- 不使用 `Mod+W`（关闭窗口）、`Mod+Q`（退出）、`Alt+F4`、`Mod+R` / `F5`（重载）、`Mod+Shift+I/J/C` / `F12`（开发者工具）等系统或 Electron 默认键。
- `Mod+C/V/X/A/Z/Y`、`Mod+Shift+Z` 等文本编辑键不做全局绑定；即使焦点不在输入框，也保留给用户习惯。
- `Mod+=`、`Mod+-`、`Mod+0` 及小键盘缩放键由主进程占用，作为保留组合。
- `Mod+K` 在建议列表打开时不会被 `ComposerSuggestions` 拦截（它忽略带修饰键的事件）；在普通输入框中允许触发，方便随时搜索。
- `Mod+L` 在 Electron 窗口里没有浏览器地址栏占用；纯浏览器预览里可能被浏览器自身保留，属于预览环境限制，需在文档中说明。
- `Mod+/` 用于打开快捷键页，作为发现入口；输入法组合期间不会触发。

后续可考虑（首期不默认绑定，避免一次铺得太大）：

- 上一个 / 下一个会话：`Alt+ArrowUp` / `Alt+ArrowDown`，需要按侧栏实际分组顺序遍历；输入框内可能需要禁用或改用带 `Mod` 的组合。
- 关闭当前预览标签页 / 切换标签页：`Mod+W` 与系统窗口关闭冲突，需先明确是否仅在预览打开且焦点在预览时生效；并需要把 `PreviewSidebar` 的标签操作暴露给 `App`。
- 重命名当前会话 `F2`、切换主题 `Mod+Shift+L`、快捷键帮助 `?`（非输入态）等。

### 4.2 固定快捷键（不进入可配置列表）

| 范围 | 固定行为 | 原因 |
| --- | --- | --- |
| 窗口缩放（主进程） | `Ctrl+=` / `Ctrl++` / 小键盘 `+` 放大；`Ctrl+-` / 小键盘 `-` 缩小；`Ctrl+0` / 小键盘 `0` 重置 | 由 `before-input-event` 在主进程处理，且与 Electron 窗口缩放语义一致；管理页可只读展示并说明暂不可改 |
| 消息输入 | `Enter` 发送、`Shift+Enter` 换行；建议列表的方向键/`Tab`/`Enter`/`Escape`；输入法组合键 | 属于输入控件和 IME 语义，重映射会破坏打字 |
| 弹窗与焦点 | `Escape` 关闭、`Tab` / `Shift+Tab` 焦点循环、单行输入 `Enter` 提交 | 无障碍和焦点管理基础 |
| 菜单与浮层 | 下拉菜单 / 右键菜单 / 连接菜单 / 字体选择器的 `Escape` 与方向键、`Home` / `End`；`Tooltip` 的 `Escape` | 控件自身交互 |
| 全屏侧栏与遮罩 | 窄窗 `Escape` 关闭全屏侧栏；教程、图片预览、预览标签菜单的 `Escape` | 局部关闭行为，已有捕获监听 |
| 侧栏搜索 | 搜索框内 `Escape` 先清空查询，再关闭搜索 | 控件内行为 |
| 预览分割条 | 方向键调整宽度；文件树分割条 `Home` / `End` | 无障碍键盘调整 |
| 图片预览 | `Ctrl/Meta + 滚轮`缩放图片 | 图片自身缩放，不影响窗口缩放 |

管理页应有一句提示：**Enter、Esc、Tab、方向键、文本编辑键和输入法相关按键由当前焦点控件处理，不在此处重映射；窗口缩放键暂固定。** 这样用户不会误以为「快捷键管理」漏掉了这些键。

## 五、技术设计

### 5.1 总体数据流

```
动作定义（id、分组、文案 key、默认键、可用条件）
        +
localStorage 覆盖项（actionId -> binding | null）
        │
        ▼
resolveShortcuts(platform)  ──►  当前绑定表（含冲突/保留键校验）
        │                                   │
        ▼                                   ▼
App.tsx 全局 keydown 监听              ShortcutsSettingsPage
（匹配事件 → 执行动作）                 （搜索、录制、重置、冲突提示）
```

- 动作定义与纯逻辑放在 `src/lib/shortcuts.ts`（或再拆一个纯函数文件），不依赖 React/DOM，直接用 `node --test` 测。
- 当前绑定表由 `App.tsx` 持有并传给设置弹窗；全局监听通过 ref 读取最新绑定和动作处理器，避免流式输出导致 App 高频重渲染时反复解绑/绑定监听。
- 设置页只读写同一份偏好，不需要新的 IPC 或 `state.json` 字段。

### 5.2 绑定模型与规范化

建议用规范字符串存储和比较，解析后得到修饰键集合与主键：

```
Mod+Shift+B
Mod+,
Alt+ArrowUp
```

- 修饰键按固定顺序输出：`Mod`、`Alt`、`Shift`（`Ctrl`/`Meta` 在捕获时统一折算为 `Mod`；首期可暂不支持单独区分 `Ctrl` 与 `Meta`）。
- 展示时再根据平台格式化：Linux/Windows 用 `Ctrl`、`Alt`、`Shift`；macOS 用 `⌘`、`⌥`、`⇧`；字母显示大写，符号保持 `,`、`/`、`.` 等。
- **主键建议以 `KeyboardEvent.code` 为准**（如 `KeyK`、`Digit1`、`Comma`、`Equal`、`Minus`、`Slash`、`BracketLeft`、`ArrowUp`），匹配时不受 Shift / Caps Lock / 美式键盘大小写影响；显示时映射为可读标签。对 `code` 缺失的合成事件退回 `event.key`。需要在实现时用测试固定这个选择（非美式布局下的显示标签可在后续优化）。
- 捕获时忽略只按下了修饰键的事件、`AltGraph` 组合和输入法组合态（`isComposing` / `keyCode === 229`）。
- `KeyboardEvent.repeat` 默认忽略，防止长按连续触发切换类动作；后续如需要连续调整（例如切换会话）再按动作单独开启。

建议纯函数接口（名称可调整）：

```ts
export type ShortcutPlatform = "linux" | "win32" | "darwin" | string;
export type ShortcutBinding = string; // 规范形式，如 "Mod+Shift+B"

export type ShortcutDefinition = {
  id: string;
  group: "conversation" | "view" | "settings" | "help";
  label: string;       // 作为 t(label) 的英文源字符串
  description: string; // 作为 t(description) 的英文源字符串
  defaultBinding: ShortcutBinding | null;
};

export function comboFromEvent(event: KeyboardEventLike): ShortcutBinding | null;
export function formatCombo(binding: ShortcutBinding, platform: ShortcutPlatform): string;
export function parseCombo(binding: string): ParsedCombo | null;
export function resolveBindings(
  definitions: readonly ShortcutDefinition[],
  overrides: ShortcutOverrides,
  platform: ShortcutPlatform,
): ResolvedShortcuts;
export function validateRecordedBinding(
  binding: ShortcutBinding,
  actionId: string,
  current: ResolvedShortcuts,
): { ok: true } | { ok: false; reason: "reserved" | "conflict" | "invalid" | "modifier-required"; conflictActionId?: string };
export function isEditableTarget(target: EventTarget | null): boolean;
export function loadShortcutOverrides(storage?: StorageLike | null): ShortcutOverrides;
export function saveShortcutOverrides(overrides: ShortcutOverrides, storage?: StorageLike | null): void;
```

### 5.3 持久化格式

建议键名：`acp-remote-shortcuts-v1`。

```json
{
  "version": 1,
  "overrides": {
    "conversation.new": "Mod+N",
    "theme.toggle": "Mod+Shift+L"
  }
}
```

- 只保存与默认值不同的覆盖项；某个动作显式清空绑定时保存 `null`，读取时表示「不绑定」，重置时删除该键，这样默认绑定以后升级仍能生效。
- 读取时忽略未知动作 ID、非法组合键和格式错误；损坏的 JSON 整体回退到默认值，不影响应用启动。
- 读取后若发现两条动作指向同一个组合键（例如用户手工编辑了存储），按动作定义顺序保留第一条并在管理页标出冲突；运行时不执行有歧义的动作。
- 不带 `window` / `localStorage` 的 Node 测试环境应能传入内存 storage；写入失败（隐私模式、配额）时内存中的改动仍生效。

### 5.4 保留组合与冲突规则

保留键至少包括：

- **固定缩放键**：`Mod+=`（物理 `=` 键，含 `+` 的情况）、`Mod+-`、`Mod+0`、小键盘加/减/0。
- **文本编辑键**：`Mod+C`、`Mod+V`、`Mod+X`、`Mod+A`、`Mod+Z`、`Mod+Y`、`Mod+Shift+Z`。
- **窗口与系统键**：`Mod+Q`、`Mod+W`、`Mod+Shift+W`、`Alt+F4`、`Alt+Tab`、`Alt+Space`。
- **Electron/Chromium 默认行为键**：`Mod+R`、`Mod+Shift+R`、`F5`、`Mod+Shift+I`、`Mod+Shift+J`、`Mod+Shift+C`、`F11`、`F12`、`Mod+P`（打印）；即使默认菜单被清空，也建议保留，避免用户误绑定后把窗口重载或打开开发者工具带回来。
- **全局动作必须带修饰键**：裸字母、数字、空格、Tab、Enter、Esc、Backspace/Delete 等不能绑定；`F1`–`F12` 是否允许无修饰键可另议（首期建议也要求 `Mod` 或 `Alt`，或仅额外允许 `F2` 等；实现前定稿）。

冲突处理：

- 保存录制结果前，先和当前其他动作的绑定做规范化比较；重复时拒绝保存并提示「已被『动作名』使用」，可选择重新录制或取消。
- 每个动作同时只有一个绑定（首期不做多绑定）；`null`/未设置不参与冲突。
- 管理页和运行时共用同一套校验函数，避免只在界面上拦、运行时仍歧义。

### 5.5 全局事件路由

在 `App.tsx` 中安装一个 `window.addEventListener("keydown", onKeyDown)`（冒泡阶段），用 ref 读取最新绑定表、当前状态和动作处理器。处理顺序建议：

1. 若 `event.defaultPrevented`、`event.repeat`、输入法组合态（`isComposing` / `keyCode === 229`）→ 返回。
2. 若快捷键录制器正在录音 → 返回（录制器自己在捕获阶段处理并阻止冒泡）。
3. 若有阻塞性浮层打开（`.modal-overlay`、`.reply-image-overlay`、`.guide-card`、`.dropdown-menu`、`.conn-menu`、右键菜单）→ 返回；弹窗内的 Esc/Tab/Enter 保持原逻辑。
4. 将事件规范化为组合键，在解析后的动作表中查找；未命中则返回。
5. 若焦点在可编辑控件（`input`、`textarea`、`select`、`[contenteditable]` 等）：
   - 带 `Mod` / `Alt` 且不在保留列表中的动作允许执行（这样在消息输入框里也能用 `Mod+K`、`Mod+B` 等）；
   - 裸键和局部控件保留键永不触发；
   - 动作自身可声明 `allowInEditable: false`（例如未来依赖方向键的动作）。
6. 命中且动作可用时，调用 `event.preventDefault()` 并执行处理器；动作不可用时静默返回或给轻量 toast（需统一，见开放问题）。

**重要细节：** `ShortcutsSettingsPage` 的录制按钮需要在自己的捕获阶段监听 `keydown`，对要录制的组合键调用 `preventDefault()` + `stopPropagation()`，否则 `Modal` 在 `document` 上的 Esc 监听会先把设置弹窗关掉。录制开始时也要让全局监听知道正在录音。

### 5.6 App 中的动作接线

| 动作 | 接线方式 | 注意事项 |
| --- | --- | --- |
| 新对话 | `openNewConversation(null, null, null)` | 与侧栏按钮相同地检查在线 Host 和 `busy` |
| 搜索 | `openSidebarSearch()` | 已处理宽/窄窗和焦点 token |
| 停止 | `selected ? api.cancelTurn(selected.id) : ...` | 仅 `selected.status === "running"` 且未取消中；失败时沿用 `showToast` |
| 聚焦输入框 | 聚焦 `.composer textarea`，或通过 `ConversationView`/`Composer` 传焦点 token | `Composer` 是 `memo` 且自定义比较器，新增 prop 时要同步更新比较器；直接聚焦 DOM 改动小但可测试性稍弱，二选一在实现时定 |
| 切换左栏 | `toggleLeftSidebar()` | 复用现有窄窗/宽窗逻辑 |
| 切换预览 | `togglePreview()` | 宽窗 `!layout.rightAvailable` 时给出已有提示文案，避免徒劳设置状态 |
| 主题 | `setTheme(current => current === "dark" ? "light" : "dark")` | 默认未绑定 |
| 设置 / 快捷键页 | `openSettings("appearance")` / `openSettings("shortcuts")` | 打开设置后全局监听因弹窗自动暂停 |

所有动作处理器需通过 ref 或 `useCallback` 保持稳定，避免在消息流式更新时重复绑定 `keydown`。

### 5.7 设置页交互设计

入口：`AppSettingsModal` 新增 `"shortcuts"` 设置页，导航项使用 `lucide-react` 的 `Keyboard` 图标，标题 `Keyboard shortcuts`（中文「键盘快捷键」），建议放在「语言」之后、「网络」之前。

页面结构：

1. **搜索框**：按动作名称、描述和当前按键过滤；没有结果时显示空状态。
2. **分组列表**：对话 / 视图 / 设置 / 帮助；每行显示动作名称、简短说明、当前 `<kbd>` 键帽、编辑按钮；已自定义的行显示「重置」按钮；未绑定行显示「未设置」。
3. **录制状态**：点击键帽/编辑进入「请按键…」状态；只按修饰键时提示继续按主键；`Escape` 取消录制且不关闭设置弹窗；`Backspace`/`Delete`（无修饰键时）清空绑定，或提供单独的清除操作；录制成功后立即保存并退出录制态。
4. **错误与冲突**：保留键、缺少修饰键、与另一动作冲突分别显示可读提示；冲突信息包含占用动作的名称；`aria-live="polite"` 播报结果，焦点回到该行编辑按钮。
5. **固定快捷键说明**：只读列出窗口缩放键（`Ctrl+=` / `Ctrl+-` / `Ctrl+0`），并说明焦点控件和文本编辑键不在此管理。
6. **底部操作**：`Reset all`（无自定义时禁用），可带确认或直接恢复并显示状态；不新增独立「保存」按钮，沿用设置弹窗的 `Done`。

布局与样式复用 `.settings-*`、`.field`、`.settings-row` 等现有类，新增 `.shortcut-row`、`.shortcut-key`、`.shortcut-recorder` 等；窄屏下设置导航已经会换行，不需要单独为快捷键页做移动端布局，但键帽不能溢出。

### 5.8 国际化和本地化

- 新增 `src/lib/i18n/zh-CN/shortcuts.ts`，在 `src/lib/i18n/zh-CN/index.ts` 中合并；动作名称/说明/错误/提示全部用英文源字符串 `t(...)`。
- 平台键名（`Ctrl`、`Alt`、`Shift`、`Enter`、`Esc`、`Tab`、字母数字符号）不翻译；macOS 的 `⌘`、`⌥`、`⇧` 作为格式化输出。
- 复用已有文案键：`New conversation`、`Search conversations`、`Settings`、`Close` 等（以实际中文目录为准），避免重复翻译。
- 用户文档更新中文说明，必要时补充英文源字符串一致性测试。

### 5.9 主进程清理与缩放键

- 在 `app.whenReady()` 或创建窗口前显式设置应用菜单。推荐生产环境 `Menu.setApplicationMenu(null)`；开发环境可保留只含重载/开发者工具的菜单，或通过环境变量控制。由于 `autoHideMenuBar` 下默认菜单仍可能占用加速键，不能只依赖隐藏菜单。
- 移除默认菜单后需在 Linux 和 Windows 实测 `Ctrl+C/V/X/A/Z`、文本编辑和窗口关闭是否仍正常。如果某些平台依赖菜单角色转发编辑快捷键，就改为设置一个精简隐藏菜单模板，只保留编辑/窗口角色并去掉与自定义快捷键冲突的加速键。
- 缩放键保留在 `electron/lib/zoom-shortcuts.mjs` 和 `before-input-event`。渲染层的保留键列表要与 `zoom-shortcuts.mjs` 的判定保持一致，建议加一个测试用 `zoomActionForInput()` 交叉验证常见缩放输入不会成为可绑定动作。
- 后续如决定缩放也可配置：需要主进程持有/同步绑定，渲染层通过 preload IPC 通知更新，或把主进程配置写入 `state.json`；届时管理页把缩放组改为可编辑，并去掉对应保留限制。

### 5.10 插件快捷键（后续）

当前插件运行时没有命令注册 API，首期不实现。保留扩展方式：

- 动作 ID 采用命名空间（核心动作用 `conversation.*`、`view.*` 等；插件动作用 `plugin:<pluginId>:<commandId>`）。
- 将来插件可通过类似 `ctx.commands.register({ id, title, run })` 声明命令和可选默认键；标题通过 `ctx.locale` 输出；动作异步调用插件扩展宿主，不影响核心快捷键绑定表。
- 插件禁用/卸载时保留用户的覆盖配置但不激活动作；插件快捷键同样受冲突/保留键校验和窗口焦点限制，不注入 Electron 全局快捷键。

## 六、实施步骤与文件清单

### 阶段 1：纯逻辑与配置（可独立测试）

| 文件 | 变更 |
| --- | --- |
| `src/lib/shortcuts.ts`（新增） | 动作定义与默认绑定、组合键解析/格式化、事件规范化、保留键与冲突校验、覆盖配置读写、可编辑目标/阻塞浮层判断 |
| `tests/shortcuts.test.mjs`（新增） | 纯函数单元测试（见第七节） |

### 阶段 2：接线与设置页

| 文件 | 变更 |
| --- | --- |
| `src/App.tsx` | 读取覆盖配置、解析绑定、安装全局 `keydown` 监听、动作处理器接线、向设置弹窗传递快捷键状态；预览不可用等边界提示 |
| `src/components/ShortcutsSettingsPage.tsx`（新增） | 搜索、分组列表、录制器、冲突/保留提示、单条/全部重置、固定键说明 |
| `src/components/AppSettingsModal.tsx` | 新增 `shortcuts` tab、导航项、渲染新页面、传递 props |
| `src/components/ConversationView.tsx` / `Composer.tsx`（可能需要） | 若采用焦点 token/ref 方案，暴露聚焦输入框能力；同步 `memo` 比较器 |
| `src/styles.css` / `src/mobile.css` | 键帽、录制态、错误提示、设置行响应式样式 |
| `src/lib/i18n/zh-CN/shortcuts.ts`（新增） + `index.ts` | 中文文案 |
| `electron/main.mjs`（可选但建议） | 清理默认应用菜单，保留缩放处理 |

### 阶段 3：文档与验证

| 文件 | 变更 |
| --- | --- |
| `docs/shortcuts.md`（新增）或 `docs/sessions.md` | 用户可见的默认键、修改方法、固定键与平台说明 |
| `docs/README.md` | 文档目录链接 |
| `AGENT/testing.md` | 快捷键测试说明和手动验证清单 |
| `README.md`（按需） | 功能介绍中简短提及 |

阶段 2 的功能可以先只做 8 个默认动作和 1 个未绑定动作（主题）；上一/下一个会话、关闭预览标签页、插件快捷键放在后续阶段，避免一次改动牵涉侧栏排序或预览内部状态。

## 七、测试与验证计划

### 7.1 单元测试（`tests/shortcuts.test.mjs`）

建议覆盖：

- 默认绑定无重复、无保留键冲突；同一动作默认绑定可为 `null`。
- 解析/格式化：修饰键顺序、大小写归一化、`Mod` 在 `linux` / `win32` / `darwin` 下的展示；非法/空组合键返回无效。
- 事件规范化：`KeyK`、`Comma`、`Equal`、`Slash`、`ArrowUp`、小键盘键；Shift 与符号；只按修饰键；`isComposing` / `keyCode 229`；`AltGraph`；`repeat`。
- 匹配：带多余修饰键不匹配；未按修饰键不匹配；保留键不可绑定；动作冲突检测（含大小写/顺序差异）。
- 可编辑目标判断：`input`、`textarea`、`select`、`contenteditable`，以及非编辑元素。
- 覆盖配置：正常读写、空覆盖移除存储、`null` 表示清空、未知动作/非法绑定忽略、损坏 JSON 回退、重复覆盖项检测、重置单条/全部。
- 与 `electron/lib/zoom-shortcuts.mjs` 的缩放判定交叉检查，防止以后新增缩放键漏掉保留。

### 7.2 渲染与文案测试

- 可用 `renderToString` 渲染 `ShortcutsSettingsPage` 的默认状态，断言分组、键帽和固定键说明；搜索/录制交互如有需要再抽纯函数测试。
- 中文目录检查：关键标签和错误提示有中文翻译，英文模式回退正常。
- 检查 `App.tsx` 全局监听不会在 `event.defaultPrevented` 或弹窗打开时触发动作（可将判断抽成纯函数测试，避免引入 DOM 测试框架）。

### 7.3 手动验收清单

在 Linux 和 Windows 桌面上分别验证：

- 启动后 `Ctrl+R`、`Ctrl+Shift+I` 等不会意外重载/打开开发者工具；文字复制粘贴和窗口关闭仍正常。
- 8 个默认快捷键在对话页、空状态、焦点位于消息输入框、焦点位于搜索框等场景下符合预期；输入法组合输入时不会误触发。
- 弹窗、下拉菜单、连接菜单、教程、图片预览、窄窗全屏侧栏打开时，全局快捷键不会穿透，`Esc` 行为不变。
- 设置页录制 `Esc` 只取消录制不关闭弹窗；只按修饰键有提示；与已有动作冲突被拒绝并指明动作；绑定保留键被拒绝。
- 清空、重置单条、重置全部、刷新/重启后配置保持；损坏 `localStorage` 后应用仍能启动并使用默认值。
- 窄窗下设置页和键帽布局不溢出；`Mod+/` 能打开快捷键页；按钮 tooltip 中如有快捷键提示与实际一致。
- 窗口缩放 `Ctrl+=` / `Ctrl+-` / `Ctrl+0` 与现有 `tests/zoom-shortcuts.test.mjs` 行为不变。

### 7.4 命令

实现后至少运行：

```sh
pnpm typecheck
node --env-file=tests/test.env --test tests/shortcuts.test.mjs
pnpm test
pnpm build
```

## 八、风险与开放问题

1. **是否允许在输入框内触发全局快捷键？** 本方案建议允许带 `Mod` 的全局命令（`Mod+K`、`Mod+B` 等），只拦截局部保留键；如果希望输入时完全不响应，可以减少可用场景，但常用快捷键在主要输入区会失效。
2. **`Mod+L` 的默认值。** Electron 桌面窗口没有地址栏，合适；纯浏览器预览/部分 WebView 可能被环境保留。可改绑为其他组合或首期不设默认。
3. **缩放是否纳入可配置管理。** 首期作为固定键只读展示；如要求全部可配置，需要额外做主进程配置同步和菜单/快捷键统一。
4. **上一/下一个会话、关闭预览标签页。** 前者的顺序需要和侧栏过滤/分组保持一致；后者需要 `PreviewSidebar` 暴露命令接口且规避 `Mod+W` 关闭窗口的歧义，建议二期。
5. **主题切换是否绑默认键。** 草案默认不绑定，避免无必要地占用组合；可在管理页自行设置。
6. **默认菜单清理方式。** 直接 `setApplicationMenu(null)` 最干净，但必须在 Linux/Windows 实测文本编辑快捷键和窗口关闭；必要时退回到最小隐藏菜单模板。
7. **非美式键盘布局。** 用 `event.code` 匹配稳定，但显示标签可能与实际键帽字符不一致；后续如有需求可记录捕获时的 `event.key` 用于展示，或允许按 `event.key` 匹配。
8. **插件命令。** 首期不做，但动作 ID 和绑定表结构应预留命名空间与来源字段，避免后面推倒重来。
9. **多窗口/跨设备同步。** 当前是单窗口应用，`localStorage` 单机保存即可；如果以后支持多窗口，需要监听 `storage` 事件或改用主进程共享状态。
