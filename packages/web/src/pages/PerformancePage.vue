<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import JudgmentDrilldown from "../components/JudgmentDrilldown.vue";
import {
  AppButton,
  AppDatePicker,
  AppInput,
  AppPagination,
  AppSelect,
  AppSkeleton,
  AppSwitch,
  AppTabs,
  AppTag,
  DataTable,
  ErrorState,
  FilterBar,
  GradeBadge,
  MetricTile,
  PageHeader,
  SectionHeader,
  toast,
} from "../ui";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

interface RateCount {
  num: number;
  den: number;
}

interface RaterPerformance {
  user_id: string;
  name: string;
  completed: number;
  daily_avg: number | null;
  agreement_rate: number | null;
  overturned_rate: number | null;
  resample_overturned_rate: number | null;
  golden_accuracy: number | null;
  counts?: {
    active_days: number;
    agreement: RateCount;
    overturned: RateCount;
    resample_overturned: RateCount;
    golden: RateCount;
  };
}

interface ArbitratorPerformance {
  user_id: string;
  name: string;
  arbitrated: number;
  upheld_rate: number | null;
  counts?: {
    upheld: RateCount;
  };
}

interface LlmJudgePerformance {
  llm_config_id: string;
  name: string;
  model: string;
  judged: number;
  overturned_rate: number | null;
  final_agreement_rate: number | null;
  counts?: {
    overturned: RateCount;
    final_agreement: RateCount;
  };
}

interface PerformanceReport {
  raters: RaterPerformance[];
  arbitrators: ArbitratorPerformance[];
  llm_judges: LlmJudgePerformance[];
}

interface Round {
  id: string;
  name: string;
}

/** DataTable rows are intentionally untyped; pages cast their API records. */
function asTableRows<T extends object>(rows: T[]): Record<string, unknown>[] {
  return rows as unknown as Record<string, unknown>[];
}

// --- Filters & URL sync ---

type DatePresetKey = "7d" | "30d" | "month" | "all";
type PerspectiveTab = "all" | "raters" | "arbitrators" | "llmJudges" | "judgments";

function parseInitialDateRange(): [Date, Date] | null {
  const fromRaw = route.query?.from;
  const toRaw = route.query?.to;
  if (typeof fromRaw === "string" && typeof toRaw === "string") {
    const fromSec = Number(fromRaw);
    const toSec = Number(toRaw);
    if (Number.isFinite(fromSec) && Number.isFinite(toSec) && fromSec > 0 && toSec >= fromSec) {
      return [new Date(fromSec * 1000), new Date(toSec * 1000)];
    }
  }
  return null;
}

function parseInitialTab(): PerspectiveTab {
  const raw = route.query?.tab;
  if (
    raw === "all" ||
    raw === "raters" ||
    raw === "arbitrators" ||
    raw === "llmJudges" ||
    raw === "judgments"
  ) {
    return raw;
  }
  return "all";
}

/** [start, end] as local-midnight Dates from the range picker. */
const dateRange = ref<[Date, Date] | null>(parseInitialDateRange());
const roundId = ref(typeof route.query?.round_id === "string" ? route.query.round_id : "");
const compareRoundId = ref(
  typeof route.query?.compare_round_id === "string" ? route.query.compare_round_id : "",
);
const activeTab = ref<PerspectiveTab>(parseInitialTab());
const rounds = ref<Round[]>([]);

const roundOptions = computed(() =>
  rounds.value.map((round) => ({ value: round.id, label: round.name })),
);

const compareRoundOptions = computed(() =>
  rounds.value
    .filter((round) => round.id !== roundId.value)
    .map((round) => ({ value: round.id, label: round.name })),
);

function startOfLocalDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function presetRange(key: Exclude<DatePresetKey, "all">): [Date, Date] {
  const today = startOfLocalDay(new Date());
  if (key === "7d") {
    const start = new Date(today);
    start.setDate(start.getDate() - 6);
    return [start, today];
  }
  if (key === "30d") {
    const start = new Date(today);
    start.setDate(start.getDate() - 29);
    return [start, today];
  }
  return [new Date(today.getFullYear(), today.getMonth(), 1), today];
}

const activePreset = computed<DatePresetKey>(() => {
  if (!dateRange.value) return "all";
  const [s, e] = dateRange.value;
  for (const key of ["7d", "30d", "month"] as const) {
    const [ps, pe] = presetRange(key);
    if (
      startOfLocalDay(s).getTime() === ps.getTime() &&
      startOfLocalDay(e).getTime() === pe.getTime()
    ) {
      return key;
    }
  }
  return "all";
});

function applyDatePreset(key: DatePresetKey): void {
  if (key === "all") {
    dateRange.value = null;
    return;
  }
  dateRange.value = presetRange(key);
}

const hasActiveTopFilters = computed(
  () => Boolean(dateRange.value || roundId.value || compareRoundId.value),
);

function resetTopFilters(): void {
  dateRange.value = null;
  roundId.value = "";
  compareRoundId.value = "";
}

function syncUrlQuery(): void {
  const next: Record<string, string> = {};
  if (dateRange.value?.[0]) {
    next.from = String(Math.floor(dateRange.value[0].getTime() / 1000));
  }
  if (dateRange.value?.[1]) {
    next.to = String(Math.floor(dateRange.value[1].getTime() / 1000) + 86399);
  }
  if (roundId.value) next.round_id = roundId.value;
  if (compareRoundId.value) next.compare_round_id = compareRoundId.value;
  if (activeTab.value !== "all") next.tab = activeTab.value;
  if (typeof router.replace === "function") {
    void router.replace({ query: next });
  }
}

/** Shared query string for the JSON report and the CSV export. `from` is
 * the local start of the first day; `to` is the local end of the last day
 * (picker Dates are local midnights), both as unix seconds. */
function queryString(options: { includeCounts?: boolean } = {}): string {
  const params = new URLSearchParams();
  if (dateRange.value?.[0]) {
    params.set("from", String(Math.floor(dateRange.value[0].getTime() / 1000)));
  }
  if (dateRange.value?.[1]) {
    params.set("to", String(Math.floor(dateRange.value[1].getTime() / 1000) + 86399));
  }
  if (roundId.value) {
    params.set("round_id", roundId.value);
  }
  if (options.includeCounts) {
    params.set("include_counts", "1");
  }
  const qs = params.toString();
  return qs === "" ? "" : `?${qs}`;
}

