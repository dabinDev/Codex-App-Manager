import { useCallback, useEffect, useId, useState } from "react";

import { errorCode, managerApi } from "../../../services/managerApi";
import type { ApiConfigBackupSummary } from "../../../shared/types";
import { Icon } from "../../icons";
import { Sheet } from "../../Sheet";
import { useI18n } from "../../i18n";
import { apiConfigErrorText } from "./errors";

function formatDate(value: number, lang: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime())
    ? new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(date)
    : "—";
}

export function ConfigHistorySheet({ onClose, onRestored }: {
  onClose: () => void;
  onRestored: () => void;
}) {
  const { t, lang } = useI18n();
  const title = useId();
  const [items, setItems] = useState<ApiConfigBackupSummary[] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);

  const load = useCallback(() => {
    setItems(null);
    setFailure(null);
    void managerApi.apiConfigBackups().then(setItems, (cause) => setFailure(errorCode(cause) ?? "unknown"));
  }, []);

  useEffect(load, [load]);

  const restore = async (item: ApiConfigBackupSummary) => {
    if (restoring || !window.confirm(t("config.historyConfirm"))) return;
    setRestoring(item.backupDir);
    setFailure(null);
    setRestored(false);
    try {
      const report = await managerApi.apiConfigRestore(item.backupDir);
      setRestartNeeded((needed) => needed || report.codexWasRunning);
      setRestored(true);
      onRestored();
    } catch (cause) {
      const code = errorCode(cause) ?? "unknown";
      const runningSuffix = "_codex_running";
      const wasRunning = code.endsWith(runningSuffix);
      const baseCode = wasRunning ? code.slice(0, -runningSuffix.length) : code;
      if (baseCode === "provider_recovery_required") {
        setRestartNeeded(false);
      } else {
        setRestartNeeded((needed) => needed || wasRunning);
      }
      setFailure(baseCode);
    } finally {
      setRestoring(null);
    }
  };

  const restart = async () => {
    if (restarting) return;
    setRestarting(true);
    setRestartFailed(false);
    try {
      await managerApi.apiConfigRestartCodex();
      setRestartNeeded(false);
    } catch {
      setRestartFailed(true);
    } finally {
      setRestarting(false);
    }
  };

  return (
    <Sheet open onDismiss={restoring ? () => undefined : onClose} dismissable={!restoring} labelledBy={title} centeredInExpanded>
      <div className="api-model-sheet config-history-sheet">
        <header className="api-model-sheet-heading">
          <Icon name="archive" />
          <div><h3 id={title}>{t("config.history")}</h3><p>{t("config.historyIntro")}</p></div>
        </header>
        {failure && <div className="banner err" role="alert"><Icon name="alert" />{apiConfigErrorText(failure, t)}</div>}
        {(restored || restartNeeded) && <div className="config-history-result">
          {restored ? <div className="banner ok" role="status"><Icon name="check" />{t("config.historyRestored")}</div> : null}
          {restartNeeded ? <button className="btn primary" type="button" onClick={() => void restart()} disabled={restarting}>
            <Icon name={restarting ? "loader" : "play"} />{t(restarting ? "config.restarting" : "config.restart")}
          </button> : null}
          {restartFailed ? <div className="banner err" role="alert"><Icon name="alert" />{t("config.restartFailed")}</div> : null}
        </div>}
        {items == null && !failure ? <div className="api-model-state" role="status"><Icon name="loader" />{t("config.historyLoading")}</div> : null}
        {items && items.length === 0 && <div className="api-model-state empty"><Icon name="archive" /><span>{t("config.historyEmpty")}</span></div>}
        {items && items.length > 0 && <div className="api-model-list config-history-list" role="list">
          {items.map((item) => <div className="api-model-row config-history-row" role="listitem" key={item.backupDir}>
            <div><strong>{formatDate(item.createdAtUnixMs, lang)}</strong><small>{item.files.filter((file) => file.existed).map((file) => file.name).join(" · ")}</small></div>
            <button className="btn primary" type="button" disabled={restoring != null} onClick={() => void restore(item)}>
              <Icon name={restoring === item.backupDir ? "loader" : "download"} />
              {t(restoring === item.backupDir ? "config.historyRestoring" : "config.historyRestore")}
            </button>
          </div>)}
        </div>}
        <div className="sheet-actions">
          <button className="btn ghost" type="button" onClick={load} disabled={restoring != null}>{t("config.inspectAgain")}</button>
          <button className="btn primary" type="button" data-sheet-dismiss onClick={onClose} disabled={restoring != null}>{t("config.inspectClose")}</button>
        </div>
      </div>
    </Sheet>
  );
}
