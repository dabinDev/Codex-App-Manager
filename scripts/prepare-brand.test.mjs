import { describe, expect, it } from "vitest";

import brand from "../brand.config.json";
import tauri from "../src-tauri/tauri.conf.json";
import { deriveTauri, prepareBrand } from "./prepare-brand.mjs";

const profiles = [
  ["acid-orange", "酸橘子安装器", "token.cylonai.cn"],
  ["rotten-tomato", "烂番茄安装器", "tomato.beinai.cc"],
];

describe("Windows brand preparation", () => {
  it.each([
    ["windowsHeader"], ["windowsSidebar"], ["windowsHeader", "windowsSidebar"],
  ])("preserves existing NSIS artwork when overrides are absent (case %#)", (...missing) => {
    const b = structuredClone(brand);
    const t = structuredClone(tauri);
    t.bundle.windows.nsis.headerImage = "installer/original-header.bmp";
    t.bundle.windows.nsis.sidebarImage = "installer/original-sidebar.bmp";
    for (const field of missing) delete b.icons[field];
    expect(deriveTauri(b, t).bundle.windows.nsis).toMatchObject({
      headerImage: b.icons.windowsHeader ?? "installer/original-header.bmp",
      sidebarImage: b.icons.windowsSidebar ?? "installer/original-sidebar.bmp",
    });
    expect(prepareBrand(b, t, "acid-orange").tauri.bundle.windows.nsis).toMatchObject({
      headerImage: "installer/header.bmp", sidebarImage: "installer/sidebar.bmp",
    });
  });

  it.each(profiles)("derives only allowed fields for %s", (preset, productName, host) => {
    const b = structuredClone(brand);
    const t = structuredClone(tauri);
    for (let i = 0; i < 128; i++) b.displayNames["extra-" + i] = "old";
    for (let i = 0; i < 64; i++) t.app.windows.push({ label: "w" + i, title: "old", width: 404 });
    b.icons.frontend = { light: "old", dark: "stale", future: true };
    b.sites.updater = ["https://updates.example.org/other.json", ...b.sites.updater];
    const custom = ["icons/icon.png", "icons/extra.png", "icons/new.ico", "vendor/icon.ico", "icons/local/32x32.png"];
    const managed = ["32x32.png", "128x128.png", "128x128@2x.png", "icon.icns", "icon.ico"];
    b.icons.bundle = [...custom, ...managed.map(name => "icons/" + name)];
    b.icons.windowsInstaller = "icons/new.ico";
    t.plugins.extra = { keep: true };
    const before = structuredClone({ brand: b, tauri: t });
    const result = prepareBrand(b, t, preset);
    expect({ brand: b, tauri: t }).toStrictEqual(before);

    const tomato = preset === "rotten-tomato";
    const logo = tomato ? "src/app/assets/tomato-logo.png" : "src/app/assets/orange-logo.png";
    const icons = tomato ? "icons/tomato" : "icons";
    const installer = tomato ? "installer/tomato" : "installer";
    expect(result.brand).toStrictEqual({
      ...b,
      productName,
      serviceName: host + " · OpenAI",
      displayNames: Object.fromEntries(Object.keys(b.displayNames).map((k) => [k, productName])),
      sites: { ...b.sites, service: "https://" + host },
      icons: {
        ...b.icons, frontend: { light: logo, dark: logo, future: true },
        bundle: [...custom, ...managed.map(name => icons + "/" + name)],
        windowsInstaller: icons + "/icon.ico",
        windowsHeader: installer + "/header.bmp",
        windowsSidebar: installer + "/sidebar.bmp",
      },
    });
    const native = structuredClone(t);
    native.productName = productName;
    native.app.windows = t.app.windows.map((win) => ({ ...win, title: productName }));
    native.bundle.icon = result.brand.icons.bundle;
    native.bundle.windows.nsis.installerIcon = result.brand.icons.windowsInstaller;
    native.bundle.windows.nsis.headerImage = result.brand.icons.windowsHeader;
    native.bundle.windows.nsis.sidebarImage = result.brand.icons.windowsSidebar;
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
        headerImage: brand.icons.windowsHeader, sidebarImage: brand.icons.windowsSidebar,
      } } },
    });
  });
});
