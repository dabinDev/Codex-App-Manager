import brandConfig from "../../brand.config.json";

import type { Lang } from "./i18n";

export const BRAND = brandConfig;
export const BRAND_SERVICE_NAME =
  import.meta.env.VITE_BRAND_SERVICE_NAME?.trim() || BRAND.serviceName;

export function brandName(lang: Lang): string {
  return BRAND.displayNames[lang];
}

export function siteHost(url: string): string {
  return new URL(url).host;
}

// Vite resolves only the configured artwork, including nested brand assets.
export { default as BRAND_LOGO_LIGHT } from "@brand/light.png";
export { default as BRAND_LOGO_DARK } from "@brand/dark.png";
