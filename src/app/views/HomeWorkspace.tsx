import { ArrowUpRight, Monitor } from "lucide-react";
import { useId } from "react";

import { Icon } from "../icons";
import codexIcon from "../assets/products/codex.png";
import { useI18n } from "../i18n";
import { DeskIllustration } from "./DeskIllustration";
import "./homeDesktop.css";

export function HomeProductTitle() {
  return (
    <h1 className="home-product-title">
      <img className="install-product-icon" data-product="codex" src={codexIcon} alt="" />
      OpenAI Codex
    </h1>
  );
}

export function HomeTasks({
  onOpenConfig, onOpenStudio, onOpenSubmission,
}: {
  onOpenConfig: () => void;
  onOpenStudio: () => void;
  onOpenSubmission: () => void;
}) {
  const { t, lang } = useI18n();
  return (
    <div className="home-tasks">
      <button className="home-task" onClick={onOpenConfig} title={t("home.tasks.configDetail")}>
        <Icon name="key" />
        <strong>{t("home.tasks.config")}</strong>
        <ArrowUpRight aria-hidden="true" />
      </button>
      <button className="home-task" onClick={onOpenStudio} title={t("toolbox.images.intro")}>
        <Icon name="image" />
        <strong>{t("home.tasks.image")}</strong>
        <ArrowUpRight aria-hidden="true" />
      </button>
      <button className="home-task" onClick={onOpenSubmission} title={t("submission.intro")}>
        <Icon name="send" />
        <strong>{lang.startsWith("zh") ? "写邮件投稿" : t("submission.title")}</strong>
        <ArrowUpRight aria-hidden="true" />
      </button>
    </div>
  );
}

interface DeviceProps {
  platform: "Windows" | "macOS";
  architecture?: string | null;
  source: string;
  onOpenSettings: () => void;
  settingsDisabled?: boolean;
}

interface HomeInstallationDetailsProps {
  installedPath?: string | null;
  showInstalled: boolean;
  installMethod?: string | null;
  version?: string | null;
  latestVersion?: string | null;
  releaseDate?: string | null;
  latestReleaseDate?: string | null;
  updateSize?: string | null;
}

export function HomeDevice({ platform, architecture, source, onOpenSettings, settingsDisabled }: DeviceProps) {
  const { t, lang } = useI18n();
  const titleId = useId();
  return (
    <section className="home-device" aria-labelledby={titleId}>
      <DeskIllustration />
      <h2 id={titleId}>{lang.startsWith("zh") ? "应用管理" : "Applications"}</h2>
      <div className="home-system">
        <span><Monitor size={16} aria-hidden="true" /> {platform} {architecture}</span>
        <button className="home-source-settings" title={t("settings.source.header")} onClick={onOpenSettings} disabled={settingsDisabled}>
          {t("settings.source.header")} <strong>{source}</strong>
          <Icon name="gear" />
        </button>
      </div>
    </section>
  );
}

export function HomeInstallationDetails({
  installedPath, showInstalled, installMethod, version, latestVersion, releaseDate, latestReleaseDate, updateSize,
}: HomeInstallationDetailsProps) {
  const { t, lang } = useI18n();
  const rows = [
    { label: t("home.update.title"), value: latestVersion, format: "version latest" },
    { label: t("home.releaseDate"), value: latestReleaseDate, format: "latest" },
    { label: t("home.updateSize"), value: updateSize, format: "latest" },
    { label: t("home.currentVersion"), value: version, format: "version" },
    { label: t("home.releaseDate"), value: releaseDate, format: "" },
    { label: t("settings.windows.header"), value: installMethod, format: "" },
    { label: t("home.installLocation"), value: installedPath, format: "path" },
  ];

  if (!showInstalled || !rows.some(row => row.value)) return null;
  return (
    <details className="home-properties">
      <summary>Codex {version}{latestVersion && ` → ${latestVersion}`} · {lang.startsWith("zh") ? "安装详情" : "Installation details"}</summary>
      <dl>
        {rows.map(({ label, value, format }) => value ? (
          <div key={label + format}>
            <dt>{label}</dt>
            <dd className={format} title={format === "path" ? value : undefined}>{value}</dd>
          </div>
        ) : null)}
      </dl>
    </details>
  );
}
