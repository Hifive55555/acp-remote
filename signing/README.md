# 发布签名

ACP Remote 的发布产物由一把专用的 OpenPGP 发布密钥签名：

```text
UID:         ACP Remote Release <acp-remote@hi55555.cn>
Primary key: ed25519, [C], expires 2029-12-26
Signing subkey: ed25519, [S], expires 2028-12-26
```

完整指纹：

```text
4726 C98F 6EBD C4BF 3611  75EA 1ABA 6E42 C6EF FF46
```

公钥已保存在 [`acp-remote-archive-keyring.asc`](acp-remote-archive-keyring.asc)，
同时作为 GitHub Release 资源发布。私钥只保存在 GitHub Actions Secret
（签名子密钥）和仓库外的离线备份中，不进入本仓库。

## 验证下载

下载 `SHA256SUMS.txt`、`SHA256SUMS.txt.asc` 和要验证的文件到同一目录：

```sh
gpg --import acp-remote-archive-keyring.asc
gpg --verify SHA256SUMS.txt.asc SHA256SUMS.txt
sha256sum -c SHA256SUMS.txt
```

AppImage 另有分离签名，可单独验证：

```sh
gpg --verify acp-remote-<版本>-linux-x86_64.AppImage.asc \
  acp-remote-<版本>-linux-x86_64.AppImage
```

## APT 源

APT 仓库元数据（`Release` / `InRelease` / `Release.gpg`）用同一把密钥签名。
安装公钥：

```sh
curl -fsSL https://api.hi55555.cn/dl/acp-remote/apt/acp-remote-archive-keyring.asc \
  | sudo gpg --dearmor -o /usr/share/keyrings/acp-remote-archive-keyring.gpg
```

正式版使用 `stable`，预发布版使用 `beta`：

```sh
echo "deb [signed-by=/usr/share/keyrings/acp-remote-archive-keyring.gpg] https://api.hi55555.cn/dl/acp-remote/apt/stable stable main" \
  | sudo tee /etc/apt/sources.list.d/acp-remote.list

echo "deb [signed-by=/usr/share/keyrings/acp-remote-archive-keyring.gpg] https://api.hi55555.cn/dl/acp-remote/apt/beta beta main" \
  | sudo tee /etc/apt/sources.list.d/acp-remote.list
```

只保留其中一条。`beta` 通道始终包含最新版本（包括预发布），`stable`
通道只包含正式版。

## 轮换

当前签名子密钥于 2028-12-26 到期，主密钥于 2029-12-26 到期。续期或轮换时：

1. 在离线主密钥环境中延长签名子密钥有效期，或生成新的签名子密钥；
2. 更新 `GPG_PRIVATE_KEY`（仅签名子密钥）和 `GPG_PASSPHRASE` 两个 GitHub Actions Secret；
3. 更新本目录的公钥文件和指纹；
4. 用旧密钥为过渡期的发布清单签名。

如果私钥泄露，使用离线备份中的吊销证书吊销受影响（子）密钥，并发布新的公钥。
