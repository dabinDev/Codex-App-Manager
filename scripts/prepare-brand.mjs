import presets from "./windows-brands.json" with { type: "json" };

export function deriveTauri(brand, config) {
  const tauri = structuredClone(config);
  tauri.productName = brand.productName;
  for (const window of tauri.app?.windows ?? []) {
    window.title = brand.productName;
  }
  tauri.bundle.icon = [...brand.icons.bundle];
  tauri.bundle.windows.nsis.installerIcon = brand.icons.windowsInstaller;
  if (Object.hasOwn(brand.icons, "windowsHeader")) {
    tauri.bundle.windows.nsis.headerImage = brand.icons.windowsHeader;
  }
  if (Object.hasOwn(brand.icons, "windowsSidebar")) {
    tauri.bundle.windows.nsis.sidebarImage = brand.icons.windowsSidebar;
  }
  tauri.plugins.updater.endpoints = [...brand.sites.updater];
  return tauri;
}

export function prepareBrand(input, config, preset) {
  if (typeof preset !== "string" || !Object.hasOwn(presets, preset)) {
    throw new RangeError("Expected a Windows brand preset: " + Object.keys(presets).join(", "));
  }
  const profile = presets[preset];
  const brand = structuredClone(input);
  brand.productName = profile.ProductName;
  brand.serviceName = profile.ServiceName;
  brand.sites.service = profile.ServiceUrl;
  for (const locale of Object.keys(brand.displayNames)) {
    brand.displayNames[locale] = profile.ProductName;
  }
  brand.icons.frontend.light = profile.FrontendLogo;
  brand.icons.frontend.dark = profile.FrontendLogo;
  brand.icons.bundle = brand.icons.bundle.map(path => {
    const managed = /^icons\/(?:tomato\/)?(32x32\.png|128x128(?:@2x)?\.png|icon\.icns|icon\.ico)$/.exec(path);
    return managed ? profile.IconFolder + "/" + managed[1] : path;
  });
  brand.icons.windowsInstaller = profile.IconFolder + "/icon.ico";
  brand.icons.windowsHeader = profile.InstallerFolder + "/header.bmp";
  brand.icons.windowsSidebar = profile.InstallerFolder + "/sidebar.bmp";
  return { brand, tauri: deriveTauri(brand, config) };
}
