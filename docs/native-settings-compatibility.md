# Codex 热切换设置接口兼容性

## 26.901 原生桥接边界

2026-09-04 对镜像中的相邻 macOS 正式包与本机安装包进行了对比：

| Codex 版本 | 设置包装函数 | 调用结构 |
| --- | --- | --- |
| [26.831.21537](https://github.com/Wangnov/codex-app-mirror/releases/tag/codex-app-26.831.21537) | `QD` / `$D` | 直接调用 `get-setting` / `set-setting` RPC |
| [26.901.20858](https://github.com/Wangnov/codex-app-mirror/releases/tag/codex-app-26.901.20858)（build 7658） | `xO` / `SO` | 优先使用 app-host 的 `settings.read` / `settings.write`，缺席时回退 RPC |
| [26.901.22334](https://github.com/Wangnov/codex-app-mirror/releases/tag/codex-app-26.901.22334)（build 7746） | `bO` / `xO` | 同上；本机真实读写验证版本 |

镜像中首次出现该结构的 macOS 正式版本是 **26.901.20858**，不是 26.901.22334。
本次未运行历史 Windows 安装包，不将 macOS 包的证据写成 Windows 实机验证。

26.901.20858 的 Sparkle ZIP 中 `ChatGPT.app/Contents/Resources/app.asar` 经 ZIP 大小和 CRC32 校验：

- 大小：296097431 字节。
- SHA-256：`3dee62fa9bfabc58d1c96d9de1b04ab2a09597e78b9f39f14403e26d627f8b73`。
- 设置所在 chunk：`webview/assets/app-initial-7a6c8787453d.js`。
- 本机 26.901.22334 对应 chunk：`webview/assets/app-initial-f1c3ba37268a.js`。
