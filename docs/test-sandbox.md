# 本地 Beta12 沙箱测试

`pnpm sandbox` 用于启动一个干净的桌面测试环境。它默认使用当前仓库的 Beta12 AppImage 和相邻的 `acp-remote-extensions/public` 市场目录。

```sh
cd /home/hifive/Projects/acp-remote-workspace/acp-remote
pnpm sandbox
```

沙箱启动时会完成这些隔离工作

- 创建临时 `HOME`、XDG 配置目录、XDG 数据目录和 XDG 缓存目录
- 使用 Electron `--user-data-dir` 指向临时目录
- 启动只绑定 `127.0.0.1` 的本地市场 HTTP 服务
- 通过 `ACP_REMOTE_PLUGIN_MARKET_URL` 让客户端读取本地市场
- 启动 AppImage，并把终端日志直接显示出来
- 关闭窗口或收到 SIGINT、SIGTERM、SIGHUP 后停止市场服务并删除临时目录

沙箱状态路径会在启动时打印。需要保留现场排查时使用 `--keep`

```sh
pnpm sandbox --keep
```

也可以显式指定构建产物或市场目录

```sh
pnpm sandbox \
  --artifact release/acp-remote-0.1.0-beta.12-linux-x86_64.AppImage \
  --market ../acp-remote-extensions/public
```

## 接入自动化测试

交互式沙箱适合手动验收，CI 继续使用同一份本地市场目录执行无界面测试

```sh
node ../acp-remote-extensions/scripts/market-check.mjs
ACP_REMOTE_EXTENSIONS_MARKET_DIR=../acp-remote-extensions/public \
  ACP_REMOTE_LOCALE=zh-CN pnpm test
```

`tests/harness-market.test.mjs` 会从 `ACP_REMOTE_EXTENSIONS_MARKET_DIR` 读取市场，并验证 16 个官方 Harness 的安装、托管路径发现、启动参数、远程 Host 和 Beta12 版本门禁。这样手动沙箱与自动测试使用同一份索引和归档包。

沙箱不会写入开发者现有的 Electron 配置、插件目录或真实 Profile。系统被强制终止时无法执行清理，这种情况只需要删除启动日志中打印的 `/tmp/acp-remote-beta12-sandbox-*` 目录。
