# ACP Remote 使用文档站

本目录是基于 [VitePress](https://vitepress.dev/) 的 ACP Remote 用户文档站，覆盖安装、Harness 与登录、会话、工作区、插件开发、附近电脑共享以及 Beta14 的 Windows 执行节点与 MCP 多节点网络。

## 本地预览

```sh
cd docs-site
npm ci
npm run dev
```

默认访问 `http://localhost:5173/acp-remote/`。

## 构建

```sh
cd docs-site
npm ci
npm run build
```

静态产物输出到 `docs-site/.vitepress/dist/`。可执行 `npm run preview` 本地预览构建结果。

## GitHub Pages 部署

`.github/workflows/docs.yml` 会在推送到 `master` 且改动包含 `docs-site/**` 或工作流文件时自动构建并部署到 GitHub Pages；也可以在 Actions 中手动触发 `Docs` 工作流。

首次启用时，在 GitHub 仓库的 **Settings → Pages** 中将 Build and deployment 的 Source 选择为 **GitHub Actions**（工作流中的 `actions/configure-pages` 也会尝试启用 Pages）。

默认站点地址为：

```text
https://hifive55555.github.io/acp-remote/
```

项目站点默认使用 `/acp-remote/` 作为 base 路径（工作流通过 `DOCS_BASE` 传入）。如果以后绑定自定义域名（例如 `docs.hi55555.cn`）：

1. 在 `docs-site/public/CNAME` 中写入自定义域名；
2. 在仓库 Pages 设置中填写 Custom domain，并配置 DNS CNAME 指向 `hifive55555.github.io`；
3. 将 `.github/workflows/docs.yml` 中的 `DOCS_BASE` 改为 `/`，并设置 `DOCS_SITE_URL`（例如 `https://docs.hi55555.cn`）。
