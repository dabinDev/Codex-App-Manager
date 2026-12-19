import { invoke } from "@tauri-apps/api/core";
import type { SubmissionAttachment, SubmissionDelivery } from "./submission";

export interface SubmissionSnapshot {
  batchId: string;
  sender: string;
  title: string;
  subject: string;
  body: string;
  attachments: SubmissionAttachment[];
}

export const submissionBatches = {
  active: () => invoke<string | null>("submission_active_batch"),
  progress: (batchId: string) => invoke<SubmissionDelivery[]>("submission_batch_progress", { batchId }),
  send: (request: {
    draftId: number;
    revision: number;
    expectedRecipients: [number, string][];
    batchId: string;
    expectedSender: string;
  }) => invoke<void>("submission_send", request),
  resume: (batchId: string) => invoke<void>("submission_batch_resume", { batchId }),
  snapshot: (batchId: string) => invoke<SubmissionSnapshot | null>("submission_batch_snapshot", { batchId }),
  pause: (batchId: string) => invoke<void>("submission_batch_pause", { batchId }),
  cancel: (batchId: string) => invoke<void>("submission_batch_cancel", { batchId }),
};
