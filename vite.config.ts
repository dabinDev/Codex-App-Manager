import { resolve } from "node:path";

import react from "@vitejs/plugin-react";
import { loadEnv } from "vite";
import { configDefaults, defineConfig } from "vitest/config";

import brand from "./brand.config.json" with { type: "json" };
import pkg from "./package.json" with { type: "json" };

export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), "BRAND_");
  const serviceName = (
    process.env.BRAND_SERVICE_NAME ??
    fileEnv.BRAND_SERVICE_NAME ??
    ""
  ).trim();

  return {
    plugins: [
      react(),
      {
        name: "brand-favicon",
        transformIndexHtml: {
          order: "pre",
          handler: (html) => html.replace("%BRAND_LOGO%", "/" + brand.icons.frontend.light + "?no-inline"),
        },
      },
    ],
    resolve: {
      alias: {
        "@brand/light.png": resolve(import.meta.dirname, brand.icons.frontend.light),
        "@brand/dark.png": resolve(import.meta.dirname, brand.icons.frontend.dark),
      },
    },
    define: {
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version),
      "import.meta.env.VITE_BRAND_SERVICE_NAME": JSON.stringify(serviceName),
    },
    clearScreen: false,
    test: {
      exclude: [...configDefaults.exclude, ".claude/**", "target/**", "src-tauri/target/**"],
      css: true,
      environment: "jsdom",
      environmentOptions: {
        jsdom: {
          url: "http://localhost/",
        },
      },
      setupFiles: ["./vitest.setup.ts"],
      globals: false,
    },
    server: {
      host: "127.0.0.1",
      port: 1420,
      strictPort: true,
    },
  };
});
