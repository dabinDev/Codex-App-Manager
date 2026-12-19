# Codex 输入框素材兼容性

## 26.730.61309 结构边界

2026-09-04 对 Codex App Mirror 保存的相邻 macOS 正式版 Sparkle ZIP 进行只读提取，核对 `Info.plist`、ASAR 内的 `package.json` 和实际创建输入框表层的函数：

| Codex 版本 | build | 输入框表层 |
| --- | --- | --- |
| [26.727.51351](https://github.com/Wangnov/codex-app-mirror/releases/tag/codex-app-26.727.51351) | 6119 | 直接构造 `composer-surface-chrome`；首页通过 utility bar context 传递该类 |
| [26.730.61309](https://github.com/Wangnov/codex-app-mirror/releases/tag/codex-app-26.730.61309) | 6223 | 改用 `_ComposerLayoutRoot_uo8w3_2`，并输出 `data-composer-layout`、`data-composer-surface-variant` 等语义属性；输入框表层不再附带旧类 |
| 本机 26.901.31953 | 7868 | 同一语义属性契约，CSS-module 类为 `_ComposerLayoutRoot_kbwao_2`；已完成真实界面注入、检查和恢复 |

镜像中首次采用新结构的 macOS 正式版本是 **26.730.61309**，不是本次刚更新的 26.901 系列。
同时抽检的 26.730.61639、26.803.41515、26.810.52044、26.818.61809、26.820.80927、26.825.51511 包也已使用新结构。
这里的首次版本依据是相邻 macOS 正式包；未运行历史 Windows 安装包，不将该证据表述为 Windows 实机验证。

边界包中仍能搜索到 `composer-surface-chrome`，但它出现在静态 review card、utility bar 或浮动输入框把手中。本次比对采用了实际输入框组件的 `className` 和属性构造。

### 包校验与复核位置

按 ZIP 中央目录定位 `ChatGPT.app/Contents/Resources/app.asar` 和 `Info.plist`，范围下载压缩条目后，验证解压大小与中央目录 CRC32；再核对包内版本并计算 SHA-256。没有安装或运行历史包，也没有修改本机 Codex 安装文件。

| 版本 | ASAR 大小（字节） | ASAR CRC32（十进制） | 组件所在 chunk |
| --- | --- | --- | --- |
| 26.727.51351 | 218370611 | 2910382013 | `webview/assets/app-initial-iBPGfcXU.js` |
| 26.730.61309 | 219943419 | 1633413362 | `webview/assets/app-initial-YjNFxVhk.js` |

- 26.727.51351 ASAR SHA-256：`a529edd72e10b08931c0d695b5e3e6a0be7f51874610dafc04f578436ab7d74d`。
- 26.730.61309 ASAR SHA-256：`9de942a9a058fca20b78d171032e0fe65ccb1063868f175ff7eb4e159efc2c38`。
- 本机 26.901.31953 ASAR SHA-256：`4b385ffce845bb319a1769a3cb59751e1a8f157bab79f5018ba51d83f9e6df4e`；输入框组件位于 `webview/assets/app-primary-37ff25fd4643.js`。
