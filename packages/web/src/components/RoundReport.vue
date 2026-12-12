<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppSkeleton,
  AppSelect,
  DataTable,
  ErrorState,
  MetricTile,
  SectionHeader,
} from "../ui";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
  projectId?: string;
  /** Bumped by the parent after QC resamples / invalidation resolutions so
   *  the metrics reload against the changed finalized data. */
  refreshNonce?: number;
}>();

type GainMode = "exp" | "linear";
type WeightMode = "frequency" | "none";

interface MetricBucket {
  queries: number;
  ndcg: Record<string, number | null>;
}

interface MetricsReport {
  round_id: string;
  status: string;
  graded_pairs: number;
  total_pairs: number;
  ks: number[];
  gain: GainMode;
  weight: WeightMode;
  relevance_threshold: number;
  overall: {
    ndcg: Record<string, number | null>;
    precision: Record<string, number | null>;
    mrr: Record<string, number | null>;
  };
  by_category: Record<string, MetricBucket>;
  by_query_type: Record<string, MetricBucket>;
  coverage: {
    reused: number;
    human_agreed: number;
    human_llm: number;
    llm: number;
    arbitration: number;
    resample_overturns: number;
  };
}

// Panel visibility mirrors the API's requireRole gate; the backend still
// enforces 403 regardless. Raters/arbitrators never see this section.
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

const report = ref<MetricsReport | null>(null);
const loading = ref(false);
const loadError = ref("");

// Local view state: not persisted to the URL — switching gain/weight
// re-fetches, switching k just re-reads the already-fetched per-k values.
const selectedK = ref<number | null>(null);
const gain = ref<GainMode>("exp");
const weight = ref<WeightMode>("frequency");

interface SiblingRound {
  id: string;
  name: string;
  status: string;
}

interface CompareSummary {
  per_query: Array<{ delta: number | null }>;
}

const siblingRounds = ref<SiblingRound[]>([]);
const baselineRoundId = ref("");
const baselineReport = ref<MetricsReport | null>(null);
const baselineCompare = ref<CompareSummary | null>(null);

const baselineOptions = computed(() =>
  siblingRounds.value
    .filter((r) => r.id !== props.roundId)
    .map((r) => ({ value: r.id, label: r.name })),
);

const baselineName = computed(
  () => siblingRounds.value.find((r) => r.id === baselineRoundId.value)?.name ?? "",
);

const winTieLoss = computed(() => {
  if (!baselineCompare.value) return null;
  let win = 0;
  let tie = 0;
  let loss = 0;
  for (const row of baselineCompare.value.per_query) {
    if (row.delta === null) continue;
    if (row.delta > 1e-6) win += 1;
    else if (row.delta < -1e-6) loss += 1;
    else tie += 1;
  }
  if (win + tie + loss === 0) return null;
  return { win, tie, loss };
});

const isPartial = computed(
  () => report.value !== null && report.value.graded_pairs < report.value.total_pairs,
);

interface DrillRow {
  name: string;
  queries: number;
  ndcg: number | null;
}

function drillRows(buckets: Record<string, MetricBucket>): DrillRow[] {
  const k = selectedK.value;
  return Object.entries(buckets)
    .map(([name, bucket]) => ({
      name,
      queries: bucket.queries,
      ndcg: k === null ? null : (bucket.ndcg[String(k)] ?? null),
    }))
    .sort((a, b) => b.queries - a.queries || (a.name < b.name ? -1 : 1));
}

const categoryRows = computed(() => (report.value ? drillRows(report.value.by_category) : []));
const queryTypeRows = computed(() => (report.value ? drillRows(report.value.by_query_type) : []));

const categoryTableRows = computed(
  () => categoryRows.value as unknown as Record<string, unknown>[],
);
const queryTypeTableRows = computed(
  () => queryTypeRows.value as unknown as Record<string, unknown>[],
);

const kOptions = computed(() =>
  (report.value?.ks ?? []).map((k) => ({ value: String(k), label: String(k) })),
);
const gainOptions = computed(() => [
  { value: "exp", label: t("page.roundDetail.report.gainExp") },
  { value: "linear", label: t("page.roundDetail.report.gainLinear") },
]);
const weightOptions = computed(() => [
  { value: "frequency", label: t("page.roundDetail.report.weightFrequency") },
  { value: "none", label: t("page.roundDetail.report.weightNone") },
]);

