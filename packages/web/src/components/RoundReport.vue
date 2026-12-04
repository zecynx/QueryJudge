<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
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

function onParamsChange(): void {
  void load();
}

// Parent-driven refresh: a resample / invalidation resolution elsewhere on
// the page changed the finalized pairs these metrics are computed from.
watch(
  () => props.refreshNonce,
  () => {
    if (canManage.value) void load();
  },
);

onMounted(() => {
  if (canManage.value) void load();
});
</script>

<template>
  <el-card v-if="canManage" v-loading="loading" class="report-panel">
    <div class="report-header">
      <h2 class="report-title">{{ t("page.roundDetail.report.title") }}</h2>
      <el-button size="small" text type="primary" :loading="loading" @click="load">
        {{ t("page.roundDetail.report.refresh") }}
      </el-button>
    </div>

    <el-alert
      v-if="loadError"
      type="error"
      :title="loadError"
      class="report-error"
      show-icon
      :closable="false"
    >
      <template #extra>
        <el-button size="small" @click="load">{{ t("page.roundDetail.report.retry") }}</el-button>
      </template>
    </el-alert>

    <template v-if="!loadError && report">
      <el-alert
        v-if="isPartial"
        type="info"
        :title="
          t('page.roundDetail.report.partial', {
            graded: report.graded_pairs,
            total: report.total_pairs,
          })
        "
        class="report-partial"
        show-icon
        :closable="false"
      />

      <div class="report-controls">
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.kLabel") }}</span>
          <el-radio-group v-model="selectedK" size="small">
            <el-radio-button v-for="k in report.ks" :key="k" :value="k">{{ k }}</el-radio-button>
          </el-radio-group>
        </div>
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.gainLabel") }}</span>
          <el-radio-group v-model="gain" size="small" @change="onParamsChange">
            <el-radio-button value="exp">{{ t("page.roundDetail.report.gainExp") }}</el-radio-button>
            <el-radio-button value="linear">{{ t("page.roundDetail.report.gainLinear") }}</el-radio-button>
          </el-radio-group>
        </div>
        <div class="report-control">
          <span class="report-control-label">{{ t("page.roundDetail.report.weightLabel") }}</span>
          <el-radio-group v-model="weight" size="small" @change="onParamsChange">
            <el-radio-button value="frequency">{{ t("page.roundDetail.report.weightFrequency") }}</el-radio-button>
            <el-radio-button value="none">{{ t("page.roundDetail.report.weightNone") }}</el-radio-button>
          </el-radio-group>
        </div>
      </div>

      <div class="report-metrics">
        <div class="report-metric">
          <span class="report-metric-label">NDCG@{{ selectedK }}</span>
          <span class="report-metric-value">{{ formatValue(overallValue("ndcg")) }}</span>
        </div>
        <div class="report-metric">
          <span class="report-metric-label">Precision@{{ selectedK }}</span>
          <span class="report-metric-value">{{ formatValue(overallValue("precision")) }}</span>
        </div>
        <div class="report-metric">
          <span class="report-metric-label">MRR@{{ selectedK }}</span>
          <span class="report-metric-value">{{ formatValue(overallValue("mrr")) }}</span>
        </div>
      </div>

      <div class="report-coverage">
        <span class="report-section-title">{{ t("page.roundDetail.report.coverageTitle") }}</span>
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
        <span v-else class="report-empty">{{ t("page.roundDetail.report.noData") }}</span>
      </div>

      <div v-if="categoryRows.length > 0" class="report-drill">
        <span class="report-section-title">{{ t("page.roundDetail.report.drillCategoryTitle") }}</span>
        <el-table :data="categoryRows" size="small">
          <el-table-column prop="name" :label="t('page.roundDetail.report.colName')" min-width="200" />
          <el-table-column prop="queries" :label="t('page.roundDetail.report.colQueries')" width="120" />
          <el-table-column :label="t('page.roundDetail.report.colNdcg', { k: selectedK })" width="140">
            <template #default="{ row }">{{ formatValue(row.ndcg) }}</template>
          </el-table-column>
        </el-table>
      </div>

      <div v-if="queryTypeRows.length > 0" class="report-drill">
        <span class="report-section-title">{{ t("page.roundDetail.report.drillQueryTypeTitle") }}</span>
        <el-table :data="queryTypeRows" size="small">
          <el-table-column prop="name" :label="t('page.roundDetail.report.colName')" min-width="200" />
          <el-table-column prop="queries" :label="t('page.roundDetail.report.colQueries')" width="120" />
          <el-table-column :label="t('page.roundDetail.report.colNdcg', { k: selectedK })" width="140">
            <template #default="{ row }">{{ formatValue(row.ndcg) }}</template>
          </el-table-column>
        </el-table>
      </div>
    </template>
  </el-card>
</template>

<style scoped>
.report-panel {
  margin-top: 16px;
}
.report-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.report-title {
  margin: 0;
  font-size: 16px;
}
.report-error {
  margin-bottom: 12px;
}
.report-partial {
  margin-bottom: 12px;
}
.report-controls {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 16px;
}
.report-control {
  display: flex;
  align-items: center;
  gap: 8px;
}
.report-control-label {
  font-size: 12px;
  color: var(--text-faint);
}
.report-metrics {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.report-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.report-metric-label {
  font-size: 12px;
  color: var(--text-faint);
}
.report-metric-value {
  font-size: 20px;
  font-weight: 600;
}
.report-section-title {
  display: block;
  font-size: 13px;
  color: var(--text-faint);
  margin-bottom: 8px;
}
.report-coverage {
  padding-top: 16px;
  border-top: 1px solid var(--line);
  margin-bottom: 20px;
}
.coverage-bar {
  display: flex;
  height: 14px;
  border-radius: 4px;
  overflow: hidden;
  margin-bottom: 8px;
  background: var(--line);
}
.coverage-segment {
  height: 100%;
}
.coverage-reused {
  background-color: var(--accent);
}
.coverage-human_agreed {
  background-color: var(--success);
}
.coverage-human_llm {
  background-color: #36cfc9;
}
.coverage-llm {
  background-color: #9254de;
}
.coverage-arbitration {
  background-color: var(--warning);
}
.coverage-legend {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
}
.coverage-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-muted);
}
.coverage-dot {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  display: inline-block;
}
.coverage-overturns {
  margin-top: 8px;
  font-size: 12px;
  color: var(--warning);
}
.report-drill {
  padding-top: 16px;
  border-top: 1px solid var(--line);
  margin-bottom: 20px;
}
.report-drill:last-child {
  margin-bottom: 0;
}
.report-empty {
  font-size: 13px;
  color: var(--text-faint);
}
</style>
