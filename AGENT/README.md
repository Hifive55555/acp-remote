# 开发导航

| 要改什么 | 先看哪里 |
| --- | --- |
| 主进程、界面、Host | [架构与文件分工](architecture.md) |
| 界面设计、层级、对齐与自查 | [界面设计与自查规范](../docs/ui-design.md) |
| 历史记录、桥接工具、仅 A 策略 | [会话实现](sessions.md) · [协议](../docs/protocol.md) |
| 插件与适配器 | [插件 API](../docs/plugins.md) · [SmartRouter](../docs/smartrouter.md) |
| 平台与文案 | [Windows 支持计划](../docs/windows-support-plan.md) · [国际化](../docs/i18n.md) |
| 选择回归测试、构建安装包 | [测试与发布](testing.md) |

## 从源码运行

需要 Node.js >= 22.12 和 pnpm 12（仓库的 `pnpm-workspace.yaml` 用 pnpm 12 的 `allowBuilds` 允许 Electron 安装脚本运行）。

首次安装并启动：

```sh
pnpm install
pnpm build
pnpm start
```

开发模式（Vite 热更新 + Electron）：

```sh
pnpm dev
```

> 在 Linux 上首次运行会为 Electron 的沙箱问题自动加上 `--no-sandbox`（`scripts/start.mjs`）。
> 如果 Electron 二进制没有自动下载，执行一次 `node node_modules/electron/install.js`。

## 更新文档

首页保留产品用途、首次对话和影响使用选择的限制。操作步骤放在[用户文档](../docs/README.md)，实现与验证细节放在本目录。协议字段和插件 API 在各自的专题页维护，其他页面按需链接。
