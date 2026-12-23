import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { managerApi } from "../../../services/managerApi";
import type {
  ApiConfigKey,
  ApiConfigKeyList as ApiConfigKeyListModel,
  ApiConfigSession,
  CodexModelImportReport,
  InspectionReport,
} from "../../../shared/types";
import { I18nProvider } from "../../i18n";
import { currentPlatform } from "../../platform";
import { ThemeProvider } from "../../theme";
import { ApiKeyList } from "./ApiKeyList";

vi.mock("../../platform", () => ({ currentPlatform: vi.fn() }));

vi.mock("../../../services/managerApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/managerApi")>();
  return {
    ...actual,
    managerApi: {
      ...actual.managerApi,
      apiConfigSession: vi.fn(),
      apiConfigKeys: vi.fn(),
      apiConfigLogout: vi.fn(),
      apiConfigImportCcs: vi.fn(),
      apiConfigWriteLocal: vi.fn(),
      apiConfigImportCodex: vi.fn(),
      apiConfigModels: vi.fn(),
      apiConfigInspectLocal: vi.fn(),
      apiConfigRestartCodex: vi.fn(),
    },
  };
});

const api = vi.mocked(managerApi);

const SESSION: ApiConfigSession = {
  authenticated: true,
  email: "saved@example.com",
  remembered: true,
  connection: "connected",
  warning: null,
};

function catalog(...models: string[]) {
  return { models, recommended: models.slice(0, 1) };
}

function activeKey(overrides: Partial<ApiConfigKey> = {}): ApiConfigKey {
  return {
    id: 1,
    name: "Primary",
    groupName: "OpenAI",
    maskedKey: "sk-a••••123",
    status: "active",
    quota: 100,
    quotaUsed: 12,
    expiresAt: null,
    actionable: true,
    enabled: false,
    ...overrides,
  };
}

function list(items: ApiConfigKey[], stale = false): ApiConfigKeyListModel {
  return { items, stale, fetchedAtUnix: 1 };
}

const WRITE_REPORT: CodexModelImportReport = {
  outcome: "committed",
  backupDir: "C:\\Users\\demo\\orangeapi-backups\\123",
  configPath: "C:\\Users\\demo\\.codex\\config.toml",
  authPath: "C:\\Users\\demo\\.codex\\auth.json",
  catalogPath: "C:\\Users\\demo\\.codex\\app-manager-model-catalog.json",
  selectedModels: ["gpt-6.1-sol"],
  defaultModel: "gpt-6.1-sol",
  codexWasRunning: true,
  writeVerified: true,
  rollbackVerified: false,
  errorCode: null,
};

const INSPECTION: InspectionReport = {
  files: [{ path: WRITE_REPORT.configPath, state: "present" }, { path: WRITE_REPORT.authPath, state: "present" }],
  models: ["gpt-6.1-sol"], modelState: "present",
  serviceUrl: "https://gateway.test/v1", serviceState: "match",
  keySuffix: "4321", keyState: "match", processes: [], source: "codexFiles", recordedAtUnix: null,
};

function renderKeyList(
  keys: ApiConfigKeyListModel,
  overrides: Partial<React.ComponentProps<typeof ApiKeyList>> = {},
) {
  const props: React.ComponentProps<typeof ApiKeyList> = {
    session: SESSION,
    keys,
    initialErrorCode: null,
    onKeysChange: vi.fn(),
    onSessionChange: vi.fn(),
    onLogout: vi.fn(),
    ...overrides,
  };
  render(
    <ThemeProvider>
      <I18nProvider>
        <ApiKeyList {...props} />
      </I18nProvider>
    </ThemeProvider>,
  );
  return props;
}

async function openCodexWrite(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Write to computer" }));
  return within(screen.getByRole("dialog", { name: "Replace local Codex configuration?" }));
}

async function confirmWrite(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await openCodexWrite(user);
  await user.click(await dialog.findByRole("checkbox", { name: /If Codex is running/ }));
  await user.click(dialog.getByRole("button", { name: "Back up and replace" }));
}

