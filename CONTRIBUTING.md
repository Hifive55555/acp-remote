# 贡献指南

欢迎提交 issue 和 pull request。提交前请先阅读 [LICENSE](LICENSE)、[LICENSE-FAQ.md](LICENSE-FAQ.md)；本文件只覆盖非商业的学习/贡献流程，商业或组织使用请见 [COMMERCIAL.md](COMMERCIAL.md)。

## 许可与 CLA

本项目接受外部贡献，但贡献者需要在首次贡献合并前同意 [CLA.md](CLA.md)。本项目要求 **CLA**，而不只要求 DCO（`Signed-off-by`）：DCO 只能证明提交来源，CLA 还允许作者在维护项目、调整许可或提供商业许可时使用已经合并的贡献。你仍然保留自己贡献的著作权。

轻量签署流程：

1. 阅读 [CLA.md](CLA.md)。
2. 在你的 PR 描述中保留模板中的声明：`I have read and agree to CLA.md.`（中文：我已阅读并同意 CLA.md）。
3. 维护者合并后会把记录登记到 [CLA-SIGNED.md](CLA-SIGNED.md)。你的同意适用于你此后向本项目提交的所有贡献，除非另有书面约定。

如果你代表雇主或其他组织提交贡献，请先确认该组织有权授权这次贡献，并在 PR 中说明；需要 corporate CLA 时请联系作者。

## 开发环境

- Node.js `>= 22.12.0`，pnpm 12。
- 安装依赖：`pnpm install`
- 类型检查：`pnpm typecheck`
- 运行测试：`pnpm test`
- 前端构建：`pnpm build`

界面文案以英文为源字符串，中文翻译在 `src/lib/i18n/zh-CN/`；修改界面文案时请同步更新对应翻译。

## 提交 PR 之前

- 一个 PR 聚焦一个主题，不要混入无关重构或格式化。
- 修改行为时补充或更新测试；缺少测试时请在 PR 中说明原因。
- 协议、打包、插件接口或用户可见行为变化时，同步更新 `README.md` 或 `docs/`。
- 不要提交你无权使用的第三方代码、密钥、个人信息或本地数据。
- 发现安全问题时请先私下联系作者，不要在公开 issue 中直接发布利用细节。
- 使用 AI 辅助生成的代码也要确认你有权提交，并遵守 CLA 中的陈述与保证。

## PR 与评审

提交前请运行 `pnpm typecheck` 和 `pnpm test`，并在 PR 描述中说明验证方式。作者或维护者可能会要求拆分改动、补充测试或调整实现；作者没有合并或提供商业支持义务。合并后的贡献按 CLA 和项目当前的 [LICENSE](LICENSE) 分发。