const drillColumns = computed(() => [
  { key: "name", label: t("page.roundDetail.report.colName"), minWidth: 200 },
  { key: "queries", label: t("page.roundDetail.report.colQueries"), width: 120 },
  {
    key: "ndcg",
    label: t("page.roundDetail.report.colNdcg", { k: selectedK.value }),
    width: 140,
  },
]);

interface CoverageSegment {
  key: "reused" | "human_agreed" | "human_llm" | "llm" | "arbitration";
  count: number;
  percent: number;
}

const coverageSegments = computed<CoverageSegment[]>(() => {
  if (!report.value || report.value.graded_pairs === 0) return [];
  const { coverage, graded_pairs: total } = report.value;
  return (["reused", "human_agreed", "human_llm", "llm", "arbitration"] as const)
    .map((key) => ({
      key,
      count: coverage[key],
      percent: (coverage[key] / total) * 100,
    }))
    .filter((segment) => segment.count > 0);
});

function formatValue(value: number | null | undefined): string {
  if (value === null || value === undefined) return t("page.roundDetail.report.noData");
  return value.toFixed(4);
}

function overallValue(metric: "ndcg" | "precision" | "mrr"): number | null {
  if (!report.value || selectedK.value === null) return null;
  return report.value.overall[metric][String(selectedK.value)] ?? null;
}

function baselineDelta(metric: "ndcg" | "precision" | "mrr"): number | null {
  if (!baselineReport.value || selectedK.value === null) return null;
  const curr = overallValue(metric);
  const base = baselineReport.value.overall[metric][String(selectedK.value)] ?? null;
  if (curr === null || base === null) return null;
  return curr - base;
}

function baselineHint(metric: "ndcg" | "precision" | "mrr"): string {
  const delta = baselineDelta(metric);
  if (delta === null) return "";
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  return t("page.roundDetail.report.baselineDelta", {
    delta: `${sign}${Math.abs(delta).toFixed(4)}`,
  });
}

function baselineTone(metric: "ndcg" | "precision" | "mrr"): "default" | "success" | "warning" {
  const delta = baselineDelta(metric);
  if (delta === null || Math.abs(delta) < 1e-6) return "default";
  return delta > 0 ? "success" : "warning";
}

function onKChange(value: string | string[]): void {
  const raw = Array.isArray(value) ? value[0] : value;
  const next = Number(raw);
  if (Number.isFinite(next)) {
    selectedK.value = next;
    void loadBaselineCompare();
  }
}

function onGainChange(value: string | string[]): void {
  const next = Array.isArray(value) ? value[0] : value;
  if (next !== "exp" && next !== "linear") return;
  gain.value = next;
  onParamsChange();
}

function onWeightChange(value: string | string[]): void {
  const next = Array.isArray(value) ? value[0] : value;
  if (next !== "frequency" && next !== "none") return;
  weight.value = next;
  onParamsChange();
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const params = new URLSearchParams({ gain: gain.value, weight: weight.value });
    const data = await api<MetricsReport>(`/api/rounds/${props.roundId}/metrics?${params}`);
    report.value = data;
    // Keep the current k if the new response still offers it; otherwise
    // fall back to 10 (the conventional default) or the first available k.
    if (selectedK.value === null || !data.ks.includes(selectedK.value)) {
      selectedK.value = data.ks.includes(10) ? 10 : (data.ks[0] ?? null);
    }
  } catch {
    loadError.value = t("page.roundDetail.report.loadError");
  } finally {
    loading.value = false;
  }
}

async function loadBaselineMetrics(): Promise<void> {
  if (!baselineRoundId.value) {
    baselineReport.value = null;
    return;
  }
  try {
    const params = new URLSearchParams({ gain: gain.value, weight: weight.value });
    baselineReport.value = await api<MetricsReport>(
      `/api/rounds/${baselineRoundId.value}/metrics?${params}`,
    );
  } catch {
    baselineReport.value = null;
  }
}

