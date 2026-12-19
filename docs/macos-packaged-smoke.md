# macOS interactive smoke

The local smoke needs macOS Accessibility permission for the terminal host
because it verifies the real menu and sends `Cmd+M`, `Cmd+H`, `Cmd+W`, and
`Cmd+Q` through System Events.

## Local command

```sh
npm run tauri build -- \
  --config src-tauri/tauri.smoke.conf.json \
  --bundles app \
  --target aarch64-apple-darwin \
  --no-sign

bash scripts/macos-packaged-smoke.sh \
  "target/aarch64-apple-darwin/release/bundle/macos/$(node -p "require('./brand.config.json').productName").app" \
  --expected-arch arm64 \
  --expected-lang en \
  --apple-language en
```
