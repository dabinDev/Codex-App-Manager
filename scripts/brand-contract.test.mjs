import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const approvedLogoHash = "63578c27b64b70c361aa80d303691d50439aeff3a7da1e4979ad367d5dc58357";
const tomatoLogoHash = "7a68ba770ff5045c42c8f5d75811570b7d7961f696d48e034f1e82d00004a532";

function repoFile(path) {
  return readFileSync(join(repoRoot, path));
}

function containsBytes(source, bytes) {
  return source.indexOf(Buffer.from(bytes)) >= 0;
}

const brand = JSON.parse(repoFile("brand.config.json").toString("utf8"));
const serviceByProduct = {
  "酸橘子安装器": "https://token.cylonai.cn",
  "烂番茄安装器": "https://tomato.beinai.cc",
};

describe("installer brand contract", () => {
  it("uses the selected brand's artwork and preserves the original orange logo", () => {
    const orange = "src/app/assets/orange-logo.png";
    const tomato = "src/app/assets/tomato-logo.png";
    const active = brand.productName === "烂番茄安装器" ? tomato : orange;
    expect(brand.icons.frontend).toEqual({ light: active, dark: active });
    for (const [path, expected] of [
      [orange, approvedLogoHash],
      ["assets/icon.icon/Assets/logo.png", approvedLogoHash],
      [tomato, tomatoLogoHash],
    ]) {
      expect(createHash("sha256").update(repoFile(path)).digest("hex"), path).toBe(expected);
    }
  });

  it("keeps the default remote login host configuration-driven", () => {
    const rust = repoFile("src-tauri/src/app/orange_api.rs").toString("utf8");

    expect(Object.keys(serviceByProduct)).toContain(brand.productName);
    expect(brand.sites.service).toBe(serviceByProduct[brand.productName]);
    expect(rust).toContain("use crate::app::brand::SERVICE_BASE_URL;");
    expect(rust).toContain("pub const ORANGE_BASE_URL: &str = SERVICE_BASE_URL;");
    expect(rust).not.toContain(
      'pub const ORANGE_BASE_URL: &str = "https://token.cylonai.cn";',
    );
  });

  it("keeps required generated native icon outputs", () => {
    for (const path of [
      "src-tauri/icons/32x32.png",
      "src-tauri/icons/128x128.png",
      "src-tauri/icons/128x128@2x.png",
      "src-tauri/icons/icon.png",
      "src-tauri/icons/icon.ico",
      "src-tauri/icons/icon.icns",
    ]) {
      expect(existsSync(join(repoRoot, path)), path).toBe(true);
    }

    for (const path of brand.icons.bundle) {
      expect(existsSync(join(repoRoot, "src-tauri", path)), path).toBe(true);
    }
    expect(brand.icons.bundle).toContain(brand.icons.windowsInstaller);
    for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.ico", "icon.icns"]) {
      const icon = repoFile("src-tauri/icons/tomato/" + file);
      expect(icon.equals(repoFile("src-tauri/icons/" + file)), file).toBe(false);
    }
  });

  it("brands both NSIS bitmaps with the approved orange and teal anchors", () => {
    for (const path of [
      "src-tauri/installer/header.bmp",
      "src-tauri/installer/sidebar.bmp",
    ]) {
      const bitmap = repoFile(path);
      expect(bitmap.subarray(0, 2).toString("ascii"), path).toBe("BM");
      expect(containsBytes(bitmap, [0x1a, 0x6b, 0xff]), `${path} orange`).toBe(true);
      expect(containsBytes(bitmap, [0x83, 0x8f, 0x0f]), `${path} teal`).toBe(true);
    }
  });

  it.each([["header", 300, 114], ["sidebar", 328, 628]])("includes tomato art in the %s bitmap", (name, width, height) => {
    const bitmap = repoFile("src-tauri/installer/tomato/" + name + ".bmp");
    expect(bitmap.subarray(0, 2).toString("ascii")).toBe("BM");
    expect([bitmap.readUInt32LE(18), bitmap.readUInt32LE(22), bitmap.readUInt16LE(28)])
      .toEqual([width, height, 24]);
    expect(bitmap.length).toBe(54 + width * height * 3);
    expect(containsBytes(bitmap, [0x86, 0xad, 0xff])).toBe(true);
    if (name === "sidebar") expect(containsBytes(bitmap, [0xea, 0xf7, 0xf3])).toBe(true);
  });
});
