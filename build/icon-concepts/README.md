# ACP Remote 应用图标

本目录存放**未被采用**的备选概念；正式图标资源在上一级 `build/`。

## 采用方案：Remote Prompt（远程提示符）

- **基因**：提示符 `>_` 以 `src/components/ui.tsx` 的 `BrandMark` 为基准（原 chevron `M4 7.5 8.5 12 4 16.5`、下划线 `M12.5 17 H20`，24 单位网格、2.2 描边）；图标版按同一网格加粗到 2.7，下划线微调为 `M12.8 17 H20.4`（拉开与 chevron 的间隙并在小尺寸下略加长），整体放大 31.4136 倍（描边 84.82 px），不是另画一个提示符。
- **底板**：深石墨圆角方形，896×896、圆角 224，四边各留 64 px 透明安全边距，桌面/启动器不会裁到提示符；柔和接触阴影只落在透明边距内。浅色桌面靠深底与高对比白提示符识别，深色桌面靠顶部内描边、左上高光与绿色节点保持轮廓。
- **远程 / ACP 语义**：右上角是一枚「在线节点」（绿点）+ 两条向右上发散的信号弧，表示“本机工作台连接远端 Harness”。信号弧保持暖白，延续品牌黑白灰；绿色节点取自 UI 深色主题在线状态 `--ok`（`#42C070`），在石墨底上略提亮为 `#4CD07D`，与侧栏 `.conn-status-dot.online` 的“已连接”语义同源。整枚图标没有文字、字体、emoji 或第三方标记。
- **克制**：一个底板、一个提示符、一个连接标记，共三个视觉元素；光影只有一层渐变、两处柔和辉光、一条 3 px 内描边和一层接触阴影。

### 视觉规格

| 项目 | 数值 |
| --- | --- |
| 母版 | 1024×1024，`viewBox="0 0 1024 1024"` |
| 底板 | x=64, y=64, 896×896, rx=224；渐变 `#31333A → #1E1F24 → #0E0F12` |
| 提示符 | 600 px 宽，描边 84.82 px，圆头圆角；`#FFFFFF → #E7E7E4` 纵向渐变 |
| 提示符包围盒 | x 212–812，y 326.81–713.19（视觉中心下移 8 px，平衡右上角连接标记） |
| 连接标记 | 中心 (704, 368)；弧半径 72 / 128，描边 32，`#F7F7F5` @ 0.82；节点 r=33，`#4CD07D` |
| 调色板 | `#31333A` `#1E1F24` `#0E0F12` `#F7F7F5` `#E7E7E4` `#4CD07D` |
| 透明区 | 圆角底板外透明（四角 alpha=0）；底板内部为不透明填充；仅底板边缘 1 px 抗锯齿与接触阴影为半透明 |

## 文件清单

| 文件 | 尺寸 / 说明 |
| --- | --- |
| `../icon.svg` | 1024 viewBox 设计源，纯矢量、自包含、无文字 |
| `../icon.png` | 1024×1024 RGBA，透明背景 |
| `../icons/{16,24,32,48,64,128,256,512,1024}x{...}.png` | 各尺寸直接从 SVG 渲染（非缩放），RGBA 透明背景 |
| `../icon.ico` | Windows 多尺寸：16/24/32/48/64/128 为 32-bit DIB，256 为 PNG（7 项，144,704 字节） |
| `../icon-preview.png` | 1600×1408 审查预览：浅/深桌面、实际尺寸、16/24/32/48 最近邻放大、自检结论与调色板 |
| `preview.png` | 本目录 5 个概念（采用 + 4 个备选）对照 |
| `01-monochrome-signal.*` | 备选：纯单色信号弧（白点 + 白弧） |
| `02-green-arcs-signal.*` | 备选：信号弧与节点全用在线绿 |
| `03-linked-nodes.*` | 备选：白色本地节点 ↔ 绿色远端节点 + 连线 |
| `04-prompt-only.*` | 备选：仅 BrandMark 提示符，无远程提示 |

各备选 SVG 与 PNG（512×512）成对存在；正式图标的 SVG 源为 `../icon.svg`。

## 备选概念取舍

