import { beforeEach, expect, it } from "vitest";
import {
  deleteSubmissionFilterPreset,
  loadSubmissionFilterPresets,
  saveSubmissionFilterPreset,
  type SubmissionRecipientFilters,
} from "./submissionFilterPresets";

const filters: SubmissionRecipientFilters = {
  search: "悬疑", platform: "星河", audience: "female", category: "悬疑", intake: "direct", unsent: true, selected: false,
};

beforeEach(() => localStorage.clear());

it("saves a named filter without carrying recipient selection data", () => {
  expect(saveSubmissionFilterPreset("女频悬疑", filters)).toEqual({ ok: true });
  expect(loadSubmissionFilterPresets()).toEqual([
    { id: expect.any(String), name: "女频悬疑", filters, updatedAt: expect.any(Number) },
  ]);
});

it("updates an existing preset by name and keeps newest first", () => {
  saveSubmissionFilterPreset("常用", filters);
  const next = { ...filters, platform: "晨光" };
  expect(saveSubmissionFilterPreset("常用", next)).toEqual({ ok: true });
  expect(loadSubmissionFilterPresets()).toHaveLength(1);
  expect(loadSubmissionFilterPresets()[0].filters.platform).toBe("晨光");
});

it("deletes a preset and tolerates malformed local storage", () => {
  saveSubmissionFilterPreset("常用", filters);
  const id = loadSubmissionFilterPresets()[0].id;
  expect(deleteSubmissionFilterPreset(id)).toBe(true);
  expect(loadSubmissionFilterPresets()).toEqual([]);
  localStorage.setItem("cam.submission.filter-presets", "broken");
  expect(loadSubmissionFilterPresets()).toEqual([]);
});