# 网络能力原型插件

这些插件用于验证可插拔节点网络架构（见 `docs/pluggable-network.md`），默认位于仓库示例目录，不内置到正式安装包。

- `official.gateway-transport`：通过 `transportMain` 在独立二进制 transport worker 中注册 provider；通过 `ctx.storage` 的 `config` 配置网关 `{ url, tenant?, accountToken?, reconnect? }`。
- `official.node-capabilities`：通过 `ctx.storage` 的 `config` 配置节点能力 `{ capabilities: ["storage", "execution", "compute", "terminal"] }`。
- `official.fabric-scheduler`：槽位放置策略插件，把会话槽位匹配到具备对应能力类型的节点。
- `official.team-policy`：通过 `ctx.storage` 的 `team` 保存角色和成员，设置页 `applyPolicy` 动作签发/更新核心签名 Grant。

参考网关注册在 `prototype/gateway-bridge.mjs`，测试见 `tests/node-network-plugin.test.mjs`。
