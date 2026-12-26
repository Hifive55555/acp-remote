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
  `SHA256SUMS.txt`、`latest.yml`、`latest-linux.yml`。
- `/var/www/acp-remote-dl/{stable,beta,latest}`：指向 release 目录的符号链接，
  下载完成后原子切换；`index.html` 是自动生成的下载页。
- `/var/lib/acp-remote-downloads/state.json`：GitHub API ETag 与上次同步结果。

## 路径约定

- 稳定版应用：`https://api.hi55555.cn/dl/acp-remote/stable/`
  （请求 `latest.yml` / `latest-linux.yml`）。
- 预发布应用：`https://api.hi55555.cn/dl/acp-remote/beta/`
  （包含预发布版本；当前 `0.1.0-beta.1` 使用该通道）。
- 手动下载页：`https://api.hi55555.cn/dl/acp-remote/`。

同步脚本每 5 分钟通过 GitHub Releases API 的 ETag 条件请求检查新版本；
304 不占 API 配额。下载时先写入 staging 目录，校验 `SHA256SUMS.txt` 与
清单里的版本号后再切换符号链接，失败时保留当前可用版本。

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
```
