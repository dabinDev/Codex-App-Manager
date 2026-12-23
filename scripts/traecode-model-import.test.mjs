import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

// Exercise the exact renderer function, substituting only its dynamic module import.
const script = readFileSync(join(import.meta.dirname, "../src-tauri/resources/traecode-model-import.js"), "utf8");

function bridge(cache = {}) {
  const services = {
    IModelStorageService: { getModelListMapFromCache: vi.fn(async () => cache) },
    IModelService: { refreshModelStore: vi.fn() },
    "aiAgent.IAiNativeModelService": { addCustomModel: vi.fn(), updateCustomModel: vi.fn() },
  };
  const instance = {
    initialized: true,
    bindings: new Map(Object.keys(services).map((name) => [Symbol.for(name), {}])),
    resolve: (key) => services[key.description],
  };
  const call = runInNewContext(`(${script.replace("await import(", "await load(")})`, {
    location: { href: "vscode-file://vscode-app/c:/Trae%20CN/resources/app/out/vs/code/electron-browser/workbench/workbench.html" },
    load: async () => ({ default: { Container: { instance } } }),
  });
  return { call, instance, services };
}

it("distinguishes a cold service from a ready but empty cache", async () => {
  const { call, instance } = bridge();
  instance.initialized = false;
  expect(await call("list")).toEqual({ status: "initializing" });
  instance.initialized = true;
  expect(await call("list")).toEqual({});
});

it("preflights every required service before returning a list for replacement", async () => {
  const { call, services, instance } = bridge();
  instance.bindings.delete(Symbol.for("IModelService"));
  expect(await call("list")).toEqual({ status: "initializing" });
  instance.bindings.set(Symbol.for("IModelService"), {});
  delete services["aiAgent.IAiNativeModelService"].addCustomModel;
  expect(await call("list")).toEqual({ status: "incompatible" });
  expect(services["aiAgent.IAiNativeModelService"].updateCustomModel).not.toHaveBeenCalled();
});

it("projects only model identifiers and never transports cache credentials or exception details", async () => {
  const row = { name: "x", custom_model_id: 4, config_source: 3, is_preset: false, display_name: "X" };
  const { call, services } = bridge({ builder: [{ ...row, ak: "private", extras: { secret: true } }] });
  expect(await call("list")).toEqual({ builder: [row] });
  services.IModelStorageService.getModelListMapFromCache.mockRejectedValueOnce(new Error("private"));
  expect(await call("list")).toEqual({ status: "initializing" });
});

it("rejects invalid cache data rather than treating it as no personal models", async () => {
  for (const value of [null, "private", { builder: "private" }, { builder: [{ name: { secret: true } }] }]) {
    expect(await bridge(value).call("list")).toEqual({ status: "invalid_cache" });
  }
});
