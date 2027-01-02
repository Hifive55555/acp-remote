---
layout: home

hero:
  name: ACP Remote
  text: 让 AI 助手直接处理你的工作环境
  tagline: 在本机、SSH 服务器和 Windows 执行节点之间安全地运行编程助手、管理会话与扩展工作流。
  actions:
    - theme: brand
      text: 新用户入门
      link: /guide/getting-started
    - theme: alt
      text: 下载安装
      link: https://api.hi55555.cn/dl/acp-remote/
    - theme: alt
      text: 查看 GitHub
      link: https://github.com/Hifive55555/acp-remote

features:
  - icon: 🖥️
    title: 本机与远程统一的桌面工作台
    details: 连接 localhost 或自己的 Linux 服务器，通过 SSH 运行 DSH、Codex、Claude 等 ACP Harness，同时保留本机工作区与文件预览。
  - icon: 🧩
    title: 插件市场与插件开发
    details: 官方 Harness、主题和效率插件集中管理；内置插件工具包与技能，让 AI 在新对话中直接帮你创建、调试、预览并打包插件。
  - icon: 🌐
    title: 附近电脑共享
    details: 通过一次性配对码连接附近的 ACP Remote 客户端，共享工作区、会话历史，并按方向控制只读与工具审批。
  - icon: 🪟
    title: Windows 执行节点（Beta14）
    details: 把 Windows 电脑作为轻量执行节点接入，使用稳定节点身份和 SSH 通道处理 PowerShell、工作区文件与受控文档渲染。
  - icon: 🔐
    title: 权限与凭据边界
    details: Harness 隔离 Profile、共享凭据作用域、工具审批、表单提问恢复与显式权限提示，重要操作始终可见、可控。
  - icon: 🛠️
    title: 透明可验证的发布
    details: 签名校验、APT 仓库、增量更新与本地 Issue 队列验收流程，所有版本产物均可在 GitHub Releases 与下载站核验。
---

## 这份文档适合谁

- **第一次使用 ACP Remote**：从[新用户入门](/guide/getting-started)开始，完成安装、Harness 插件、第一个会话。
- **希望把工作负载放到其他电脑**：阅读[SSH 远程服务器](/guide/remote-ssh)、[附近电脑共享](/guide/peer-sharing)和 Beta14 的 [Windows 执行节点](/guide/windows-node)。
- **想开发或修改插件**：查看[插件市场与常用插件](/guide/plugins)和[插件开发与 AI 工作区](/guide/plugin-development)。
- **升级或排查问题**：查看[升级到 Beta14](/guide/upgrading)、[故障排查](/guide/troubleshooting)和[常见问题](/guide/faq)。

> 说明：文档中的“电脑 A / 服务器 B”沿用项目术语。电脑 A 是运行桌面客户端的设备，服务器 B 是通过 SSH 连接的 Linux 主机或本机 Host。Beta14 的 Windows 执行节点、MCP 多节点调度等新能力仍处于快速演进阶段，请以对应页面的边界说明为准。
