# 会话实现

## 错误分类

分类逻辑在 `electron/lib/error-info.mjs`，客户端主进程和前端共用；`Conversation` / `ActionResult` / `Connection` 会附带结构化的 `errorInfo`（类别、标题、摘要、建议、事实、原始详情、ACP 错误码）。

## 中断继续

- `Controller.continueConversation(id)` 在输入框为空且 `conv.interrupted` 为真时优先尝试 `session.continue`（要求 Host `capabilities.sessionContinue === true`，Host 0.7.0+），语义是继续模型被打断的工作而不是从用户消息重试：不重放上一轮原始用户提示词或附件，也不在本地记录新增用户消息和助手占位；收到首个 `session.event` 时才创建助手消息，成功后水位线按实际消息数前进。
- 控制器用 `Controller.buildContinuationPromptText` 生成继续指令（本地化文本“继续”，英文为“Continue”）；若 `ensureSession` 在恢复失败时新建了原生会话（运行时 `nativeSessionFresh`），先按当前水位线用 `buildContextInjection` 补上此前需要的上下文，再附继续指令。Host `session.continue` 对原生 Harness（`agentCapabilities._meta["acp-remote.continuation"] === true`，如 `official.harness-dsh` 0.5.0+ 增强桥）先发空 ACP `prompt: []`（DSH 桥转成 `source.kind: "retry"` 的空内容消息，只在六类可重试模型错误或 `interrupted` / `aborted` 回合且最后派生消息不是助手时接受，否则返回 JSON-RPC `-32010`）；原生不可用或未声明时，Host 把继续指令 `text` 作为普通 ACP `session.prompt` 发在中断历史之后，让模型接着被中断的位置继续。标准 ACP v1 没有通用的继续/重试上一轮原语，因此其他 Harness 的原生会话会多收到这条隐藏的继续指令；旧版本用过的“重放原始用户提示词/附件”属于重试语义，不应作为继续使用。
- 连续中断时同一中断链只发送一次继续指令：会话记录上的 `continuationInstructionSent` 在首次随 `session.continue` 发送 `text` 时置真并持久化（恢复失败而新建原生会话、发送新的普通用户消息或继续回合成功结束且未被取消后清零），后续继续请求不再附带 `text`，只尝试原生空提示继续；非原生 Harness 因此不会在再次中断后重复追加“继续”消息（Host 返回 `EACP_UNSUPPORTED` 时也不会回退为可见“继续”）。旧 Host 没有 `sessionContinue`、Host 返回 `EACP_UNSUPPORTED` 时，控制器回退到旧行为，发送可见的简短“继续”提示；输入框已有内容时始终按普通 `sendPrompt` 发送。测试见 `tests/local.test.mjs`（原生继续、通用继续指令、附件不重放、旧 Host 回退、连续中断只发送一次）与 `tests/dsh-bridge.test.mjs`（真实 DSH 的失败重试与断线恢复）。

## 对话存储格式

