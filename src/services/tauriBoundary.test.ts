import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint();

async function violations(source: string, filePath = "src/app/views/Example.tsx") {
  const [report] = await eslint.lintText(source, { filePath });
  return report.messages.map(({ ruleId }) => ruleId);
}

it.each([
  'import { invoke as run } from "@tauri-apps/api/core"; run("example");',
  'import * as core from "@tauri-apps/api/core"; core.invoke("example");',
  'import { check } from "@tauri-apps/plugin-updater"; check();',
  'import("@tauri-apps/api/core").then(core => core.invoke("example"));',
  'import("@tauri-apps/plugin-updater").then(updater => updater.check());',
])("requires a service for %s", async (source) => {
  expect(await violations(source)).toEqual([expect.stringMatching(/^no-restricted-(imports|syntax)$/)]);
});

it("allows the UI to detect Tauri and services to invoke commands", async () => {
  expect(await violations('import { isTauri } from "@tauri-apps/api/core"; isTauri();')).toEqual([]);
  expect(await violations(
    'import { invoke } from "@tauri-apps/api/core"; invoke("example");',
    "src/services/example.ts",
  )).toEqual([]);
});
