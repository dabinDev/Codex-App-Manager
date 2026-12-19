import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

import pkg from "../package.json";
import { assertReleaseSourceVersions } from "./check-release-version.mjs";

const root = join(import.meta.dirname, "..");
const tag = "v" + pkg.version;
const read = (file) => readFileSync(join(root, "docs", "releases", file), "utf8").replaceAll("\r\n", "\n");

it("keeps the six application versions in sync with the workspace lock", () => {
  expect(pkg.name).toBe("codex-app-manager");
  const cargo = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
  expect(cargo.split(/^\[(?!package\])/m)[0]).toMatch(/^name\s*=\s*"codex-app-manager"\s*$/m);
  expect(existsSync(join(root, "Cargo.lock"))).toBe(true);
  const { entries } = assertReleaseSourceVersions(tag, root);
  expect(entries).toHaveLength(6);
  expect(entries.map(([key]) => key)).toContain('Cargo.lock#[[package]] name="codex-app-manager".version');
});

it("ships a bilingual version note with the template's installer links", () => {
  const template = read("TEMPLATE.md");
  const note = read(tag + ".md");
  const installation = "## 📦 安装与升级 · Install & Upgrade";
  const [intro, install] = note.split(installation);
  expect(install).toBeTruthy();
  expect(intro).toContain("assets/banner.svg");
  expect(intro).toMatch(/^> .*\p{Script=Han}.*\n> .*[a-zA-Z]/mu);
  expect(intro).toMatch(/^## (?:✨ 亮点 · Highlights|🐛 修复 · Fixes)/m);
  const items = intro.split(/^- /m).slice(1);
  expect(items.length).toBeGreaterThan(0);
  for (const item of items) {
    const [zh, en] = item.split("\n");
    expect(zh).toMatch(/\p{Script=Han}/u);
    expect(en).toMatch(/^  .*[a-zA-Z]/);
  }
  const table = (text) => text.split("\n").filter((line) => line.startsWith("|"));
  expect(table(template)).toHaveLength(6);
  expect(table(install)).toEqual(table(template));
  for (const filename of [".app.tar.gz", ".sig", "latest.json", "SHA256SUMS"]) {
    expect(install).toContain(filename);
  }
  expect(note).not.toContain("Full Changelog");
  expect(note).not.toMatch(/一句话概括这一版|replace with this release's verified facts|本版必须据实填写/);
});
