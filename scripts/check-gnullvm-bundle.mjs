#!/usr/bin/env node
import console from "node:console";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import presets from "./windows-brands.json" with { type: "json" };

const release = "target/x86_64-pc-windows-gnullvm/release";
const main = `${release}/codex-app-manager.exe`;

function readX64(path, dll) {
  const bytes = readFileSync(path);
  const pe = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : 0;
  if (pe < 64 || pe + 26 > bytes.length || bytes.readUInt16LE(0) !== 0x5a4d ||
      bytes.readUInt32LE(pe) !== 0x4550 || bytes.readUInt16LE(pe + 4) !== 0x8664 ||
      !(bytes.readUInt16LE(pe + 22) & 0x0002) ||
      bytes.readUInt16LE(pe + 24) !== 0x20b || Boolean(bytes.readUInt16LE(pe + 22) & 0x2000) !== dll) {
    throw new Error(`Expected an x64 ${dll ? "DLL" : "executable"}: ${path}`);
  }
  const sections = bytes.readUInt16LE(pe + 6);
  const optionalSize = bytes.readUInt16LE(pe + 20);
  const table = pe + 24 + optionalSize;
  const end = table + sections * 40;
  if (!sections || sections > 96 || optionalSize < 112 || end > bytes.length ||
      112 + bytes.readUInt32LE(pe + 24 + 108) * 8 > optionalSize ||
      bytes.readUInt32LE(pe + 24 + 60) < end || bytes.readUInt32LE(pe + 24 + 60) > bytes.length) {
    throw new Error("Invalid x64 PE headers: " + path);
  }
  const headers = bytes.readUInt32LE(pe + 24 + 60);
  const imageSize = bytes.readUInt32LE(pe + 24 + 56);
  const alignment = bytes.readUInt32LE(pe + 24 + 32);
  if (!alignment || imageSize < headers || imageSize % alignment !== 0) {
    throw new Error("Invalid x64 PE image size: " + path);
  }
  let backed = false;
  let previousEnd = headers;
  for (let offset = table; offset < end; offset += 40) {
    const virtualSize = bytes.readUInt32LE(offset + 8);
    const address = bytes.readUInt32LE(offset + 12);
    const size = bytes.readUInt32LE(offset + 16);
    const extent = address + Math.max(size, virtualSize);
    if (address < previousEnd || address % alignment !== 0 || extent > imageSize) {
      throw new Error("Invalid x64 PE virtual section bounds: " + path);
    }
    previousEnd = extent;
    if (!size) continue;
    const start = bytes.readUInt32LE(offset + 20);
    if (start < headers || start + size > bytes.length) {
      throw new Error("Invalid x64 PE section bounds: " + path);
    }
    backed = true;
  }
  if (!backed) throw new Error("Empty x64 PE image: " + path);
  return bytes;
}

function installSection(nsi) {
  const lines = nsi.split(/\r?\n/).map(line => line.trim());
  let nesting = 0;
  let start;
  for (const [index, line] of lines.entries()) {
    if (/^!if/i.test(line)) nesting++;
    if (/^!endif\b/i.test(line) && --nesting < 0) throw new Error("Unbalanced NSIS directives");
    if (!/^Section\s+Install$/i.test(line)) continue;
    if (nesting || start !== undefined) throw new Error("Ambiguous NSIS Install section");
    start = index + 1;
  }
  if (nesting || start === undefined) throw new Error("Missing unconditional NSIS Install section");
  const end = lines.findIndex((line, i) => i >= start && /^SectionEnd\b/i.test(line));
  if (end < 0) throw new Error("Unterminated NSIS Install section");
  return lines.slice(start, end);
}

