import { invoke } from "@tauri-apps/api/core";

export interface SubmissionEditor {
  id: number | null; name: string; email: string; platform: string; section: string; note: string;
  audience?: string; category?: string; intakeMethod?: string; sourceId?: number | null;
  checkedAt?: number | null; platformNote?: string;
}
export interface DirectoryChange {
  sourceId: number; kind: "added" | "updated" | "missing" | "conflict" | "invalid";
  before: SubmissionEditor | null; after: SubmissionEditor;
}
export interface DirectoryPreview {
  token: string; checkedAt: number; unchanged: number; changes: DirectoryChange[];
}
export interface SubmissionAttachment { id: number; name: string; size: number; mime: string }
export interface SubmissionFile { name: string; mime: string; base64: string }
export interface SubmissionDraft {
  id: number | null; revision: number; title: string; subject: string; body: string; penName: string;
  genre: string; authorIntro: string; novelIntro: string; recipientIds: number[]; attachments: SubmissionAttachment[]; updatedAt: number;
  contactApprovals?: [number, string][];
}
export interface SubmissionDelivery {
  id: number; batchId: string; draftId: number | null; title: string; subject: string; recipientName: string;
  recipientEmail: string; status: string; detail: string; createdAt: number; note: string; nextDate: string;
  sender?: string; acceptedAt?: number | null; errorKind?: string; hasSnapshot?: boolean;
}
export interface SubmissionWorkspace { drafts: SubmissionDraft[]; editors: SubmissionEditor[]; deliveries: SubmissionDelivery[] }

export interface SubmissionMailboxSettings {
  email: string;
  fromName: string;
  host: string;
  port: number;
  username: string;
  security: "tls" | "starttls";
  intervalSeconds: number;
}

export type SubmissionAiTask = "email" | "polish" | "intro" | "check";
export type SubmissionAiSource = Pick<SubmissionDraft,
  "title" | "genre" | "penName" | "subject" | "authorIntro" | "novelIntro" | "body"
>;
export interface SubmissionAiRoute {
  serviceOrigin: string;
  keyId: number | null;
  groupName: string;
  models: string[];
  groups: { id: number; name: string }[];
}
export interface SubmissionAiResult {
  archiveFailed: boolean;
  text: string;
  checklist: string[];
  nextSteps: string[];
}

export const submissionApi = {
  aiRoute: () => invoke<SubmissionAiRoute>("submission_ai_route", { createKey: false, groupId: null }),
  createAiKey: (groupId: number) => invoke<SubmissionAiRoute>("submission_ai_route", { createKey: true, groupId }),
  generate: (keyId: number, model: string, task: SubmissionAiTask, source: SubmissionAiSource) =>
    invoke<SubmissionAiResult>("submission_ai_generate", { keyId, model, task, source }),
  getMailbox: () => invoke<SubmissionMailboxSettings | null>("submission_mailbox_get"),
  saveMailbox: (settings: SubmissionMailboxSettings, password: string | null) =>
    invoke<SubmissionMailboxSettings>("submission_mailbox_save", { settings, password }),
  testMailbox: () => invoke<void>("submission_mailbox_test"),
  clearMailbox: () => invoke<void>("submission_mailbox_clear"),
  sendSelfTest: (expectedSender: string, draft?: { draftId: number; revision: number }) =>
    invoke<void>("submission_mailbox_send_self_test", { expectedSender, ...draft }),
  workspace: () => invoke<SubmissionWorkspace>("submission_workspace"),
  directoryPreview: () => invoke<DirectoryPreview>("submission_directory_preview"),
  directoryApply: (token: string, sourceIds: number[]) => invoke<{applied: number}>("submission_directory_apply", { token, sourceIds }),
  saveDraft: (draft: SubmissionDraft, files: SubmissionFile[]) => invoke<SubmissionDraft>("submission_save_draft", { draft, files }),
  deleteDraft: (id: number, revision: number) => invoke<void>("submission_delete_draft", { id, revision }),
  saveEditor: (editor: SubmissionEditor) => invoke<SubmissionEditor>("submission_save_editor", { editor }),
  deleteEditor: (id: number) => invoke<void>("submission_delete_editor", { id }),
  importEditors: (editors: SubmissionEditor[]) => invoke<{added: number; duplicates: number}>("submission_import_editors", { editors }),
  platformEditors: async (): Promise<SubmissionEditor[]> => {
    const items = await invoke<Omit<SubmissionEditor, "id">[]>("submission_platform_editors");
    return items.map((item) => ({ ...item, id: null }));
  },
  followUp: (id: number, note: string, nextDate: string) => invoke<void>("submission_follow_up", { id, note, nextDate }),
  retryDraft: (deliveryId: number) => invoke<SubmissionDraft>("submission_retry_draft", { deliveryId }),
  retryBatchDraft: (batchId: string, deliveryIds: number[]) =>
    invoke<SubmissionDraft>("submission_retry_batch_draft", { batchId, deliveryIds }),
};