- A 端由 `electron/lib/state-store.mjs` 管理 `state.json`，其中保存连接、会话元数据及各服务器的原生会话 ID 和水位线。原子替换时保留上一代 `state.json.bak`。索引损坏时验证备份并保存损坏文件，无法恢复时暂停索引写入并提示用户。
- `electron/lib/history-store.mjs` 管理 `conversations/<id>.jsonl`。第一行是 header，其余为消息快照。同一 ID 保留首次出现顺序，正文取最后一次快照。追加前检查文件尾，避免崩溃留下的半行吞掉下一条消息。追加失败时保留内存队列并重试，退出前再尝试一次。持续写入失败时退出仍可能丢失未保存的数据。
- 用户消息、系统消息在产生时立即追加。助手消息在回合结束、连接断开或应用退出时追加。删除对话时同时删除对应的日志和派生索引。
- 助手消息的 `turnUsage` 字段保存 Harness 在 ACP `PromptResponse.usage` 里上报的本轮 token 消耗（Host 在 `session.prompt` result 里透传并归一化，控制器写入助手消息后随 JSONL 日志持久化）；`turnStatus` 字段记录本轮终态（`completed`、`cancelled`、`error`、`interrupted`），只有 `completed` 回合才会写入 `turnTiming`（`completedAt` ISO 时间与从提交用户消息到本轮结束的 `durationMs` 毫秒），前端也只在这些有回复内容的已完成回合显示操作栏。Fork 会话会把所选回合为止的消息、附件与本机配置复制到新会话目录，并重置原生会话与水位线，使下一次发送按跨服务器上下文携带规则注入历史；见 `Controller.forkConversation` 与 `docs/sessions.md`。
- 启动仅加载元数据，旧格式迁移除外。`electron/lib/history-index.mjs` 维护可丢弃的 `.jsonl.idx` 文件，记录 UTF-8 字节偏移和长度。分页时校验批次及文件版本，再按偏移读取正文。旧文件首次分页、索引丢失或损坏时分块扫描日志重建。前端每页默认 50 条。
- 重复记录过多，或日志超过 8 MiB 且本次加载后累计重复快照字节达到 2 MiB 和日志大小的四分之一时触发压缩。读盘失败中止压缩，丢弃损坏行之前先保留 `.damaged` 副本。
- 主进程历史缓存以 12 份和 64 MiB 日志字节为预算，保留当前操作、运行中、待审批和写入失败的会话。渲染端保留选中会话和最多 5 个非活跃会话，非活跃页按估算文本大小设 64 MiB 预算。
- 文本和思考片段按 40 ms 合并。连续追加发送带版本和偏移的增量事件，渲染端遇到版本不匹配时重新取页。结构变化和回合结束发送完整消息；已加载的后台会话页也会增量更新，避免运行中的会话流式输出时切走再切回出现重新取页的闪烁，只有结构重置或版本不匹配时才丢弃旧页。
- 在项目根目录运行 `node --env-file=tests/test.env --test tests/history-performance.test.mjs tests/history-storage.test.mjs` 验证分页、压缩、故障恢复、缓存和消息事件。
- 工具调用展示字段做长度上限：`rawInput` 4000 字符、`summary`/`rawOutput` 20000 字符、标题 500 字符，超限会附加“内容过长已截断”提示。这仅影响界面与日志，不改变 Harness 原生会话/模型上下文。
- 上下文压缩通知通过 `session/update` 的 `_meta["acp-remote.compaction"]` 区分（`status`、`trigger`、`items`、`tokens`、`summary`、`error`、`id`）；Host（`sanitizeUpdateForClient`）与控制器（`normalizeCompactionData`）都校验字段并截断摘要/错误文本。控制器收到后不追加普通文本块，而是在助手消息里生成/更新 `{type:"compaction", ...}` 块并随消息日志持久化；前端 `Blocks.tsx` 的 `CompactionCard` 将其渲染为可展开摘要的压缩提示卡片，`normalizeImportedMessages` 也会保留导入历史中的 `compaction` 块。DSH 增强桥（`official.harness-dsh` 0.5.0）在 `compaction/summary` 记录摘要，在成功的 `compaction/end`（或匹配 `CommandResult.sourceEventSeq` 的 `/compact` 命令结果）发出该更新并保留 `content.text` 给旧客户端，同时不再额外发送一条 `Compacted ...` 普通命令文本；`session/load` 重放历史时也会补发成功压缩通知。测试见 `tests/local.test.mjs`、`tests/host-prompt.test.mjs` 与 `tests/dsh-bridge.test.mjs`。
- 同时支持 ACP 标准压缩约定：客户端 `clientCapabilities()` 声明 `session.compaction: {}`；Host `supportsCompactionUpdates` 在 `hello` 读取后，仅对声明该能力的客户端在 ACP `initialize` 中向 Harness 声明 `session.compaction: {}`（旧客户端保持旧式工具卡/文本回退）。控制器 `applyCompactionUpdate` 处理 `compaction_update`（按 `compactionId` 合并；`summary`/`error` 补丁语义、`status` 映射 `in_progress/completed/failed/cancelled`）与 `compaction_summary_chunk`（追加摘要文本）；Host/控制器都会截断摘要内容块。`tests/local.test.mjs` 的 `--compaction-standard` mock 用例与 `tests/host-prompt.test.mjs` 覆盖协议协商与合并语义。
- 旧版 `state.json` 里的 `messages` 在启动时自动迁移到对应 jsonl 并升级到 `version: 3`。

