async function traecodeModelImport(operation, payload) {
  const initializing = { status: "initializing" };
  const incompatible = { status: "incompatible" };
  const invalidCache = { status: "invalid_cache" };
  try {
    const href = String(globalThis.location?.href || "");
    const match = href.match(
      /^(vscode-file:\/\/vscode-app\/.+?\/resources\/app\/)/i,
    );
    if (!match) return incompatible;

    let module;
    try {
      module = await import(
        match[1] + "node_modules/@byted-icube/ai-modules-chat/dist/index.mjs"
      );
    } catch {
      return incompatible;
    }
    const Container = module.default?.Container ?? module.Container;
    if (!Container) return incompatible;
    const container = Container.instance;
    if (!container?.initialized) return initializing;
    if (typeof container.resolve !== "function" || typeof container.bindings?.keys !== "function") {
      return incompatible;
    }
    const resolve = (description) => {
      const bindings = container.bindings;
      const keys = bindings?.keys ? [...bindings.keys()] : [];
      const key = keys.find((candidate) => candidate.description === description);
      if (!key) throw new Error("TraeCode model service unavailable");
      return container.resolve(key);
    };
    const operationResult = (result) => {
      if (result == null) return { code: 0 };
      if (typeof result === "boolean") return { code: result ? 0 : 1 };
      if (result && typeof result === "object") {
        if (result.code === 0 || result.success === true) return { code: 0 };
        if (result.status === "success" || result.status === "ok") return { code: 0 };
      }
      return result;
    };

    if (operation === "list") {
      // This read is the only operation the host may retry. Check the whole
      // adapter before allowing a replacement to delete an existing model.
      const storage = resolve("IModelStorageService");
      const native = resolve("aiAgent.IAiNativeModelService");
      const models = resolve("IModelService");
      if (!storage || !native || !models) return initializing;
      if (typeof storage.getModelListMapFromCache !== "function" ||
          typeof native.addCustomModel !== "function" ||
          typeof native.updateCustomModel !== "function" ||
          typeof models.refreshModelStore !== "function") return incompatible;
      const cache = await storage.getModelListMapFromCache();
      if (Object.prototype.toString.call(cache) !== "[object Object]") return invalidCache;
      const groups = [];
      for (const [key, items] of Object.entries(cache)) {
        if (!Array.isArray(items)) return invalidCache;
        const rows = [];
        for (const item of items) {
          if (item == null) continue;
          const { name, display_name, custom_model_id, is_preset, config_source } = item;
          if (typeof name !== "string" ||
              (display_name != null && typeof display_name !== "string") ||
              (custom_model_id != null && !["string", "number"].includes(typeof custom_model_id)) ||
              (is_preset != null && typeof is_preset !== "boolean") ||
              (config_source != null && !Number.isInteger(config_source))) return invalidCache;
          rows.push({ name, display_name, custom_model_id, is_preset, config_source });
        }
        groups.push([key, rows]);
      }
      return Object.fromEntries(groups);
    }
    const nativeModels = resolve("aiAgent.IAiNativeModelService");
    if (operation === "test") {
      let userId = "";
      try {
        userId = String(
          nativeModels._clientManagerService._credentialStore.getState()
            .userProfile?.userId || "",
        );
      } catch {}
      return operationResult(await nativeModels.testModelConnectivity({
        user_id: userId,
        device_id: "",
        agent_version: "V3",
        ide_version: "",
        access_type: Number.isInteger(payload.accessType) ? payload.accessType : 1,
        connect_check_param: {
          model_name: payload.model,
          provider: "custom_openai_compatible",
          is_custom_model_id: true,
          auth_type: 0,
          ak: payload.apiKey,
          base_url: payload.baseUrl,
          config_detail: payload.configDetail,
          no_encrypt: payload.noEncrypt === true,
        },
      }));
    }
    if (operation === "delete") {
      return operationResult(await nativeModels.updateCustomModel({
        action: "delete",
        id: String(payload.id),
      }));
    }
    if (operation === "add") {
      return operationResult(await nativeModels.addCustomModel({
        model_name: payload.model,
        provider: "custom_openai_compatible",
        ak: payload.apiKey,
        is_custom: true,
        auth_type: 0,
        base_url: payload.baseUrl,
        display_name: payload.displayName,
        config_detail: payload.configDetail,
      }));
    }
    if (operation === "refresh") {
      return operationResult(await resolve("IModelService").refreshModelStore());
    }
    throw new Error("Unsupported TraeCode model operation");
  } catch {
    return operation === "list" ? initializing : { code: 1 };
  }
}
