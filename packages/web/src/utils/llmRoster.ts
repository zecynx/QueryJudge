/** Minimal shape shared by calibration runs and the roster helper. The page
 *  passes the full API run objects, tests can pass focused fixtures. */
export interface CalibrationRunLike {
  id: string;
  llm_config_id: string;
  status: string;
  model: string;
  prompt_version: number;
  created_at: string;
  confidence_gate: number | null;
}

export interface RosterConfigLike {
  id: string;
  model: string;
  prompt_version: number;
}

export type GateLabel = "通过" | "未通过" | "无数据";

/**
 * Newest usable calibration run per LLM config. A run only counts when it is
 * done and matches the config's CURRENT model + prompt version; the backend
 * confidence gate trusts no other run. Timestamps decide first, equal
 * timestamps fall back to the run id so repeated loads render the same run.
 */
export function latestRunByConfig<T extends CalibrationRunLike>(
  runs: readonly T[],
  configs: readonly RosterConfigLike[],
): Record<string, T | undefined> {
  const configById = new Map(configs.map((config) => [config.id, config]));
  const latest: Record<string, T | undefined> = {};
  for (const run of runs) {
    const config = configById.get(run.llm_config_id);
    if (!config) continue;
    if (run.status !== "done") continue;
    if (run.model !== config.model || run.prompt_version !== config.prompt_version) {
      continue;
    }
    const current = latest[run.llm_config_id];
    if (!current) {
      latest[run.llm_config_id] = run;
      continue;
    }
    const runTime = Date.parse(run.created_at);
    const currentTime = Date.parse(current.created_at);
    if (runTime > currentTime || (runTime === currentTime && run.id > current.id)) {
      latest[run.llm_config_id] = run;
    }
  }
  return latest;
}

/**
 * Confidence-gate status for the roster. A missing run and a run without
 * confidence data are both 「无数据」; only an explicit non-passing gate (0)
 * is reported as 「未通过」.
 */
export function gateLabel(
  run: Pick<CalibrationRunLike, "confidence_gate"> | null | undefined,
): GateLabel {
  if (!run || run.confidence_gate === null || run.confidence_gate === undefined) {
    return "无数据";
  }
  return run.confidence_gate === 1 ? "通过" : "未通过";
}