async function loadBaselineCompare(): Promise<void> {
  if (!baselineRoundId.value || selectedK.value === null) {
    baselineCompare.value = null;
    return;
  }
  try {
    baselineCompare.value = await api<CompareSummary>(
      `/api/rounds/${baselineRoundId.value}/compare/${props.roundId}?k=${selectedK.value}`,
    );
  } catch {
    baselineCompare.value = null;
  }
}

async function loadSiblingRounds(): Promise<void> {
  if (!props.projectId) return;
  try {
    const res = await api<{ rounds: SiblingRound[] }>(`/api/projects/${props.projectId}/rounds`);
    siblingRounds.value = res.rounds;
    if (!baselineRoundId.value) {
      const done = res.rounds.find((r) => r.id !== props.roundId && r.status === "done");
      if (done) {
        baselineRoundId.value = done.id;
        void Promise.allSettled([loadBaselineMetrics(), loadBaselineCompare()]);
      }
    }
  } catch {
    siblingRounds.value = [];
  }
}

function onBaselineChange(value: string | string[]): void {
  baselineRoundId.value = Array.isArray(value) ? (value[0] ?? "") : value;
  void Promise.allSettled([loadBaselineMetrics(), loadBaselineCompare()]);
}

function onParamsChange(): void {
  void load();
  if (baselineRoundId.value) void loadBaselineMetrics();
}

// Parent-driven refresh: a resample / invalidation resolution elsewhere on
// the page changed the finalized pairs these metrics are computed from.
watch(
  () => props.refreshNonce,
  () => {
    if (canManage.value) {
      void load();
      if (baselineRoundId.value) {
        void Promise.allSettled([loadBaselineMetrics(), loadBaselineCompare()]);
      }
    }
  },
);

onMounted(() => {
  if (canManage.value) {
    void load().then(() => loadSiblingRounds());
  }
});
</script>

<template>
  <section v-if="canManage" class="report-panel">
    <SectionHeader :title="t('page.roundDetail.report.title')">
      <template #actions>
        <AppButton variant="ghost" size="sm" :loading="loading" @click="load">
          {{ t("page.roundDetail.report.refresh") }}
        </AppButton>
      </template>
    </SectionHeader>

    <AppSkeleton v-if="loading && !report" :rows="4" />
    <ErrorState v-else-if="loadError" :title="loadError" @retry="load" />

    <template v-else-if="report">
      <AppAlert
        v-if="isPartial"
        type="info"
        :title="
          t('page.roundDetail.report.partial', {
            graded: report.graded_pairs,
            total: report.total_pairs,
          })
        "
        class="report-partial"
        :closable="false"
      />

      <div class="report-controls">
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.kLabel") }}</span>
          <AppSelect
            :model-value="selectedK === null ? '' : String(selectedK)"
            :options="kOptions"
            class="report-select report-select--k"
            @update:model-value="onKChange"
          />
        </div>
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.gainLabel") }}</span>
          <AppSelect
            :model-value="gain"
            :options="gainOptions"
            class="report-select report-select--gain"
            @update:model-value="onGainChange"
          />
        </div>
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.weightLabel") }}</span>
          <AppSelect
            :model-value="weight"
            :options="weightOptions"
            class="report-select report-select--weight"
            @update:model-value="onWeightChange"
          />
        </div>
        <div v-if="baselineOptions.length > 0" class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.baselineLabel") }}</span>
          <AppSelect
            :model-value="baselineRoundId"
            :options="baselineOptions"
            :placeholder="t('page.roundDetail.report.baselinePlaceholder')"
            clearable
            class="report-select report-select--baseline"
            @update:model-value="onBaselineChange"
          />
        </div>
      </div>

      <div class="report-metrics">
        <MetricTile
          :label="`NDCG@${selectedK}`"
          :value="formatValue(overallValue('ndcg'))"
          :hint="baselineHint('ndcg')"
          :tone="baselineTone('ndcg')"
        />
        <MetricTile
          :label="`Precision@${selectedK}`"
          :value="formatValue(overallValue('precision'))"
          :hint="baselineHint('precision')"
          :tone="baselineTone('precision')"
        />
        <MetricTile
          :label="`MRR@${selectedK}`"
          :value="formatValue(overallValue('mrr'))"
          :hint="baselineHint('mrr')"
          :tone="baselineTone('mrr')"
        />
      </div>

      <div v-if="baselineRoundId && winTieLoss" class="report-baseline-summary">
        {{
          t("page.roundDetail.report.baselineSummary", {
            name: baselineName,
            win: winTieLoss.win,
            tie: winTieLoss.tie,
            loss: winTieLoss.loss,
          })
        }}
      </div>

      <div class="report-coverage">
        <h3 class="report-section-title">{{ t("page.roundDetail.report.coverageTitle") }}</h3>
        <template v-if="coverageSegments.length > 0">
          <div class="coverage-bar">
            <div
              v-for="segment in coverageSegments"
              :key="segment.key"
              class="coverage-segment"
              :class="`coverage-${segment.key}`"
              :style="{ width: `${segment.percent}%` }"
            />
          </div>
          <div class="coverage-legend">
            <span v-for="segment in coverageSegments" :key="segment.key" class="coverage-legend-item">
              <span class="coverage-dot" :class="`coverage-${segment.key}`" />
              {{ t(`page.roundDetail.report.coverage.${segment.key}`) }}
              {{ segment.count }}（{{ segment.percent.toFixed(1) }}%）
            </span>
          </div>
          <div v-if="report.coverage.resample_overturns > 0" class="coverage-overturns">
            {{ t("page.roundDetail.report.overturns", { count: report.coverage.resample_overturns }) }}
          </div>
        </template>
        <p v-else class="report-empty">{{ t("page.roundDetail.report.noData") }}</p>
      </div>

      <div v-if="categoryRows.length > 0" class="report-drill">
        <h3 class="report-section-title">{{ t("page.roundDetail.report.drillCategoryTitle") }}</h3>
        <DataTable :columns="drillColumns" :rows="categoryTableRows">
          <template #cell-ndcg="{ row }">
            {{ formatValue(row.ndcg as number | null) }}
          </template>
        </DataTable>
      </div>

      <div v-if="queryTypeRows.length > 0" class="report-drill">
        <h3 class="report-section-title">{{ t("page.roundDetail.report.drillQueryTypeTitle") }}</h3>
        <DataTable :columns="drillColumns" :rows="queryTypeTableRows">
          <template #cell-ndcg="{ row }">
            {{ formatValue(row.ndcg as number | null) }}
          </template>
        </DataTable>
      </div>
    </template>
  </section>
