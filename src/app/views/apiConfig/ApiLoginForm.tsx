import { useEffect, useRef, useState, type FormEvent } from "react";
import { LockKeyhole, Mail } from "lucide-react";

import { BRAND_LOGO_DARK, BRAND_LOGO_LIGHT } from "../../brand";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { apiConfigErrorText, apiConfigWarningText } from "./errors";

function partialEdit(before: string, after: string) {
  let start = 0;
  while (start < before.length && before[start] === after[start]) start++;
  // Keyboard edits can insert or delete a whole word, including in the
  // middle of the address. A single-character correction can do both.
  const delta = before.length - after.length;
  if (delta === 0) return before.slice(start + 1) === after.slice(start + 1);
  return before.slice(start + Math.max(delta, 0)) === after.slice(start + Math.max(-delta, 0));
}

export function ApiLoginForm({
  email,
  errorCode,
  warning,
  onLogin,
}: {
  email: string | null;
  errorCode: string | null;
  warning: string | null;
  onLogin: (email: string, password: string, remember: boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const emailInput = useRef<HTMLInputElement>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const entered = useRef({ email: email?.trim() ?? "", password: "", firstEmail: false });
  const pendingAutofill = useRef(false);
  const [editing, setEditing] = useState(false);
  const [remember, setRemember] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const staleError = editing && (errorCode === "orange_invalid_credentials" || errorCode === "orange_signed_out");
  const error = staleError ? null : apiConfigErrorText(errorCode, t);
  const staleWarning = warning === errorCode || (warning === "orange_signed_out" && (editing || errorCode || busy));
  const warningText = staleWarning ? null : apiConfigWarningText(warning, t);

  useEffect(() => () => {
    entered.current.password = "";
  }, []);

  // WebView may replace either field without notifying React. A password
  // observed for one account must not follow an edit to another account.
  const checkAccount = (action: "check" | "before" | "edit" | "history" | "replace" | "password" = "check", inserted?: string | null) => {
    const paired = pendingAutofill.current && (action === "edit" || action === "replace") &&
      emailInput.current?.validity.valid;
    pendingAutofill.current = false;
    const previous = entered.current;
    const account = emailInput.current?.value.trim() ?? "";
    const password = passwordInput.current;
    if (!password) return false;
    // Allow typing and correcting the initial address until blur. A paste,
    // clear or full replacement is a new account, even before blur.
    const partialInsertion = inserted
      ? inserted.trim() !== account && account.includes(inserted)
      : partialEdit(previous.email, account);
    const correcting = previous.firstEmail && account !== "" && (
      action === "history" || (action === "edit" && partialInsertion) ||
      (action === "replace" && account.startsWith(previous.email) && !/@.+/.test(previous.email))
    );
    const changedAccount = previous.email && previous.email !== account && !correcting;
    if (changedAccount) setShowPassword(false);
    // Without an observed password or a field event, a silent change of
    // account cannot be distinguished from reuse of the saved password.
    const unobserved = !previous.password && (action === "check" || action === "before");
    if (!paired && changedAccount && password.value && (unobserved || previous.password === password.value)) {
      password.value = "";
      setEditing(true);
      entered.current = { email: account, password: "", firstEmail: false };
      return true;
    }
    const filledAddress = emailInput.current?.validity.valid &&
      (action === "replace" || (!previous.email && account.length > 1));
    const firstEmail = !!password.value && (!account ||
      (previous.firstEmail && !paired && !filledAddress && !changedAccount && action !== "check"));
    entered.current = { email: account, password: password.value, firstEmail };
    return false;
  };

  const editEmail = (event: FormEvent<HTMLInputElement>) => {
    setEditing(true);
    const { data, isComposing, inputType } = event.nativeEvent as InputEvent;
    const history = inputType === "historyUndo" || inputType === "historyRedo";
    const typing = isComposing || inputType?.includes("Composition") ||
      inputType === "insertText" || inputType?.startsWith("delete");
    checkAccount(history ? "history" : typing ? "edit" : "replace", data);
  };

  const editPassword = (event: FormEvent<HTMLInputElement>) => {
    setEditing(true);
    if (event.currentTarget.value === entered.current.password) return;
    const accountChanged = entered.current.email !== emailInput.current?.value.trim();
    checkAccount("password");
    // Autofill can span multiple tasks. Manual edits, visibility changes
    // and submission end the pending pair, not an arbitrary timeout.
    const { inputType, data } = event.nativeEvent as InputEvent;
    pendingAutofill.current = !accountChanged && !!event.currentTarget.value && (!inputType ||
      inputType === "insertReplacementText" || (inputType === "insertText" && data?.length !== 1));
  };

  const checkFocus = () => {
    // Focus can move between the two DOM updates and their input events.
    if (!pendingAutofill.current) checkAccount();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const username = emailInput.current;
    const password = passwordInput.current;
    if (busy || !username || !password) return;
    if (checkAccount()) {
      password.focus();
      password.reportValidity();
      return;
    }
    entered.current.password = "";
    setBusy(true);
    setEditing(false);
    try {
      await onLogin(username.value.trim(), password.value, remember);
    } catch {
      // The owner maps the stable command code to localized copy.
    } finally {
      password.value = "";
      setShowPassword(false);
      setBusy(false);
    }
  };

  return (
    <section className="api-config-login" aria-labelledby="api-config-login-title">
      <div className="api-config-login-heading">
        <span className="api-config-login-mark" aria-hidden="true">
          <img className="api-login-brand-light" src={BRAND_LOGO_LIGHT} alt="" draggable={false} />
          <img className="api-login-brand-dark" src={BRAND_LOGO_DARK} alt="" draggable={false} />
        </span>
        <div>
          <h1 id="api-config-login-title">{t("config.login")}</h1>
          <p>{t("config.service")}</p>
        </div>
      </div>

      <form className="api-config-login-form" onSubmit={(event) => void submit(event)}>
        {error ? (
          <div className="banner err" role="alert">
            <Icon name="alert" />
            <span>{error}</span>
          </div>
        ) : null}
        {warningText ? (
          <div className="banner warn" role="status">
            <Icon name="shield" />
            <span>{warningText}</span>
          </div>
        ) : null}
        <label className="api-config-field">
          <span>{t("config.email")}</span>
          <span className="api-config-input">
            <Mail aria-hidden="true" />
            <input
              className="input"
              type="email"
              name="email"
              autoComplete="username"
              ref={emailInput}
              defaultValue={email ?? ""}
              onFocus={checkFocus}
              onPointerDown={() => checkAccount("before")}
              onBeforeInput={() => checkAccount("before")}
              onKeyDown={() => checkAccount("before")}
              onPaste={() => checkAccount("before")}
              onCut={() => checkAccount("before")}
              onDrop={() => checkAccount("before")}
              onBlur={checkFocus}
              onInput={editEmail}
              onChange={(event) => { if (event.nativeEvent.type === "change") editEmail(event); }}
              disabled={busy}
              required
            />
          </span>
        </label>
        <div className="api-config-field">
          <label htmlFor="api-login-password">{t("config.password")}</label>
          <span className="api-config-input api-config-password">
            <LockKeyhole aria-hidden="true" />
            <input
              className="input"
              id="api-login-password"
              name="password"
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              ref={passwordInput}
              onFocus={checkFocus}
              onKeyDown={() => checkAccount()}
              onBeforeInput={() => checkAccount()}
              onPaste={() => checkAccount()}
              onCut={() => checkAccount()}
              onDrop={() => checkAccount()}
              onInput={editPassword}
              onChange={(event) => { if (event.nativeEvent.type === "change") editPassword(event); }}
              disabled={busy}
              required
            />
            <button
              className="api-config-password-toggle"
              type="button"
              aria-label={t(showPassword ? "config.hidePassword" : "config.showPassword")}
              title={t(showPassword ? "config.hidePassword" : "config.showPassword")}
              onClick={() => {
                if (!checkAccount()) setShowPassword(!showPassword);
              }}
              disabled={busy}
            >
              <Icon name={showPassword ? "eyeOff" : "eye"} />
            </button>
          </span>
        </div>
        <label className="api-config-remember">
          <input
            type="checkbox"
            checked={remember}
            onChange={(event) => setRemember(event.currentTarget.checked)}
            disabled={busy}
          />
          <span>{t("config.remember")}</span>
        </label>
        <button className="btn primary api-config-login-submit" type="submit" disabled={busy}>
          <Icon name={busy ? "loader" : "chevron"} />
          {t(busy ? "config.loggingIn" : "config.login")}
        </button>
      </form>
    </section>
  );
}
