# Codex App 全家桶官网

<https://codexapp.agentsmirror.com> 的源码。一个站点介绍三个开源项目：

- [codex-app-mirror](https://github.com/Wangnov/codex-app-mirror)：官方 Codex 桌面版安装包镜像
- [Codex App Manager](https://github.com/Wangnov/Codex-App-Manager)：安装、增量更新、卸载与换肤的桌面管理器
- [awesome-codex-skins](https://github.com/Wangnov/awesome-codex-skins)：`.codexskin` 标准、皮肤画廊与制作流水线


## 开发

```bash
npm install
npm run dev        # Vite dev server，改 site/ 下文件会整页刷新
npm run build      # 产出 dist/，并把内联脚本哈希写进 dist/_headers
```

## 数据与素材

```bash
npm run data       # 刷新 site/data/site.json，下载新的皮肤预览到 assets/raw/skins/
npm run images     # assets/raw → public/img（AVIF/WebP 多尺寸、皮肤缩略图、Manager 截图）
npm run fonts      # 字体子集化 → public/fonts
node scripts/readme-banner.mjs   # 用官网素材重新生成仓库 README 横幅 assets/banner.svg
```

`assets/raw/` 与 `assets/fonts-src/` 不进仓库：

- `bg-*.png`、`obj-*.png`：用 gpt-image-2-skill 的 Codex provider（`--provider codex --model gpt-6-astra`）生成的云海、镜湖背景与光泽 3D 物件；透明物件走 `transparent generate`（绿幕抠像）并通过 `transparent verify --strict` 验收。
- `skins/*.webp`：`npm run data` 从 skins.agentsmirror.com 下载的真机截图。
- `manager/*.png`：在 Manager 仓库根目录 `npm run dev` 打开浏览器预览模式，用真实发布数据截取的界面（深浅色 × 中英文）。
- `logo-mirror.png`：codex-app-mirror 仓库的 `assets/logo.png`。
- `fonts-src/SourceHanSansCN-{Heavy,Bold}.otf`：思源黑体（OFL）。Mona Sans 与 Monaspace Neon 来自 Fontsource 开发依赖。


## 部署

```bash
npm run deploy     # = npm run build && npx wrangler@4 deploy
```
