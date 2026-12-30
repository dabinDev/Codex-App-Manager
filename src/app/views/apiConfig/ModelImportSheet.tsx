import { useEffect, useId, useMemo, useRef, useState } from "react";

import { errorCode, managerApi, MAX_API_CONFIG_MODELS } from "../../../services/managerApi";
import type {
  ApiConfigDestination,
  ApiConfigKey,
  CodexModelImportReport,
  DesktopModelCatalog,
  TraeCodeImportReport,
  TraeCodeProbe,
  WorkBuddyImportReport,
} from "../../../shared/types";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { Sheet } from "../../Sheet";
import { ConfigInspectionSheet } from "./ConfigInspectionSheet";
import { DestinationIcon } from "./DestinationIcon";
import { apiConfigErrorText } from "./errors";

const MODEL_PAGE_SIZE = 100;
const MODEL_TITLES = {
  codex: "config.confirm.title",
  traecode: "config.modelsTitleTraeCode",
  workbuddy: "config.modelsTitleWorkBuddy",
} as const;

function isMediaGroupName(groupName: string): boolean {
  const name = groupName.trim().toLowerCase();
  if (["生图", "生圖", "绘图", "音频", "语音", "image", "audio", "nano-banana"].includes(name)) return true;
  if (/(?:视频|視頻|影片|視訊|video|sora|veo|seedance|minimax-h3)/i.test(name)) return true;
  if (/(?:图片模型|图片专用|生图模型|生图专用|绘图模型|绘图专用|音频模型|音频专用|语音模型|语音专用|image[- ]only|audio[- ]only)/i.test(name)) return true;
  return /gpt[-\s]+image(?:[-\s]|$)/i.test(name);
}

export function supportsModelImport(key: ApiConfigKey, destination: ApiConfigDestination): boolean {
  const { desktopProvider, groupName } = key;
  if (desktopProvider === "media" || isMediaGroupName(groupName)) return false;
  if (destination === "workbuddy") return true;
  if (destination === "traecode") return desktopProvider !== "other";
  // Older clients did not tag providers. Only identify an explicit GPT group on those lists.
  return desktopProvider === "openai" || (desktopProvider === undefined && /gpt|openai/i.test(groupName));
}

export function isGptModel(model: string) {
  return model.toLowerCase().startsWith("gpt-");
}

// Codex writes the text-model catalog. Image, video, audio and other
// specialized GPT endpoints may share the GPT prefix, but they cannot be
// selected as a Codex chat model and should never appear in its picker.
export function isCodexTextModel(model: string) {
  if (!isGptModel(model)) return false;
  const tokens = model.toLowerCase().split(/[-_.:/+]+/u);
  return !tokens.some((token) => [
    "image", "images", "imagine", "video", "audio", "realtime", "live",
    "tts", "stt", "speech", "transcribe", "transcription", "whisper",
    "music", "embed", "embedding", "embeddings", "reranker", "rerank",
    "moderation", "reserve", "search", "auto", "review", "computer",
    "deepresearch", "research", "previewonly", "nativeaudio",
  ].includes(token));
}