// --- Report & Compare Report ---

const report = ref<PerformanceReport | null>(null);
const compareReport = ref<PerformanceReport | null>(null);
const loading = ref(true);
const loadError = ref("");

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await api<PerformanceReport>(
      `/api/projects/${projectId}/performance${queryString({ includeCounts: true })}`,
    );
  } catch {
    loadError.value = t("page.performance.loadError");
  } finally {
    loading.value = false;
  }
}

async function loadCompare(): Promise<void> {
  if (!compareRoundId.value) {
    compareReport.value = null;
    return;
  }
  try {
    compareReport.value = await api<PerformanceReport>(
      `/api/projects/${projectId}/performance?round_id=${encodeURIComponent(compareRoundId.value)}&include_counts=1`,
    );
  } catch {
    compareReport.value = null;
  }
}

async function loadRounds(): Promise<void> {
  try {
    const res = await api<{ rounds: Round[] }>(`/api/projects/${projectId}/rounds`);
    rounds.value = res.rounds;
  } catch {
    // The round dropdown only narrows the report; the unfiltered report
    // still works when this call fails, so stay silent.
  }
}

// --- CSV download (same filters, Blob) ---

const downloading = ref(false);

async function triggerCsvDownload(url: string, filename: string): Promise<void> {
  downloading.value = true;
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok) {
      throw new Error(`CSV export failed: ${res.status}`);
    }
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 100);
  } catch {
    toast.error(t("page.performance.csvError"));
  } finally {
    downloading.value = false;
  }
}

function downloadCsv(): void {
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  void triggerCsvDownload(
    `/v1/projects/${projectId}/performance.csv${queryString()}`,
    `performance-${projectId}-${dateStr}.csv`,
  );
}

// --- Aggregate KPIs & Δ comparisons ---

type MetricTone = "default" | "success" | "warning" | "danger";

function aggregateRate(
  rows: RaterPerformance[],
  pickCount: (r: RaterPerformance) => RateCount | undefined,
  pickRate: (r: RaterPerformance) => number | null,
): { rate: number | null; num: number; den: number } {
  let num = 0;
  let den = 0;
  let hasCounts = false;
  for (const r of rows) {
    const c = pickCount(r);
    if (c) {
      hasCounts = true;
      num += c.num;
      den += c.den;
    }
  }
  if (hasCounts) {
    return { rate: den === 0 ? null : num / den, num, den };
  }
  const valid = rows.map(pickRate).filter((v): v is number => v !== null);
  if (valid.length === 0) return { rate: null, num: 0, den: 0 };
  const mean = valid.reduce((a, b) => a + b, 0) / valid.length;
  return { rate: mean, num: 0, den: valid.length };
}

function computeSummaryStats(src: PerformanceReport | null) {
  const raters = src?.raters ?? [];
  const arbitrators = src?.arbitrators ?? [];
  const llmJudges = src?.llm_judges ?? [];
  const totalCompleted = raters.reduce((sum, r) => sum + r.completed, 0);
  const dailyVals = raters
    .map((r) => r.daily_avg)
    .filter((v): v is number => v !== null);
  const avgDaily =
    dailyVals.length > 0 ? dailyVals.reduce((a, b) => a + b, 0) / dailyVals.length : null;

  const agreement = aggregateRate(
    raters,
    (r) => r.counts?.agreement,
    (r) => r.agreement_rate,
  );
  const golden = aggregateRate(
    raters,
    (r) => r.counts?.golden,
    (r) => r.golden_accuracy,
  );
  const overturned = aggregateRate(
    raters,
    (r) => r.counts?.overturned,
    (r) => r.overturned_rate,
  );

  return {
    raterCount: raters.length,
    arbitratorCount: arbitrators.length,
    llmCount: llmJudges.length,
    totalCompleted,
    avgDaily,
    agreement,
    golden,
    overturned,
  };
}

const summaryStats = computed(() => computeSummaryStats(report.value));
const compareStats = computed(() =>
  compareReport.value ? computeSummaryStats(compareReport.value) : null,
);

function rateTone(
  value: number | null | undefined,
  direction: "higher" | "lower",
  goodThreshold: number,
  warnThreshold: number,
): MetricTone {
  if (value === null || value === undefined || !Number.isFinite(value)) return "default";
  if (direction === "higher") {
    if (value >= goodThreshold) return "success";
    if (value < warnThreshold) return "danger";
    return "warning";
  }
  if (value <= goodThreshold) return "success";
  if (value > warnThreshold) return "danger";
  return "warning";
}

function formatRateDelta(curr: number | null, prev: number | null): string {
  if (curr === null || prev === null) return "";
  const diff = (curr - prev) * 100;
  if (Math.abs(diff) < 0.05) return "";
  return `${diff > 0 ? "+" : ""}${diff.toFixed(1)}%`;
}

function formatCountDelta(curr: number, prev: number | undefined): string {
  if (prev === undefined) return "";
  const diff = curr - prev;
  if (diff === 0) return "";
  return `${diff > 0 ? "+" : ""}${diff}`;
}

// --- Compare lookup maps ---

const compareRaterById = computed(
  () => new Map((compareReport.value?.raters ?? []).map((r) => [r.user_id, r])),
);
const compareArbById = computed(
  () => new Map((compareReport.value?.arbitrators ?? []).map((r) => [r.user_id, r])),
);
const compareLlmById = computed(
  () => new Map((compareReport.value?.llm_judges ?? []).map((r) => [r.llm_config_id, r])),
);

// --- Quadrant scatter plot (P2) ---

interface QuadrantPoint {
  userId: string;
  name: string;
  completed: number;
  quality: number;
  xPct: number;
  yPct: number;
  tone: MetricTone;
}

const quadrantPoints = computed<QuadrantPoint[]>(() => {
  const raters = (report.value?.raters ?? []).filter((r) => r.completed > 0);
  if (raters.length < 2) return [];
  const raw = raters
    .map((r) => {
      const quality =
        r.golden_accuracy ??
        r.agreement_rate ??
        (r.overturned_rate !== null ? 1 - r.overturned_rate : null);
      if (quality === null) return null;
      return { userId: r.user_id, name: r.name, completed: r.completed, quality };
    })
    .filter((item): item is NonNullable<typeof item> => item !== null);
  if (raw.length < 2) return [];

  const maxCompleted = Math.max(...raw.map((p) => p.completed), 1);
  return raw.map((p) => ({
    ...p,
    xPct: 8 + (p.completed / maxCompleted) * 84,
    yPct: 92 - Math.min(1, Math.max(0, p.quality)) * 84,
    tone: rateTone(p.quality, "higher", 0.85, 0.7),
  }));
});

