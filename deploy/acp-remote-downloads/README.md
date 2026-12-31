# ACP Remote 下载站点

应用内更新与手动下载都使用 `api.hi55555.cn` 上的静态目录
`https://api.hi55555.cn/dl/acp-remote/`。该路径沿用服务器上
`hydra.hi55555.cn/dl/` 的静态下载约定；`gateway.hi55555.cn` 目前是
Quota Commons 成员门户，不混入桌面应用下载。

## 服务器布局

- `/etc/nginx/sites-available/api.hi55555.cn`：包含
  [`nginx-location.conf`](nginx-location.conf) 中的两个 location。
- `/opt/acp-remote-downloads/sync.mjs`：本目录的 [`sync.mjs`](sync.mjs)。
- `/var/www/acp-remote-releases/<tag>/`：每个 release 的所有构建产物与
  `SHA256SUMS.txt`、`latest.yml`、`latest-linux.yml`；新版本还包含
  `apt/{stable,beta}/`（从 release 的 `acp-remote-apt-*.tar.gz` 解压）。
- `/var/www/acp-remote-dl/{stable,beta,latest}`：指向 release 目录的符号链接，
  下载完成后原子切换；`index.html` 是自动生成的下载页。
- `/var/www/acp-remote-dl/apt/{stable,beta}`：指向对应通道 release 的
  `apt/<suite>` 目录；公钥固定在
  `/var/www/acp-remote-dl/apt/acp-remote-archive-keyring.asc`。
- `/var/lib/acp-remote-downloads/state.json`：GitHub API ETag 与上次同步结果。

## Windows 增量下载

Windows NSIS 更新器用当前安装包 URL 推导旧版 `.exe.blockmap` 的地址。
Nginx 优先在通道目录读取 blockmap，缺失时到对应版本的镜像目录读取。
其他文件仍按当前通道提供。镜像需要保留旧版 blockmap，旧版完整安装包
由客户端的更新缓存提供。若旧版未镜像、客户端缓存不可用，或增量结果校验失败，
客户端会下载完整安装包。

升级已有服务器时，把 `nginx-location.conf` 里的新版 location 同步到站点配置，
执行 `nginx -t && systemctl reload nginx`。已有客户端可以直接受益。
在开发机运行 `sh scripts/test-downloads-nginx.sh` 可用 Docker 验证路由和 Range 请求。

## 路径约定

- 稳定版应用：`https://api.hi55555.cn/dl/acp-remote/stable/`
  （请求 `latest.yml` / `latest-linux.yml`）。
- 预发布应用：`https://api.hi55555.cn/dl/acp-remote/beta/`
  （包含预发布版本；当前 `0.1.0-beta.1` 使用该通道）。
- 手动下载页：`https://api.hi55555.cn/dl/acp-remote/`。
- APT 源：`https://api.hi55555.cn/dl/acp-remote/apt/stable`（正式版）和
  `https://api.hi55555.cn/dl/acp-remote/apt/beta`（最新版，含预发布）。
- APT 公钥：`https://api.hi55555.cn/dl/acp-remote/apt/acp-remote-archive-keyring.asc`。

同步脚本每 5 分钟通过 GitHub Releases API 的 ETag 条件请求检查新版本；
304 不占 API 配额。下载时先写入 staging 目录，校验 `SHA256SUMS.txt` 与
清单里的版本号后再切换符号链接，失败时保留当前可用版本。
重建已有 tag 的 release 会替换同名资源；同步脚本会比较 GitHub 资源的
SHA-256 digest 与本地 `SHA256SUMS.txt`，不一致时重新下载并原子替换整个
release 目录。

`SHA256SUMS.txt` 现在使用不带 `dist/` 前缀的标准格式（与在下载目录执行
`sha256sum -c` 一致）；同步脚本同时兼容旧版本带 `dist/` 前缀的校验文件。
APT 仓库、公钥和签名文件都会随 release 下载并校验，`apt/<suite>` 与主下载
通道共用同一套原子符号链接切换逻辑。

服务器直连 GitHub Release 资产很慢，因此同步服务通过服务器本机的 mihomo
HTTP 代理下载（`ACP_REMOTE_DOWNLOAD_PROXY=http://127.0.0.1:7891`，定义在
`acp-remote-downloads.service` 中）。代理不可用时会保留上一次成功的版本与
符号链接，不会破坏现有下载。

## 首次部署

```sh
ssh root@121.40.95.125
mkdir -p /opt/acp-remote-downloads /var/www/acp-remote-releases /var/www/acp-remote-dl /var/lib/acp-remote-downloads
chmod 755 /var/www/acp-remote-releases /var/www/acp-remote-dl
chmod 700 /var/lib/acp-remote-downloads

# 把 sync.mjs、systemd 单元和 nginx location 放到对应位置
cp /opt/acp-remote-downloads/sync.mjs /opt/acp-remote-downloads/sync.mjs
cp /opt/acp-remote-downloads/acp-remote-downloads.service /etc/systemd/system/
cp /opt/acp-remote-downloads/acp-remote-downloads.timer /etc/systemd/system/
# 按 nginx-location.conf 修改 /etc/nginx/sites-available/api.hi55555.cn
nginx -t && systemctl reload nginx
systemctl daemon-reload
systemctl enable --now acp-remote-downloads.timer
systemctl start acp-remote-downloads.service
systemctl status acp-remote-downloads.service
```

验证：

```sh
curl -fsS https://api.hi55555.cn/dl/acp-remote/beta/latest-linux.yml
curl -fsS https://api.hi55555.cn/dl/acp-remote/beta/latest.yml
curl -fsS https://api.hi55555.cn/dl/acp-remote/index.html | head
curl -fsSI https://api.hi55555.cn/dl/acp-remote/apt/beta/dists/beta/InRelease
curl -fsS https://api.hi55555.cn/dl/acp-remote/apt/acp-remote-archive-keyring.asc | head
```

更新同步脚本后，如果当前 release 的 ETag 没变，需要删除
`/var/lib/acp-remote-downloads/state.json` 或等下一个 release 出现，才能让
旧的已同步 release 补解压 APT 仓库并切换 `apt/*` 符号链接。该步骤只读取
已下载并校验过的发布产物，不会重新访问 GitHub。服务器需要能执行 `tar`。

## 刷新下载页

`index.html` 由 `sync.mjs` 在每次发布变化时生成，是自包含的 HTML/CSS/JS
页面，不依赖额外静态文件。页面模板、样式或文案更新后，不必等待新的
release，也不必重新下载发布产物，直接按现有符号链接重建即可：

```sh
node /opt/acp-remote-downloads/sync.mjs --render-only
```

定时同步遇到 GitHub API 304（发布未变化）时也会顺带重建页面，因此只
改动了页面模板时，最多等待一个同步周期即可生效。
