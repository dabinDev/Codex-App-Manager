import { describe, expect, it } from "vitest";

import brand from "../brand.config.json";
import tauri from "../src-tauri/tauri.conf.json";
import { prepareBrand } from "./prepare-brand.mjs";

const profiles = [
  ["acid-orange", "酸橘子安装器", "token.cylonai.cn"],
  ["rotten-tomato", "烂番茄安装器", "tomato.beinai.cc"],
];

describe("Windows brand preparation", () => {
  it.each(profiles)("derives only allowed fields for %s", (preset, productName, host) => {
    const b = structuredClone(brand);
    const t = structuredClone(tauri);
    for (let i = 0; i < 128; i++) b.displayNames["extra-" + i] = "old";
    for (let i = 0; i < 64; i++) t.app.windows.push({ label: "w" + i, title: "old", width: 404 });
    b.icons.frontend = { light: "old", dark: "stale", future: true };
    b.sites.updater = ["https://updates.example.org/other.json", ...b.sites.updater];
    b.icons.bundle = ["icons/extra.png", "icons/new.ico"];
    b.icons.windowsInstaller = "icons/new.ico";
    t.plugins.extra = { keep: true };
    const before = structuredClone({ brand: b, tauri: t });
    const result = prepareBrand(b, t, preset);
    expect({ brand: b, tauri: t }).toStrictEqual(before);

    const logo = "src/app/assets/orange-logo.png";
    expect(result.brand).toStrictEqual({
      ...b,
      productName,
      serviceName: host + " · OpenAI",
      displayNames: Object.fromEntries(Object.keys(b.displayNames).map((k) => [k, productName])),
      sites: { ...b.sites, service: "https://" + host },
      icons: { ...b.icons, frontend: { light: logo, dark: logo, future: true } },
    });
    const native = structuredClone(t);
    native.productName = productName;
    native.app.windows = t.app.windows.map((win) => ({ ...win, title: productName }));
    native.bundle.icon = b.icons.bundle;
    native.bundle.windows.nsis.installerIcon = b.icons.windowsInstaller;
    native.plugins.updater.endpoints = b.sites.updater;
    expect(result.tauri).toStrictEqual(native);
    expect(prepareBrand(result.brand, result.tauri, preset)).toStrictEqual(result);
    const other = profiles.find(([name]) => name !== preset)[0];
    expect(prepareBrand(result.brand, result.tauri, other)).toStrictEqual(prepareBrand(b, t, other));
  });

  it.each(["unknown", "", "__proto__", "constructor", null, ["acid-orange"]].map((p) => [p]))(
    "rejects unsupported preset %j",
    (preset) => expect(() => prepareBrand(brand, tauri, preset)).toThrow(/acid-orange.*rotten-tomato/),
  );

  it("matches the checked-in distribution and preserves the shared app identity", () => {
    const [preset] = profiles.find(([, name]) => name === brand.productName);
    expect(prepareBrand(brand, tauri, preset)).toStrictEqual({ brand, tauri });
    expect(tauri).toMatchObject({
      mainBinaryName: "codex-app-manager",
      identifier: "io.github.wangnov.codexappmanager",
      bundle: { windows: { nsis: {
        headerImage: "installer/header.bmp", sidebarImage: "installer/sidebar.bmp",
      } } },
    });
  });
});