const hoveredQuadrantId = ref<string | null>(null);

// --- Tabs ---

const tabItems = computed(() => [
  { key: "all", label: t("page.performance.tabs.all") },
  {
    key: "raters",
    label: `${t("page.performance.tabs.raters")} (${report.value?.raters.length ?? 0})`,
  },
  {
    key: "arbitrators",
    label: `${t("page.performance.tabs.arbitrators")} (${report.value?.arbitrators.length ?? 0})`,
  },
  {
    key: "llmJudges",
    label: `${t("page.performance.tabs.llmJudges")} (${report.value?.llm_judges.length ?? 0})`,
  },
  {
    key: "judgments",
    label: `${t("page.performance.tabs.judgments")} (${judgmentTotal.value})`,
  },
]);

// --- Table columns ---

const raterColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.raters.colName"),
    minWidth: 120,
    fixed: "left" as const,
    overflowTooltip: true,
    sortable: true,
    mobile: { primary: true },
  },
  {
    key: "completed",
    label: t("page.performance.raters.colCompleted"),
    width: 118,
    align: "right" as const,
    mono: true,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipCompleted"),
    mobile: { order: 10 },
  },
  {
    key: "daily_avg",
    label: t("page.performance.raters.colDailyAvg"),
    width: 124,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipDailyAvg"),
    mobile: { order: 20 },
  },
  {
    key: "agreement_rate",
    label: t("page.performance.raters.colAgreement"),
    width: 142,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipAgreement"),
    mobile: { order: 30 },
  },
  {
    key: "overturned_rate",
    label: t("page.performance.raters.colOverturned"),
    width: 156,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipOverturned"),
    mobile: { order: 40 },
  },
  {
    key: "resample_overturned_rate",
    label: t("page.performance.raters.colResampleOverturned"),
    width: 142,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipResampleOverturned"),
    mobile: { order: 50 },
  },
  {
    key: "golden_accuracy",
    label: t("page.performance.raters.colGolden"),
    width: 156,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.raters.tipGolden"),
    mobile: { order: 60 },
  },
  {
    key: "actions",
    label: t("page.performance.raters.colActions"),
    width: 88,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const arbitratorColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.arbitrators.colName"),
    minWidth: 140,
    fixed: "left" as const,
    overflowTooltip: true,
    sortable: true,
    mobile: { primary: true },
  },
  {
    key: "arbitrated",
    label: t("page.performance.arbitrators.colArbitrated"),
    width: 120,
    align: "right" as const,
    mono: true,
    sortable: true,
    headerTooltip: t("page.performance.arbitrators.tipArbitrated"),
    mobile: { order: 10 },
  },
  {
    key: "upheld_rate",
    label: t("page.performance.arbitrators.colUpheld"),
    width: 135,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.arbitrators.tipUpheld"),
    mobile: { order: 20 },
  },
  {
    key: "actions",
    label: t("page.performance.arbitrators.colActions"),
    width: 88,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const llmJudgeColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.llmJudges.colName"),
    minWidth: 140,
    fixed: "left" as const,
    overflowTooltip: true,
    sortable: true,
    mobile: { primary: true },
  },
  {
    key: "model",
    label: t("page.performance.llmJudges.colModel"),
    minWidth: 160,
    overflowTooltip: true,
    sortable: true,
    mobile: { order: 10 },
  },
  {
    key: "judged",
    label: t("page.performance.llmJudges.colJudged"),
    width: 120,
    align: "right" as const,
    mono: true,
    sortable: true,
    headerTooltip: t("page.performance.llmJudges.tipJudged"),
    mobile: { order: 20 },
  },
  {
    key: "overturned_rate",
    label: t("page.performance.llmJudges.colOverturned"),
    width: 135,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.llmJudges.tipOverturned"),
    mobile: { order: 30 },
  },
  {
    key: "final_agreement_rate",
    label: t("page.performance.llmJudges.colFinalAgreement"),
    width: 156,
    align: "right" as const,
    sortable: true,
    headerTooltip: t("page.performance.llmJudges.tipFinalAgreement"),
    mobile: { order: 40 },
  },
  {
    key: "actions",
    label: t("page.performance.llmJudges.colActions"),
    width: 88,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const raterRows = computed(() => asTableRows(report.value?.raters ?? []));
const arbitratorRows = computed(() => asTableRows(report.value?.arbitrators ?? []));
const llmJudgeRows = computed(() => asTableRows(report.value?.llm_judges ?? []));

// --- Formatting ---

/** Rates arrive as 0-1 fractions; render as percentages with one decimal.
 * Null (zero denominator) renders as an em dash. */
function formatRate(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? t("page.performance.noValue")
    : `${(value * 100).toFixed(1)}%`;
}

function formatAvg(value: number | null | undefined): string {
  return value === null || value === undefined || !Number.isFinite(value)
    ? t("page.performance.noValue")
    : value.toFixed(1);
}

function rateClass(
  value: number | null | undefined,
  direction: "higher" | "lower",
  good: number,
  warn: number,
): string {
  const tone = rateTone(value, direction, good, warn);
  return tone === "default" ? "" : `rate--${tone}`;
}

function formatCountBadge(count: RateCount | undefined): string {
  if (!count || count.den === 0) return "";
  return `${count.num}/${count.den}`;
}

// --- Judgments drilldown ---

interface JudgmentRow {
  id: string;
  judge_name: string | null;
  source: string;
  grade: number;
  reason: string | null;
  round_id: string;
  round_name: string;
  query_id?: string;
  query_text: string;
  product_title: string | null;
  created_at: string;
}

const judgmentsSectionRef = ref<HTMLElement | null>(null);
const judgmentRows = ref<JudgmentRow[]>([]);
const judgmentTotal = ref(0);
const judgmentPage = ref(1);
const judgmentPageSize = 20;
const syncJudgmentFilters = ref(true);
const judgmentUserId = ref("");
const judgmentLlmConfigId = ref("");
const judgmentRoundId = ref("");
const judgmentSource = ref("");
const judgmentGrade = ref("");
const judgmentSearch = ref("");
const judgmentSearchDebounced = ref("");
const judgmentsLoading = ref(true);
const judgmentsError = ref("");
const drilldownContext = ref<{ roundId: string; queryId: string; roundName: string } | null>(
  null,
);

let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(judgmentSearch, (val) => {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    judgmentSearchDebounced.value = val.trim();
  }, 300);
});
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});

