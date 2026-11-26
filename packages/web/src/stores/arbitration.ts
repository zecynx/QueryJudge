import { defineStore } from "pinia";

import { ApiError, api } from "../api/client";

export interface ArbitrationCase {
  pair_id: string;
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
  /** The pair's two initial judgments as anonymous, shuffled A/B slots. */
  judgments: { label: "A" | "B"; grade: number; reason: string | null }[];
  grading: { levels: number };
}

/**
 * Error codes surfaced to the page; the locale pack owns the copy.
 * - load_error: resolving the project or claiming a case failed.
 * - submit_error: submission failed for an unclassified reason.
 * - invalid_grade / reason_required / not_arbitration / forbidden: mapped
 *   verbatim from the submit endpoint.
 */
export type ArbitrationErrorCode =
  | "load_error"
  | "submit_error"
  | "invalid_grade"
  | "reason_required"
  | "not_arbitration"
  | "forbidden";

const SUBMIT_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_grade",
  "reason_required",
  "not_arbitration",
  "forbidden",
]);

function post(path: string, body: unknown): Promise<unknown> {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const useArbitrationStore = defineStore("arbitration", {
  state: () => ({
    /** M2 simplification: an arbitrator works against their first project,
     * same single-project assumption as the rating workbench. */
    projectId: null as string | null,
    case: null as ArbitrationCase | null,
    /** True only while start() resolves the initial case. */
    loading: false,
    /** Guards the submit button against double clicks. */
    submitting: false,
    error: null as ArbitrationErrorCode | null,
  }),
  actions: {
    /** Resolves the workbench's project (first of the tenant) and claims
     * the first arbitration case. */
    async start(): Promise<void> {
      this.loading = true;
      this.error = null;
      try {
        const res = await api<{ projects: { id: string }[] }>("/api/projects");
        const first = res.projects[0];
        if (!first) {
          this.case = null;
          return;
        }
        this.projectId = first.id;
        await this.loadNext();
      } catch {
        this.case = null;
        this.error = "load_error";
      } finally {
        this.loading = false;
      }
    },

    /** Claims the next arbitration case for the current project. `case:
     * null` is the empty state ("暂无待仲裁案件"), not an error. */
    async loadNext(): Promise<void> {
      if (!this.projectId) return;
      const res = await api<{ case: ArbitrationCase | null }>(
        `/api/projects/${this.projectId}/arbitration/next`,
      );
      this.case = res.case;
    },

    /** Submits the verdict for the current case, then automatically claims
     * the next one. Unlike rating, the reason is ALWAYS required — an
     * override must be auditable — so an empty reason is rejected locally
     * before any request is sent. */
    async submit(grade: number, reason: string): Promise<void> {
      if (this.submitting) return;
      if (reason.trim() === "") {
        this.error = "reason_required";
        return;
      }
      if (!this.case) return;

      this.submitting = true;
      this.error = null;
      try {
        await post(`/api/arbitration/${this.case.pair_id}/submit`, {
          grade,
          reason: reason.trim(),
        });
        await this.loadNext();
      } catch (err) {
        this.error =
          err instanceof ApiError && SUBMIT_ERROR_CODES.has(err.code)
            ? (err.code as ArbitrationErrorCode)
            : "submit_error";
        if (this.error === "not_arbitration" || this.error === "forbidden") {
          // The case is spent or off-limits for this user; advance instead
          // of dead-ending the arbitrator on a case they can never submit.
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
