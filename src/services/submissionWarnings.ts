import type { SubmissionDelivery } from "./submission";

type PendingStatus = "queued" | "sending" | "paused" | "uncertain";

interface TitleHistory {
  lastSubmission: number | null;
  pending: PendingStatus[];
}

export interface RecipientWarning extends TitleHistory {
  id: number;
  email: string;
  invalidCount: number;
  blocked: boolean;
}

const normalizeTitle = (value: string) => value.trim().replace(/\s+/gu, " ").toLowerCase();
const normalizeEmail = (value: string) => value.trim().toLowerCase();

export function getTitleHistory(title: string, deliveries: SubmissionDelivery[]) {
  const byEmail = new Map<string, TitleHistory>();
  const work = normalizeTitle(title);
  if (!work) return byEmail;
  for (const delivery of deliveries) {
    if (normalizeTitle(delivery.title) !== work) continue;
    const { status } = delivery;
    const email = normalizeEmail(delivery.recipientEmail);
    const row: TitleHistory = byEmail.get(email) ?? { lastSubmission: null, pending: [] };
    if (status === "sent") {
      // Older records only carry the time at which the message entered the queue.
      row.lastSubmission = Math.max(row.lastSubmission ?? 0, delivery.acceptedAt ?? delivery.createdAt);
    } else if (status === "queued" || status === "sending" || status === "paused" || status === "uncertain") {
      // Age alone cannot resolve an unconfirmed delivery or cancel a resumable batch.
      if (!row.pending.includes(status)) row.pending.push(status);
    } else continue;
    byEmail.set(email, row);
  }
  return byEmail;
}

export function getRecipientWarnings(title: string, sender: string, recipients: [number, string][],
  history: SubmissionDelivery[], now = Date.now() / 1000): RecipientWarning[] {
  const cutoff = now - 30 * 86400;
  const byEmail = getTitleHistory(title, history);
  const selected = new Map<string, RecipientWarning>();
  for (const [id, email] of recipients) {
    const key = normalizeEmail(email);
    const { lastSubmission, pending } = byEmail.get(key) ?? { lastSubmission: null, pending: [] };
    selected.set(key, {
      id, email, pending, invalidCount: 0, blocked: false,
      lastSubmission: lastSubmission !== null && lastSubmission >= cutoff ? lastSubmission : null,
    });
  }
  for (const delivery of history) {
    if (delivery.status !== "failed") continue;
    const row = selected.get(normalizeEmail(delivery.recipientEmail));
    if (!row) continue;
    if (delivery.errorKind === "recipient_invalid") row.invalidCount++;
    if (delivery.errorKind === "recipient_blocked" && delivery.sender &&
        normalizeEmail(delivery.sender) === normalizeEmail(sender)) row.blocked = true;
  }
  return [...selected.values()].filter((row) => row.pending.length || row.lastSubmission !== null || row.invalidCount >= 2 || row.blocked);
}
