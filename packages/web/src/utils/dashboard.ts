/** Round summary as serialized by `/api/projects/:id/rounds`.
 *
 * The `judging` block is management-only: raters and arbitrators receive a
 * summary without it, so every consumer must treat it as optional. */
export interface RoundSummary {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  pairCounts?: Record<string, number>;
  judging?: {
    mode?: string;
    llm_config_ids?: string[];
  } | null;
}

/** Coverage buckets from `/api/rounds/:id/metrics`. */
export interface Coverage {
  reused: number;
  human_agreed: number;
  human_llm: number;
  llm: number;
  arbitration: number;
  resample_overturns?: number;
}

export type RoundMode = "llm_cascade" | "llm_panel" | "human_llm" | "human";

function createdAtMs(round: RoundSummary): number {
  const ms = Date.parse(round.createdAt);
  return Number.isFinite(ms) ? ms : 0;
}

/** Newest first; round id breaks exact timestamp ties deterministically. */
function newestFirst(a: RoundSummary, b: RoundSummary): number {
  return createdAtMs(b) - createdAtMs(a) || (a.id < b.id ? 1 : -1);
}

/**
 * Picks the round the dashboard focuses on: newest active round
 * (rating/arbitrating/collecting), then the newest draft, then the newest
 * round overall. A latest draft must never steal focus from a running
 * evaluation.
 */
export function pickFocusRound(rounds: RoundSummary[]): RoundSummary | null {
  if (rounds.length === 0) return null;
  const activeStatuses = new Set(["rating", "arbitrating", "collecting"]);
  const active = rounds
    .filter((round) => activeStatuses.has(round.status))
    .sort(newestFirst);
  if (active.length > 0) return active[0] ?? null;
  const drafts = rounds.filter((round) => round.status === "draft").sort(newestFirst);
  if (drafts.length > 0) return drafts[0] ?? null;
  return [...rounds].sort(newestFirst)[0] ?? null;
}

/**
 * Dashboard KPI mapping over the existing coverage buckets. Nothing is
 * recomputed beyond summing the buckets the API already returns:
 * - AI independent = coverage.llm
 * - AI involved = coverage.llm + coverage.human_llm
 * - Human involved = coverage.human_llm + coverage.human_agreed + coverage.arbitration
 * - arbitration = coverage.arbitration
 * - reused = coverage.reused (kept separate from automation)
 */
export function coverageKpis(coverage: Coverage | null): {
  aiOnly: number;
  aiInvolved: number;
  humanInvolved: number;
  arbitration: number;
  reused: number;
} {
  if (!coverage) {
    return { aiOnly: 0, aiInvolved: 0, humanInvolved: 0, arbitration: 0, reused: 0 };
  }
  return {
    aiOnly: coverage.llm,
    aiInvolved: coverage.llm + coverage.human_llm,
    humanInvolved: coverage.human_llm + coverage.human_agreed + coverage.arbitration,
    arbitration: coverage.arbitration,
    reused: coverage.reused,
  };
}

/** Normalizes the round's judging mode to the four UI modes. Unknown or
 *  missing values fall back to the human default used by the API. */
export function roundModeLabel(mode: string): RoundMode {
  if (mode === "llm_cascade" || mode === "llm_panel" || mode === "human_llm" || mode === "human") {
    return mode;
  }
  return "human";
}