describe("ApiKeyList", () => {
  beforeEach(() => {
    vi.mocked(currentPlatform).mockReturnValue("windows");
    localStorage.setItem("cam.lang", "en");
    api.apiConfigKeys.mockReset();
    api.apiConfigSession.mockReset();
    api.apiConfigLogout.mockReset();
    api.apiConfigImportCcs.mockReset();
    api.apiConfigWriteLocal.mockReset();
    api.apiConfigImportCodex.mockReset();
    api.apiConfigModels.mockReset().mockResolvedValue(catalog("gpt-6.1-sol"));
    api.apiConfigRestartCodex.mockReset();
    api.apiConfigInspectLocal.mockReset().mockResolvedValue(INSPECTION);
    api.apiConfigKeys.mockResolvedValue(list([activeKey({ enabled: true })]));
    api.apiConfigSession.mockResolvedValue({
      ...SESSION,
      authenticated: false,
      connection: "signed_out",
      remembered: false,
    });
    api.apiConfigLogout.mockResolvedValue({ ...SESSION, authenticated: false, connection: "signed_out" });
    api.apiConfigImportCcs.mockResolvedValue(undefined);
    api.apiConfigImportCodex.mockResolvedValue(WRITE_REPORT);
    api.apiConfigRestartCodex.mockResolvedValue(undefined);
  });

  it("limits discovery, filters and model actions to compatible groups on every tab", async () => {
    const user = userEvent.setup();
    renderKeyList(list([
      activeKey({ desktopProvider: "openai", isGptGroup: false }),
      activeKey({ id: 2, name: "Grok key", groupName: "Grok", desktopProvider: "grok" }),
      activeKey({ id: 3, groupName: "GPT", desktopProvider: "media" }),
      activeKey({ id: 4, groupName: "md视频" }),
      activeKey({ id: 5, groupName: "Video Pro" }),
      activeKey({ id: 6, groupName: "Custom", desktopProvider: "other" }),
      activeKey({ id: 7, groupName: "Claude", desktopProvider: "anthropic" }),
      activeKey({ id: 8, groupName: "Gemini", desktopProvider: "gemini" }),
      activeKey({ id: 9, groupName: "DeepSeek", desktopProvider: "deepseek" }),
      activeKey({ id: 10, groupName: "Multi", desktopProvider: "mixed" }),
      activeKey({ id: 11, groupName: "视频专用", desktopProvider: "mixed" }),
    ]));
    expect(screen.queryByTestId("api-key-2")).not.toBeInTheDocument();
    expect(await screen.findByTestId("api-key-1")).toBeVisible();
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(1);
    expect(api.apiConfigModels.mock.calls).toEqual([[1]]);
    expect(screen.queryByTestId("api-key-2")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "TraeCode" }));
    expect(screen.getByText("6 keys")).toBeVisible();
    for (const id of [1, 2, 7, 8, 9, 10]) expect(screen.getByTestId(`api-key-${id}`)).toBeVisible();
    for (const label of ["GPT", "md视频", "Video Pro", "Custom"]) {
      expect(screen.queryByRole("option", { name: label })).toBeNull();
    }
    expect(screen.queryByRole("button", {name: "Import to CCS"})).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "WorkBuddy" }));
    expect(screen.getByText("7 keys")).toBeVisible();
    expect(screen.getByTestId("api-key-6")).toBeVisible();
    for (const id of [3, 4, 5, 11]) expect(screen.queryByTestId(`api-key-${id}`)).toBeNull();
  });

  it("skips video-only keys before discovery without leaving a permanent spinner", async () => {
    renderKeyList(list([activeKey({ groupName: "AI 视频", desktopProvider: "media" })]));
    expect(screen.getByText("No verified GPT keys. Refresh to check available models.")).toBeVisible();
    expect(api.apiConfigModels).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("tab", { name: "TraeCode" }));
    expect(screen.queryByTestId("api-key-1")).toBeNull();
    expect(screen.queryByRole("button", { name: "Check local configuration" })).toBeNull();
  });

  it("supports WorkBuddy keyboard navigation and key groups without Codex or TraeCode actions", async () => {
    const user = userEvent.setup();
    renderKeyList(list([
      activeKey({ name: "Grok key", groupName: "Grok", enabled: true }),
      activeKey({ id: 2, status: "inactive", actionable: false }),
    ]), { initialDestination: "workbuddy" });
    const tab = screen.getByRole("tab", { name: "WorkBuddy", selected: true });
    expect(within(screen.getByTestId("api-key-1")).getByRole("button", { name: "Choose WorkBuddy models" })).toBeEnabled();
    expect(within(screen.getByTestId("api-key-2")).getByRole("button", { name: "Choose WorkBuddy models" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Import to CCS|Check local configuration|Write to computer/i })).toBeNull();
    expect(screen.queryByText("Enabled")).toBeNull();
    expect(api.apiConfigModels).not.toHaveBeenCalled();
    tab.focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "TraeCode", selected: true })).toHaveFocus();
    await user.keyboard("{End}");
    expect(tab).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Codex", selected: true })).toHaveFocus();
  });

  it.each(["macos", "other"] as const)("skips WorkBuddy on %s for initial selection and keyboard navigation", async (platform) => {
    vi.mocked(currentPlatform).mockReturnValue(platform);
    const user = userEvent.setup();
    renderKeyList(list([activeKey()]), { initialDestination: "workbuddy" });
    expect(screen.queryByRole("tab", { name: "WorkBuddy" })).toBeNull();
    const codex = screen.getByRole("tab", { name: "Codex", selected: true });
    expect(await screen.findByRole("button", { name: "Write to computer" })).toBeEnabled();
    codex.focus();
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "TraeCode", selected: true })).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(codex).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "TraeCode", selected: true })).toHaveFocus();
  });

  it("filters GPT keys before pagination even when they follow a full page of other keys", async () => {
    api.apiConfigModels.mockImplementation(async (id) => id > 20 ? catalog("gpt-6.1-sol") : catalog("gemini-2.5-pro"));
    renderKeyList(list(Array.from({length: 22}, (_, index) => activeKey({id: index + 1, name: `Key ${index + 1}`}))));
    expect(await screen.findByTestId("api-key-22")).toBeVisible();
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(2);
    expect(screen.queryByRole("button", {name: "Next"})).not.toBeInTheDocument();
  });

  it("never shows an unverified key when model discovery fails", async () => {
    api.apiConfigModels.mockRejectedValue({code: "orange_network"});
    renderKeyList(list([activeKey()]));
    expect(screen.queryByTestId("api-key-1")).not.toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be reached");
    expect(screen.queryByTestId("api-key-1")).not.toBeInTheDocument();
    expect(await screen.findByText("No verified GPT keys. Refresh to check available models.")).toBeVisible();
  });

  it("shows verified GPT keys and keeps unavailable keys only in TraeCode", async () => {
    renderKeyList(
      list([
        activeKey({ id: 1, enabled: true }),
        activeKey({ id: 2, name: "Disabled", status: "inactive", actionable: false }),
      ]),
    );

    const enabled = await screen.findByTestId("api-key-1");
    expect(within(enabled).getByText("Enabled")).toBeInTheDocument();
    expect(screen.queryByTestId("api-key-2")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("tab", {name: "TraeCode"}));
    const inactive = screen.getByTestId("api-key-2");
    expect(within(inactive).getByRole("button", { name: "Choose TraeCode models" })).toBeDisabled();
  });

  it("hides local Codex write for a key without GPT models", async () => {
    api.apiConfigModels.mockResolvedValue(catalog("grok-3", "gemini-2.5-pro"));
    renderKeyList(list([activeKey({ desktopProvider: "openai" })]));
    await waitFor(() => expect(api.apiConfigModels).toHaveBeenCalledWith(1));
    await waitFor(() => expect(screen.queryByRole("button", {name: "Write to computer"})).not.toBeInTheDocument());
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
  });

  it("keeps just one action on Codex rows and inspection for actionable TraeCode keys", async () => {
    api.apiConfigModels.mockImplementation(async (id) => id === 1 ? catalog("gpt-6") : catalog("gemini-pro"));
    const user = userEvent.setup();
    renderKeyList(list([activeKey(), activeKey({ id: 2, name: "Gemini" }), activeKey({ id: 3, actionable: false })]));
    const codex = await screen.findByTestId("api-key-1");
    expect(within(codex).getAllByRole("button")).toHaveLength(1);
    expect(within(codex).getByRole("button", { name: "Write to computer" })).toBeEnabled();
    expect(screen.queryByTestId("api-key-2")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "TraeCode" }));
    expect(within(screen.getByTestId("api-key-2")).getByRole("button", { name: "Check local configuration" })).toBeEnabled();
    expect(within(screen.getByTestId("api-key-3")).queryByRole("button", { name: "Check local configuration" })).not.toBeInTheDocument();
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
  });

  it("checks local files against this Codex key and retries without writing", async () => {
    const user = userEvent.setup();
    api.apiConfigInspectLocal.mockResolvedValueOnce({
      ...INSPECTION, models: ["old-model"], keySuffix: "9876", keyState: "mismatch",
      codexChecks: { catalog: "missing", effort: "invalid", planEffort: "invalid", currentEffort: null, supportedEfforts: [] },
    });
    renderKeyList(list([activeKey()]));
    const panel = await openCodexWrite(user);
    await user.click(panel.getByRole("button", { name: "Check local configuration" }));
    const dialog = within(screen.getByRole("dialog", { name: "Codex configuration" }));
    expect(await dialog.findByText("old-model")).toBeVisible();
    expect(dialog.getAllByText("Does not match")).toHaveLength(2);
    expect(dialog.getByText("••••9876")).toBeVisible();
    expect(dialog.getByText(WRITE_REPORT.configPath)).toBeVisible();
    expect(dialog.getByText(WRITE_REPORT.authPath)).toBeVisible();
    expect(dialog.getByText("Model catalog")).toBeVisible();
    expect(dialog.getByText("Reasoning effort")).toBeVisible();
    expect(dialog.getByText("Plan mode effort")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByText("••••4321")).toBeVisible();
    expect(dialog.queryByText("Model catalog")).toBeNull();
    expect(dialog.getAllByText("Matches")).toHaveLength(3);
    expect(api.apiConfigInspectLocal.mock.calls).toEqual([[1, "codex"], [1, "codex"]]);
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
  });

  it("returns to the write confirmation before changing a mismatched configuration", async () => {
    const user = userEvent.setup();
    api.apiConfigInspectLocal.mockResolvedValue({ ...INSPECTION, serviceState: "mismatch" });
    renderKeyList(list([activeKey()]));
    const panel = await openCodexWrite(user);
    await user.click(panel.getByRole("button", { name: "Check local configuration" }));
    const dialog = within(screen.getByRole("dialog", { name: "Codex configuration" }));
    expect(await dialog.findByText("Does not match")).toBeVisible();
    await user.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("dialog", { name: "Replace local Codex configuration?" })).toBeVisible();
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
  });

  it("keeps late results from a dismissed check out of another destination and key", async () => {
    const user = userEvent.setup();
    let finish!: (value: InspectionReport) => void;
    api.apiConfigInspectLocal.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    api.apiConfigInspectLocal.mockResolvedValueOnce({
      ...INSPECTION, files: [], models: ["gemini-pro"], modelState: "present", keyState: "unverified",
      source: "lastImport", recordedAtUnix: 1700000000, processes: [{ name: "TraeCode.exe", pid: 4512 }],
    });
    renderKeyList(list([activeKey(), activeKey({ id: 2, name: "Second" })]));
    const first = await screen.findByTestId("api-key-1");
    await user.click(within(first).getByRole("button", { name: "Write to computer" }));
    await user.click(screen.getByRole("button", { name: "Check local configuration" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("tab", { name: "TraeCode" }));
    await user.click(within(screen.getByTestId("api-key-2")).getByRole("button", { name: "Check local configuration" }));
    const dialog = within(screen.getByRole("dialog", { name: "TraeCode configuration" }));
    expect(await dialog.findByText("gemini-pro")).toBeVisible();
    await act(async () => finish(INSPECTION));
    expect(dialog.queryByText("gpt-6.1-sol")).not.toBeInTheDocument();
    expect(dialog.getByText(/Last import for this key/)).toBeVisible();
    expect(dialog.getByText("TraeCode.exe")).toBeVisible();
    expect(dialog.getByText("PID 4512")).toBeVisible();
    expect(dialog.queryByText("In use")).not.toBeInTheDocument();
    expect(api.apiConfigInspectLocal.mock.calls).toEqual([[1, "codex"], [2, "traecode"]]);
  });

  it("recovers from an inspection error and displays the confirmed file lock", async () => {
    const user = userEvent.setup();
    api.apiConfigInspectLocal.mockRejectedValueOnce({ code: "orange_network", message: "raw detail" });
    api.apiConfigInspectLocal.mockResolvedValueOnce({ ...INSPECTION,
      files: [{ path: WRITE_REPORT.authPath, state: "locked" }], processes: [{ name: "Editor.exe", pid: 154 }],
    });
    renderKeyList(list([activeKey()]));
    const panel = await openCodexWrite(user);
    await user.click(panel.getByRole("button", { name: "Check local configuration" }));
    const dialog = within(screen.getByRole("dialog", { name: "Codex configuration" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("could not be reached");
    expect(dialog.queryByText("raw detail")).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: "Check again" }));
    expect(await dialog.findByText("In use")).toBeVisible();
    expect(dialog.getByText("Editor.exe")).toBeVisible();
    expect(dialog.queryByRole("button", { name: "Write to computer" })).not.toBeInTheDocument();
  });

  it("keeps the import details usable when an old record has an out-of-range timestamp", async () => {
    const user = userEvent.setup();
    api.apiConfigInspectLocal.mockResolvedValue({
      ...INSPECTION, source: "lastImport", recordedAtUnix: Number.MAX_SAFE_INTEGER,
    });
    renderKeyList(list([activeKey()]));
    await user.click(screen.getByRole("tab", { name: "TraeCode" }));
    await user.click(screen.getByRole("button", { name: "Check local configuration" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(await dialog.findByText("Last import for this key")).toBeVisible();
    expect(dialog.getByText("gpt-6.1-sol")).toBeVisible();
  });

  it("bounds background discovery and cancels remaining keys when changing tabs", async () => {
    let finish!: (models: ReturnType<typeof catalog>) => void;
    api.apiConfigModels.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
    renderKeyList(list([activeKey(), activeKey({id: 2, name: "Second"})]));
    await waitFor(() => expect(api.apiConfigModels).toHaveBeenCalledTimes(1));
    await userEvent.setup().click(screen.getByRole("tab", {name: "TraeCode"}));
    finish(catalog("gpt-6.1-sol"));
    await waitFor(() => expect(screen.getByRole("tab", {name: "TraeCode"})).toHaveAttribute("aria-selected", "true"));
    expect(api.apiConfigModels).toHaveBeenCalledTimes(1);
  });

  it("keeps one discovery in flight when returning to Codex before a request settles", async () => {
    let finish!: (models: ReturnType<typeof catalog>) => void;
    api.apiConfigModels.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const user = userEvent.setup();
    renderKeyList(list([activeKey()]));
    await waitFor(() => expect(api.apiConfigModels).toHaveBeenCalledTimes(1));
    for (let round = 0; round < 3; round++) {
      await user.click(screen.getByRole("tab", {name: "TraeCode"}));
      await user.click(screen.getByRole("tab", {name: "Codex"}));
    }
    expect(api.apiConfigModels).toHaveBeenCalledTimes(1);
    finish(catalog("gpt-6.1-sol"));
    expect(await screen.findByTestId("api-key-1")).toBeVisible();
    expect(api.apiConfigModels).toHaveBeenCalledTimes(2);
  });

  it("renders an invalid expiry value without crashing the key list", async () => {
    renderKeyList(list([activeKey({ expiresAt: "not-a-date", actionable: false })]));

    await userEvent.setup().click(screen.getByRole("tab", {name: "TraeCode"}));
    expect(screen.getByText("not-a-date")).toBeInTheDocument();
  });

  it("matches verified Codex models, then resets filters before using TraeCode groups and status", async () => {
    const user = userEvent.setup();
    api.apiConfigModels.mockImplementation(async id => id === 1 ? catalog("gpt-5.5", "claude") : catalog("gpt-6"));
    renderKeyList(list([
      activeKey(),
      activeKey({ id: 2, name: "Second", groupName: "Pro", desktopProvider: "openai" }),
      activeKey({ id: 3, name: "Third", groupName: "Pro", status: "expired", actionable: false }),
    ]));
    await screen.findByTestId("api-key-2");
    const search = screen.getByRole("searchbox");
    await user.type(search, "GPT-6");
    expect(screen.queryByTestId("api-key-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("api-key-2")).toBeVisible();
    await user.clear(search);
    await user.type(search, "claude");
    expect(screen.getByText("No matching keys")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "TraeCode" }));
    expect(search).toHaveValue("");
    await user.selectOptions(screen.getByLabelText("Key group"), "Pro");
    await user.selectOptions(screen.getByLabelText("Key status"), "expired");
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(1);
    expect(screen.getByTestId("api-key-3")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(3);
  });

  it("keeps the account sign-out action with the connection controls and outside key rows", async () => {
    const { container } = render(
      <ThemeProvider>
        <I18nProvider>
          <ApiKeyList
            session={SESSION}
            keys={list([activeKey({ id: 1 }), activeKey({ id: 2 })])}
            initialErrorCode={null}
            onKeysChange={vi.fn()}
            onSessionChange={vi.fn()}
            onLogout={vi.fn()}
          />
        </I18nProvider>
      </ThemeProvider>,
    );

    await waitFor(() => expect(container.querySelectorAll(".api-key-actions")).toHaveLength(2));
    expect(container.querySelector(".api-key-list .api-config-logout")).toBeNull();
    expect(container.querySelector(".api-config-connection")).toContainElement(screen.getByRole("button", { name: "Sign out" }));
  });

  it("paginates locally in stable 20-row pages", async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 21 }, (_, index) =>
      activeKey({ id: index + 1, name: `Key ${index + 1}` }),
    );
    renderKeyList(list(items));

    await screen.findByText("Page 1 of 2");
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(20);
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getAllByTestId(/^api-key-/)).toHaveLength(1);
    expect(screen.getByText("Key 21")).toBeInTheDocument();
  });

  it("retains the current list and reports a refresh failure", async () => {
    const user = userEvent.setup();
    api.apiConfigKeys.mockRejectedValue({ code: "orange_network", message: "secret backend text" });
    renderKeyList(list([activeKey()]));

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    expect(screen.getByText("Primary")).toBeInTheDocument();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not be reached. Check the network or proxy.",
    );
    expect(screen.queryByText("secret backend text")).not.toBeInTheDocument();
  });

  it("keeps secure-storage warnings visible after login transitions to the list", () => {
    renderKeyList(list([activeKey()]), {
      session: {
        ...SESSION,
        connection: "interrupted",
        warning: "orange_credential_store",
      },
    });

    expect(screen.getByText("Signed in, but the refresh token could not be saved securely."))
      .toBeInTheDocument();
  });

  it("syncs the connected session after a successful refresh", async () => {
    const user = userEvent.setup();
    const onSessionChange = vi.fn();
    api.apiConfigSession.mockResolvedValue(SESSION);
    renderKeyList(list([activeKey()], true), {
      session: { ...SESSION, connection: "interrupted", warning: "orange_network" },
      onSessionChange,
    });

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(onSessionChange).toHaveBeenCalledWith(SESSION));
  });

  it("returns to sign-in when a refresh reports an expired session", async () => {
    const user = userEvent.setup();
    const onLogout = vi.fn();
    api.apiConfigKeys.mockRejectedValue({
      code: "orange_signed_out",
      message: "backend text that must not be shown",
    });
    renderKeyList(list([activeKey()]), { onLogout });

    await user.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(onLogout).toHaveBeenCalledWith(expect.objectContaining({
      authenticated: false,
      email: "saved@example.com",
    }), "expired"));
  });

  it("shows stale and empty states explicitly", () => {
    const { rerender } = render(
      <ThemeProvider>
        <I18nProvider>
          <ApiKeyList
            session={SESSION}
            keys={list([activeKey()], true)}
            initialErrorCode={null}
            onKeysChange={vi.fn()}
            onSessionChange={vi.fn()}
            onLogout={vi.fn()}
          />
        </I18nProvider>
      </ThemeProvider>,
    );
    expect(screen.getByText("Showing the last available list. Refresh failed.")).toBeInTheDocument();
    expect(screen.getByText("Connection interrupted")).toBeInTheDocument();
    expect(screen.queryByTestId("api-key-1")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Write to computer" })).not.toBeInTheDocument();

    rerender(
      <ThemeProvider>
        <I18nProvider>
          <ApiKeyList
            session={SESSION}
            keys={list([])}
            initialErrorCode={null}
            onKeysChange={vi.fn()}
            onSessionChange={vi.fn()}
            onLogout={vi.fn()}
          />
        </I18nProvider>
      </ThemeProvider>,
    );
    expect(screen.getByText("No API keys available")).toBeInTheDocument();
  });

  it("writes only the recommended GPT model by default without the old quick write or CCS shortcut", async () => {
    const user = userEvent.setup();
    api.apiConfigModels.mockResolvedValue(catalog("gpt-6.3-astra", "gpt-6.1-sol"));
    renderKeyList(list([activeKey()]));
    const dialog = await openCodexWrite(user);
    expect(await dialog.findByRole("combobox")).toHaveValue("gpt-6.3-astra");
    expect(api.apiConfigModels.mock.calls).toEqual([[1], [1]]);
    expect(api.apiConfigInspectLocal).not.toHaveBeenCalled();
    expect(dialog.getByRole("checkbox", { name: "gpt-6.1-sol" })).not.toBeChecked();
    await user.click(dialog.getByRole("checkbox", { name: /If Codex is running/ }));
    await user.click(dialog.getByRole("button", { name: "Back up and replace" }));
    expect(api.apiConfigImportCodex).toHaveBeenCalledWith(1, ["gpt-6.3-astra"], "gpt-6.3-astra");
    expect(api.apiConfigWriteLocal).not.toHaveBeenCalled();
    expect(api.apiConfigImportCcs).not.toHaveBeenCalled();
  });

  it("offers a single Chinese write action, explains reasoning and cancels without changing files", async () => {
    localStorage.setItem("cam.lang", "zh-CN");
    const user = userEvent.setup();
    renderKeyList(list([activeKey()]));
    const row = within(await screen.findByTestId("api-key-1"));
    expect(row.getAllByRole("button")).toHaveLength(1);
    await user.click(row.getByRole("button", { name: "写入本机" }));
    const panel = within(screen.getByRole("dialog", { name: "覆盖本机 Codex 配置？" }));
    expect(await panel.findByText(/支持推理的模型将自动配置可选的思考等级/)).toBeVisible();
    expect(panel.queryByRole("button", { name: "写入本机" })).toBeNull();
    expect(panel.getByRole("button", { name: "备份并覆盖" })).toBeDisabled();
    await user.click(panel.getByRole("button", { name: "取消" }));
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
  });

  it("confirms replacement, writes by ID, then exposes restart and backup path", async () => {
    const user = userEvent.setup();
    api.apiConfigKeys.mockResolvedValue(list([activeKey({ enabled: true })]));
    renderKeyList(list([activeKey()]));

    await user.click(await screen.findByRole("button", { name: "Write to computer" }));
    const dialog = screen.getByRole("dialog", { name: "Replace local Codex configuration?" });
    expect(dialog).toHaveTextContent("config.toml");
    expect(dialog).toHaveTextContent("auth.json");
    expect(dialog).toHaveTextContent("reasoning levels");
    expect(within(dialog).getByRole("button", { name: "Back up and replace" })).toBeDisabled();
    expect(api.apiConfigImportCodex).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("checkbox", { name: /If Codex is running/ }));
    await user.click(within(dialog).getByRole("button", { name: "Back up and replace" }));

    expect(api.apiConfigImportCodex).toHaveBeenCalledWith(1, ["gpt-6.1-sol"], "gpt-6.1-sol");
    expect(await screen.findByRole("button", { name: "Restart Codex" })).toBeVisible();
    expect(screen.getByText(WRITE_REPORT.backupDir!)).toBeVisible();
    screen.getByRole("tab", { name: "Codex" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "TraeCode", selected: true })).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Restart Codex" })).not.toBeInTheDocument();
    await user.keyboard("{Home}");
    expect(screen.getByRole("button", { name: "Restart Codex" })).toBeVisible();
  });

  it.each([
    ["failed_before_mutation", "The local Codex files could not be updated."],
    ["restored", "The write failed. The original files were restored and verified."],
    ["recovery_required", "Automatic recovery failed. Restore the files from this backup."],
  ] as const)("reports the %s write outcome with its backup", async (outcome, message) => {
    const user = userEvent.setup();
    api.apiConfigImportCodex.mockResolvedValue({
      ...WRITE_REPORT,
      outcome,
      writeVerified: false,
      rollbackVerified: outcome === "restored",
      errorCode: outcome === "failed_before_mutation" ? "provider_backup_failed" : "provider_io",
    });
    renderKeyList(list([activeKey()]));

    await confirmWrite(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(screen.getByText(WRITE_REPORT.backupDir!)).toBeVisible();
    if (outcome === "recovery_required") {
      expect(screen.queryByRole("button", { name: "Restart Codex" })).not.toBeInTheDocument();
    } else {
      expect(screen.getByRole("button", { name: "Restart Codex" })).toBeVisible();
    }
  });

  it("does not offer restart when a restored report lacks rollback verification", async () => {
    const user = userEvent.setup();
    api.apiConfigImportCodex.mockResolvedValue({
      ...WRITE_REPORT,
      outcome: "restored",
      writeVerified: false,
      rollbackVerified: false,
      errorCode: "provider_io",
    });
    renderKeyList(list([activeKey()]));

    await confirmWrite(user);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restart Codex" })).not.toBeInTheDocument();
  });

  it("does not offer restart after a failed write when Codex was already stopped", async () => {
    const user = userEvent.setup();
    api.apiConfigImportCodex.mockResolvedValue({
      ...WRITE_REPORT,
      outcome: "failed_before_mutation",
      codexWasRunning: false,
      writeVerified: false,
      errorCode: "provider_unsafe_destination",
    });
    renderKeyList(list([activeKey()]));

    await confirmWrite(user);

    expect(await screen.findByRole("alert")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Restart Codex" })).not.toBeInTheDocument();
  });

  it("keeps restart available after a failed attempt", async () => {
    const user = userEvent.setup();
    api.apiConfigRestartCodex
      .mockRejectedValueOnce({ code: "internal_error", message: "no" })
      .mockResolvedValueOnce(undefined);
    renderKeyList(list([activeKey()]));
    await confirmWrite(user);
    const restart = await screen.findByRole("button", { name: "Restart Codex" });

    await user.click(restart);
    expect(await screen.findByText("Codex could not be restarted. Try again.")).toBeInTheDocument();
    expect(restart).toBeEnabled();
    await user.click(restart);
    expect(api.apiConfigRestartCodex).toHaveBeenCalledTimes(2);
  });
});