</template>

<style scoped>
.report-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  margin-top: var(--space-4);
}
.report-partial {
  margin-bottom: 0;
}
.report-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-4);
}
.report-control {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.report-control-label {
  color: var(--text-faint);
  font-size: 12px;
}
.report-select {
  width: 140px;
}
.report-select--k {
  width: 88px;
}
.report-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: var(--space-3);
}
.report-section-title {
  margin: 0 0 var(--space-2);
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.4;
  text-transform: uppercase;
}
.report-coverage {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.coverage-bar {
  display: flex;
  height: 14px;
  overflow: hidden;
  background: var(--line);
}
.coverage-segment {
  height: 100%;
}
.coverage-reused {
  background-color: var(--line-strong);
}
.coverage-human_agreed {
  background-color: var(--grade-3);
}
.coverage-human_llm {
  background-color: var(--grade-2);
}
.coverage-llm {
  background-color: var(--accent);
}
.coverage-arbitration {
  background-color: var(--grade-1);
}
.coverage-legend {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-4);
}
.coverage-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-muted);
  font-size: 12px;
}
.coverage-dot {
  display: inline-block;
  width: 10px;
  height: 10px;
}
.coverage-overturns {
  color: var(--warning-on-tint);
  font-size: 12px;
}
.report-drill {
  display: flex;
  flex-direction: column;
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.report-drill:last-child {
  margin-bottom: 0;
}
.report-select--baseline {
  width: 220px;
}
.report-baseline-summary {
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text-muted);
  font-size: 13px;
}
.report-empty {
  margin: 0;
  color: var(--text-faint);
  font-size: 13px;
}
@media (max-width: 639px) {
  .report-controls {
    flex-direction: column;
    align-items: stretch;
  }
  .report-control {
    flex-direction: column;
    align-items: stretch;
  }
  .report-select {
    width: 100%;
  }
}
</style>
