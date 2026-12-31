# ACP Remote 跨网络共享

同一网关的设备可以发现彼此。网关负责登记、转发和下线通知。配对、授权、会话历史、增量事件和审批由原来的 PeerClient、PeerServer 和 Controller 处理。手机和桌面使用同一套 React 界面和状态模型。

客户端侧通过独立的二进制 transport worker 连接网关并承载 35 字节帧通道，具体设计与扩展接口见[可插拔节点网络](pluggable-network.md)。

## 在手机上打开电脑会话

1. 在电脑上打开「设置 → 附近电脑共享」，开启「允许配对与连接」。只查看历史时选「只读」，要在手机上发送消息或新建会话时选「可继续」。电脑需要已有一个共享工作区。
2. 手机首次打开时点「连接电脑」。已打开会话时，点顶部的连接状态。可选以下任一种方式。
   - 跨网络使用时，两端连接同一个 HTTPS 网关，默认地址是 https://api.hi55555.cn/acp-peer 。手机从网关设备列表选择电脑。
   - 在同一局域网时，可输入电脑的局域网地址和监听端口直接配对。要使用扫描功能，请在电脑上开启「允许被发现」。
3. 在手机上点「配对」。电脑和手机都会弹出配对窗口。接收方核对设备名称、地址后点「允许」才会显示六位码，发起方输入后确认。点「稍后」可在共享设置里继续处理，配对码两分钟内有效。手机仅访问电脑时，无需开启本机监听。「手机名称与允许其他设备访问」中可以更改名称或开启反向共享。
4. 点「返回对话」，通过左上角菜单切换会话。点右上角加号可在允许继续的工作区新建对话。手机键盘回车换行，点发送按钮发送；点输入框左侧回形针可从手机选择文件作为附件发送（与电脑端相同的数量、类型和大小限制）；点麦克风使用手机系统语音识别并把文字插入草稿（是否联网由手机系统语音服务决定，不会自动发送）。系统返回键会先取消正在进行的语音输入，再依次关闭菜单、设置和侧栏。
5. 断开连接后仍能查看缓存的历史。点顶部「离线」，跨网络时先连接网关，再连接已配对的电脑。要断开某台电脑或取消配对，在左侧会话栏点该电脑的图标。


## Android 更新

打开会话栏 → 设置 → 关于 → 检查更新。手机使用下载站的 beta 渠道（含正式版），按版本号检查。发现新版后点「下载更新」，完成校验后点「安装更新」。首次安装可能需要在系统设置中允许此来源，然后返回再次点按安装。安装由 Android 系统确认。签名不一致、包名不匹配、版本号未递增或校验失败时不会安装。旧客户端需先手动安装一次支持更新的 APK。

支持增量更新的客户端会读取已安装的 APK，复用相同的字节，只下载新版缺失的部分。应用核对重建后的完整 APK 的 SHA-256，再交给系统安装。如果缺少分块清单、服务器不支持字节范围请求、节省有限或校验失败，应用会自动下载完整 APK。旧客户端第一次升级仍需下载完整 APK。

发布新版需同步提升 `package.json` 的版本与 `AndroidManifest.xml` 的 `versionName` 和 `versionCode`，并沿用原签名。Android 安装包按版本规范命名；以 `0.1.0-beta.12` 为例，发布流程在 APK 签名后生成 `acp-remote-0.1.0-beta.12-android.apk` 与 `acp-remote-0.1.0-beta.12-android.apk.blockmap.json`，将它与完整 APK 一起发布并写入 `SHA256SUMS.txt`。下载站需要保留 APK 的 HTTP Range 支持。

## 范围

- 网关不需要组密钥。同一网关上的所有客户端都可见设备名称、平台、身份标识和共享状态。避免使用包含个人信息的显示名，仅批准自己发起的配对。断开网关会关闭本次中转连接，原有配对仍保留。彻底撤销授权需在设备卡片中取消配对。
- 移动端把应用资源和 Node.js 运行时打包在 APK 内。它在 Android 应用私有目录保存会话与身份，WebView 只连接应用内的随机回环地址。手机会记住网关地址、主题、字号、语言和上次打开的会话。共享会话的目录先同步，历史在打开会话时按需加载，避免经网关一次性拉取大量历史导致连接中断；加载过的历史在本次运行中保留缓存。系统终止进程后需再次连接网关。
- APK 适用于 Android 8 及以上的 ARM64 或 x86_64 环境，需要支持现代 JavaScript 的 Android System WebView。内置运行库按 4 KiB 页构建。未验证 16 KiB 页设备。手机没有内置桌面 SSH、独立的本地 AI 命令行、桌面插件宿主和桌面文件选择器。共享电脑的会话仍由电脑上的 Harness 执行。安装包用于联调，使用本地测试签名。
- 桌面开发入口为 node scripts/start.mjs。start-gateway-client.sh 可在独立用户配置下启动本机测试窗口。仅在指定 ACP_LOOPBACK_PREVIEW=1 时启动浏览器调试入口，该入口有控制当前实例的权限。只在本机使用，切勿分享地址或反向代理这个入口。

## 构建与测试

在当前工作树运行以下命令。新环境需要 JDK 17、Android SDK 平台 35 和构建工具 35、Clang、unzip、tar 及项目依赖。首次在 Linux x86_64 构建时执行 sh android/prepare.sh 准备 nodejs-mobile、libc++ 和链接器。当前电脑已准备好。

```sh
. .local/env
sh android/build.sh
node --env-file=tests/test.env --test --test-concurrency=1 tests/peer*.test.mjs tests/security-bridge.test.mjs
ACP_TEST_GATEWAY=https://api.hi55555.cn/acp-peer node --env-file=tests/test.env --test --test-name-pattern='duplex pairing' tests/peer.test.mjs
```

产物为工作树根目录下的 `acp-remote-<version>-android.apk`（`version` 读取自 `package.json`）。签名密钥留在 `.local/android/test.jks`。应用标识 `cn.hi55555.acpremote`，`AndroidManifest.xml` 中的版本号必须与 `package.json` 同步，可以升级同一测试签名的前一版。

构建后可以用 Chromium 模拟触屏手机，运行配对、键盘缩小视口、多行发送、语音输入（模拟原生桥接）、附件上传、预览、新建共享会话、草稿恢复、只读、重连和分层返回测试。需要本机 Chromium 和 playwright-core，测试使用临时目录、回环连接和模拟 Harness。示例中的路径按安装位置调整。

```sh
PLAYWRIGHT_CORE=/path/to/playwright-core CHROMIUM="$(command -v chromium)" node --env-file=tests/test.env scripts/android-smoke.mjs
```

真机验证应覆盖安装升级、冷启动、中文输入法、横竖屏切换、系统返回手势、切换网络和后台恢复。浏览器测试不验证 Android 原生层。

## 网关运行方式

公网入口为 /acp-peer/v2 的 WebSocket 升级请求，Nginx 反向代理到本机回环端口 8788。服务单元 acp-peer-tunnel 使用动态系统用户。程序位于 /opt/acp-peer-tunnel，代理片段为该目录下的 tunnel.conf，由原有 /opt/acp-peer-gateway/nginx.conf 引入。旧版 /v1 路由与当前入口独立。服务状态可用 systemctl status acp-peer-tunnel 检查。

注册时使用既有 Ed25519 身份对随机挑战签名。每条虚拟连接带有随机通道标识，直接传递原协议的帧。网关不保存会话记录。控制器重用本地配对记录，已配对设备通过已有的签名握手和会话密钥认证。该实现面向小范围联调，网关没有账号准入和逐用户配额。