function WorkBuddyReview({ apiKey, models, onEdit, onReload, onClose }: {
  apiKey: ApiConfigKey;
  models: string[];
  onEdit: () => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const title = useId();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [report, setReport] = useState<WorkBuddyImportReport | null>(null);
  const submit = async () => {
    if (pending || !models.length || report) return;
    setPending(true);
    setFailure(null);
    try {
      setReport(await managerApi.apiConfigImportWorkBuddy(apiKey.id, models));
    } catch (cause) {
      setFailure(errorCode(cause) ?? "unknown");
    } finally {
      setPending(false);
    }
  };

  return (
    <Sheet open onDismiss={onClose} dismissable={!pending} labelledBy={title} centeredInExpanded>
      <div className="api-model-sheet">
        <header className="api-model-sheet-heading">
          <DestinationIcon destination="workbuddy" />
          <div>
            <h3 id={title}>{t("config.modelsTitleWorkBuddy")}</h3>
            <p>{apiKey.name} · <bdi>{apiKey.maskedKey}</bdi></p>
          </div>
        </header>
        {report ? (
          <div className="api-model-result committed" role="status">
            <strong>{t("config.workBuddyCommitted", {
              added: report.addedCount, updated: report.updatedCount, unchanged: report.unchangedCount,
            })}</strong>
            <span>{t("config.workBuddyHint")}</span>
          </div>
        ) : (
          <div className="api-model-confirm">
            <strong>{t("config.modelsSelected", { n: models.length })}</strong>
            <span>{t("config.workBuddyConfirm")}</span>
          </div>
        )}
        <div className="api-model-list" role="list" aria-label={t("config.inspectModels")}>
          {models.map((model) => <div className="api-model-row" role="listitem" key={model}><code>{model}</code></div>)}
        </div>
        {failure && <div className="banner err" role="alert"><Icon name="alert" />{apiConfigErrorText(failure, t)}</div>}
        {report ? (
          <button className="btn primary" type="button" data-sheet-dismiss onClick={onClose}>{t("config.inspectClose")}</button>
        ) : (
          <div className="row2 sheet-actions">
            <button className="btn ghost" type="button" disabled={pending} data-sheet-dismiss onClick={onEdit}>
              {t("config.workBuddyEdit")}
            </button>
            {failure === "provider_model_unavailable" ? (
              <button className="btn primary" type="button" onClick={onReload}>
                <Icon name="refresh" />{t("config.refresh")}
              </button>
            ) : (
              <button className="btn primary" type="button" disabled={pending} onClick={() => void submit()}>
                <Icon name={pending ? "loader" : "download"} />
                {t(pending ? "config.importingModels" : failure ? "config.retry" : "config.importToWorkBuddy")}
              </button>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

export function ModelImportSheet({
  destination,
  apiKey,
  onClose,
  onCodexReport,
}: {
  destination: ApiConfigDestination;
  apiKey: ApiConfigKey;
  onClose: () => void;
  onCodexReport: (keyId: number, report: CodexModelImportReport) => void;
}) {
  const { t, lang } = useI18n();
  const titleId = useId();
  const descriptionId = useId();
  const allowed = apiKey.actionable && supportsModelImport(apiKey, destination);
  const [catalog, setCatalog] = useState<DesktopModelCatalog | null>(null);
  const models = catalog?.models ?? null;
  const recommended = catalog?.recommended ?? [];
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [codexCloseConfirmed, setCodexCloseConfirmed] = useState(false);
  const [inspectingCodex, setInspectingCodex] = useState(false);
  const [traeProbe, setTraeProbe] = useState<TraeCodeProbe | null>(null);
  const [traeReport, setTraeReport] = useState<TraeCodeImportReport | null>(null);
  const [reviewingWorkBuddy, setReviewingWorkBuddy] = useState(false);
  const noticeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!allowed) return;
    let cancelled = false;
    setCatalog(null);
    setSelected(new Set());
    setDefaultModel(null);
    setSearch("");
    setSelectedOnly(false);
    setPage(1);
    setLoadError(null);
    setSubmitError(null);
    setCodexCloseConfirmed(false);
    setInspectingCodex(false);
    setTraeProbe(null);
    setTraeReport(null);
    setReviewingWorkBuddy(false);
    const loadModels = destination === "codex"
      ? managerApi.apiConfigModels(apiKey.id)
      : destination === "workbuddy"
        ? managerApi.apiConfigWorkBuddyModels(apiKey.id).then(models => ({ models, recommended: [] }))
        : managerApi.apiConfigTraeCodeModels(apiKey.id);
    void loadModels
      .then((items) => {
        if (cancelled) return;
        const available = destination === "codex" ? {
          models: items.models.filter(isCodexTextModel),
          recommended: items.recommended.filter(isCodexTextModel),
        } : items;
        setCatalog(available);
        setSelected(new Set(available.recommended));
        setDefaultModel(available.recommended[0] ?? null);
      })
      .catch((cause) => {
        if (!cancelled) setLoadError(errorCode(cause) ?? "unknown");
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, apiKey.id, destination, reloadToken]);

  const selectedModels = useMemo(
    () => models?.filter((model) => selected.has(model)) ?? [],
    [models, selected],
  );
  const overLimit = selectedModels.length > MAX_API_CONFIG_MODELS;

  // Reveal feedback after Sheet restores its keyboard trap. Keep focus on
  // the selection controls when the user still needs to deselect models.
  useEffect(() => {
    const notice = noticeRef.current;
    if (submitting || !notice) return;
    if (!overLimit) notice.focus({ preventScroll: true });
    notice.scrollIntoView?.({ block: "nearest" });
  }, [submitting, traeProbe, traeReport, submitError, overLimit]);

  const effectiveDefault = defaultModel && selected.has(defaultModel) ? defaultModel : selectedModels[0];
  const query = search.trim().toLowerCase();
  const visibleModels = models?.filter(model => (!selectedOnly || selected.has(model)) && model.toLowerCase().includes(query));
  // Only page the rows. Bulk actions must include every matching model.
  const pageCount = Math.max(1, Math.ceil((visibleModels?.length ?? 0) / MODEL_PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const pageModels = pageCount > 1
    ? visibleModels?.slice((currentPage - 1) * MODEL_PAGE_SIZE, currentPage * MODEL_PAGE_SIZE)
    : visibleModels;

  const changeSelection = (next: Set<string>) => {
    setTraeProbe(null);
    setTraeReport(null);
    setSubmitError(null);
    setSelected(next);
    if (destination === "codex" && (!defaultModel || !next.has(defaultModel))) {
      setDefaultModel(models?.find(model => next.has(model)) ?? null);
    }
  };

  const toggleModels = (matches: string[], checked: boolean) => {
    const next = new Set(selected);
    for (const model of matches) {
      if (checked) next.add(model);
      else next.delete(model);
    }
    changeSelection(next);
  };

  const restoreRecommendations = () => {
    changeSelection(new Set(recommended));
    setDefaultModel(recommended[0] ?? null);
    setSearch("");
    setSelectedOnly(false);
    setPage(1);
  };

  const submitCodex = async () => {
    if (
      destination !== "codex" ||
      submitting ||
      selectedModels.length === 0 ||
      !codexCloseConfirmed
    ) {
      return;
    }
    const importDefaultModel = effectiveDefault;
    if (!importDefaultModel) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const report = await managerApi.apiConfigImportCodex(
        apiKey.id,
        selectedModels,
        importDefaultModel,
      );
      onCodexReport(apiKey.id, report);
    } catch (cause) {
      setSubmitError(errorCode(cause) ?? "unknown");
    } finally {
      setSubmitting(false);
    }
  };

  const reviewTraeCode = async () => {
    if (destination !== "traecode" || submitting || selectedModels.length === 0) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setTraeReport(null);
    try {
      const probe = await managerApi.apiConfigProbeTraeCode();
      if (!probe.installed) {
        setSubmitError("traecode_not_installed");
        return;
      }
      setTraeProbe(probe);
    } catch (cause) {
      setSubmitError(errorCode(cause) ?? "unknown");
    } finally {
      setSubmitting(false);
    }
  };

  const submitTraeCode = async () => {
    if (
      destination !== "traecode" ||
      submitting ||
      selectedModels.length === 0 ||
      traeProbe == null
    ) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      const report = await managerApi.apiConfigImportTraeCode(
        apiKey.id,
        selectedModels,
        traeProbe.restartRequired,
      );
      setTraeReport(report);
    } catch (cause) {
      setSubmitError(errorCode(cause) ?? "unknown");
    } finally {
      setTraeProbe(null);
      setSubmitting(false);
    }
  };

  const reload = () => {
    setReviewingWorkBuddy(false);
    setCatalog(null);
    setLoadError(null);
    setReloadToken((value) => value + 1);
  };

  if (!allowed) return null;

  if (destination === "workbuddy" && reviewingWorkBuddy) {
    return <WorkBuddyReview apiKey={apiKey} models={selectedModels} onClose={onClose}
      onEdit={() => setReviewingWorkBuddy(false)} onReload={reload} />;
  }

  if (destination === "codex" && inspectingCodex) {
    return <ConfigInspectionSheet apiKey={apiKey} destination="codex" availableModels={models ?? undefined}
      onClose={() => setInspectingCodex(false)} />;
  }

  const proceed = () => {
    if (overLimit || submitting || selectedModels.length === 0) return;
    if (destination === "workbuddy") setReviewingWorkBuddy(true);
    else if (destination === "codex") void submitCodex();
    else if (traeProbe) void submitTraeCode();
    else void reviewTraeCode();
  };

  return (
    <Sheet
      open
      onDismiss={onClose}
      dismissable={!submitting}
      labelledBy={titleId}
      describedBy={descriptionId}
      initialFocus="container"
      centeredInExpanded
    >
      <div className="api-model-sheet">
      <div className="api-model-sheet-heading">
        <DestinationIcon destination={destination} />
        <div>
          <h3 id={titleId}>
            {t(MODEL_TITLES[destination])}
          </h3>
          <p id={descriptionId} title={`${apiKey.name} · ${apiKey.groupName}`}>
            {apiKey.name} · {apiKey.groupName}
          </p>
        </div>
        {destination === "codex" && (
          <button className="linkbtn" type="button" disabled={submitting}
            title={t("config.inspect")} aria-label={t("config.inspect")}
            onClick={() => setInspectingCodex(true)}>
            <Icon name="scan" />
            <span>{t("config.inspect")}</span>
          </button>
        )}
      </div>

      {models == null && loadError == null ? (
        <div className="api-model-state" role="status">
          <Icon name="loader" />
          <span>{t("config.modelsLoading")}</span>
        </div>
      ) : null}

      {loadError ? (
        <div className="api-model-load-error">
          <div className="banner err" role="alert">
            <Icon name="alert" />
            <span>{apiConfigErrorText(loadError, t)}</span>
          </div>
          <button
            className="btn ghost"
            type="button"
            onClick={reload}
          >
            {t("config.retry")}
          </button>
        </div>
      ) : null}

      {models?.length === 0 ? (
        <div className="api-model-state empty">
          <Icon name="search" />
          <span>{t(destination === "workbuddy" ? "config.workBuddyEmpty" : "config.modelsEmpty")}</span>
        </div>
      ) : null}

      {models && models.length > 0 ? (
        <>
        {destination === "codex" && <p className="api-model-write-hint">{models.length > MAX_API_CONFIG_MODELS
          ? t("config.codexSubset", { n: models.length, max: MAX_API_CONFIG_MODELS }) : t("config.confirm.body")}</p>}
        {recommended.length > 0 && <p className="api-model-write-hint">{t("config.modelRecommendationHint")}</p>}
        <div className="api-model-filters">
          {destination === "codex" && <label className="api-model-default">{t("config.inspectDefault")}
            <select className="input" value={effectiveDefault ?? ""} onChange={e => setDefaultModel(e.target.value)}
              disabled={submitting || !selectedModels.length || overLimit}>
              {overLimit || !selectedModels.length ? <option value={effectiveDefault ?? ""}>{effectiveDefault ?? "—"}</option> :
                selectedModels.map(model => <option key={model}>{model}</option>)}
            </select></label>}
          {(destination !== "codex" || models.length > 6) && <div className="api-config-input">
            <Icon name="search" />
            <input className="input" type="search" value={search}
              aria-label={lang.startsWith("zh") ? "搜索此密钥的模型" : "Search this key’s models"}
              placeholder={lang.startsWith("zh") ? "搜索此密钥的模型" : "Search this key’s models"}
              onChange={e => { setSearch(e.target.value); setPage(1); }} />
          </div>}
        </div>
        {visibleModels && <div className="api-model-bulk">
          {recommended.length > 0 && (
            <button type="button" className="linkbtn" disabled={submitting} onClick={restoreRecommendations}>
              {t("config.restoreModelRecommendations")}
            </button>
          )}
          <button type="button" className="linkbtn" disabled={submitting || visibleModels.every(model => selected.has(model))}
            onClick={() => toggleModels(visibleModels, true)}>{lang.startsWith("zh") ? "勾选当前结果" : "Select matching models"} ({visibleModels.length})</button>
          <button type="button" className="linkbtn" disabled={submitting || !visibleModels.some(model => selected.has(model))}
            onClick={() => toggleModels(visibleModels, false)}>{lang.startsWith("zh") ? "取消勾选当前结果" : "Deselect matching models"}</button>
          <button type="button" className="linkbtn" aria-pressed={selectedOnly}
            disabled={submitting || (!selectedOnly && !selectedModels.length)}
            onClick={() => { setSelectedOnly(!selectedOnly); setSearch(""); setPage(1); }}>
            {lang.startsWith("zh") ? "只看已选" : "Selected only"} ({selectedModels.length})
          </button>
        </div>}
        <div className="api-model-list" key={`${currentPage}:${selectedOnly}:${query}`}>
          {visibleModels?.length === 0 && <p role="status">{lang.startsWith("zh") ? "没有匹配的模型" : "No matching models"}</p>}
          {pageModels?.map((model) => {
            const checked = selected.has(model);
            return (
              <div className="api-model-row" key={model}>
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={submitting}
                    onChange={(event) => toggleModels([model], event.currentTarget.checked)}
                  />
                  <code>{model}</code>
                  {destination === "codex" && effectiveDefault === model && (
                    <span aria-hidden="true">{t("config.inspectDefault")}</span>
                  )}
                </label>
              </div>
            );
          })}
        </div>
        </>
      ) : null}

      {destination === "codex" && models && models.length > 0 ? (
        <label className="api-model-codex-warning">
          <input
            type="checkbox"
            checked={codexCloseConfirmed}
            disabled={submitting}
            onChange={(event) => setCodexCloseConfirmed(event.currentTarget.checked)}
          />
          <span>{t("config.confirm.closeWarning")}</span>
        </label>
      ) : null}

      {destination === "traecode" ? (
        <div className="api-model-replacement-warning">
          <Icon name="alert" />
          <span>
            {t("config.traeReplacementWarning")}
          </span>
        </div>
      ) : null}

      {traeProbe ? (
        <div className="api-model-confirm" role="alert" ref={noticeRef} tabIndex={-1}>
          <strong>{t("config.traeConfirmTitle")}</strong>
          <span>
            {traeProbe.restartRequired
              ? t("config.traeRestartConfirmation")
              : traeProbe.cdpReady
                ? t("config.traeConnectedConfirmation")
                : t("config.traeLaunchConfirmation")}
          </span>
        </div>
      ) : null}

      {traeReport ? (
        <div
          className={`api-model-result ${traeReport.outcome}`}
          ref={noticeRef}
          tabIndex={-1}
          role={traeReport.outcome === "committed" ? "status" : "alert"}
        >
          <strong>
            {traeReport.outcome === "committed"
              ? t("config.traeCommitted", { n: traeReport.addedModels.length })
              : traeReport.outcome === "partial"
                ? t("config.traePartial", {
                    added: traeReport.addedModels.length,
                    failed: traeReport.failedModels.length,
                  })
                : t("config.traeNoChanges")}
          </strong>
          {([
            ["config.traeMissing", traeReport.missingModels],
            ["config.traeUnverified", traeReport.unverifiedModels],
            ["config.traeSkipped", traeReport.skippedModels],
          ] as const).map(([label, ids]) => ids?.length ? (
            <div key={label}>{t(label)} <code dir="auto">{ids.join(", ")}</code></div>
          ) : null)}
          {traeReport.failedModels.length > 0 ? (
            <ul>
              {traeReport.failedModels.map((failure) => (
                <li key={`${failure.modelId}:${failure.errorCode}`}>
                  <code>{failure.modelId}</code>
                  <span>{apiConfigErrorText(failure.errorCode, t)}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {traeReport.errorCode &&
          !traeReport.failedModels.some(
            (failure) => failure.errorCode === traeReport.errorCode,
          ) ? (
            <span className="api-model-result-error">
              {apiConfigErrorText(traeReport.errorCode, t)}
            </span>
          ) : null}
        </div>
      ) : null}

      {submitError ? (
        <div className="banner err" role="alert" ref={noticeRef} tabIndex={-1}>
          <Icon name="alert" />
          <span>{apiConfigErrorText(submitError, t)}</span>
        </div>
      ) : null}

      {overLimit && (
        <div className="banner warn" role="alert" ref={noticeRef}>
          <Icon name="alert" />
          <span>{t("config.workBuddySelectionLimit", {
            max: MAX_API_CONFIG_MODELS, excess: selectedModels.length - MAX_API_CONFIG_MODELS,
          })}</span>
        </div>
      )}
      </div>
      <footer className="api-model-footer">
      <div className="api-model-selection-count">
        <span role="status">{t("config.modelsSelected", { n: selectedModels.length })}</span>
        {pageCount > 1 && (
          <nav className="api-model-pages" aria-label={t("config.inspectModels")}>
            <button type="button" className="iconbtn" disabled={currentPage === 1} onClick={() => setPage(currentPage - 1)}
              aria-label={t("config.previous")} title={t("config.previous")}><Icon name="back" /></button>
            <span aria-live="polite">{t("config.page", { current: currentPage, total: pageCount })}</span>
            <button type="button" className="iconbtn" disabled={currentPage === pageCount} onClick={() => setPage(currentPage + 1)}
              aria-label={t("config.next")} title={t("config.next")}><Icon name="chevron" /></button>
          </nav>
        )}
      </div>
      <div className="row2 sheet-actions">
        <button
          className="btn ghost"
          type="button"
          data-sheet-dismiss
          disabled={submitting}
          onClick={onClose}
        >
          {t("config.cancel")}
        </button>
        <button
          className="btn primary"
          type="button"
          data-sheet-primary
          disabled={
            submitting ||
            overLimit ||
            selectedModels.length === 0 ||
            (destination === "codex" && !codexCloseConfirmed)
          }
          onClick={proceed}
        >
          <Icon name={submitting ? "loader" : "download"} />
          {submitting
            ? t(destination === "codex" ? "config.writingLocal"
              : destination === "traecode" && !traeProbe ? "config.checkingTraeCode" : "config.importingModels")
            : destination === "workbuddy"
              ? t("config.reviewWorkBuddyImport")
              : destination === "codex"
                ? t("config.confirm.action")
                : traeProbe?.restartRequired
                  ? t("config.restartTraeCodeReplace")
                  : traeProbe
                    ? t("config.replaceTraeCodeModels")
                    : t("config.reviewTraeCodeImport")}
        </button>
      </div>
      </footer>
    </Sheet>
  );
}