## 电脑 A 桥接工具的工作方式

Host 在服务器 B 的 `127.0.0.1` 上启动一个临时的 MCP（Streamable HTTP）端点，每个 ACP 会话注册一个随机路径的端点，并在 `session/new` / `session/resume` 时通过 `mcpServers` 交给 Harness。Harness 调用这些工具时：

1. B 上的 Host 收到 MCP `tools/call`；
2. Host 通过已有的 SSH stdio JSON-RPC 通道向客户端 A 发一个 `{type:"rpc", id, method, params}` 请求；
3. 客户端 A 在对话的本地工作区中执行命令或读写文件，把结果原样返回；
4. Host 把结果作为 MCP 工具结果返回给 Harness。

整个过程不需要新的端口、反向隧道或 SSH 连接；任一端断开时挂起的桥接请求会被拒绝，Harness 会收到工具错误。Tool 卡片会把它们显示为「在电脑 A 上执行命令 / 读取电脑 A 上的文件」等。

## 仅 A 策略

“仅 A 环境”的实现：Host 在启动仅 A 会话时确保 `~/.acp-remote/patches/only-a.yml` 存在；官方插件 `official.harness-dsh` 通过 `onlyA.args` 显式声明 `--patch $HOME/.acp-remote/patches/only-a.yml`，Host 在 `session.create` 时把 `harness.args` 与 `onlyA.args` 里的 `$HOME` / `${HOME}` 展开为服务器用户主目录（只替换这两个变量，不经过 shell），再追加 `onlyA.args` 并合并 `onlyA.env`。Host 不再对 `kind: "dsh"` 做特判，也不会自动追加 `--patch`。`official.harness-dsh` 0.5.0 是携带 `adapter.files` 的适配器型 Harness：它的 `adapter.mjs` 以 `--patch` 挂载内置增强 ACP 桥，并把收到的 `onlyA.args`（`--patch` 路径）继续转发给 `dsh --profile acp`；不再需要 Host 为它生成 `dsh-acp-model.yml`。该 overlay 把所有原生工具插件（bash、fs、web、todo 等）设为 `disabled: true`，模型只剩 `acp_remote_a` 的 A 工具。`harness.list` 里的 `supportsOnlyA` 表示该 Harness 是否支持这种受限模式；Codex ACP 目前关不掉 `apply_patch` 等原生工具，因此 `supportsOnlyA=false`，选“仅 A”时会明确报错而不是退化成共享环境。插件贡献的 Harness 若声明 `supportsOnlyA: true`，必须同时提供非空的 `onlyA.args` 或 `onlyA.env` 策略（Host 在仅 A 时展开并追加这些参数、合并环境变量），否则不会被接受，详见 [docs/plugins.md](../docs/plugins.md) §4.9。

## 提问能力协商

能力协商：客户端的 `hello` 带 `clientCapabilities.elicitation.form: true`；Host 仅在此声明时向 Harness 的 `initialize` 传递 `elicitation: { form: {} }`。旧客户端不会收到 `session.question`，Harness 自行降级（Codex/Claude 返回空答案或跳过提问）。回合结束、失败、取消或 Harness 退出时，Host 会取消该回合残留的审批/提问并通知客户端收起卡片；Harness 用 `$/cancel_request` 收回请求时同样通过 `session.interactionClosed` 收起卡片。局域网共享会话里，提问卡片与审批卡片一样显示给访问方，回答权限受被访问方那台电脑的「对方可审批工具」设置控制。

## Harness 全部由插件提供

