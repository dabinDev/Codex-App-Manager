export interface SubmissionRecipientFilters {
  search: string;
  platform: string;
  audience: string;
  category: string;
  intake: string;
  unsent: boolean;
  selected: boolean;
}

export interface SubmissionFilterPreset {
  id: string;
  name: string;
  filters: SubmissionRecipientFilters;
  updatedAt: number;
}

const STORAGE_KEY = "cam.submission.filter-presets";
const MAX_PRESETS = 24;

function isFilters(value: unknown): value is SubmissionRecipientFilters {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return ["search", "platform", "audience", "category", "intake"].every((key) => typeof item[key] === "string") &&
    typeof item.unsent === "boolean" && typeof item.selected === "boolean";
}

function read(): SubmissionFilterPreset[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is SubmissionFilterPreset => {
      if (!item || typeof item !== "object") return false;
      const value = item as Record<string, unknown>;
      return typeof value.id === "string" && typeof value.name === "string" && value.name.trim() !== "" &&
        typeof value.updatedAt === "number" && isFilters(value.filters);
    }).slice(0, MAX_PRESETS);
  } catch {
    return [];
  }
}

function write(items: SubmissionFilterPreset[]): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items.slice(0, MAX_PRESETS)));
    return true;
  } catch {
    return false;
  }
}

export function loadSubmissionFilterPresets(): SubmissionFilterPreset[] {
  return read().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function saveSubmissionFilterPreset(name: string, filters: SubmissionRecipientFilters): { ok: boolean; error?: "invalid" | "storage" } {
  const clean = name.trim();
  if (!clean || !isFilters(filters)) return { ok: false, error: "invalid" };
  const current = read();
  const existing = current.find((item) => item.name.toLocaleLowerCase() === clean.toLocaleLowerCase());
  const next: SubmissionFilterPreset = {
    id: existing?.id ?? `preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: clean,
    filters: { ...filters },
    updatedAt: Date.now(),
  };
  const items = [next, ...current.filter((item) => item.id !== existing?.id)];
  return write(items) ? { ok: true } : { ok: false, error: "storage" };
}

export function deleteSubmissionFilterPreset(id: string): boolean {
  const current = read();
  return write(current.filter((item) => item.id !== id));
}