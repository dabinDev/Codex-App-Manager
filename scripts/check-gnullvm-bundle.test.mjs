import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { verifyGnullvmBundle } from "./check-gnullvm-bundle.mjs";

const release = "target/x86_64-pc-windows-gnullvm/release";
const program = "codex-app-manager.exe";
const url = "https://tomato.beinai.cc";
const markers = `http://127.0.0.1:1420 /index.html /assets/index-a5F.js /assets/bootstrap-b3r.js /assets/tomato-logo-X_1.png CAM_SERVICE_V1=${url}\0`;
const installer = [
  '!define PRODUCTNAME "烂番茄安装器"',
  `!define MAINBINARYSRCPATH "/build root/${release}/${program}"`,
  "Section Install",
  "  SetOutPath $INSTDIR",
  '  File "${MAINBINARYSRCPATH}"',
  '  File /a "/oname=WebView2Loader.dll" "/build root/src-tauri/resources/WebView2Loader.dll"',
  '  File /a "/oname=libunwind.dll" "/build root/src-tauri/resources/libunwind.dll"',
  "SectionEnd",
].join("\r\n");

function pe(dll, machine = 0x8664) {
  const bytes = Buffer.alloc(1024);
  bytes.write("MZ");
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.write("PE", 0x80);
  bytes.writeUInt16LE(machine, 0x84);
  bytes.writeUInt16LE(1, 0x86);
  bytes.writeUInt16LE(240, 0x94);
  bytes.writeUInt16LE(dll ? 0x2022 : 0x22, 0x96);
  bytes.writeUInt16LE(0x20b, 0x98);
  bytes.writeUInt32LE(4096, 0x98 + 32);
  bytes.writeUInt32LE(512, 0x98 + 36);
  bytes.writeUInt32LE(8192, 0x98 + 56);
  bytes.writeUInt32LE(512, 0x98 + 60);
  bytes.writeUInt32LE(16, 0x98 + 108);
  bytes.write(".text", 0x98 + 240);
  bytes.writeUInt32LE(512, 0x98 + 240 + 8);
  bytes.writeUInt32LE(4096, 0x98 + 240 + 12);
  bytes.writeUInt32LE(512, 0x98 + 240 + 16);
  bytes.writeUInt32LE(512, 0x98 + 240 + 20);
  bytes.writeUInt32LE(0x60000020, 0x98 + 240 + 36);
  return bytes;
}

