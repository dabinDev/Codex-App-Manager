import type { ImagePrompt } from "../../../shared/types";
import type { PromptPart, StudioReference } from "./StudioPromptEditor";
import type { StudioResult } from "./StudioImagePreview";
import type { imageStudioCopy } from "./imageStudioCopy";

export type StudioDraft = {
  prompt: PromptPart[];
  selected: ImagePrompt | null;
  size: string;
  quality: string;
  references: StudioReference[];
  referenceError?: keyof ReturnType<typeof imageStudioCopy> | null;
};

export type StudioHistory = { images: StudioResult[]; selected: number };
export const EMPTY_HISTORY: StudioHistory = { images: [], selected: 0 };
const HISTORY_LIMIT = 4;
// Count encoded characters including reference images. Always retain the current
// result, even when that result alone reaches the history budget.
const HISTORY_BUDGET = 64 * 1024 * 1024;

export function addStudioResult(history: StudioHistory, image: Omit<StudioResult, "revision">): StudioHistory {
  const revision = (history.images[0]?.revision ?? 0) + 1;
  const images: StudioResult[] = [];
  let remaining = HISTORY_BUDGET;
  for (const item of [{ ...image, revision }, ...history.images]) {
    remaining -= item.dataUrl.length + item.references.reduce((n, ref) => n + ref.dataUrl.length, 0);
    if (images.length && (remaining < 0 || images.length === HISTORY_LIMIT)) break;
    images.push(item);
  }
  return { images, selected: revision };
}

type StudioSnapshot = {
  draft: StudioDraft;
  history: StudioHistory;
  lastFailure: { code: string | null } | null;
  keyId: number | null;
  modelChoice: { keyId: number; model: string } | null;
};

// One webview, one active account. No API credentials or disk persistence.
let saved: { owner: string; snapshot: StudioSnapshot } | null = null;
let guestDraft: StudioDraft | null = null;

export function clearStudioSession() {
  saved = null;
  guestDraft = null;
}

export function hasPrivateStudioSession() { return saved !== null; }
export function draftForSignIn() { return guestDraft; }

export function handOffStudioDraft(draft: StudioDraft | null) {
  guestDraft = draft;
}

export function rememberStudioSession(owner: string, snapshot: StudioSnapshot) {
  saved = { owner, snapshot };
}

export function resumeStudioSession(owner: string | null) {
  // Expiry hides the previous account's data. Explicit logout clears it.
  if (!owner) return null;
  if (saved?.owner !== owner) saved = null;
  return saved?.snapshot ?? null;
}
