import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { managerApi } from "../../../services/managerApi";
import type { ApiConfigKey } from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { ThemeProvider } from "../../theme";
import { isCodexTextModel, ModelImportSheet, supportsModelImport } from "./ModelImportSheet";

vi.mock("../../../services/managerApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/managerApi")>();
  return {
    ...actual,
    managerApi: {
      ...actual.managerApi,
      apiConfigModels: vi.fn(),
      apiConfigImportCodex: vi.fn(),
      apiConfigTraeCodeModels: vi.fn(),
      apiConfigProbeTraeCode: vi.fn(),
      apiConfigImportTraeCode: vi.fn(),
      apiConfigWorkBuddyModels: vi.fn(),
      apiConfigImportWorkBuddy: vi.fn(),
    },
  };
});

const api = vi.mocked(managerApi);

const KEY: ApiConfigKey = {
  id: 7,
  name: "Grok key",
  groupName: "Grok",
  maskedKey: "x••••123",
  status: "active",
  quota: 100,
  quotaUsed: 0,
  expiresAt: null,
  actionable: true,
  enabled: false,
};
const GPT_KEY: ApiConfigKey = { ...KEY, name: "GPT key", groupName: "GPT", desktopProvider: "openai" };

describe("ModelImportSheet", () => {
  beforeEach(() => {
    localStorage.setItem("cam.lang", "en");
    vi.clearAllMocks();
    api.apiConfigModels.mockReset().mockResolvedValue({ models: ["gpt-5.5"], recommended: ["gpt-5.5"] });
    api.apiConfigTraeCodeModels.mockReset().mockResolvedValue({
      models: ["grok-4", "grok-3"], recommended: ["grok-4"],
    });
  });

  it.each([
    ["gpt-6.3-astra", true],
    ["gpt-5.5", true],
    ["gpt-image-2", false],
    ["gpt-6-video", false],
    ["gpt-4o-realtime-preview", false],
    ["gpt-4o", true],
    ["claude-sonnet-4", false],
  ] as const)("classifies Codex text models explicitly (%s)", (model, expected) => {
    expect(isCodexTextModel(model)).toBe(expected);
  });

  it.each(["GPT Image", "gpt-image-2", "图片模型", "生图专用", "生图", "image", "nano-banana", "audio-only"])(
    "blocks dedicated media groups from %s imports",
    (groupName) => {
      const key = { ...KEY, groupName, desktopProvider: undefined };
      expect(supportsModelImport(key, "traecode")).toBe(false);
      expect(supportsModelImport(key, "workbuddy")).toBe(false);
    },
  );

  it.each(["GPT Text + Image", "GPT + Image"])("keeps mixed text and image groups available", (groupName) => {
    const key = { ...GPT_KEY, groupName };
    expect(supportsModelImport(key, "traecode")).toBe(true);
  });

  it("does not offer GPT image or video endpoints in the Codex picker", async () => {
    api.apiConfigModels.mockResolvedValue({
      models: ["gpt-6.3-astra", "gpt-image-2", "gpt-6-video", "gpt-5.5"],
      recommended: ["gpt-6.3-astra", "gpt-image-2", "gpt-6-video"],
    });
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination="codex" apiKey={GPT_KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    expect(await screen.findByRole("checkbox", { name: "gpt-6.3-astra" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "gpt-5.5" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "gpt-image-2" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "gpt-6-video" })).toBeNull();
  });

  it("preselects each provider's recommended TraeCode models and can return to those choices", async () => {
    const recommended = ["grok-4", "gemini-2.5-pro", "claude-sonnet-4"];
    api.apiConfigTraeCodeModels.mockResolvedValueOnce({ models: [...recommended, "grok-3"], recommended });
    render(
      <ThemeProvider>
        <I18nProvider>
          <ModelImportSheet
            destination="traecode"
            apiKey={KEY}
            onClose={vi.fn()}
            onCodexReport={vi.fn()}
          />
        </I18nProvider>
      </ThemeProvider>,
    );

    expect(await screen.findByText("grok-4")).toBeInTheDocument();
    expect(screen.getByText("gemini-2.5-pro")).toBeInTheDocument();
    expect(screen.getByText("claude-sonnet-4")).toBeInTheDocument();
    expect(screen.queryByText("gpt-5.5")).not.toBeInTheDocument();
    await waitFor(() => expect(api.apiConfigTraeCodeModels).toHaveBeenCalledWith(KEY.id));
    expect(managerApi.apiConfigModels).not.toHaveBeenCalled();
    const user = userEvent.setup();
    for (const model of recommended) expect(screen.getByRole("checkbox", { name: model })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "grok-3" })).not.toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "grok-4" }));
    await user.click(screen.getByRole("checkbox", { name: "grok-3" }));
    await user.type(screen.getByRole("searchbox"), "sonnet");
    expect(screen.queryByRole("checkbox", { name: "grok-4" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Selected only/ }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByRole("checkbox", { name: "grok-3" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Restore recommendations" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(4);
    for (const model of recommended) expect(screen.getByRole("checkbox", { name: model })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "grok-3" })).not.toBeChecked();
  });

  it.each(["codex", "traecode", "workbuddy"] as const)("never fetches or offers an import for a video key in %s", (destination) => {
    api.apiConfigWorkBuddyModels.mockResolvedValue([]);
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination={destination} apiKey={{ ...KEY, desktopProvider: "media" }} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    expect(api.apiConfigModels).not.toHaveBeenCalled();
    expect(api.apiConfigTraeCodeModels).not.toHaveBeenCalled();
    expect(api.apiConfigWorkBuddyModels).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps an unranked catalog available for manual selection", async () => {
    api.apiConfigTraeCodeModels.mockResolvedValueOnce({ models: ["custom-chat"], recommended: [] });
    const user = userEvent.setup();
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination="traecode" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    const manual = await screen.findByRole("checkbox", { name: "custom-chat" });
    expect(manual).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Restore recommendations" })).toBeNull();
    expect(screen.getByRole("button", { name: "Review TraeCode import" })).toBeDisabled();
    await user.click(manual);
    expect(screen.getByRole("button", { name: "Review TraeCode import" })).toBeEnabled();
  });

  it("requires a new review when restoring recommended models after a TRAE probe", async () => {
    api.apiConfigProbeTraeCode.mockResolvedValueOnce({ installed: true, running: true, cdpReady: true, restartRequired: false });
    const user = userEvent.setup();
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination="traecode" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    await user.click(await screen.findByRole("checkbox", { name: "grok-3" }));
    await user.click(screen.getByRole("button", { name: "Review TraeCode import" }));
    expect(await screen.findByRole("button", { name: "Import to TraeCode" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Restore recommendations" }));
    expect(screen.getByRole("button", { name: "Review TraeCode import" })).toBeEnabled();
    expect(screen.getByRole("checkbox", { name: "grok-3" })).not.toBeChecked();
    expect(api.apiConfigImportTraeCode).not.toHaveBeenCalled();
  });

  it("clears stale TraeCode confirmation on failure and checks again before allowing a restart", async () => {
    localStorage.setItem("cam.lang", "zh-CN");
    const user = userEvent.setup();
    const probe = vi.mocked(managerApi.apiConfigProbeTraeCode)
      .mockResolvedValueOnce({ installed: true, running: true, cdpReady: true, restartRequired: false })
      .mockResolvedValueOnce({ installed: true, running: true, cdpReady: false, restartRequired: true });
    const write = vi.mocked(managerApi.apiConfigImportTraeCode)
      .mockRejectedValueOnce({ code: "traecode_service_unavailable", message: "private details" })
      .mockResolvedValueOnce({
        outcome: "committed", removedCount: 0, addedModels: ["grok-4"],
        failedModels: [], restarted: true, errorCode: null,
      });
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="traecode" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    const selection = await screen.findByRole("checkbox", { name: "grok-4" });
    expect(selection).toBeChecked();
    const review = screen.getByRole("button", { name: "查看 TraeCode 导入" });
    await user.click(review);
    expect(write).not.toHaveBeenCalled();
    await user.click(review);
    expect(write).toHaveBeenCalledWith(KEY.id, ["grok-4"], false);
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/登录.*自定义模型.*重试/);
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.queryByText(/private details/)).toBeNull();
    expect(selection).toBeChecked();
    await user.click(screen.getByRole("button", { name: "查看 TraeCode 导入" }));
    expect(probe).toHaveBeenCalledTimes(2);
    expect(write).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent(/重启 TraeCode.*本地调试.*模型列表/);
    expect(screen.getByRole("alert")).toHaveFocus();
    await user.click(screen.getByRole("button", { name: /重启.*导入/ }));
    expect(write).toHaveBeenLastCalledWith(KEY.id, ["grok-4"], true);
    expect(await screen.findByText(/已导入 1 个模型/)).toBeVisible();
  });

  it.each([
    [false, /start TraeCode/i, "traecode_model_cache_invalid", /model list format/i],
    [true, /connected to the TraeCode workbench/i, "traecode_model_api_incompatible", /model API/i],
  ] as const)("reviews the workbench without assuming model readiness (running=%s)", async (running, action, code, message) => {
    const user = userEvent.setup();
    vi.mocked(managerApi.apiConfigProbeTraeCode).mockResolvedValueOnce({
      installed: true, running, cdpReady: running, restartRequired: false,
    });
    vi.mocked(managerApi.apiConfigImportTraeCode).mockRejectedValueOnce({ code });
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="traecode" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    expect(await screen.findByRole("checkbox", { name: "grok-4" })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Review TraeCode import" }));
    const confirmation = screen.getByRole("alert");
    expect(confirmation).toHaveTextContent(action);
    expect(confirmation).toHaveTextContent(/model list/i);
    expect(screen.getByText(/same ID/i)).toHaveTextContent(/built-in models/i);
    await user.click(screen.getByRole("button", { name: "Import to TraeCode" }));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.getByRole("button", { name: "Review TraeCode import" })).toBeEnabled();
  });

  it("reviews WorkBuddy models from this key, retries a failed write and reports verified results", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCodexReport = vi.fn();
    const load = vi.mocked(managerApi.apiConfigWorkBuddyModels).mockResolvedValue(["grok-4", "claude-sonnet-4", "gemini-2.5-pro"]);
    const write = vi.mocked(managerApi.apiConfigImportWorkBuddy)
      .mockRejectedValueOnce({ code: "workbuddy_busy" })
      .mockResolvedValueOnce({ addedCount: 1, updatedCount: 0, unchangedCount: 1 });
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="workbuddy" apiKey={KEY} onClose={onClose} onCodexReport={onCodexReport} />
      </I18nProvider></ThemeProvider>,
    );
    const select = await screen.findByRole("checkbox", { name: "grok-4" });
    expect(load).toHaveBeenCalledWith(KEY.id);
    expect(managerApi.apiConfigModels).not.toHaveBeenCalled();
    expect(managerApi.apiConfigTraeCodeModels).not.toHaveBeenCalled();
    expect(screen.queryByRole("combobox")).toBeNull();
    const review = screen.getByRole("button", { name: "Review WorkBuddy import" });
    expect(review).toBeDisabled();
    await user.click(select);
    await user.type(screen.getByRole("searchbox"), "gemini");
    await user.click(screen.getByRole("button", { name: /Select matching models/ }));
    await user.click(review);
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByText("grok-4")).toBeVisible();
    expect(screen.getByText("gemini-2.5-pro")).toBeVisible();
    expect(screen.queryByText("claude-sonnet-4")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Import to WorkBuddy" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/busy/i);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(write.mock.calls).toEqual([[KEY.id, ["grok-4", "gemini-2.5-pro"]], [KEY.id, ["grok-4", "gemini-2.5-pro"]]]);
    expect(await screen.findByText(/1 added, 0 updated, 1 unchanged/)).toBeVisible();
    expect(screen.getByText(/Custom models/)).toBeVisible();
    expect(onCodexReport).not.toHaveBeenCalled();
    expect(managerApi.apiConfigProbeTraeCode).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("reloads a changed WorkBuddy catalog instead of resubmitting an unavailable selection", async () => {
    const user = userEvent.setup();
    vi.mocked(managerApi.apiConfigWorkBuddyModels).mockResolvedValueOnce(["grok-4"]).mockResolvedValueOnce(["grok-5"]);
    vi.mocked(managerApi.apiConfigImportWorkBuddy).mockRejectedValueOnce({ code: "provider_model_unavailable" });
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="workbuddy" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    await user.click(await screen.findByRole("checkbox", { name: "grok-4" }));
    await user.click(screen.getByRole("button", { name: "Review WorkBuddy import" }));
    await user.click(screen.getByRole("button", { name: "Import to WorkBuddy" }));
    await user.click(await screen.findByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("checkbox", { name: "grok-5" })).not.toBeChecked();
    expect(screen.queryByText("grok-4")).toBeNull();
    expect(screen.getByRole("button", { name: "Review WorkBuddy import" })).toBeDisabled();
  });

  it("pages WorkBuddy matches, keeps selections across pages and clamps shrinking selected results", async () => {
    const catalog = Array.from({ length: 101 }, (_, i) => `chat-${i}`);
    vi.mocked(managerApi.apiConfigWorkBuddyModels).mockResolvedValueOnce([...catalog, "special"]);
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="workbuddy" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    const search = await screen.findByRole("searchbox");
    expect(screen.getAllByRole("checkbox")).toHaveLength(100);
    fireEvent.click(screen.getByText("chat-0"));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    fireEvent.click(screen.getByText("chat-100"));
    fireEvent.click(screen.getByRole("button", { name: "Selected only (2)" }));
    expect(screen.getByRole("checkbox", { name: "chat-0" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "chat-100" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Selected only (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.change(search, { target: { value: "chat-" } });
    expect(screen.getByText("Page 1 of 2")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Select matching models (101)" }));
    fireEvent.click(screen.getByRole("button", { name: "Selected only (101)" }));
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "chat-100" }));
    expect(screen.queryByRole("button", { name: "Next" })).toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(100);
    expect(screen.queryByText("special")).toBeNull();
  });

  it("keeps the entire WorkBuddy catalog searchable and flags oversized selections before review", async () => {
    const catalog = Array.from({ length: 257 }, (_, i) => `chat-${i}`);
    vi.mocked(managerApi.apiConfigWorkBuddyModels).mockResolvedValueOnce(catalog);
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="workbuddy" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    const search = await screen.findByRole("searchbox");
    const review = screen.getByRole("button", { name: "Review WorkBuddy import" });
    fireEvent.change(search, { target: { value: "chat-256" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "chat-256" }));
    expect(review).toBeEnabled();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /Select matching models/ }));
    expect(screen.getByRole("alert")).toHaveTextContent(/256/);
    expect(screen.getByText("257 models selected")).toBeVisible();
    expect(review).toBeDisabled();
    fireEvent.change(search, { target: { value: "chat-0" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "chat-0" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("256 models selected")).toBeVisible();
    expect(review).toBeEnabled();
  });

  it("includes deleted, uncertain and skipped TRAE models in partial reports", async () => {
    api.apiConfigTraeCodeModels.mockResolvedValueOnce({
      models: ["grok-4", "gemini-2.5-pro", "claude-sonnet-4"], recommended: ["grok-4"],
    });
    localStorage.setItem("cam.lang", "zh-CN");
    vi.mocked(managerApi.apiConfigProbeTraeCode)
      .mockResolvedValueOnce({ installed: true, running: true, cdpReady: true, restartRequired: false });
    vi.mocked(managerApi.apiConfigImportTraeCode).mockResolvedValueOnce({
      outcome: "partial", removedCount: 1, addedModels: [],
      failedModels: [{ modelId: "grok-4", errorCode: "traecode_verify_failed" }],
      missingModels: ["grok-4"], unverifiedModels: ["gemini-2.5-pro"], skippedModels: ["claude-sonnet-4"],
      restarted: false, errorCode: "traecode_verify_failed",
    });
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination="traecode" apiKey={KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    fireEvent.click(await screen.findByRole("button", { name: /勾选当前结果 \(3\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "查看 TraeCode 导入" }));
    fireEvent.click(await screen.findByRole("button", { name: "导入到 TraeCode" }));
    await screen.findByText(/以下模型未恢复/);
    const report = screen.getByRole("alert");
    expect(report).toHaveTextContent(/未恢复.*grok-4/);
    expect(report).toHaveTextContent(/待核实.*gemini-2.5-pro/);
    expect(report).toHaveTextContent(/未处理.*claude-sonnet-4/);
  });

  it.each(["codex", "traecode"] as const)("pages a 257-model %s catalog and permits a subset from its last page", async (destination) => {
    const ids = Array.from({ length: 257 }, (_, i) => "gpt-5.4-" + i);
    vi.mocked(destination === "codex" ? api.apiConfigModels : api.apiConfigTraeCodeModels)
      .mockResolvedValueOnce({ models: ids, recommended: [ids[0]] });
    render(<ThemeProvider><I18nProvider>
      <ModelImportSheet destination={destination} apiKey={GPT_KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
    </I18nProvider></ThemeProvider>);
    const search = await screen.findByRole("searchbox");
    expect(screen.queryByRole("checkbox", { name: ids[256] })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Select matching models/ }));
    expect(screen.getByRole("alert")).toHaveTextContent("256");
    fireEvent.click(screen.getByRole("button", { name: /Deselect matching models/ }));
    fireEvent.change(search, { target: { value: ids[256] } });
    fireEvent.click(screen.getByRole("checkbox", { name: ids[256] }));
    expect(screen.queryByRole("alert")).toBeNull();
    if (destination === "codex") {
      expect(screen.getByRole("combobox")).toHaveValue(ids[256]);
      fireEvent.click(screen.getByRole("checkbox", { name: /If Codex is running/ }));
      fireEvent.click(screen.getByRole("button", { name: "Back up and replace" }));
      expect(managerApi.apiConfigImportCodex).toHaveBeenCalledWith(KEY.id, [ids[256]], ids[256]);
    } else {
      expect(screen.getByRole("button", { name: "Review TraeCode import" })).toBeEnabled();
    }
  });

  it("keeps only checked GPT models in the Codex default selector and submitted catalog", async () => {
    api.apiConfigModels.mockResolvedValue({
      models: ["gpt-6.1-sol", "gpt-5.5", "grok-3", "gemini-2.5-pro", "claude-sonnet-4"],
      recommended: ["gpt-6.1-sol"],
    });
    render(
      <ThemeProvider><I18nProvider>
        <ModelImportSheet destination="codex" apiKey={GPT_KEY} onClose={vi.fn()} onCodexReport={vi.fn()} />
      </I18nProvider></ThemeProvider>,
    );
    const selector = await screen.findByRole("combobox");
    expect(managerApi.apiConfigModels).toHaveBeenCalledWith(KEY.id);
    expect(selector).toHaveValue("gpt-6.1-sol");
    const user = userEvent.setup();
    const older = screen.getByRole("checkbox", { name: "gpt-5.5" });
    expect(older).not.toBeChecked();
    expect(screen.queryByRole("option", { name: "gpt-5.5" })).toBeNull();
    await user.click(older);
    await user.selectOptions(selector, "gpt-5.5");
    expect(selector).toHaveValue("gpt-5.5");
    await user.click(older);
    expect(selector).toHaveValue("gpt-6.1-sol");
    await user.click(screen.getByRole("checkbox", { name: "gpt-6.1-sol" }));
    expect(selector).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: /If Codex is running/ }));
    expect(screen.getByRole("button", { name: "Back up and replace" })).toBeDisabled();
    await user.click(older);
    expect(selector).toHaveValue("gpt-5.5");
    for (const model of ["grok-3", "gemini-2.5-pro", "claude-sonnet-4"]) {
      expect(screen.queryByText(model)).not.toBeInTheDocument();
    }
    expect(api.apiConfigTraeCodeModels).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Back up and replace" }));
    expect(managerApi.apiConfigImportCodex).toHaveBeenCalledWith(KEY.id, ["gpt-5.5"], "gpt-5.5");
  });
});
