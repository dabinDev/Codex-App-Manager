import presets from "./windows-brands.json" with { type: "json" };

export function deriveTauri(brand, config) {
  const tauri = structuredClone(config);
  tauri.productName = brand.productName;
  for (const window of tauri.app?.windows ?? []) {
    window.title = brand.productName;
  }
  tauri.bundle.icon = [...brand.icons.bundle];
  tauri.bundle.windows.nsis.installerIcon = brand.icons.windowsInstaller;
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
  const logo = "src/app/assets/orange-logo.png";
  brand.icons.frontend.light = logo;
  brand.icons.frontend.dark = logo;
  return { brand, tauri: deriveTauri(brand, config) };
}