const judgmentColumns = computed(() => [
  {
    key: "created_at",
    label: t("page.performance.judgments.colTime"),
    width: 165,
    mobile: { order: 50 },
  },
  {
    key: "judge_name",
    label: t("page.performance.judgments.colJudge"),
    minWidth: 130,
    overflowTooltip: true,
    mobile: { order: 60 },
  },
  {
    key: "round_name",
    label: t("page.performance.judgments.colRound"),
    minWidth: 130,
    overflowTooltip: true,
    mobile: { order: 70 },
  },
  {
    key: "query_text",
    label: t("page.performance.judgments.colQuery"),
    minWidth: 190,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "product_title",
    label: t("page.performance.judgments.colProduct"),
    minWidth: 170,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  {
    key: "grade",
    label: t("page.performance.judgments.colGrade"),
    width: 82,
    align: "center" as const,
    mobile: { order: 20 },
  },
  {
    key: "source",
    label: t("page.performance.judgments.colSource"),
    width: 90,
    mobile: { order: 30 },
  },
  {
    key: "reason",
    label: t("page.performance.judgments.colReason"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { order: 40 },
  },
  {
    key: "actions",
    label: t("page.performance.judgments.colActions"),
    width: 88,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const judgmentUserOptions = computed(() => {
  const seen = new Set<string>();
  const list: { value: string; label: string }[] = [];
  for (const r of report.value?.raters ?? []) {
    if (!seen.has(r.user_id)) {
      seen.add(r.user_id);
      list.push({ value: r.user_id, label: r.name });
    }
  }
  for (const a of report.value?.arbitrators ?? []) {
    if (!seen.has(a.user_id)) {
      seen.add(a.user_id);
      list.push({ value: a.user_id, label: a.name });
    }
  }
  return list;
});

const judgmentLlmOptions = computed(() =>
  (report.value?.llm_judges ?? []).map((j) => ({
    value: j.llm_config_id,
    label: j.name,
  })),
);

const judgmentSourceOptions = computed(() => [
  { value: "human", label: t("page.performance.judgments.source.human") },
  { value: "llm", label: t("page.performance.judgments.source.llm") },
  { value: "arbitration", label: t("page.performance.judgments.source.arbitration") },
  { value: "reused", label: t("page.performance.judgments.source.reused") },
  { value: "resample", label: t("page.performance.judgments.source.resample") },
]);

const judgmentGradeOptions = [
  { value: "3", label: "3/3" },
  { value: "2", label: "2/3" },
  { value: "1", label: "1/3" },
  { value: "0", label: "0/3" },
];

const activeDrilldownLabel = computed(() => {
  if (judgmentUserId.value) {
    return (
      judgmentUserOptions.value.find((o) => o.value === judgmentUserId.value)?.label ??
      judgmentUserId.value
    );
  }
  if (judgmentLlmConfigId.value) {
    return (
      judgmentLlmOptions.value.find((o) => o.value === judgmentLlmConfigId.value)?.label ??
      judgmentLlmConfigId.value
    );
  }
  return "";
});

function clearDrilldown(): void {
  judgmentUserId.value = "";
  judgmentLlmConfigId.value = "";
}

function drillDownToUser(userId: string): void {
  judgmentLlmConfigId.value = "";
  judgmentUserId.value = userId;
  if (activeTab.value !== "all") {
    activeTab.value = "judgments";
  }
  judgmentsSectionRef.value?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function drillDownToLlm(llmConfigId: string): void {
  judgmentUserId.value = "";
  judgmentLlmConfigId.value = llmConfigId;
  if (activeTab.value !== "all") {
    activeTab.value = "judgments";
  }
  judgmentsSectionRef.value?.scrollIntoView?.({ behavior: "smooth", block: "start" });
}

function openJudgmentContext(row: Record<string, unknown>): void {
  const queryId = typeof row.query_id === "string" ? row.query_id : "";
  const rId = typeof row.round_id === "string" ? row.round_id : "";
  const rName = typeof row.round_name === "string" ? row.round_name : "";
  if (!queryId || !rId) return;
  drilldownContext.value = { roundId: rId, queryId, roundName: rName };
}

const judgmentTableRows = computed(() => asTableRows(judgmentRows.value));

function buildJudgmentParams(includePaging: boolean): URLSearchParams {
  const params = new URLSearchParams();
  if (includePaging) {
    params.set("limit", String(judgmentPageSize));
    params.set("offset", String((judgmentPage.value - 1) * judgmentPageSize));
  }
  if (judgmentUserId.value) params.set("user_id", judgmentUserId.value);
  if (judgmentLlmConfigId.value) params.set("llm_config_id", judgmentLlmConfigId.value);
  if (judgmentSource.value) params.set("source", judgmentSource.value);
  if (judgmentGrade.value !== "") params.set("grade", judgmentGrade.value);
  if (judgmentSearchDebounced.value) params.set("q", judgmentSearchDebounced.value);

  const effectiveRoundId = syncJudgmentFilters.value ? roundId.value : judgmentRoundId.value;
  if (effectiveRoundId) params.set("round_id", effectiveRoundId);

  if (syncJudgmentFilters.value) {
    if (dateRange.value?.[0]) {
      params.set("from", String(Math.floor(dateRange.value[0].getTime() / 1000)));
    }
    if (dateRange.value?.[1]) {
      params.set("to", String(Math.floor(dateRange.value[1].getTime() / 1000) + 86399));
    }
  }
  return params;
}

async function loadJudgments(): Promise<void> {
  judgmentsLoading.value = true;
  judgmentsError.value = "";
  try {
    const params = buildJudgmentParams(true);
    const res = await api<{ judgments: JudgmentRow[]; total: number }>(
      `/api/projects/${projectId}/judgments?${params}`,
    );
    judgmentRows.value = res.judgments;
    judgmentTotal.value = res.total;
  } catch {
    judgmentsError.value = t("page.performance.judgments.loadError");
  } finally {
    judgmentsLoading.value = false;
  }
}

function downloadJudgmentsCsv(): void {
  const params = buildJudgmentParams(false);
  const qs = params.toString();
  const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  void triggerCsvDownload(
    `/v1/projects/${projectId}/judgments.csv${qs ? `?${qs}` : ""}`,
    `judgments-${projectId}-${dateStr}.csv`,
  );
}

function judgmentSourceLabel(source: string): string {
  const key = `page.performance.judgments.source.${source}`;
  return te(key) ? t(key) : source;
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

watch(
  [
    judgmentUserId,
    judgmentLlmConfigId,
    judgmentRoundId,
    judgmentSource,
    judgmentGrade,
    judgmentSearchDebounced,
    syncJudgmentFilters,
  ],
  () => {
    if (judgmentPage.value !== 1) {
      judgmentPage.value = 1; // re-triggers via the page watcher
      return;
    }
    void loadJudgments();
  },
);

watch(judgmentPage, loadJudgments);

watch([dateRange, roundId], () => {
  if (roundId.value && compareRoundId.value === roundId.value) {
    compareRoundId.value = "";
  }
  syncUrlQuery();
  void load();
  if (syncJudgmentFilters.value) {
    if (judgmentPage.value !== 1) judgmentPage.value = 1;
    else void loadJudgments();
  }
});

watch(compareRoundId, () => {
  syncUrlQuery();
  void loadCompare();
});

watch(activeTab, syncUrlQuery);

onMounted(() => {
  void load();
  void loadRounds();
  void loadJudgments();
  if (compareRoundId.value) {
    void loadCompare();
  }
});
</script>

<template>
  <div class="performance-page qj-page">
    <PageHeader
      :title="t('page.performance.title')"
      :subtitle="t('page.performance.subtitle')"
    >
      <template #actions>
        <AppButton
          variant="primary"
          :loading="downloading"
          :disabled="downloading"
          :title="t('page.performance.filter.downloadCsvHint')"
          @click="downloadCsv"
        >
          {{
            downloading
              ? t("page.performance.filter.downloading")
              : t("page.performance.filter.downloadCsv")
          }}
        </AppButton>
      </template>
    </PageHeader>

    <FilterBar>
      <div class="date-presets" role="group" :aria-label="t('page.performance.filter.startPlaceholder')">
        <button
          v-for="preset in (['7d', '30d', 'month', 'all'] as const)"
          :key="preset"
          type="button"
          class="date-preset-btn"
          :class="{ 'date-preset-btn--active': activePreset === preset }"
          @click="applyDatePreset(preset)"
        >
          {{
            preset === "7d"
              ? t("page.performance.filter.preset7d")
              : preset === "30d"
                ? t("page.performance.filter.preset30d")
                : preset === "month"
                  ? t("page.performance.filter.presetMonth")
                  : t("page.performance.filter.presetAll")
          }}
        </button>
      </div>
      <AppDatePicker
        v-model="dateRange"
        :start-placeholder="t('page.performance.filter.startPlaceholder')"
        :end-placeholder="t('page.performance.filter.endPlaceholder')"
        :range-separator="t('page.performance.filter.rangeSeparator')"
        class="date-range"
      />
      <AppSelect
        v-model="roundId"
        :options="roundOptions"
        :placeholder="t('page.performance.filter.allRounds')"
        clearable
        class="round-select"
      />
      <AppSelect
        v-if="compareRoundOptions.length > 0"
        v-model="compareRoundId"
        :options="compareRoundOptions"
        :placeholder="t('page.performance.filter.comparePlaceholder')"
        clearable
        class="compare-select"
      />
      <AppButton v-if="hasActiveTopFilters" size="sm" @click="resetTopFilters">
        {{ t("page.performance.filter.reset") }}
      </AppButton>
    </FilterBar>

    <div v-if="report" class="performance-summary qj-metric-grid">
      <MetricTile
        :label="t('page.performance.summary.totalCompleted')"
        :value="
          compareStats
            ? `${summaryStats.totalCompleted} (${formatCountDelta(summaryStats.totalCompleted, compareStats.totalCompleted) || '0'})`
            : summaryStats.totalCompleted
        "
        :hint="
          t('page.performance.summary.ratersHint', {
            count: summaryStats.raterCount,
            avg: formatAvg(summaryStats.avgDaily),
          })
        "
      />
      <MetricTile
        :label="t('page.performance.summary.avgAgreement')"
        :value="
          compareStats && formatRateDelta(summaryStats.agreement.rate, compareStats.agreement.rate)
            ? `${formatRate(summaryStats.agreement.rate)} (${formatRateDelta(summaryStats.agreement.rate, compareStats.agreement.rate)})`
            : formatRate(summaryStats.agreement.rate)
        "
        :tone="rateTone(summaryStats.agreement.rate, 'higher', 0.85, 0.7)"
        :hint="
          t('page.performance.summary.agreementHint', {
            den: summaryStats.agreement.den,
          })
        "
      />
      <MetricTile
        :label="t('page.performance.summary.goldenAccuracy')"
        :value="
          compareStats && formatRateDelta(summaryStats.golden.rate, compareStats.golden.rate)
            ? `${formatRate(summaryStats.golden.rate)} (${formatRateDelta(summaryStats.golden.rate, compareStats.golden.rate)})`
            : formatRate(summaryStats.golden.rate)
        "
        :tone="rateTone(summaryStats.golden.rate, 'higher', 0.85, 0.7)"
        :hint="
          t('page.performance.summary.goldenHint', {
            num: summaryStats.golden.num,
            den: summaryStats.golden.den,
          })
        "
      />
      <MetricTile
        :label="t('page.performance.summary.overturnRate')"
        :value="
          compareStats &&
          formatRateDelta(summaryStats.overturned.rate, compareStats.overturned.rate)
            ? `${formatRate(summaryStats.overturned.rate)} (${formatRateDelta(summaryStats.overturned.rate, compareStats.overturned.rate)})`
            : formatRate(summaryStats.overturned.rate)
        "
        :tone="rateTone(summaryStats.overturned.rate, 'lower', 0.1, 0.25)"
        :hint="
          t('page.performance.summary.overturnHint', {
            arbs: summaryStats.arbitratorCount,
            llms: summaryStats.llmCount,
          })
        "
      />
    </div>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />

    <div v-if="loading && !report" class="skeleton-stack">
      <section v-for="i in 3" :key="i" class="skeleton-card">
        <AppSkeleton :rows="5" />
      </section>
    </div>

    <template v-if="report">
      <AppTabs v-model="activeTab" :items="tabItems" class="performance-tabs" />

      <!-- Raters leaderboard -->
      <section
        v-if="activeTab === 'all' || activeTab === 'raters'"
        class="report-card"
      >
        <SectionHeader :title="t('page.performance.raters.title')" />
        <DataTable
          :columns="raterColumns"
          :rows="raterRows"
          :loading="loading"
          :default-sort="{ prop: 'completed', order: 'descending' }"
          :empty-text="t('page.performance.raters.empty')"
          row-key="user_id"
          @row-click="(row) => drillDownToUser(String(row.user_id))"
        >
          <template #cell-completed="{ row }">
            <span class="numeric">{{ row.completed }}</span>
            <span
              v-if="
                compareRaterById.get(String(row.user_id)) &&
                formatCountDelta(
                  Number(row.completed),
                  compareRaterById.get(String(row.user_id))?.completed,
                )
              "
              class="delta-badge"
            >
              {{
                formatCountDelta(
                  Number(row.completed),
                  compareRaterById.get(String(row.user_id))?.completed,
                )
              }}
            </span>
          </template>
          <template #cell-daily_avg="{ row }">
            <span
              class="numeric"
              :title="row.daily_avg === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatAvg(row.daily_avg as number | null) }}
            </span>
          </template>
          <template #cell-agreement_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.agreement_rate as number | null, 'higher', 0.85, 0.7)"
              :title="row.agreement_rate === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatRate(row.agreement_rate as number | null) }}
              <span
                v-if="formatCountBadge((row as unknown as RaterPerformance).counts?.agreement)"
                class="rate-count"
              >
                ({{ formatCountBadge((row as unknown as RaterPerformance).counts?.agreement) }})
              </span>
            </span>
          </template>
          <template #cell-overturned_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.overturned_rate as number | null, 'lower', 0.1, 0.25)"
              :title="row.overturned_rate === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatRate(row.overturned_rate as number | null) }}
              <span
                v-if="formatCountBadge((row as unknown as RaterPerformance).counts?.overturned)"
                class="rate-count"
              >
                ({{ formatCountBadge((row as unknown as RaterPerformance).counts?.overturned) }})
              </span>
            </span>
          </template>
          <template #cell-resample_overturned_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="
                rateClass(row.resample_overturned_rate as number | null, 'lower', 0.1, 0.25)
              "
              :title="
                row.resample_overturned_rate === null
                  ? t('page.performance.noSampleTip')
                  : undefined
              "
            >
              {{ formatRate(row.resample_overturned_rate as number | null) }}
              <span
                v-if="
                  formatCountBadge(
                    (row as unknown as RaterPerformance).counts?.resample_overturned,
                  )
                "
                class="rate-count"
              >
                ({{
                  formatCountBadge(
                    (row as unknown as RaterPerformance).counts?.resample_overturned,
                  )
                }})
              </span>
            </span>
          </template>
          <template #cell-golden_accuracy="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.golden_accuracy as number | null, 'higher', 0.85, 0.7)"
              :title="row.golden_accuracy === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatRate(row.golden_accuracy as number | null) }}
              <span
                v-if="formatCountBadge((row as unknown as RaterPerformance).counts?.golden)"
                class="rate-count"
              >
                ({{ formatCountBadge((row as unknown as RaterPerformance).counts?.golden) }})
              </span>
            </span>
          </template>
          <template #cell-actions="{ row }">
            <AppButton
              v-if="row.user_id"
              size="sm"
              @click.stop="drillDownToUser(String(row.user_id))"
            >
              {{ t("page.performance.raters.viewDetails") }}
            </AppButton>
          </template>
        </DataTable>

        <!-- P2: Rater Output vs Quality Quadrant -->
        <div v-if="quadrantPoints.length >= 2" class="quadrant-card">
          <div class="quadrant-header">
            <span class="quadrant-title">{{ t("page.performance.quadrant.title") }}</span>
            <span class="quadrant-subtitle">{{ t("page.performance.quadrant.subtitle") }}</span>
          </div>
          <div class="quadrant-canvas-wrap">
            <svg
              viewBox="0 0 600 220"
              class="quadrant-svg"
              role="img"
              :aria-label="t('page.performance.quadrant.title')"
            >
              <line x1="48" y1="110" x2="576" y2="110" class="quadrant-axis-mid" />
              <line x1="312" y1="16" x2="312" y2="196" class="quadrant-axis-mid" />
              <rect x="48" y="16" width="528" height="180" class="quadrant-frame" />
              <text x="58" y="32" class="quadrant-label">
                {{ t("page.performance.quadrant.lowHigh") }}
              </text>
              <text x="566" y="32" text-anchor="end" class="quadrant-label">
                {{ t("page.performance.quadrant.highHigh") }}
              </text>
              <text x="58" y="188" class="quadrant-label">
                {{ t("page.performance.quadrant.lowLow") }}
              </text>
              <text x="566" y="188" text-anchor="end" class="quadrant-label">
                {{ t("page.performance.quadrant.highLow") }}
              </text>
              <g
                v-for="pt in quadrantPoints"
                :key="pt.userId"
                class="quadrant-point"
                @mouseenter="hoveredQuadrantId = pt.userId"
                @mouseleave="hoveredQuadrantId = null"
                @click="drillDownToUser(pt.userId)"
              >
                <circle
                  :cx="48 + (pt.xPct / 100) * 528"
                  :cy="16 + (pt.yPct / 100) * 180"
                  :r="hoveredQuadrantId === pt.userId ? 7 : 5"
                  :class="`quadrant-dot--${pt.tone}`"
                />
                <text
                  :x="48 + (pt.xPct / 100) * 528"
                  :y="16 + (pt.yPct / 100) * 180 - 9"
                  text-anchor="middle"
                  class="quadrant-point-name"
                >
                  {{ pt.name }}
                </text>
              </g>
            </svg>
          </div>
        </div>
      </section>

      <!-- Arbitrators leaderboard -->
      <section
        v-if="activeTab === 'all' || activeTab === 'arbitrators'"
        class="report-card"
      >
        <SectionHeader :title="t('page.performance.arbitrators.title')" />
        <DataTable
          :columns="arbitratorColumns"
          :rows="arbitratorRows"
          :loading="loading"
          :default-sort="{ prop: 'arbitrated', order: 'descending' }"
          :empty-text="t('page.performance.arbitrators.empty')"
          row-key="user_id"
          @row-click="(row) => drillDownToUser(String(row.user_id))"
        >
          <template #cell-arbitrated="{ row }">
            <span class="numeric">{{ row.arbitrated }}</span>
            <span
              v-if="
                compareArbById.get(String(row.user_id)) &&
                formatCountDelta(
                  Number(row.arbitrated),
                  compareArbById.get(String(row.user_id))?.arbitrated,
                )
              "
              class="delta-badge"
            >
              {{
                formatCountDelta(
                  Number(row.arbitrated),
                  compareArbById.get(String(row.user_id))?.arbitrated,
                )
              }}
            </span>
          </template>
          <template #cell-upheld_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.upheld_rate as number | null, 'higher', 0.85, 0.7)"
              :title="row.upheld_rate === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatRate(row.upheld_rate as number | null) }}
              <span
                v-if="formatCountBadge((row as unknown as ArbitratorPerformance).counts?.upheld)"
                class="rate-count"
              >
                ({{ formatCountBadge((row as unknown as ArbitratorPerformance).counts?.upheld) }})
              </span>
            </span>
          </template>
          <template #cell-actions="{ row }">
            <AppButton
              v-if="row.user_id"
              size="sm"
              @click.stop="drillDownToUser(String(row.user_id))"
            >
              {{ t("page.performance.arbitrators.viewDetails") }}
            </AppButton>
          </template>
        </DataTable>
      </section>

      <!-- AI judges leaderboard -->
      <section
        v-if="activeTab === 'all' || activeTab === 'llmJudges'"
        class="report-card"
      >
        <SectionHeader :title="t('page.performance.llmJudges.title')">
          <template v-if="llmJudgeRows.length === 0" #actions>
            <AppButton
              size="sm"
              @click="router.push(`/projects/${projectId}/llm-configs`)"
            >
              {{ t("page.performance.llmJudges.emptyCta") }}
            </AppButton>
          </template>
        </SectionHeader>
        <DataTable
          :columns="llmJudgeColumns"
          :rows="llmJudgeRows"
          :loading="loading"
          :default-sort="{ prop: 'judged', order: 'descending' }"
          :empty-text="t('page.performance.llmJudges.empty')"
          row-key="llm_config_id"
          @row-click="(row) => drillDownToLlm(String(row.llm_config_id))"
        >
          <template #cell-judged="{ row }">
            <span class="numeric">{{ row.judged }}</span>
            <span
              v-if="
                compareLlmById.get(String(row.llm_config_id)) &&
                formatCountDelta(
                  Number(row.judged),
                  compareLlmById.get(String(row.llm_config_id))?.judged,
                )
              "
              class="delta-badge"
            >
              {{
                formatCountDelta(
                  Number(row.judged),
                  compareLlmById.get(String(row.llm_config_id))?.judged,
                )
              }}
            </span>
          </template>
          <template #cell-overturned_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.overturned_rate as number | null, 'lower', 0.1, 0.25)"
              :title="row.overturned_rate === null ? t('page.performance.noSampleTip') : undefined"
            >
              {{ formatRate(row.overturned_rate as number | null) }}
              <span
                v-if="
                  formatCountBadge((row as unknown as LlmJudgePerformance).counts?.overturned)
                "
                class="rate-count"
              >
                ({{
                  formatCountBadge((row as unknown as LlmJudgePerformance).counts?.overturned)
                }})
              </span>
            </span>
          </template>
          <template #cell-final_agreement_rate="{ row }">
            <span
              class="rate-cell numeric"
              :class="rateClass(row.final_agreement_rate as number | null, 'higher', 0.85, 0.7)"
              :title="
                row.final_agreement_rate === null ? t('page.performance.noSampleTip') : undefined
              "
            >
              {{ formatRate(row.final_agreement_rate as number | null) }}
              <span
                v-if="
                  formatCountBadge(
                    (row as unknown as LlmJudgePerformance).counts?.final_agreement,
                  )
                "
                class="rate-count"
              >
                ({{
                  formatCountBadge(
                    (row as unknown as LlmJudgePerformance).counts?.final_agreement,
                  )
                }})
              </span>
            </span>
          </template>
          <template #cell-actions="{ row }">
            <AppButton
              v-if="row.llm_config_id"
              size="sm"
              @click.stop="drillDownToLlm(String(row.llm_config_id))"
            >
              {{ t("page.performance.llmJudges.viewDetails") }}
            </AppButton>
          </template>
        </DataTable>
      </section>

      <!-- Judgments drilldown -->
      <section
        v-if="activeTab === 'all' || activeTab === 'judgments'"
        ref="judgmentsSectionRef"
        class="report-card"
      >
        <SectionHeader
          :title="t('page.performance.judgments.title')"
          :description="t('page.performance.judgments.description')"
        >
          <template #actions>
            <div class="judgments-header-actions">
              <label class="sync-toggle">
                <AppSwitch v-model="syncJudgmentFilters" />
                <span>{{ t("page.performance.judgments.syncFilters") }}</span>
              </label>
              <AppButton size="sm" :disabled="downloading" @click="downloadJudgmentsCsv">
                {{ t("page.performance.judgments.downloadCsv") }}
              </AppButton>
            </div>
          </template>
        </SectionHeader>

        <div class="judgments-toolbar">
          <div v-if="activeDrilldownLabel" class="drilldown-pill">
            <AppTag type="info">
              {{ t("page.performance.judgments.activeDrilldown", { name: activeDrilldownLabel }) }}
            </AppTag>
            <AppButton size="sm" @click="clearDrilldown">
              {{ t("page.performance.judgments.clearDrilldown") }}
            </AppButton>
          </div>
          <AppInput
            v-model="judgmentSearch"
            :placeholder="t('page.performance.judgments.searchPlaceholder')"
            clearable
            class="judgments-search"
          />
          <AppSelect
            v-model="judgmentUserId"
            :options="judgmentUserOptions"
            :placeholder="t('page.performance.judgments.filterUser')"
            clearable
            class="judgments-filter"
          />
          <AppSelect
            v-if="judgmentLlmOptions.length > 0"
            v-model="judgmentLlmConfigId"
            :options="judgmentLlmOptions"
            :placeholder="t('page.performance.judgments.filterLlm')"
            clearable
            class="judgments-filter"
          />
          <AppSelect
            v-model="judgmentSource"
            :options="judgmentSourceOptions"
            :placeholder="t('page.performance.judgments.filterSource')"
            clearable
            class="judgments-filter-sm"
          />
          <AppSelect
            v-model="judgmentGrade"
            :options="judgmentGradeOptions"
            :placeholder="t('page.performance.judgments.filterGrade')"
            clearable
            class="judgments-filter-sm"
          />
          <AppSelect
            v-if="!syncJudgmentFilters"
            v-model="judgmentRoundId"
            :options="roundOptions"
            :placeholder="t('page.performance.filter.allRounds')"
            clearable
            class="judgments-filter"
          />
        </div>

        <ErrorState
          v-if="judgmentsError"
          :title="judgmentsError"
          @retry="loadJudgments"
        />
        <DataTable
          :columns="judgmentColumns"
          :rows="judgmentTableRows"
          :loading="judgmentsLoading"
          :empty-text="t('page.performance.judgments.empty')"
          row-key="id"
          @row-click="openJudgmentContext"
        >
          <template #cell-created_at="{ row }">
            <span class="numeric">{{ formatTime(String(row.created_at)) }}</span>
          </template>
          <template #cell-judge_name="{ row }">
            {{ row.judge_name ?? t("page.performance.noValue") }}
          </template>
          <template #cell-product_title="{ row }">
            {{ row.product_title ?? t("page.performance.noValue") }}
          </template>
          <template #cell-grade="{ row }">
            <GradeBadge
              v-if="row.grade !== undefined && row.grade !== null"
              :grade="Number(row.grade)"
              :max="3"
            />
            <span v-else>{{ t("page.performance.noValue") }}</span>
          </template>
          <template #cell-source="{ row }">
            <AppTag>{{ judgmentSourceLabel(String(row.source)) }}</AppTag>
          </template>
          <template #cell-reason="{ row }">
            {{ row.reason ?? t("page.performance.noValue") }}
          </template>
          <template #cell-actions="{ row }">
            <AppButton
              v-if="row.query_id"
              size="sm"
              @click.stop="openJudgmentContext(row)"
            >
              {{ t("page.performance.judgments.viewContext") }}
            </AppButton>
          </template>
        </DataTable>
        <AppPagination
          v-model:current-page="judgmentPage"
          :page-size="judgmentPageSize"
          :total="judgmentTotal"
          class="judgments-pagination"
        />
      </section>
    </template>

    <JudgmentDrilldown
      v-if="drilldownContext"
      :round-id="drilldownContext.roundId"
      :query-id="drilldownContext.queryId"
      :round-name="drilldownContext.roundName"
      @close="drilldownContext = null"
    />
  </div>
</template>

<style scoped>
.date-presets {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--line);
  background: var(--surface-raised);
}

.date-preset-btn {
  padding: 5px 10px;
  border: 0;
  border-right: 1px solid var(--line);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
  transition: background-color var(--motion), color var(--motion);
}

.date-preset-btn:last-child {
  border-right: 0;
}

.date-preset-btn:hover {
  color: var(--text);
  background: var(--surface-hover);
}

.date-preset-btn--active {
  background: var(--accent-soft);
  color: var(--accent-on-tint);
  font-weight: 600;
}

.date-range {
  max-width: 280px;
}

.round-select {
  width: 200px;
}

.compare-select {
  width: 180px;
}

.skeleton-stack {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.skeleton-card {
  padding: var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
}

.report-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.rate-cell {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.rate--success {
  color: var(--success);
  font-weight: 600;
}

.rate--warning {
  color: var(--warning-on-tint);
}

.rate--danger {
  color: var(--danger);
  font-weight: 600;
}

.rate-count {
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 400;
}

.delta-badge {
  margin-left: 4px;
  color: var(--accent-on-tint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.quadrant-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
}

.quadrant-header {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-2);
}

.quadrant-title {
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
}

.quadrant-subtitle {
  color: var(--text-faint);
  font-size: 11px;
}

.quadrant-canvas-wrap {
  width: 100%;
  overflow-x: auto;
}

.quadrant-svg {
  width: 100%;
  max-height: 220px;
  display: block;
}

.quadrant-frame {
  fill: none;
  stroke: var(--line);
  stroke-width: 1;
}

.quadrant-axis-mid {
  stroke: var(--line-strong);
  stroke-width: 1;
  stroke-dasharray: 4 4;
}

.quadrant-label {
  fill: var(--text-faint);
  font-size: 10px;
}

.quadrant-point {
  cursor: pointer;
}

.quadrant-point-name {
  fill: var(--text-muted);
  font-size: 10px;
}

.quadrant-dot--success {
  fill: var(--success);
}

.quadrant-dot--warning {
  fill: var(--warning);
}

.quadrant-dot--danger {
  fill: var(--danger);
}

.quadrant-dot--default {
  fill: var(--accent);
}

.judgments-header-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}

.sync-toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  color: var(--text-muted);
  font-size: 12px;
  cursor: pointer;
}

.judgments-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--line);
  background: var(--surface);
}

.drilldown-pill {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
}

.judgments-search {
  width: 220px;
}

.judgments-filter {
  width: 165px;
}

.judgments-filter-sm {
  width: 120px;
}

.judgments-pagination {
  margin-top: var(--space-1);
}

.numeric {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 639px) {
  .date-presets {
    width: 100%;
  }

  .date-preset-btn {
    flex: 1 1 0;
    padding: 6px 4px;
    text-align: center;
  }

  .date-range {
    max-width: 100%;
  }

  .round-select,
  .compare-select,
  .judgments-search,
  .judgments-filter,
  .judgments-filter-sm {
    width: 100%;
  }
}
</style>
