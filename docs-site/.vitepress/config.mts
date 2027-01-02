import { defineConfig } from "vitepress";

const base = process.env.DOCS_BASE || "/acp-remote/";
const siteUrl = process.env.DOCS_SITE_URL || "https://hifive55555.github.io";
const basePath = base.replace(/^\/+|\/+$/g, "");

export default defineConfig({
  lang: "zh-CN",
  title: "ACP Remote",
  titleTemplate: ":title · ACP Remote 文档",
  description:
    "ACP Remote 使用文档：安装、Harness、工作区、会话、插件市场、插件开发、附近电脑共享与 Beta14 Windows 执行节点。",
  base,
  srcExclude: ["README.md"],
  lastUpdated: true,
  head: [
    ["meta", { name: "theme-color", content: "#101114" }],
    ["meta", { name: "color-scheme", content: "light dark" }],
    ["link", { rel: "icon", href: `${base}favicon.svg` }],
  ],
  sitemap: {
    hostname: siteUrl,
    transformItems(items) {
      const withBase = (url: string) =>
        basePath ? `${basePath}/${url.replace(/^\/+/, "")}` : url;
      return items.map((item) => ({
        ...item,
        url: withBase(item.url),
        ...(item.links
          ? { links: item.links.map((link) => ({ ...link, url: withBase(link.url) })) }
          : {}),
      }));
    },
  },
  themeConfig: {
    logo: "/logo.svg",
    siteTitle: "ACP Remote",
    nav: [
      { text: "使用指南", link: "/guide/getting-started" },
      { text: "Beta14 执行节点", link: "/guide/windows-node" },
      { text: "插件开发", link: "/guide/plugin-development" },
      { text: "下载安装", link: "https://api.hi55555.cn/dl/acp-remote/" },
      { text: "GitHub", link: "https://github.com/Hifive55555/acp-remote" },
    ],
    sidebar: [
      {
        text: "开始使用",
        items: [
          { text: "新用户入门", link: "/guide/getting-started" },
          { text: "安装与更新", link: "/guide/installation" },
          { text: "核心概念", link: "/guide/concepts" },
        ],
      },
      {
        text: "日常使用",
        items: [
          { text: "Harness 与登录", link: "/guide/harnesses" },
          { text: "会话与消息", link: "/guide/conversations" },
          { text: "工作区与执行位置", link: "/guide/workspaces" },
          { text: "文件预览与 Git", link: "/guide/files-and-git" },
          { text: "设置、快捷键与界面", link: "/guide/settings" },
        ],
      },
      {
        text: "插件与开发",
        items: [
          { text: "插件市场与常用插件", link: "/guide/plugins" },
          { text: "插件开发与 AI 工作区", link: "/guide/plugin-development" },
        ],
      },
      {
        text: "连接与多端",
        items: [
          { text: "SSH 远程服务器", link: "/guide/remote-ssh" },
          { text: "附近电脑共享", link: "/guide/peer-sharing" },
          { text: "Android 与移动端", link: "/guide/mobile-android" },
        ],
      },
      {
        text: "Beta14 执行节点",
        items: [
          { text: "Windows 执行节点", link: "/guide/windows-node" },
          { text: "MCP 与多节点网络", link: "/guide/execution-network" },
        ],
      },
      {
        text: "安全与排错",
        items: [
          { text: "安全与权限", link: "/guide/security" },
          { text: "升级到 Beta14", link: "/guide/upgrading" },
          { text: "故障排查", link: "/guide/troubleshooting" },
          { text: "常见问题", link: "/guide/faq" },
        ],
      },
    ],
    outline: {
      level: [2, 3],
      label: "本页目录",
    },
    docFooter: {
      prev: "上一页",
      next: "下一页",
    },
    lastUpdated: {
      text: "最后更新",
      formatOptions: { dateStyle: "medium", timeStyle: "short" },
    },
    search: {
      provider: "local",
      options: {
        translations: {
          button: {
            buttonText: "搜索文档",
            buttonAriaLabel: "搜索文档",
          },
          modal: {
            displayDetails: "显示详情",
            resetButtonTitle: "清除搜索",
            backButtonTitle: "关闭搜索",
            noResultsText: "没有找到结果",
            footer: {
              selectText: "选择",
              navigateText: "切换",
              closeText: "关闭",
            },
          },
        },
      },
    },
    socialLinks: [
      { icon: "github", link: "https://github.com/Hifive55555/acp-remote" },
    ],
    editLink: {
      pattern:
        "https://github.com/Hifive55555/acp-remote/edit/master/docs-site/:path",
      text: "在 GitHub 上编辑此页",
    },
    footer: {
      message: "ACP Remote · AI 助手与执行环境分离",
      copyright: "ACP Remote by Hifive · 非商业学习许可 1.1",
    },
  },
});