Host 不再内置任何 Harness，也不再读取 `~/.acp-remote/harnesses.json`；`hello` / `harness.list` 里的条目全部来自已启用插件的贡献（`source: "plugin"`）。插件在 `activate` 中调用 `ctx.harnesses.register(...)` 声明 Harness 描述符（命令型，或随插件打包的 Node ACP 适配器文件）；控制器在 `hello` 成功后总是调用 `harness.sync`，把当前所有已启用插件的贡献全量同步到每个已连接的 Host（本机或 SSH），不再按旧 Host 的能力位跳过。Host 把适配器文件部署到该 Host 用户的 `~/.acp-remote/plugin-harnesses/<pluginId>/`，注册表写到 `~/.acp-remote/plugin-harnesses.json`（只存描述符，不存文件内容和密钥值）。这些 Harness 以 `source: "plugin"` 出现在 `hello` / `harness.list` 中，自动进入现有 Harness 列表与新建会话流程。

```js
export default async function activate(ctx) {
  ctx.harnesses.register({
    id: "my-agent",
    kind: "my-agent",
    name: "My Agent",
    adapter: { entry: "adapter.mjs", files: ["adapter.mjs"] },
    args: ["--verbose"],
    env: { MY_AGENT_MODE: "acp" }, // 明文写到 Host，不要放密钥
    secrets: { MY_AGENT_API_KEY: "apiKey" }, // ENV 名 -> 插件密钥 key
    supportsOnlyA: true,
    onlyA: { args: ["--only-a"], env: { MY_AGENT_TOOLS: "bridge" } },
  });
}
```

- 带 `adapter` 时不能再写 `command`（两者互斥）；Host 用 Host 自己的 Node 启动适配器，参数为 `[适配器入口绝对路径, ...args]`。所有依赖文件都要列进 `adapter.files`，Host 不执行 `npm install`。
- 密钥不落 Host：`secrets` 只保存“环境变量 ← 插件密钥 key”的映射；创建/恢复会话前客户端按映射从插件密钥存储取值，随 `session.create` 的 `env` 发送。缺少密钥会阻止创建并提示 `插件 Harness 缺少密钥：<ENV>`。会话环境优先级：Host 环境 < `harness.env` < `onlyA.env`（仅 A 环境）< 会话 `env`。
- 仅 A 环境：插件 Harness 声明 `supportsOnlyA: true` 时必须提供非空的 `onlyA.args` 或 `onlyA.env`；`envAllow: "A"` 时 Host 先展开 `harness.args` 与 `onlyA.args` 中的 `$HOME` / `${HOME}` 再追加，并合并 `onlyA.env`，同时在启动前确保 `~/.acp-remote/patches/only-a.yml` 存在。Host 不再按 `kind: "dsh"` 特判或自动追加 `--patch`；官方 `official.harness-dsh` 已在 `onlyA.args` 中显式引用 `--patch $HOME/.acp-remote/patches/only-a.yml`，由适配器转发给 `dsh`。
- 限制：所有已启用插件合计最多 32 个 Harness；每个 Harness 最多 16 个文件、单文件 ≤1 MiB、合计 ≤8 MiB；`id`/`kind` 只需在本次 `harness.sync` 内唯一（不再有内置或 `harnesses.json` 的保留冲突；跨插件冲突仍由控制器校验）。
- 旧 Host（`0.5.0` 之前）不再是 Harness 同步的兼容目标：控制器在 `hello` 成功后总是调用 `harness.sync`，旧 Host 上该调用会失败并记录到该连接的 `harnessSyncError`（连接本身不中断，但不会出现插件 Harness）。客户端重连时会按现有 Host 上传逻辑把 `~/.acp-remote/host.mjs` 更新到当前版本。
- 已知限制：适配器只能用 Host 的 Node 运行；插件是可信代码，其 Harness/适配器会被同步到所有已连接的 Host，目前没有按插件选择 Host 的授权/白名单，也没有签名或沙箱；Harness 设置页由核心按 `setup` 元数据统一渲染（不接受插件提交任意 UI）；Host 只执行 `onlyA` 策略，无法验证适配器是否真的隐藏了原生工具。一键安装会运行 npm 并执行包内安装脚本，只应安装信任的包；托管到 `~/.acp-remote/harness-tools/` 的包不会被自动清理。

完整描述符字段、同步生命周期、`harness.sync` 协议与限制见 [docs/plugins.md](../docs/plugins.md) §4.9 和 [docs/protocol.md](../docs/protocol.md)。
