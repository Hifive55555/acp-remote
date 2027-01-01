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

Profile 只保存稳定凭据引用 `credentialRef`，不包含密钥值。同一 Host、插件和 Harness 下的 Profile 默认使用相同的 `credentialRef`，也可以显式覆盖；旧 Profile 加载/归一化时补上默认值。密钥值通过插件密钥存储、进程环境或 Host 共享凭据作用域中的 canonical 凭据文件提供，在创建子进程时解析或链接，不写入会话状态、Host Harness 注册表或日志。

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

现阶段 Profile 会在新会话和模型选项修改时自动创建，并在 Harness 设置页展示；设置页可查看并编辑 Profile 名称与 `credentialRef` 元数据。下一阶段加入独立的 Profile 管理界面（复制、重命名、默认 Profile 选择）与更完整的凭据作用域管理。

### 继续状态机

`AUTH`、模型不可用和权限错误需要进入“修正 Profile 或发送新消息”的状态。`EACP_UNSUPPORTED` 需要与 Harness 连接失败分开分类，回退文本发送后要重置 continuation 状态。

### Beta13 更新：隔离 Profile 播种与引导式认证

- Host 0.8.0 在创建新的隔离 Profile 时，从 Host 用户已有配置播种非凭据配置：Codex 复制 `~/.codex/config.toml`，DSH 用 Host 的 `profiles/acp/cordis.patch.yml` 替换空/默认模板。已有 Profile 文件不覆盖，显式 `CODEX_HOME`/`DSH_HOME` 保持权威，复制文件权限为 0600。凭据文件不在这里按 Profile 复制，改由共享凭据作用域统一管理（见下）。这修复了 Beta12 隔离 Profile 为空导致自托管 Codex 显示 `Authentication required`、DSH 丢失自定义 provider/凭据的问题。
- Harness 设置页新增由插件 `setup.auth` 驱动的引导式认证：API Key 加密保存并注入会话环境；订阅/账号登录通过 Host `harness.auth` 在相同隔离 Profile 环境中运行厂商 CLI，流式展示脱敏后的链接/验证码并支持回填与取消；`host` 方式说明复用 Host 登录/自托管配置。Codex 0.4.1 新增推荐的浏览器回环登录（远程 Host 临时建立本地 SSH 回调端口转发）并保留设备码备用登录，设备码输出会解析一次性验证码并提供复制动作。登录或 API Key provision 成功后，Host 将凭据同步回共享凭据作用域 canonical 并链接同作用域所有 Profile；登出（`harness.auth` 退出命令、Codex 会话内 `/logout` 或令牌失效自动 logout）清空 canonical 并移除同作用域所有 Profile 凭据。官方 16 个 Harness 插件已声明对应元数据（Beta13：DSH 0.7.0，Codex 0.4.1，其余 14 个 0.4.0）。
- 新建会话与 Harness 设置共享最后选择的 Host（`lastHostProfileId`），解决切换服务节点后默认目标丢失的问题。
- 登录任务仅保存在 Host 与控制器内存中，不写入 `state.json`/日志；Host 对登录输出做 ANSI 清理与密钥变量值脱敏，输出与并发数有上限，超时/断开时终止进程树。

### Beta13 更新：共享凭据作用域与凭据/路由 Profile 解耦

- Profile 仍按 Host、插件、Harness 与模型路由保存模型/思考强度等路由与会话配置，但不持有可漂移的凭据副本。Profile 使用稳定 `credentialRef`：同一 Host、插件和 Harness 默认相同，显式可覆盖，旧 Profile 加载/归一化时补默认值。
- Host 0.8.0 在 `hello.capabilities` 中新增 `harnessCredentials: true`；`session.create` 与 `harness.auth` 新增可选参数 `credentialRef`。Host 以 `credentialRef`（省略时按该 Harness 作用域的默认引用）确定共享凭据作用域目录 `~/.acp-remote/credentials/<digest>/`（0700）：Codex canonical 文件为 `auth.json`，DSH canonical 文件为 `.credentials.yaml`（0600）。每个隔离 Profile 的凭据路径链接到 canonical（符号链接优先，无法创建时回退独立 copy；不使用硬链接，因为 Codex 的原子凭据替换会拒绝硬链接 auth 文件），Profile 目录继续保留路由相关配置（Codex `config.toml`、DSH 自定义 provider patch）与会话状态；这些非凭据文件仍按 Profile 隔离和播种，不再每次从 Host/旧 Profile 复制出可漂移的凭据副本。
- 首次播种与迁移按 mtime 进行：从已有 canonical、Host 用户 `~/.codex/auth.json` 或 `~/.dsh/.credentials.yaml`、旧 Profile 的普通凭据文件中取修改时间最新的一份写入 canonical；mtime 相同保留已有 canonical，内容相同不重写。canonical 更新后先原子替换，再重链同作用域所有 Profile。已初始化的作用域在登出清空后不会从旧 Host 文件复活，直到重新登录或重新 provision。
- 显式 `CODEX_HOME`/`DSH_HOME` 仍保持权威，不参与共享凭据管理；DSH 显式 `DEEPSEEK_API_KEY` 优先于凭据文件。上一提交的 `EACP_RPC` 合并 `error.data` 细节、认证错误分类与可读修正提示（包括访问令牌无法刷新、刷新令牌过期/撤销、会话内登出等）继续保留。

## 验证

新增 `tests/harness-profiles.test.mjs`，覆盖路由解析、Profile revision 稳定性、Host/插件/Harness 隔离和损坏状态清理。类型检查通过：

```sh
pnpm typecheck
node --test tests/harness-profiles.test.mjs
```

Beta13 另新增 `tests/harness-profile-seed.test.mjs`（Host 非凭据配置播种）、`tests/host-auth.test.mjs`（Host 登录任务）、`tests/harness-auth-settings.test.mjs`（设置页认证交互）、`tests/host-selection-memory.test.mjs`（Host 选择记忆）、`tests/host-credential-scope.test.mjs`（Host 共享凭据作用域、Profile 链接/回退/重链、mtime 首次播种与迁移、登出清理与不复活、登录/provision 同步、显式 `CODEX_HOME`/`DSH_HOME` 排除与 DSH 显式密钥优先）与 `tests/codex-credential-scope.test.mjs`（Codex canonical 同步、会话内 `/logout`/令牌失效自动 logout 清理、新路由 Profile 复用最新登录，以及登录后新建会话/切换模型再发送消息的模拟闭环）。真实 Harness Live Smoke 是可选的人工/秘密注入发布门禁，不纳入默认 CI。
