import { defineStore } from "pinia";

import { ApiError, api } from "../api/client";

export interface RatingTask {
  assignment_id: string;
  pair: { id: string; rank: number };
  query: { text: string };
  product: {
    title: string;
    category: string | null;
    image_url: string | null;
    price: number | null;
    /** Free-form key/value snapshot attributes; null when the snapshot
     * carries none or the stored JSON is malformed. */
    attrs: Record<string, unknown> | null;
  };
  grading: { levels: number };
}

/**
 * Error codes surfaced to the page; the locale pack owns the copy.
 * - load_error: claiming a task failed before grading could start.
 * - submit_error: submission failed for an unclassified reason.
 * - invalid_grade / reason_required / already_submitted: mapped verbatim
 *   from the submit endpoint.
 */
export type RatingErrorCode =
  | "load_error"
  | "submit_error"
  | "invalid_grade"
  | "reason_required"
  | "already_submitted";

const SUBMIT_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_grade",
  "reason_required",
  "already_submitted",
]);

/** Qualification gate surfaced by tasks/next (M4): 'required' routes the
 * rater to the exam, 'suspended' shows the suspension notice. */
export type Qualification = "required" | "suspended";

/** Low grades (< 2) must carry a reason. Mirrored from the server rule so
 * the request is intercepted locally and never sent without one. */
export function reasonRequired(grade: number): boolean {
  return grade < 2;
}

function post(path: string, body: unknown): Promise<unknown> {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const useRatingStore = defineStore("rating", {
  state: () => ({
    /** M2 simplification: a rater works against their first project.
     * Project picking UI is intentionally left out for now. */
    projectId: null as string | null,
    task: null as RatingTask | null,
    /** True only while start() resolves the initial task. */
    loading: false,
    /** Guards the submit button against double clicks. */
    submitting: false,
    error: null as RatingErrorCode | null,
    /** Non-null when tasks/next gated the rater out (no claim was made). */
    qualification: null as Qualification | null,
  }),
  actions: {
    /** Resolves the workbench's project (first of the tenant) and claims
     * the first task. */
    async start(): Promise<void> {
      this.loading = true;
      this.error = null;
      this.qualification = null;
      try {
        const res = await api<{ projects: { id: string }[] }>("/api/projects");
        const first = res.projects[0];
        if (!first) {
          this.task = null;
          return;
        }
        this.projectId = first.id;
        await this.loadNext();
      } catch {
        this.task = null;
        this.error = "load_error";
      } finally {
        this.loading = false;
      }
    },

    /** Claims the next task for the current project. `task: null` is the
     * empty state ("暂无任务"), not an error — unless the response carries
     * a qualification gate, which the page turns into an exam/suspension
     * notice. */
    async loadNext(): Promise<void> {
      if (!this.projectId) return;
      const res = await api<{ task: RatingTask | null; qualification?: Qualification }>(
        `/api/projects/${this.projectId}/tasks/next`,
      );
      this.qualification = res.qualification ?? null;
      this.task = res.task;
    },

    /** Submits the current task, then automatically claims the next one.
     * A low grade without a reason is rejected locally before any request
     * is sent; while a submission is in flight further calls are ignored. */
    async submit(grade: number, reason: string): Promise<void> {
      if (this.submitting) return;
      if (reasonRequired(grade) && reason.trim() === "") {
        this.error = "reason_required";
        return;
      }
      if (!this.task) return;

      this.submitting = true;
      this.error = null;
      try {
        const trimmed = reason.trim();
        await post(`/api/tasks/${this.task.assignment_id}/submit`, {
          grade,
          reason: trimmed === "" ? undefined : trimmed,
        });
        await this.loadNext();
      } catch (err) {
        this.error =
          err instanceof ApiError && SUBMIT_ERROR_CODES.has(err.code)
            ? (err.code as RatingErrorCode)
            : "submit_error";
        if (this.error === "already_submitted") {
          // The assignment is already spent; advance instead of dead-ending
          // the rater on a task they can never submit.
          await this.loadNext().catch(() => undefined);
        }
      } finally {
        this.submitting = false;
      }
    },

    clearError(): void {
      this.error = null;
    },
  },
});
