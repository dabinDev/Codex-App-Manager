# Windows signing and verification

## Provider plan

发行渠道和签名配置可能不同。请以所下载文件的 Authenticode 校验结果和对应版本的发布记录为准。Tauri 更新签名验证文件内容，Windows 发行者身份由 Authenticode 证书标明。SmartScreen 还会独立评估信誉。

Signing varies by distribution channel. Check the downloaded file and its release record. The updater signature covers the payload. Authenticode identifies the Windows publisher. SmartScreen evaluates reputation separately.

[签名政策 · Signing policy](code-signing-policy.md) · [隐私 · Privacy](privacy.md)

## 核验下载 · Verify downloads

从同一版本的附件下载 `SHA256SUMS`，比对安装包的文件名和哈希值。签名版本还应核对证书主体、有效状态和时间戳。校验失败时请勿运行文件。

Compare the installer with the matching entry in that release’s `SHA256SUMS`. For signed releases, check the publisher, validity and timestamp. If verification fails, do not run the file.

```powershell
$installer = Read-Host "Path to downloaded installer"
Get-FileHash -LiteralPath $installer -Algorithm SHA256
Get-AuthenticodeSignature -LiteralPath $installer |
    Select-Object Status, SignerCertificate, TimeStamperCertificate
```

## Certum action audit

启用云签名前，维护者需要复核固定版本的签名操作可读取哪些凭据和文件，以及这些数据会发往哪里。审批记录应与被审查的版本一一对应。

Before enabling cloud signing, reviewers assess the pinned action’s access to credentials and files and where it sends them. The approval record covers the reviewed revision.

## ARM64 runtime verification strategy

交叉编译仅验证构建。安装、冷启动、覆盖升级和卸载需要在 ARM64 设备或可信虚拟机上验收。

Runtime acceptance covers installation, cold launch, upgrade and removal on ARM64 hardware or a trusted VM. Cross-compilation alone leaves those steps untested.
