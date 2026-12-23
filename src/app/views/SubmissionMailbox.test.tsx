import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { SubmissionMailbox } from "./SubmissionMailbox";

const invoke = vi.hoisted(() => vi.fn<typeof import("@tauri-apps/api/core").invoke>());
vi.mock("@tauri-apps/api/core", async (actual) => ({ ...await actual<typeof import("@tauri-apps/api/core")>(), invoke }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(invoke).mockResolvedValue(null);
  localStorage.setItem("cam.lang", "zh-CN");
});

it("fills provider settings by address and preserves a manually entered host", async () => {
  const user = userEvent.setup();
  render(<I18nProvider><SubmissionMailbox /></I18nProvider>);
  const email = await screen.findByLabelText("邮箱地址");
  await user.type(email, "writer@163.com");
  const host = screen.getByLabelText("SMTP 主机");
  expect(host).toHaveValue("smtp.163.com");
  expect(screen.getByLabelText("SMTP 登录名")).toHaveValue("writer@163.com");
  await user.clear(email);
  await user.type(email, "writer@company.test");
  expect(host).toHaveValue("");
  await user.type(host, "relay.company.test");
  await user.clear(email);
  await user.type(email, "writer@qq.com");
  expect(host).toHaveValue("relay.company.test");
});

it.each([
  ["邮箱地址", "writer@qq.com"],
  ["服务商预设", "qq.com"],
  ["SMTP 登录名", "writer2@163.com"],
  ["SMTP 主机", "relay.example.test"],
  ["端口", "587"],
  ["连接加密", "starttls"],
])("clears unsaved credentials when %s changes and prevents saving until re-entry", async (field, value) => {
  const user = userEvent.setup();
  render(<I18nProvider><SubmissionMailbox /></I18nProvider>);
  const secret = screen.getByLabelText("SMTP 授权码");
  await waitFor(() => expect(secret).toBeEnabled());
  fireEvent.change(screen.getByLabelText("邮箱地址"), { target: { value: "writer@163.com" } });
  fireEvent.change(secret, { target: { value: "fixture-only" } });
  fireEvent.change(screen.getByLabelText(field), { target: { value } });
  expect(secret).toHaveValue("");
  expect(secret).toBeRequired();
  if (field === "邮箱地址") expect(screen.getByLabelText("SMTP 主机")).toHaveValue("smtp.qq.com");
  await user.click(screen.getByRole("button", { name: "保存邮箱" }));
  expect(invoke).not.toHaveBeenCalledWith("submission_mailbox_save", expect.anything());
});

it("preserves unsaved credentials across sender display and rate changes", async () => {
  render(<I18nProvider><SubmissionMailbox /></I18nProvider>);
  const secret = screen.getByLabelText("SMTP 授权码");
  await waitFor(() => expect(secret).toBeEnabled());
  fireEvent.change(secret, { target: { value: "fixture-only" } });
  fireEvent.change(screen.getByLabelText("发件人署名"), { target: { value: "pen name" } });
  fireEvent.change(screen.getByLabelText("逐封投递间隔（秒）"), { target: { value: "3" } });
  expect(secret).toHaveValue("fixture-only");
});

it("sends a test only after confirmation and binds it to the saved mailbox", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => cmd === "submission_mailbox_get" ? {
    email: "author@example.test", fromName: "Writer", host: "smtp.example.test", port: 465,
    username: "author@example.test", security: "tls", intervalSeconds: 3,
  } : null);
  const user = userEvent.setup();
  render(<I18nProvider><SubmissionMailbox /></I18nProvider>);
  await user.click(await screen.findByRole("button", { name: "给自己发测试邮件" }));
  expect(screen.getByText(/将发送一封测试邮件到 author@example.test/)).toBeVisible();
  expect(invoke).not.toHaveBeenCalledWith("submission_mailbox_send_self_test", expect.anything());
  await user.click(screen.getByRole("button", { name: "确认试发" }));
  expect(invoke).toHaveBeenCalledWith("submission_mailbox_send_self_test", { expectedSender: "author@example.test" });
});
