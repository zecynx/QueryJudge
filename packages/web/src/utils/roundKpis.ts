import type { Coverage } from "./dashboard";

/** Routing fields the KPI row needs; mirrors the routing-report endpoint. */
export interface RoutingKpiSource {
  token_savings?: number | null;
}

export interface RoundKpis {
  aiOnly: number | null;
  aiInvolved: number | null;
  humanInvolved: number | null;
  arbitration: number | null;
  reused: number | null;
  tokenSavings: number | null;
}

function bucket(value: number | null | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * KPI projection for one round. Every number comes straight from the
 * existing coverage buckets — nothing is recomputed and no quality
 * pass/fail is derived:
 * - AI independent = coverage.llm
 * - AI involved = coverage.llm + coverage.human_llm
 * - Human involved = coverage.human_llm + coverage.human_agreed + coverage.arbitration
 * - arbitration = coverage.arbitration
 * - reused = coverage.reused (kept separate, never folded into AI)
 * - token savings = routing.token_savings (null when routing is missing)
 *
 * Missing coverage reports nulls rather than zeros so the page can render
 * a dash instead of inventing a round result. `qc` is accepted for the
 * shared call contract but deliberately does not produce a KPI: there is
 * no unified quality gate to report.
 */
export function roundKpis(
  coverage: Coverage | null | undefined,
  routing: RoutingKpiSource | null | undefined,
  _qc?: unknown,
): RoundKpis {
  const tokenSavings =
    routing && typeof routing.token_savings === "number" && Number.isFinite(routing.token_savings)
      ? routing.token_savings
      : null;

  if (!coverage) {
    return {
      aiOnly: null,
      aiInvolved: null,
      humanInvolved: null,
      arbitration: null,
      reused: null,
      tokenSavings,
    };
  }

  const llm = bucket(coverage.llm);
  const humanLlm = bucket(coverage.human_llm);
  const humanAgreed = bucket(coverage.human_agreed);
  const arbitration = bucket(coverage.arbitration);

  return {
    aiOnly: llm,
    aiInvolved: llm + humanLlm,
    humanInvolved: humanLlm + humanAgreed + arbitration,
    arbitration,
    reused: bucket(coverage.reused),
    tokenSavings,
  };
}
