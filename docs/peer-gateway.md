# ACP Remote 跨网络共享

同一网关的设备可以发现彼此。网关负责登记、转发和下线通知。配对、授权、会话历史、增量事件和审批由原来的 PeerClient、PeerServer 和 Controller 处理。手机和桌面使用同一套 React 界面和状态模型。

## 在手机上打开电脑会话

1. 电脑进入设置中的「附近电脑共享」，在「远程网关」里点击「连接网关」。手机点击顶部「共享」，连接相同的 HTTPS 地址。默认地址是 https://api.hi55555.cn/acp-peer 。
2. 在双方的共享设置中启动「允许配对与连接」。这也会像原版本一样启动本地监听。「允许被发现」控制局域网广播，连接网关无需打开广播。可先选择只读。
3. 在手机的网关设备列表找到电脑，点击「配对」。确认电脑上的设备名和请求，允许配对后将电脑显示的六位码输入手机。已经配对过的设备直接点「连接」。
4. 关闭设置，打开左侧会话栏，选择电脑的共享工作区和会话。共享为双向时，电脑也能打开手机控制器保存的会话。继续对话和委托审批仍由会话所有者设置。对端退出后无法继续操作其会话。

## 范围

- 网关不需要组密钥。同一网关上的所有客户端都可见设备名称、平台、身份标识和共享状态。避免使用包含个人信息的显示名，仅批准自己发起的配对。断开网关会关闭本次中转连接，原有配对仍保留。彻底撤销授权需在设备卡片中取消配对。
- 移动端把应用资源和 Node.js 运行时打包在 APK 内。它在 Android 应用私有目录保存会话与身份，WebView 只连接应用内的随机回环地址。系统终止进程后需再次连接网关。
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

产物为工作树根目录下的 ACP-Remote-Android.apk。签名密钥留在 .local/android/test.jks。应用标识 cn.hi55555.acpremote，版本号 4，可以升级同一测试签名的前一版。

## 网关运行方式

公网入口为 /acp-peer/v2 的 WebSocket 升级请求，Nginx 反向代理到本机回环端口 8788。服务单元 acp-peer-tunnel 使用动态系统用户。程序位于 /opt/acp-peer-tunnel，代理片段为该目录下的 tunnel.conf，由原有 /opt/acp-peer-gateway/nginx.conf 引入。旧版 /v1 路由与当前入口独立。服务状态可用 systemctl status acp-peer-tunnel 检查。

注册时使用既有 Ed25519 身份对随机挑战签名。每条虚拟连接带有随机通道标识，直接传递原协议的帧。网关不保存会话记录。控制器重用本地配对记录，已配对设备通过已有的签名握手和会话密钥认证。该实现面向小范围联调，网关没有账号准入和逐用户配额。
