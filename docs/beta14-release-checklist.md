# Beta14 发布前清单

## 已完成

- `acp_remote` MCP 服务和语义化工具命名
- 本机工具与执行节点工具在同一会话共存
- Windows execution node 官方插件
- Stable Node ID 和公钥锁定
- 多节点注册和重复节点去重
- UDP 执行节点发现与旧端口迁移探测
- SSH Bootstrap、Startup 启动器和计划任务部署
- 新用户入门文档和 Windows 节点文档

## 发布前必须完成

1. 将 `package.json` 版本提升到 `0.1.0-beta.14`。
2. 重新部署正在使用的 Windows Node Agent，让它监听 UDP `45874`。
3. 在 Linux 和 Windows CI 上通过 typecheck、完整测试和 renderer build。
4. 修复完整测试集中的 locale 断言问题，让测试环境语言和预期文案一致。
5. 运行真实局域网验收。
   - 新增节点
   - 重复添加同一节点
   - 修改 DHCP 地址后重新连接
   - 删除并重新添加节点
   - 本机工具与执行节点工具同会话调用
   - 执行节点文件读写和 renderer profile
   - 另一台电脑同时运行 Peer 共享时不发生 UDP 端口冲突
6. 验证 Windows 防火墙规则在专用网络和公用网络下都可用。
7. 生成 Linux、Windows、Android 构建产物，校验 SHA256 和签名。
8. 发布 GitHub Release，附上变更说明、升级提示和文档链接。
9. 更新下载站 beta 通道和 APT beta 仓库。
10. 从全新用户视角走一遍 [新用户入门](getting-started.md)。

## 升级提示

Beta14 客户端会继续探测旧的执行节点 UDP 端口，已有节点可以继续通过 SSH 工作。建议升级后在 SSH execution nodes 页面重新执行一次“连接并添加”，让 B 侧 Agent、Firewall 和 Startup 启动器迁移到 UDP `45874`。

## 发布后观察

- 节点身份变化错误数量
- SSH host key 校验失败数量
- UDP 发现成功率
- Agent 启动失败和计划任务失败数量
- renderer profile 失败率
- `execution_node_*` 工具调用错误
