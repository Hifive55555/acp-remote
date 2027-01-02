# ACP Remote

[![CI](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml/badge.svg)](https://github.com/Hifive55555/acp-remote/actions/workflows/ci.yml)

**让服务器上的 AI 编程助手直接处理你电脑里的项目。** ACP Remote 是一款 Linux 和 Windows 桌面客户端。你可以在本机运行 DSH、Codex、Claude 等编程助手（Harness），也可以通过 SSH 连接自己的 Linux 服务器。

[使用文档](https://hifive55555.github.io/acp-remote/) · [下载安装包](https://api.hi55555.cn/dl/acp-remote/) · [GitHub Releases](https://github.com/Hifive55555/acp-remote/releases) · [新用户入门](docs/getting-started.md) · [安装与签名校验](docs/install.md) · [文档目录](docs/README.md)

## 开始第一次对话

1. 打开应用，默认连接本机 `localhost`，无需配置 SSH。首次启动时，跟随「设置第一个 AI 工具」快速引导完成插件安装、运行环境选择和首次检查。
2. 在「设置 → 插件 → 插件市场」安装一个官方 Harness 插件。打开该插件的「Harness 设置」，可以安装缺少的 CLI 或 ACP 适配器。
3. 在「运行环境」中选择「自动」「系统 PATH」或「ACP Remote 托管环境」。自动模式优先使用 Host 已有的命令，找不到时使用 `~/.acp-remote/harness-tools/` 中的托管命令。
4. 按 Harness 自身的提示完成登录或 API 配置，然后选择「新对话」→「Host 会话」，选择 Harness 和项目目录，点击「开始对话」。

所有助手都由插件提供。首次连接本机时，应用会检测已安装的助手，自动安装对应官方插件和缺失的 npm 适配器。安装过程可能执行第三方脚本，请只使用可信的插件市场。远程 Host 需要在远程机器上准备 CLI、Node.js/npm 和登录状态。

## 让 AI 帮你写插件

能打开对话后，进入「设置 → 插件 → 开发者 → 让 AI 帮我做插件」。应用会在 `~/ACP Remote Plugins` 准备工作区（内置插件工具包、开发技能、`AGENTS.md` 和 `acp-remote-plugin` 包装脚本），并打开一条已选好工作区、预填提示词的新对话草稿；修改需求后发送即可让 Agent 编写、运行 `check`/`dev` 测试、请求桌面预览（需要你确认信任目录）并打包。详细步骤见插件工具包内的 `docs/quickstart.md`。

## 连接自己的服务器

在「服务器设置」里选择 SSH 别名或填写连接信息，点击「保存并连接」。服务器需要 Linux、Node.js 18 或更高版本，并支持 SSH 密钥登录。请在目标服务器上单独配置助手，详见[远程连接指南](docs/remote.md)。

远程会话中，助手进程始终在服务器 B 上运行。你可以分别选择文件放在哪里、命令在哪里执行。

| 你想怎么工作 | 工作区文件 | 命令执行位置 |
| --- | --- | --- |
| 项目和开发环境都在服务器上 | 服务器 B | 仅 B |
| 保留本机项目，用服务器编译 | 电脑 A | 仅 B |
| 本机编辑和运行，服务器只运行助手 | 电脑 A | 仅 A |
| 两边的工具都要用 | 电脑 A | A 和 B |

文件在 A 且命令在 B 执行时，B 通过 SSHFS 直接读写同一份文件，**仅 Linux 客户端支持**。「仅 A」需要助手支持，DSH 支持，Codex 目前不支持。详见[工作区与权限](docs/workspaces.md)。

### Windows 执行节点

开发中的 AI Execution Fabric 支持把 Windows 电脑接入为轻量执行节点。AI 会话可以继续运行在 A，同时通过节点能力在 Windows 上处理 PowerShell、工作区文件和受控文档渲染。节点使用持久化 Ed25519 身份，IP 只是可轮换的 SSH endpoint。参考实现、配置方式和当前边界见[节点网络架构](docs/node-network-architecture.md)与[Windows 节点试验场](docs/windows-node.md)。

## 继续了解

- [会话与文件预览](docs/sessions.md) · [Git 图（Beta13 实验）](docs/git-graph.md) · [附近电脑协同](docs/peer-collaboration.md) · [SmartRouter](docs/smartrouter.md)
- [从源码运行与开发](AGENT/README.md) · [贡献指南](CONTRIBUTING.md) · [CLA](CLA.md)

## 许可证

ACP Remote by Hifive (https://github.com/Hifive55555) 采用 [ACP Remote 非商业学习许可 1.1](LICENSE)，仅限自然人用于许可范围内的学习、教学与非商业学术研究。组织使用或商业使用需事先获得书面许可。分享或修改时请遵守署名、保留名称等要求。

[许可常见问题](LICENSE-FAQ.md) · [商业授权](COMMERCIAL.md) · [第三方声明](THIRD-PARTY-NOTICES.md)
