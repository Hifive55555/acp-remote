# Beta10 跨设备会话能力

同一个设备在不同会话中可以扮演不同角色。共享会话的所属设备持有插件、账号和 Host 连接。访问设备使用自己的界面渲染描述，通过已配对的 Peer 通道请求执行。两个设备可以安装不同的插件。手机上的插件安装和远程会话授权互相独立。

## 用户路径

- 在所属设备把共享模式设为「可继续」。在手机点右上角加号，在电脑点侧栏对应设备的「新建共享会话」。选择工作区和来源。
- SmartRouter 需要在所属设备安装 0.10.1 并配置好连接。先在该设备同步至少一个已绑定项目的会话。共享新建表单仅列出同一连接、绑定到所选目录且已有共享会话的项目。如果只有一个匹配项目，表单直接显示项目名。一个目录对应多个项目时可选择项目。只列出网关已就绪的对话类型。
- 旧版插件没有注册远端表单时，请在所属设备创建会话再共享。不能从手机添加 Key、创建新项目、绑定目录或开放宿主访问。
- 进入共享会话后输入 /。会话尚未启动时，可点「连接会话并加载原生命令」获取能力。会话正在运行时以最新的命令列表为准。SmartRouter 的 Claude 和 Antigravity 会话提供 /compact，当前 SmartRouter Codex 适配器未提供。其他适配器以各自声明为准。
- 「设置 → 插件」管理手机本地插件，可启用、停用、移除、查看设置页并安装更新。官方市场和插件包都需要声明 platforms 数组包含 android；未发布的新包需要使用本地测试市场验证。Worker 具有应用进程权限，只安装可信代码。当前手机端不能运行依赖桌面 CLI、SSH 或独立 Host 子进程的插件。
- 已适配安卓端的官方插件：五个主题插件（official.theme-common / official.theme-codex / official.theme-dsh / official.theme-new-year / official.theme-smartrouter，0.1.2）启用后可在「设置 → 外观 → 配色主题」选择配色；official.quota-commons 0.1.10 可在插件设置中登录账号，并通过侧栏卡片与面板查看用量、管理 API 密钥。

## Peer v1

| 接口或字段 | 处理方式 |
| --- | --- |
| peer.info 和 catalog.pull | 每个工作区返回目标 Host 的 harnesses、creatable 和显式注册的 forms。旧设备收到的全局列表排除专属表单来源。 |
| conversation.history 和目录摘要 | capabilityVersion 为 1，携带 hostSessionActive、availableCommands、promptCapabilities、configOptions、peerActions。未知命令列表用 null 表示，空数组表示明确没有命令。 |
| session.capabilities | 请求时按需启动或恢复所属设备的会话，订阅更新。推送时刷新能力，不产生消息或设置运行中状态。 |
| session.prompt | 已协商的访问端在发送斜杠命令前重新获取列表，所属设备在执行前再次检查。普通文本沿用原链路。 |
| session.setOption | 仅接受当前会话声明的 model、effort、reasoning_effort、thought_level 及其有效选项。工具审批委托不授予修改权限模式的能力。 |
| contribution.invoke | 首次请求返回表单。提交附带 revision 和 values，所属设备重新渲染、核对范围与字段，再分派给同一个插件宿主。 |

离线后保留历史并禁止操作。重新连接先刷新目录，已加载且内容未变化的会话通过 conversation.attach 恢复订阅。旧版所属设备没有 capabilityVersion 时，仍可使用旧消息链路，无法保证未知命令的发送前检查。不依赖插件名称或本地内置的命令建议判断新版共享会话能力。

## 插件开发

使用可选注册接口保留旧内核的本地功能。以下示例只提供一个查看信息的入口。

```js
ctx.peer?.register({
  id: "source",
  title: "会话来源",
  placement: "status",
  render: async ({ harnessId }) => ({
    description: harnessId,
    fields: [],
  }),
});
```

每个插件最多注册 24 项，仅作用于该插件关联的会话。create 进入共享新建入口，message 显示在对应消息下方，toolbar、conversation、status 统一显示在输入区上方。status 点击后按需显示信息。其余操作需提供 action。访问设备不会获得通用插件 RPC、设置操作或脚本执行入口。

- render(input) 可以在打开和提交时重复调用，应该只读。input 由所属设备构造，包含 conversationId、nativeSessionId、connectionId、harnessId、workspace。消息操作还包含 messageId。创建操作还包含同一连接、同一工作区的 workspaceSessions。
- 返回 description、fields 和可选的内部 scope。最多 12 个 text 或 select 字段，每个字段包含 name、label 和可选 required。选择字段的 options 最多 100 项，每项提供 value 和 label。文本值最长 512 字符。字段名以小写英文字母开头，其后可含英文字母、数字或下划线。
- action({ values, scope }, input) 应检查业务权限和资源是否仍然有效。成功返回 { ok: true }，创建操作还须返回本机 conversationId。scope 留在所属设备。插件自行保证公开的文字与选项不包含私密信息。
- 用户提交后若网络中断，先刷新目录确认结果。创建操作不会自动重试。不要把表单版本当作一次性交易凭证。

## 合并验收

主仓和扩展仓使用同名分支 feature/beta10-peer-capabilities。先构建扩展市场，再运行主仓测试。命令从主仓根目录执行。

```sh
export ACP_REMOTE_DIR="$PWD"
(cd ../acp-remote-extensions && node scripts/build.mjs && node --test tests/*.test.mjs)
export ACP_REMOTE_SMARTROUTER_PLUGIN_DIR="$PWD/../acp-remote-extensions/plugins/official-smartrouter"
export ACP_REMOTE_SMARTROUTER_MARKET_DIR="$PWD/../acp-remote-extensions/public"
export ACP_TEST_PEER_FORMS=1
node --env-file=tests/test.env --test --test-concurrency=1 tests/*.test.mjs
node_modules/.bin/tsc --noEmit
node_modules/.bin/vite build
```

安卓构建和 Chromium 触屏回归见 [安卓与网关](peer-gateway.md)。真机验收覆盖系统 WebView 输入法、后台恢复、切换 Wi-Fi 与蜂窝网络、插件 Worker、主题切换、升级后保留配对及草稿。另需用真实 SmartRouter 账号分别验证支持和不支持压缩的会话，以及撤销共享后的操作拒绝。