| 概念 | 优点 | 未采用原因 |
| --- | --- | --- |
| 01 单色信号 | 最贴合黑白灰 UI，品牌最克制 | 在线状态与记忆点偏弱；绿色节点是与现有 UI 连接状态最自然的呼应 |
| 02 绿色双弧 | 远程/信号最醒目，色彩记忆点强 | 绿色变成第二品牌色，偏离 UI 黑白灰气质；视觉上会与白提示符抢注意力 |
| 03 节点连线 | “本地 ↔ 远端”字面表达最直接 | 更像“分享/链接”图标；16–24 px 下节点+连线退化为几个点，不如信号弧易读 |
| 04 仅提示符 | 最干净的 BrandMark 延续，16 px 表现最好 | 缺少远程暗示，容易与普通终端/CLI 图标混淆，无法体现 ACP Remote 的差异 |

## 自检结论（基于实际渲染）

- **16 px**：`>`、`_` 轮廓清晰；绿色在线节点可辨（约 1 px 绿点 + 抗锯齿）；信号弧基本淡出为极浅灰提示。核心形状 `>_` 可读。
- **24 px**：`>_` 清晰，绿色节点明确，信号弧隐约可见。
- **32 px**：`>_` 清晰，绿色节点明确，两条信号弧可辨。
- **48 px**：`>_`、绿色节点、信号弧全部清晰。
- **对比度**（1024 母版采样）：提示符 vs 底板 **13.19:1**；绿色节点 vs 底板 **8.04:1**。
- **透明/不透明**：所有 PNG 四角 alpha=0；圆角底板内部（避开 1 px 抗锯齿边缘）alpha=255；中心 alpha=255。
- **ICO**：7 个条目（16/24/32/48/64/128 DIB + 256 PNG），每项像素与对应 PNG 完全一致；已用 electron-builder 同一资源编辑器 `resedit@1.7.2` 的 `IconFile.from()` 验证可解析（16–128 解析为 32-bit `IconItem`，256 解析为 `RawIconItem`）。
- 说明：256 条目使用 PNG 压缩是 Vista+ 的标准做法；Linux 的 GdkPixbuf ICO 加载器不支持 PNG 条目，因此无法用它回读本 ICO 的 256 项，但用纯 DIB 版本验证过 DIB 编码逐像素正确。Windows 打包路径（resedit）已验证。

## 重新生成

```bash
# 1) 所有 PNG（直接从矢量渲染，保证小尺寸像素对齐）
for s in 16 24 32 48 64 128 256 512 1024; do
  inkscape build/icon.svg --export-type=png \
    --export-filename="build/icons/${s}x${s}.png" \
    --export-width=$s --export-height=$s --export-area-page \
    --export-background-opacity=0 --export-png-color-mode=RGBA_8 \
    --export-png-compression=9
done
cp build/icons/1024x1024.png build/icon.png
```

`build/icon.ico` 的结构（如用其它工具重建，请保持同样内容）：

- ICONDIR：`reserved=0, type=1, count=7`；条目顺序 16, 24, 32, 48, 64, 128, 256。
- 16–128：`BITMAPINFOHEADER`（40 字节，`biHeight = 2×h`，`biBitCount=32`，`BI_RGB`）+ 自下而上 BGRA 像素 + 1bpp AND 掩码（alpha < 128 记为透明，行按 4 字节对齐）。
- 256：`RawIconItem` 即 256×256 RGBA PNG；目录项宽高字节写 0。
- 也可用任意标准 ICO 工具（如 ImageMagick、png-to-ico）从 `build/icons/16…256` 重新组装，但注意 256 项保留 PNG 压缩。

`build/icon-preview.png` 与 `concepts/preview.png` 是审查用合成图（Inkscape 排版 + 实际 PNG 1:1 嵌入；16/24/32/48 放大图为最近邻像素放大），不参与打包。

## 集成说明

- `electron-builder.yml` 已使用默认 `directories.buildResources = build`；无需改配置：
  - Windows 自动取 `build/icon.ico`（`getOrConvertIcon("ico")` 的默认候选 `icon.ico`）；
  - Linux 自动取 `build/icons/` 目录（`LinuxTargetHelper.computeDesktopIcons`），按 `16x16.png … 1024x1024.png` 安装到 hicolor 主题；
  - `build/icon.png` 作为通用回退。
- `build/icon-preview.png`、`build/icon-concepts/` 不会被 electron-builder 打进安装包，可随仓库提交作为设计留档。
- 当前未配置 macOS 目标；如后续加 mac，需要另行生成 `build/icon.icns`（本套 SVG/PNG 可直接作为输入）。