let root;
function fixture(nsi = installer, text = markers, brand = "rotten-tomato") {
  writeFileSync(join(root, release, "nsis/x64/installer.nsi"), nsi);
  writeFileSync(join(root, release, program), Buffer.concat([pe(false), Buffer.from(text)]));
  return verifyGnullvmBundle(brand, root);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gnullvm-"));
  mkdirSync(join(root, release, "nsis/x64"), { recursive: true });
  mkdirSync(join(root, "src-tauri/resources"), { recursive: true });
  for (const dll of ["WebView2Loader.dll", "libunwind.dll"]) {
    writeFileSync(join(root, "src-tauri/resources", dll), pe(true));
    writeFileSync(join(root, release, dll), pe(true));
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("accepts the Tauri root mappings and ignores residual devUrl settings", () => {
  expect(fixture()).toBe(url);
});

it("does not accept the right host as a prefix of another origin", () => {
  expect(() => fixture(installer, markers.replace(url, url + ".invalid"))).toThrow(/embedded/);
});

it("rejects incidental service URLs and conflicting configured services", () => {
  const wrong = markers.replace(url, "https://token.cylonai.cn");
  expect(() => fixture(installer, wrong + url)).toThrow(/embedded/);
  expect(() => fixture(installer, wrong + markers)).toThrow(/embedded/);
  expect(() => fixture(installer, markers.replace("CAM_SERVICE_V1=", ""))).toThrow(/embedded/);
});

it("requires just the selected brand's logo in each build", () => {
  const wrong = markers.replace("tomato-logo", "orange-logo");
  expect(() => fixture(installer, wrong)).toThrow(/embedded/);
  expect(() => fixture(installer, wrong + markers)).toThrow(/embedded/);
  const acid = "https://token.cylonai.cn";
  expect(fixture(installer.replace("烂番茄", "酸橘子"), wrong.replace(url, acid), "acid-orange")).toBe(acid);
});

it.each(["/index.html", "/assets/index-a5F.js", "/assets/bootstrap-b3r.js", "/assets/tomato-logo-X_1.png", url])(
  "rejects a binary without %s",
  marker => expect(() => fixture(installer, markers.replace(marker, ""))).toThrow(/embedded/),
);

it.each([
  installer.replace("/oname=libunwind", "/oname=resources\\libunwind"),
  installer.replace('File /a "/oname=WebView', '; File /a "/oname=WebView'),
  installer.replace("SetOutPath $INSTDIR", "SetOutPath $INSTDIR\\subdir"),
  installer.replace("Section Install", "Section Uninstall"),
  installer.replace("Section Install", "!if 0\nSection Install") + "\n!endif",
  installer + "\nSection Install\nSectionEnd",
  installer.replace("烂番茄安装器", "酸橘子安装器"),
  installer.replace("SectionEnd", 'File /a "/oname=libunwind.dll" "/other/libunwind.dll"\nSectionEnd'),
  installer.replace("SectionEnd", '${If} $0 == 1\nFile /a "/oname=libunwind.dll" "/other/libunwind.dll"\n${EndIf}\nSectionEnd'),
  installer.replace("SectionEnd", '!ifdef OTHER\nFile "/other/libunwind.dll"\n!endif\nSectionEnd'),
  installer.replace("  File /a", "  !if 0\n  File /a").replace("SectionEnd", "!endif\nSectionEnd"),
])("rejects missing, misplaced or wrong-brand mappings", nsi => {
  expect(() => fixture(nsi)).toThrow(/NSIS/);
});

it.each([
  ["${If} $0 == 1", "${EndIf}"],
  ["${IfNot} $0 == 1\n${Else}", "${EndIf}"],
  ["!ifdef COPY_DLL\n${If} $0 == 1", "${EndIf}\n!endif"],
  ["${Unless} $0 == 1", "${EndUnless}"],
])("does not count conditional DLL copies inside %s", (start, end) => {
  const nsi = installer.replace(/^ +File \/a .*WebView2Loader\.dll"$/m, line =>
    [start, line, end].join("\n"));
  expect(() => fixture(nsi)).toThrow(/NSIS root files: webview2loader.dll/);
});

it.each([
  ["${If} $0 == 1", "${EndIf}"],
  ["!ifdef SUBDIR", "!endif"],
])("requires a new unconditional root after a path change in %s", (start, end) => {
  const change = [start, 'SetOutPath "$INSTDIR\\subdir"', end].join("\n");
  const nsi = installer.replace("  File /a", change + "\n  File /a");
  expect(() => fixture(nsi)).toThrow(/NSIS root files/);
  expect(fixture(nsi.replace("  File /a", 'SetOutPath "$INSTDIR"\n  File /a'))).toBe(url);
});

it.each([
  ["libunwind.dll", pe(true, 0xaa64)],
  ["WebView2Loader.dll", pe(false)],
  ["libunwind.dll", Buffer.alloc(5)],
  ["libunwind.dll", pe(true).subarray(0, 0x9a)],
  ["libunwind.dll", pe(true).subarray(0, 700)],
  ["libunwind.dll", pe(true).fill(0, 0x86, 0x88)],
  ["libunwind.dll", pe(true).fill(0, 0x94, 0x96)],
  ["libunwind.dll", pe(true).fill(0, 0x96, 0x97)],
  ["libunwind.dll", pe(true).fill(0, 0x98 + 56, 0x98 + 60)],
  ["libunwind.dll", pe(true).fill(0xff, 0x98 + 240 + 8, 0x98 + 240 + 12)],
  ["libunwind.dll", pe(true).fill(0, 0x98 + 240 + 12, 0x98 + 240 + 16)],
])(
  "inspects the actual NSIS source of %s, even with valid DLLs left in target",
  (name, bytes) => {
    writeFileSync(join(root, "src-tauri/resources", name), bytes);
    expect(() => fixture()).toThrow(/x64/);
  },
);
