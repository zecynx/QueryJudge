/**
 * Pure wizard logic for the query-set create flow (Task 8).
 *
 * `buildSpec` validates the wizard's form state and translates it into the
 * snake_case spec the worker's `POST /api/projects/:id/query-sets` accepts
 * (`packages/worker/src/routes/query-sets.ts`); Tasks 9/10 POST the result
 * verbatim, so the shapes here must stay aligned with that zod schema:
 * size is an int in 1..50000, quota values are non-negative ints, min_freq
 * is finite and >= 0, and the seed is a required non-negative int. The
 * worker schema also bounds auto_quantile `tiers` (positive, summing to 1),
 * but the wizard never sends tiers — auto_quantile always relies on the
 * server-side defaults, so there is nothing to validate here.
 *
 * Validation error messages are Chinese strings meant for direct form
 * display; they deliberately bypass the locale files (those serve SFC
 * templates, not pure modules).
 *
 * `estimatedPairs` / `needsSizeWarning` drive the wizard's soft warning
 * when a sampled set would produce an oversized judging workload.
 */

/** Member count above which the wizard shows a "large set" soft warning. */
export const SOFT_WARN_QUERY_COUNT = 2000;

/** Mirrors MAX_SET_MEMBERS in packages/worker/src/routes/query-sets.ts. */
const MAX_SET_SIZE = 50000;

export interface WizardState {
  method: "random" | "stratified" | "pps";
  category?: string;
  queryType?: string;
  size?: number; // random/pps
  strataMode?: "auto_quantile" | "manual";
  manualBoundaries?: { key: string; minFreq: number }[];
  quota?: Record<string, number>; // stratified
  seed: number;
}

export type BuildSpecResult =
  | { ok: true; spec: Record<string, unknown> }
  | { ok: false; errors: string[] };

function isNonNegativeInt(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

/** Builds the API `filters` object, dropping unset/blank inputs; returns
 * undefined when neither filter is set so the key is omitted entirely. */
function buildFilters(s: WizardState): Record<string, string> | undefined {
  const filters: Record<string, string> = {};
  if (typeof s.category === "string" && s.category.trim() !== "") {
    filters.category = s.category;
  }
  if (typeof s.queryType === "string" && s.queryType.trim() !== "") {
    filters.query_type = s.queryType;
  }
  return Object.keys(filters).length > 0 ? filters : undefined;
}

export function buildSpec(s: WizardState): BuildSpecResult {
  const errors: string[] = [];
  // Identical messages (e.g. several empty boundary keys) are reported once.
  const pushError = (message: string) => {
    if (!errors.includes(message)) {
      errors.push(message);
    }
  };

  if (!isNonNegativeInt(s.seed)) {
    pushError("随机种子必须是非负整数");
  }

  const filters = buildFilters(s);

  if (s.method === "random" || s.method === "pps") {
    if (s.size === undefined) {
      pushError("请填写抽样数量");
    } else if (!Number.isInteger(s.size)) {
      pushError("抽样数量必须为整数");
    } else if (s.size < 1) {
      pushError("抽样数量不能小于 1");
    } else if (s.size > MAX_SET_SIZE) {
      pushError(`抽样数量不能超过 ${MAX_SET_SIZE}`);
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }
    const spec: Record<string, unknown> = { method: s.method, size: s.size, seed: s.seed };
    if (filters) {
      spec.filters = filters;
    }
    return { ok: true, spec };
  }

  if (s.method === "stratified") {
    const quota = s.quota ?? {};
    let quotaValuesValid = true;
    for (const [key, value] of Object.entries(quota)) {
      if (!isNonNegativeInt(value)) {
        pushError(`分层「${key}」的配额必须是非负整数`);
        quotaValuesValid = false;
      }
    }
    // Only meaningful once every value is a valid count; an invalid value
    // already carries its own message.
    if (quotaValuesValid && !Object.values(quota).some((value) => value > 0)) {
      pushError("至少需要一个分层配额大于 0");
    }

    if (s.strataMode === undefined) {
      pushError("请选择分层方式");
    } else if (s.strataMode === "manual") {
      const boundaries = s.manualBoundaries ?? [];
      if (boundaries.length === 0) {
        pushError("请至少添加一个分段边界");
      } else {
        const seenKeys = new Set<string>();
        for (const boundary of boundaries) {
          if (boundary.key === "") {
            pushError("分段名称不能为空");
          } else if (seenKeys.has(boundary.key)) {
            pushError("分段名称不能重复");
          } else {
            seenKeys.add(boundary.key);
          }
          if (!Number.isFinite(boundary.minFreq) || boundary.minFreq < 0) {
            pushError(`分段「${boundary.key}」的下限必须是非负数`);
          }
        }
      }
    }

    if (errors.length > 0) {
      return { ok: false, errors };
    }

    // auto_quantile sends no tiers: the server applies its default cuts.
    const strata: Record<string, unknown> =
      s.strataMode === "auto_quantile"
        ? { mode: "auto_quantile", quota }
        : {
            mode: "manual",
            boundaries: (s.manualBoundaries ?? []).map((b) => ({
              key: b.key,
              min_freq: b.minFreq,
            })),
            quota,
          };
    const spec: Record<string, unknown> = { method: "stratified", seed: s.seed };
    if (filters) {
      spec.filters = filters;
    }
    spec.strata = strata;
    return { ok: true, spec };
  }

  // Unreachable for typed callers; guards plain-JS runtime input.
  pushError("未知的抽样方法");
  return { ok: false, errors };
}

/** Rough judging-workload estimate shown next to the sampled member count. */
export function estimatedPairs(memberCount: number, topN: number): number {
  return memberCount * topN;
}

/** True when the sampled set is large enough to warrant a soft warning. */
export function needsSizeWarning(memberCount: number): boolean {
  return memberCount > SOFT_WARN_QUERY_COUNT;
}