// Inspect Tauri's generated Section Install, not the template or loose target DLLs.
export function verifyGnullvmBundle(brand, root = process.cwd()) {
  if (!Object.hasOwn(presets, brand)) throw new Error("Expected acid-orange or rotten-tomato");
  const { ProductName, ServiceUrl, FrontendLogo } = presets[brand];
  const nsi = readFileSync(join(root, release, "nsis/x64/installer.nsi"), "utf8")
    .replaceAll("\\", "/").replace(/\/\*[\s\S]*?\*\//g, "");
  const source = nsi.match(/^!define\s+MAINBINARYSRCPATH\s+"([^"]+)"/m)?.[1];
  if (!source?.endsWith("/" + main) ||
      nsi.match(/^!define\s+PRODUCTNAME\s+"([^"]+)"/m)?.[1] !== ProductName) {
    throw new Error("NSIS main executable path or product name mismatch");
  }
  // Rebase absolute paths from the cross-builder onto the inspected workspace.
  const prefix = source.slice(0, -main.length);
  const section = installSection(nsi);
  const required = new Set(["webview2loader.dll", "libunwind.dll"]);
  let atRoot = false;
  let installedMain = false;
  const conditions = [];
  for (const line of section) {
    // Both preprocessor and LogicLib branches can skip a file or redirect later copies.
    if (/^!if/i.test(line)) conditions.push("preprocessor");
    if (/^\$\{(?:If|IfNot|Unless)\}/i.test(line)) conditions.push("runtime");
    if ((/^!endif\b/i.test(line) && conditions.pop() !== "preprocessor") ||
        (/^\$\{(?:EndIf|EndUnless)\}/i.test(line) && conditions.pop() !== "runtime")) {
      throw new Error("Unbalanced NSIS condition");
    }
    if (/^SetOutPath\b/i.test(line)) {
      // A conditional change leaves the effective directory unknown after the branch.
      atRoot = !conditions.length && /^SetOutPath\s+(?:"\$INSTDIR"|\$INSTDIR)$/i.test(line);
    }
    if (line === 'File "${MAINBINARYSRCPATH}"') {
      if (conditions.length || !atRoot || installedMain) throw new Error("Ambiguous NSIS main mapping");
      installedMain = true;
      continue;
    }
    if (!/^File\s/i.test(line)) continue;
    const file = line.match(/^File\s+(?:\/a\s+)?"?\/oname=([^"\s]+)"?\s+"([^"]+)"$/i);
    if (!file || /(?:^|\/)codex-app-manager\.exe$/i.test(file[1])) {
      throw new Error("Unexpected NSIS File command in Install");
    }
    if (!/(?:^|\/)(?:webview2loader|libunwind)\.dll$/i.test(file[1])) continue;
    if (conditions.length || !atRoot || file[1].includes("/")) {
      throw new Error(`Ambiguous NSIS root files: ${file[1].toLowerCase()}`);
    }
    if (!required.delete(file[1].toLowerCase())) throw new Error(`Duplicate NSIS mapping: ${file[1]}`);
    const path = file[2].slice(prefix.length);
    if (!file[2].startsWith(prefix) || path.split("/").includes("..") ||
        path.split("/").at(-1).toLowerCase() !== file[1].toLowerCase()) {
      throw new Error(`Unexpected NSIS source for ${file[1]}`);
    }
    readX64(join(root, path), true);
  }
  if (conditions.length) throw new Error("Unclosed NSIS condition");
  if (!installedMain || required.size) {
    throw new Error(`Missing NSIS root files: ${installedMain ? [...required].join(", ") : main}`);
  }

  // Read printable markers directly. A static devUrl may remain in release builds.
  const binary = readX64(join(root, main), false).toString("latin1");
  const logoName = FrontendLogo.split("/").at(-1).replace(/\.png$/, "");
  const logos = [...binary.matchAll(/\/assets\/([\w-]+-logo)-[\w-]+\.png/g)].map(m => m[1]);
  const services = [...binary.matchAll(/CAM_SERVICE_V1=([^\0]{1,512})\0/g)].map(m => m[1]);
  if (!binary.includes("/index.html") || !/\/assets\/index-[\w-]+\.js/.test(binary) ||
      !/\/assets\/bootstrap-[\w-]+\.js/.test(binary) ||
      !logos.includes(logoName) || logos.some(name => name !== logoName) ||
      !services.length || services.some(url => url !== ServiceUrl)) {
    throw new Error(`Missing embedded renderer, brand logo or ${ServiceUrl}`);
  }
  return ServiceUrl;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4) {
      throw new Error("Usage: check-gnullvm-bundle.mjs <acid-orange|rotten-tomato> [workspace-root]");
    }
    const url = verifyGnullvmBundle(process.argv[2], process.argv[3]);
    console.log(`Static NSIS check passed: x64 main, renderer, logo, ${url}, WebView2Loader.dll and libunwind.dll`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
