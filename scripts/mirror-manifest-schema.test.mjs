import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

const here = path.dirname(fileURLToPath(import.meta.url));
const CONTRACT_ROOT = path.join(here, "..", "docs", "contracts", "release-manifest");
const SCHEMA_PATH = path.join(CONTRACT_ROOT, "schema", "release-manifest.schema.json");
const FIXTURES_ROOT = path.join(CONTRACT_ROOT, "fixtures");

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, "utf8"));
}

const schema = await readJson(SCHEMA_PATH);
const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

const files = (await readdir(FIXTURES_ROOT, { recursive: true }))
  .filter((name) => name.toLowerCase().endsWith(".json"))
  .sort();

describe("vendored release-manifest.schema.json contract", () => {
  it("uses JSON Schema 2020-12", () => {
    expect(schema.$schema).toContain("2020-12");
  });

  it("covers every fixture group and catches missing groups", () => {
    expect(new Set(files.map((file) => path.dirname(file)))).toEqual(
      new Set(["stable", "beta", "linux-preview", "invalid"]),
    );
  });

  it.each(files)("validates %s according to its group", async (file) => {
    const data = await readJson(path.join(FIXTURES_ROOT, file));
    const valid = validate(data);
    expect(valid, JSON.stringify(validate.errors, null, 2)).toBe(path.dirname(file) !== "invalid");
  });
});
