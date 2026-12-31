# 架构决策：托管 Harness 运行时与隔离 Profile

日期：2026-12-31  
状态：已决定，第一阶段已实现

## 背景

ACP Remote 之前主要通过检测 Host 的 PATH 来发现 Harness。这个策略无法保证 `codex-acp`、Node.js 和官方模型服务之间的版本一致性。旧版 `@zed-industries/codex-acp` 即使命令存在，也可能携带过旧的 Codex 内核和模型目录。ACP Remote 的公开问题 [#3](https://github.com/Hifive55555/acp-remote/issues/3) 记录了这次故障。

DSH 的认证错误还暴露了另一个边界。`AUTH` 错误不属于 Harness 原生继续范围，客户端随后把 `EACP_UNSUPPORTED` 显示成了 Harness 不可用。这个问题记录在 [#4](https://github.com/Hifive55555/acp-remote/issues/4)，需要独立的继续状态机修复。

## 决策

官方 Harness 默认使用 ACP Remote 托管的运行时和 CLI。系统 PATH 保留为兼容入口，用户可以按 Host 选择 `auto`、`system` 或 `managed`。

插件声明经过验证的运行时、包版本、命令和能力。核心负责安装、校验、切换和回滚。插件激活过程不得任意执行 npm 安装。

Profile 由客户端核心维护。Profile 的范围由 Host、插件、Harness 和模型路由组成，包含以下信息：

- 稳定 Profile ID
- provider 与 model 的完整路由
- ACP 配置选项选择
- 运行时版本指纹
- 凭据引用
- 配置 revision

Profile 只保存凭据引用。密钥值通过插件密钥存储或系统密钥环解析，在创建子进程时注入，不写入会话状态、Host Harness 注册表或日志。

每个会话记录创建时使用的 `harnessProfileId` 和 `harnessProfileRevision`。Profile 修改后，新会话使用新 revision，已有原生线程保持原绑定。供应商切换通过新会话或显式迁移完成，不直接改写原生线程的 provider 元数据。

## 第一阶段实现

- 新增 `electron/lib/harness-profiles.mjs`
- 从 ACP `configOptions` 生成 provider/model 路由
- 生成稳定 Profile ID 和 revision
- Profile 按 Host、插件和 Harness 隔离保存
- 新会话自动绑定 Profile
- 模型切换后更新 Profile 和新会话默认值
- Host 为 Profile 创建 `~/.acp-remote/profiles/<digest>` 隔离目录
- Codex 使用隔离 `CODEX_HOME`
- DSH 使用隔离 `DSH_HOME`
- Host 通过 `ACP_REMOTE_PROFILE_DIR` 和 `ACP_REMOTE_PROFILE_REVISION` 向其他 Harness 暴露统一的 Profile 上下文
- AppSnapshot 和插件会话快照包含 Profile 元数据
- 远程 Host 首次连接没有 Node.js 时，SSH 探测会按固定版本下载并校验 ACP Remote 托管 Node，再启动 Host

## 仍需完成

### 供应链校验

远程 bootstrap 已固定 Node 版本并校验 Node 官方 `SHASUMS256.txt`，安装过程使用临时目录和原子目录切换。npm 包仍应从浮动 spec 迁移到锁定的已验证清单，并补充签名或可信来源策略。

### Profile 设置界面

现阶段 Profile 会在新会话和模型选项修改时自动创建，并在 Harness 设置页展示。下一阶段加入独立的 Profile 列表、复制、重命名、凭据绑定和默认 Profile 选择。

### 继续状态机

`AUTH`、模型不可用和权限错误需要进入“修正 Profile 或发送新消息”的状态。`EACP_UNSUPPORTED` 需要与 Harness 连接失败分开分类，回退文本发送后要重置 continuation 状态。

## 验证

新增 `tests/harness-profiles.test.mjs`，覆盖路由解析、Profile revision 稳定性、Host/插件/Harness 隔离和损坏状态清理。类型检查通过：

```sh
pnpm typecheck
node --test tests/harness-profiles.test.mjs
```

