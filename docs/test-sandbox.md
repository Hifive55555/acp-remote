# 本地 Beta13 沙箱测试

`pnpm sandbox` 用于启动一个干净的桌面测试环境。它默认使用与 `package.json` 版本匹配的 AppImage 和相邻的 `acp-remote-extensions/public` 市场目录。

```sh
cd /home/hifive/Projects/acp-remote-workspace/acp-remote
pnpm sandbox
```

沙箱启动时会完成这些隔离工作

- 创建临时 `HOME`、XDG 配置目录、XDG 数据目录和 XDG 缓存目录
- 使用 Electron `--user-data-dir` 指向临时目录
- 启动只绑定 `127.0.0.1` 的本地市场 HTTP 服务
- 通过 `ACP_REMOTE_PLUGIN_MARKET_URL` 让客户端读取本地市场
- 自动分配随机 CDP 端口与自动化桥端口（避免并行验收冲突）
- 通过 `ACP_REMOTE_AUTOMATION_PORT` 启用仅监听 `127.0.0.1` 的原生自动化桥
- 启动 AppImage 或解包后的 Electron 可执行文件，并把终端日志直接显示出来
- 关闭窗口或收到 SIGINT、SIGTERM、SIGHUP 后停止市场服务并删除临时目录

沙箱状态路径会在启动时打印。需要保留现场排查时使用 `--keep`

```sh
pnpm sandbox --keep
```

也可以显式指定构建产物或市场目录

```sh
pnpm sandbox \
  --artifact release/acp-remote-0.1.0-beta.13.1-linux-x86_64.AppImage \
  --market ../acp-remote-extensions/public
```

在无法运行 AppImage 的受限环境（例如用户命名空间被禁用的容器/沙箱），可以传入解包后的 Electron 可执行文件：

```sh
node scripts/sandbox-ctl.mjs start \
  --session qa-<agent> \
  --artifact release/linux-unpacked/acp-remote \
  --locale zh-CN
```

## 命令行驱动与脚本

`scripts/sandbox-ctl.mjs` 是沙箱的控制端：它在后台启动沙箱、等待隔离窗口和自动化桥就绪，并把会话状态保存在 `/tmp/acp-remote-qa-sessions/<session>.json`。它支持 `eval`、`state`、`text`、`click`、`click-text`、`fill`、`type`、`key`、`wait-for`、`dialogs`、`respond`、`clipboard-read/write`、`window`、`shell`、`screenshot`、`logs`、`stop` 等命令，可直接通过 `pnpm qa -- --session ...` 或 `node scripts/sandbox-ctl.mjs ...` 调用。

`click-text` 会优先选择可点击控件（按钮、链接等），并在文本等长时选择最内层/面积最小的匹配元素，同时保留按可见文本点击普通节点的能力。`click`/`click-text` 对已可见的元素不再调用 `scrollIntoView`；需要滚动时只使用 `block: "nearest", inline: "nearest"`，并恢复 `overflow-x: hidden/clip` 容器的横向滚动位置，避免隐藏抽屉使界面偏移。停止沙箱时 `test-sandbox.mjs` 只把 SIGINT/SIGTERM/SIGHUP 转发给子进程，等子进程退出后再统一重试清理临时目录，避免与退出中的 Electron 写入竞争。

`electron/lib/automation.mjs` 在沙箱中接管原生对话框与外壳动作：目录/文件选择、确认对话框和错误弹窗会进入待处理队列，由 `respond` 命令或脚本应答；外链和文件管理器调用被记录为事件，不会真的弹出系统窗口。这样 AI/脚本可以完整测试原生交互路径，无需截图后点击坐标。

自动化桥还支持 `node scripts/sandbox-ctl.mjs` 导出的 `startSession`、`connectSession` 与 `stopSession`，便于在独立 Node 脚本中复用同一客户端 API。完整用户视角验收矩阵、Issue 上报格式、多智能体修复委派和 CI 固化路线见 [发布前用户视角验收流程](qa-process.md)。

## 接入自动化测试

交互式沙箱适合手动验收，CI 继续使用同一份本地市场目录执行无界面测试

```sh
node ../acp-remote-extensions/scripts/market-check.mjs
ACP_REMOTE_EXTENSIONS_MARKET_DIR=../acp-remote-extensions/public \
  ACP_REMOTE_LOCALE=zh-CN pnpm test
```

`tests/harness-market.test.mjs` 会从 `ACP_REMOTE_EXTENSIONS_MARKET_DIR` 读取市场，并验证 16 个官方 Harness 的安装、托管路径发现、启动参数、远程 Host 和 Beta13 版本门禁。这样手动沙箱与自动测试使用同一份索引和归档包。

沙箱不会写入开发者现有的 Electron 配置、插件目录或真实 Profile。系统被强制终止时无法执行清理，这种情况只需要删除启动日志中打印的 `/tmp/acp-remote-sandbox-*` 目录。
