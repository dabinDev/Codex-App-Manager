import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { I18nProvider } from "../../i18n";
import { ApiLoginForm } from "./ApiLoginForm";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderLogin(
  overrides: Partial<React.ComponentProps<typeof ApiLoginForm>> = {},
) {
  const props: React.ComponentProps<typeof ApiLoginForm> = {
    email: "saved@example.com",
    errorCode: null,
    warning: null,
    onLogin: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(
    <I18nProvider>
      <ApiLoginForm {...props} />
    </I18nProvider>,
  );
  return props;
}

describe("ApiLoginForm", () => {
  beforeEach(() => {
    localStorage.setItem("cam.lang", "en");
  });

  it("prefills email, never prefills password, and submits the remember preference", async () => {
    const user = userEvent.setup();
    const onLogin = vi.fn().mockResolvedValue(undefined);
    renderLogin({ onLogin });

    expect(screen.getByLabelText("Email")).toHaveValue("saved@example.com");
    expect(screen.getByLabelText("Password")).toHaveValue("");
    await user.type(screen.getByLabelText("Password"), "pw");
    await user.click(screen.getByRole("checkbox", { name: "Remember sign-in" }));
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(onLogin).toHaveBeenCalledWith("saved@example.com", "pw", true);
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("submits with Enter and toggles password visibility accessibly", async () => {
    const user = userEvent.setup();
    const onLogin = vi.fn().mockResolvedValue(undefined);
    renderLogin({ onLogin });
    const password = screen.getByLabelText("Password");

    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(password).toHaveAttribute("type", "text");
    await user.type(password, "pw{Enter}");

    expect(onLogin).toHaveBeenCalledWith("saved@example.com", "pw", false);
  });

  it("submits the current WebView values when a saved password is replaced without input events", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.type(password, "previous");
    // Password managers can update a field directly without notifying React.
    password.value = " new password ";
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(onLogin).toHaveBeenCalledWith("saved@example.com", " new password ", false);
    expect(password).toHaveValue("");
  });

  it("keeps the autofilled account and password together when toggling visibility", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.type(password, "previous");
    email.value = "other@example.com";
    password.value = "replacement";
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(email).toHaveValue("other@example.com");
    expect(password).toHaveValue("replacement");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
  });

  it("does not leave a completed pair pending after a password-only notification", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    const password = screen.getByLabelText("Password");
    email.value = "other@example.com";
    fireEvent.change(password, { target: { value: "replacement" } });
    fireEvent.change(email, { target: { value: "third@example.com" } });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(password).toHaveValue("");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it.each(["input", "change", "insertText", "focus", "focusAfterValue", "delayed"] as const)(
    "accepts autofill when the password is filled before the email %s event",
    async (event) => {
      const user = userEvent.setup();
      const { onLogin } = renderLogin();
      const email = screen.getByLabelText<HTMLInputElement>("Email");
      const password = screen.getByLabelText<HTMLInputElement>("Password");
      await user.click(event.startsWith("focus") ? password : email);
      const fill = (input: HTMLInputElement, value: string) => {
        if (event === "change") fireEvent.change(input, { target: { value } });
        else fireEvent.input(input, { target: { value }, inputType: event === "insertText" ? event : undefined });
      };
      fill(password, "replacement");
      if (event === "focusAfterValue") email.value = "other@example.com";
      if (event.startsWith("focus")) email.focus();
      if (event === "delayed") await new Promise((resolve) => window.setTimeout(resolve, 0));
      else await Promise.resolve();
      fill(email, "other@example.com");
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
    },
  );

  it("accepts a password silently autofilled just before the email change event", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    password.value = "replacement";
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "other@example.com" } });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
  });

  it.each(["silent", "insertReplacementText", "change"])(
    "requires a fresh password after replacing just the email (%s)",
    async (mode) => {
      const user = userEvent.setup();
      const onLogin = vi.fn(async () => {});
      renderLogin({ onLogin });
      const email = screen.getByLabelText<HTMLInputElement>("Email");
      const password = screen.getByLabelText<HTMLInputElement>("Password");
      if (mode === "change") fireEvent.change(password, { target: { value: "previous" } });
      else await user.type(password, "previous");
      await user.click(screen.getByRole("button", { name: "Show password" }));
      if (mode === "silent") {
        email.value = "other@example.com";
      } else if (mode === "change") {
        fireEvent.change(email, { target: { value: "other@example.com" } });
      } else {
        fireEvent.input(email, { target: { value: "other@example.com" }, inputType: mode });
      }
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(onLogin.mock.calls.length).toBe(0);
      expect(password).toHaveAttribute("type", "password");
      expect(password).toHaveValue("");
      await user.type(password, "replacement{Enter}");
      expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
    },
  );

  it("does not reuse the previous account's password after manually changing email", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText("Password");
    await user.type(password, "previous");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    await user.clear(screen.getByLabelText("Email"));
    await user.type(screen.getByLabelText("Email"), "other@example.com");
    expect(password).toHaveValue("");
    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).not.toHaveBeenCalled();
  });

  it.each(["change", "insertReplacementText"])(
    "blocks a silent account switch directly after password autofill (%s)",
    async (mode) => {
      const user = userEvent.setup();
      const { onLogin } = renderLogin();
      const email = screen.getByLabelText<HTMLInputElement>("Email");
      const password = screen.getByLabelText<HTMLInputElement>("Password");
      if (mode === "change") fireEvent.change(password, { target: { value: "previous" } });
      else fireEvent.input(password, { target: { value: "previous" }, inputType: mode });
      email.value = "other@example.com";
      await user.click(screen.getByRole("button", { name: "Sign in" }));
      expect(onLogin).not.toHaveBeenCalled();
      expect(password).toHaveValue("");
    },
  );

  it("clears a silently filled password when the saved email is edited", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const email = screen.getByLabelText("Email");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    password.value = "silently filled";
    await user.clear(email);
    await user.type(email, "other@example.com{Enter}");
    expect(password).toHaveValue("");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("requires confirmation of an unobserved password after a silent saved account change", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    password.value = "saved password";
    screen.getByLabelText<HTMLInputElement>("Email").value = "other@example.com";
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).not.toHaveBeenCalled();
    expect(password).toHaveValue("");
    await user.type(password, "replacement{Enter}");
    expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
  });

  it("clears a password filled while the email is focused before a context menu cut", async () => {
    const user = userEvent.setup();
    renderLogin();
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.click(email);
    await user.keyboard("{Control>}a{/Control}");
    password.value = "silently filled";
    await user.cut();
    expect(email).toHaveValue("");
    expect(password).toHaveValue("");
  });

  it("accepts the password before the first email on a fresh form", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.type(screen.getByLabelText("Email"), "firsx{Backspace}t@examle.com{ArrowLeft>6}p{Enter}");
    expect(onLogin).toHaveBeenCalledWith("first@example.com", "first password", false);
  });

  it("hides the new password when autofill changes an account with a revealed password", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.type(password, "previous");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    password.value = "replacement";
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "other@example.com" } });
    expect(password).toHaveAttribute("type", "password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("other@example.com", "replacement", false);
  });

  it("clears a password-first entry if the first email is replaced without blur", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const password = screen.getByLabelText("Password");
    await user.type(password, "first password");
    await user.type(screen.getByLabelText("Email"), "first@example.com");
    await user.keyboard("{Control>}a{/Control}fred@example.com{Enter}");
    expect(password).toHaveValue("");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("checks a silent account change before Enter on the first email", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.type(email, "first@example.com");
    email.value = "other@example.com";
    await user.keyboard("{Enter}");
    expect(onLogin).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it.each(["insertText", "insertCompositionText"])("rejects whole-account replacement via %s", async (inputType) => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    const password = screen.getByLabelText("Password");
    await user.type(password, "first password");
    await user.type(email, "alice@example.com");
    fireEvent.input(email, { target: { value: "brian@example.com" }, inputType });
    await user.keyboard("{Enter}");
    expect(password).toHaveValue("");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it.each(["paired", "delayed"])("binds the first %s autofill before a one-character email edit", async (mode) => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    const password = screen.getByLabelText("Password");
    await user.click(email);
    fireEvent.change(password, { target: { value: "saved password" } });
    if (mode === "delayed") {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
      fireEvent.input(email, { target: { value: "alice1@example.com" }, inputType: "insertReplacementText" });
    } else {
      fireEvent.change(email, { target: { value: "alice1@example.com" } });
    }
    fireEvent.input(email, { target: { value: "alice2@example.com" }, inputType: "insertText" });
    await user.keyboard("{Enter}");
    expect(password).toHaveValue("");
    expect(onLogin).not.toHaveBeenCalled();
  });

  it("distinguishes pasting an entire longer address from typing the first email", async () => {
    const user = userEvent.setup();
    renderLogin({ email: null });
    const password = screen.getByLabelText("Password");
    await user.type(password, "first password");
    await user.type(screen.getByLabelText("Email"), "first@example.com");
    await user.keyboard("{Control>}a{/Control}");
    await user.paste("first@example.com.cn");
    expect(password).toHaveValue("");
  });

  it("keeps the password while finishing an initially pasted address", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.click(screen.getByLabelText("Email"));
    await user.paste("first@");
    await user.keyboard("example.com{Enter}");
    expect(onLogin).toHaveBeenCalledWith("first@example.com", "first password", false);
  });

  it.each(["deleteWordBackward", "insertText"])("allows correcting a selected domain via %s", async (inputType) => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.type(email, "first@exmaple");
    const data = inputType === "insertText" ? "e" : "";
    fireEvent.input(email, { target: { value: `first@${data}` }, inputType, data });
    expect(screen.getByLabelText("Password")).toHaveValue("first password");
    fireEvent.input(email, { target: { value: "first@example.com" }, inputType: "insertText" });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("first@example.com", "first password", false);
  });

  it("keeps the password during IME updates to the initial email domain", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.type(email, "first@e");
    for (const value of ["first@ex", "first@example", "first@example.com"]) {
      fireEvent.input(email, { target: { value }, inputType: "insertCompositionText", isComposing: true });
    }
    await user.keyboard("{Enter}");
    expect(onLogin).toHaveBeenCalledWith("first@example.com", "first password", false);
  });

  it("allows undoing and redoing a correction to the first email", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({ email: null });
    const email = screen.getByLabelText<HTMLInputElement>("Email");
    await user.type(screen.getByLabelText("Password"), "first password");
    await user.type(email, "first@example.com");
    fireEvent.input(email, { target: { value: "first@example.org" }, inputType: "historyUndo" });
    fireEvent.input(email, { target: { value: "first@example.com" }, inputType: "historyRedo" });
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("first@example.com", "first password", false);
  });

  it("clears the previous password before typing after a silent account switch", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin();
    const password = screen.getByLabelText("Password");
    await user.type(password, "previous");
    screen.getByLabelText<HTMLInputElement>("Email").value = "other@example.com";
    await user.keyboard("new{Enter}");
    expect(onLogin).toHaveBeenCalledWith("other@example.com", "new", false);
  });

  it("dismisses the old credentials error while entering a replacement password", async () => {
    const user = userEvent.setup();
    const { onLogin } = renderLogin({
      errorCode: "orange_invalid_credentials",
      warning: "orange_signed_out",
    });
    expect(screen.getByRole("alert")).toHaveTextContent("The email or password is incorrect.");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Password"), "new");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onLogin).toHaveBeenCalledWith("saved@example.com", "new", false);
  });

  it("locks duplicate submissions while a login is running", async () => {
    const user = userEvent.setup();
    const login = deferred<void>();
    const onLogin = vi.fn().mockReturnValue(login.promise);
    renderLogin({ onLogin });
    await user.type(screen.getByLabelText("Password"), "pw");

    const submit = screen.getByRole("button", { name: "Sign in" });
    await user.click(submit);
    expect(screen.getByRole("button", { name: "Signing in…" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Signing in…" }));
    expect(onLogin).toHaveBeenCalledOnce();

    login.resolve();
  });

  it("shows two-step verification separately from invalid credentials", () => {
    const { rerender } = render(
      <I18nProvider>
        <ApiLoginForm
          email={null}
          errorCode="orange_2fa_unsupported"
          warning={null}
          onLogin={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Two-step verification is not supported in this version.",
    );

    rerender(
      <I18nProvider>
        <ApiLoginForm
          email={null}
          errorCode="orange_invalid_credentials"
          warning={null}
          onLogin={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The email or password is incorrect.",
    );
  });

  it("localizes secure-store and desktop-only warnings", () => {
    const { rerender } = render(
      <I18nProvider>
        <ApiLoginForm
          email={null}
          errorCode="desktop_required"
          warning="orange_credential_store"
          onLogin={vi.fn()}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Open the desktop app to use API configuration.",
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Signed in, but the refresh token could not be saved securely.",
    );

    rerender(
      <I18nProvider>
        <ApiLoginForm
          email={null}
          errorCode={null}
          warning="orange_refresh_unavailable"
          onLogin={vi.fn()}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Signed in, but the refresh token could not be saved securely.",
    );
  });
});
