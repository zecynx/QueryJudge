<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { api } from "../api/client";
import {
  AppButton,
  AppDatePicker,
  AppPagination,
  AppSelect,
  AppSkeleton,
  AppTag,
  DataTable,
  ErrorState,
  FilterBar,
  PageHeader,
  SectionHeader,
  MetricTile,
  toast,
} from "../ui";

const { t, te } = useI18n();
const route = useRoute();
const projectId = route.params.id as string;

interface RaterPerformance {
  user_id: string;
  name: string;
  completed: number;
  daily_avg: number | null;
  agreement_rate: number | null;
  overturned_rate: number | null;
  resample_overturned_rate: number | null;
  golden_accuracy: number | null;
}

interface ArbitratorPerformance {
  user_id: string;
  name: string;
  arbitrated: number;
  upheld_rate: number | null;
}

interface LlmJudgePerformance {
  llm_config_id: string;
  name: string;
  model: string;
  judged: number;
  overturned_rate: number | null;
  final_agreement_rate: number | null;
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

// --- Filters ---

/** [start, end] as local-midnight Dates from the range picker. */
const dateRange = ref<[Date, Date] | null>(null);
const roundId = ref("");
const rounds = ref<Round[]>([]);

const roundOptions = computed(() =>
  rounds.value.map((round) => ({ value: round.id, label: round.name })),
);

/** Shared query string for the JSON report and the CSV export. `from` is
 * the local start of the first day; `to` is the local end of the last day
 * (picker Dates are local midnights), both as unix seconds. */
function queryString(): string {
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
  const qs = params.toString();
  return qs === "" ? "" : `?${qs}`;
}

// --- Report ---

const report = ref<PerformanceReport | null>(null);
const loading = ref(true);
const loadError = ref("");

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await api<PerformanceReport>(
      `/api/projects/${projectId}/performance${queryString()}`,
    );
  } catch {
    loadError.value = t("page.performance.loadError");
  } finally {
    loading.value = false;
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

async function downloadCsv(): Promise<void> {
  downloading.value = true;
  try {
    const res = await fetch(`/v1/projects/${projectId}/performance.csv${queryString()}`, {
      credentials: "same-origin",
    });
    if (!res.ok) {
      throw new Error(`CSV export failed: ${res.status}`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const link = document.createElement("a");
    link.href = url;
    link.download = `performance-${projectId}-${dateStr}.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 100);
  } catch {
    toast.error(t("page.performance.csvError"));
  } finally {
    downloading.value = false;
  }
}

// --- Table columns ---

const raterColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.raters.colName"),
    minWidth: 140,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "completed",
    label: t("page.performance.raters.colCompleted"),
    width: 100,
    align: "right" as const,
    mono: true,
    mobile: { order: 10 },
  },
  {
    key: "daily_avg",
    label: t("page.performance.raters.colDailyAvg"),
    width: 110,
    align: "right" as const,
    mobile: { order: 20 },
  },
  {
    key: "agreement_rate",
    label: t("page.performance.raters.colAgreement"),
    width: 120,
    align: "right" as const,
    mobile: { order: 30 },
  },
  {
    key: "overturned_rate",
    label: t("page.performance.raters.colOverturned"),
    width: 130,
    align: "right" as const,
    mobile: { order: 40 },
  },
  {
    key: "resample_overturned_rate",
    label: t("page.performance.raters.colResampleOverturned"),
    width: 120,
    align: "right" as const,
    mobile: { order: 50 },
  },
  {
    key: "golden_accuracy",
    label: t("page.performance.raters.colGolden"),
    width: 130,
    align: "right" as const,
    mobile: { order: 60 },
  },
]);

const arbitratorColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.arbitrators.colName"),
    minWidth: 140,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "arbitrated",
    label: t("page.performance.arbitrators.colArbitrated"),
    width: 100,
    align: "right" as const,
    mono: true,
    mobile: { order: 10 },
  },
  {
    key: "upheld_rate",
    label: t("page.performance.arbitrators.colUpheld"),
    width: 120,
    align: "right" as const,
    mobile: { order: 20 },
  },
]);

const llmJudgeColumns = computed(() => [
  {
    key: "name",
    label: t("page.performance.llmJudges.colName"),
    minWidth: 140,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "model",
    label: t("page.performance.llmJudges.colModel"),
    minWidth: 160,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  {
    key: "judged",
    label: t("page.performance.llmJudges.colJudged"),
    width: 100,
    align: "right" as const,
    mono: true,
    mobile: { order: 20 },
  },
  {
    key: "overturned_rate",
    label: t("page.performance.llmJudges.colOverturned"),
    width: 120,
    align: "right" as const,
    mobile: { order: 30 },
  },
  {
    key: "final_agreement_rate",
    label: t("page.performance.llmJudges.colFinalAgreement"),
    width: 130,
    align: "right" as const,
    mobile: { order: 40 },
  },
]);

const raterRows = computed(() => asTableRows(report.value?.raters ?? []));
const arbitratorRows = computed(() => asTableRows(report.value?.arbitrators ?? []));
const llmJudgeRows = computed(() => asTableRows(report.value?.llm_judges ?? []));

const summaryCounts = computed(() => ({
  raters: report.value?.raters.length ?? 0,
  arbitrators: report.value?.arbitrators.length ?? 0,
  llmJudges: report.value?.llm_judges.length ?? 0,
  judgments: judgmentTotal.value,
}));

// --- Formatting ---

/** Rates arrive as 0-1 fractions; render as percentages with one decimal.
 * Null (zero denominator) renders as an em dash. */
function formatRate(value: number | null): string {
  return value === null ? t("page.performance.noValue") : `${(value * 100).toFixed(1)}%`;
}

function formatAvg(value: number | null): string {
  return value === null ? t("page.performance.noValue") : value.toFixed(1);
}

// --- Judgments drilldown (own filters, independent of the report's) ---

interface JudgmentRow {
  id: string;
  judge_name: string | null;
  source: string;
  grade: number;
  reason: string | null;
  round_id: string;
  round_name: string;
  query_text: string;
  product_title: string | null;
  created_at: string;
}

const judgmentRows = ref<JudgmentRow[]>([]);
const judgmentTotal = ref(0);
const judgmentPage = ref(1);
const judgmentPageSize = 20;
const judgmentUserId = ref("");
const judgmentRoundId = ref("");
const judgmentsLoading = ref(true);
const judgmentsError = ref("");

const judgmentColumns = computed(() => [
  {
    key: "created_at",
    label: t("page.performance.judgments.colTime"),
    width: 170,
    mobile: { order: 50 },
  },
  {
    key: "judge_name",
    label: t("page.performance.judgments.colJudge"),
    minWidth: 140,
    overflowTooltip: true,
    mobile: { order: 60 },
  },
  {
    key: "round_name",
    label: t("page.performance.judgments.colRound"),
    minWidth: 140,
    overflowTooltip: true,
    mobile: { order: 70 },
  },
  {
    key: "query_text",
    label: t("page.performance.judgments.colQuery"),
    minWidth: 200,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "product_title",
    label: t("page.performance.judgments.colProduct"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  {
    key: "grade",
    label: t("page.performance.judgments.colGrade"),
    width: 70,
    align: "center" as const,
    mobile: { order: 20 },
  },
  {
    key: "source",
    label: t("page.performance.judgments.colSource"),
    width: 100,
    mobile: { order: 30 },
  },
  {
    key: "reason",
    label: t("page.performance.judgments.colReason"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { order: 40 },
  },
]);

const judgmentUserOptions = computed(() =>
  (report.value?.raters ?? []).map((rater) => ({
    value: rater.user_id,
    label: rater.name,
  })),
);
const judgmentTableRows = computed(() => asTableRows(judgmentRows.value));

async function loadJudgments(): Promise<void> {
  judgmentsLoading.value = true;
  judgmentsError.value = "";
  try {
    const params = new URLSearchParams({
      limit: String(judgmentPageSize),
      offset: String((judgmentPage.value - 1) * judgmentPageSize),
    });
    if (judgmentUserId.value) params.set("user_id", judgmentUserId.value);
    if (judgmentRoundId.value) params.set("round_id", judgmentRoundId.value);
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

function judgmentSourceLabel(source: string): string {
  const key = `page.performance.judgments.source.${source}`;
  return te(key) ? t(key) : source;
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

watch([judgmentUserId, judgmentRoundId], () => {
  if (judgmentPage.value !== 1) {
    judgmentPage.value = 1; // re-triggers via the page watcher
    return;
  }
  void loadJudgments();
});
watch(judgmentPage, loadJudgments);

watch([dateRange, roundId], load);

onMounted(() => {
  load();
  loadRounds();
  loadJudgments();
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
    </FilterBar>

    <div v-if="report" class="performance-summary metric-grid">
      <MetricTile :label="t('page.performance.summary.raters')" :value="summaryCounts.raters" />
      <MetricTile
        :label="t('page.performance.summary.arbitrators')"
        :value="summaryCounts.arbitrators"
      />
      <MetricTile
        :label="t('page.performance.summary.llmJudges')"
        :value="summaryCounts.llmJudges"
      />
      <MetricTile
        :label="t('page.performance.summary.judgments')"
        :value="summaryCounts.judgments"
      />
    </div>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />

    <div v-if="loading && !report" class="skeleton-stack">
      <section v-for="i in 3" :key="i" class="skeleton-card">
        <AppSkeleton :rows="5" />
      </section>
    </div>

    <template v-if="report">
      <!-- Raters leaderboard -->
      <section class="report-card">
        <SectionHeader :title="t('page.performance.raters.title')" />
        <DataTable
          :columns="raterColumns"
          :rows="raterRows"
          :loading="loading"
          :empty-text="t('page.performance.raters.empty')"
        >
          <template #cell-daily_avg="{ row }">
            <span class="numeric">{{ formatAvg(row.daily_avg as number | null) }}</span>
          </template>
          <template #cell-agreement_rate="{ row }">
            <span class="numeric">{{ formatRate(row.agreement_rate as number | null) }}</span>
          </template>
          <template #cell-overturned_rate="{ row }">
            <span class="numeric">{{ formatRate(row.overturned_rate as number | null) }}</span>
          </template>
          <template #cell-resample_overturned_rate="{ row }">
            <span class="numeric">
              {{ formatRate(row.resample_overturned_rate as number | null) }}
            </span>
          </template>
          <template #cell-golden_accuracy="{ row }">
            <span class="numeric">{{ formatRate(row.golden_accuracy as number | null) }}</span>
          </template>
        </DataTable>
      </section>

      <!-- Arbitrators leaderboard -->
      <section class="report-card">
        <SectionHeader :title="t('page.performance.arbitrators.title')" />
        <DataTable
          :columns="arbitratorColumns"
          :rows="arbitratorRows"
          :loading="loading"
          :empty-text="t('page.performance.arbitrators.empty')"
        >
          <template #cell-upheld_rate="{ row }">
            <span class="numeric">{{ formatRate(row.upheld_rate as number | null) }}</span>
          </template>
        </DataTable>
      </section>

      <!-- LLM judges leaderboard -->
      <section class="report-card">
        <SectionHeader :title="t('page.performance.llmJudges.title')" />
        <DataTable
          :columns="llmJudgeColumns"
          :rows="llmJudgeRows"
          :loading="loading"
          :empty-text="t('page.performance.llmJudges.empty')"
        >
          <template #cell-overturned_rate="{ row }">
            <span class="numeric">{{ formatRate(row.overturned_rate as number | null) }}</span>
          </template>
          <template #cell-final_agreement_rate="{ row }">
            <span class="numeric">
              {{ formatRate(row.final_agreement_rate as number | null) }}
            </span>
          </template>
        </DataTable>
      </section>

      <!-- Judgments drilldown -->
      <section class="report-card">
        <SectionHeader
          :title="t('page.performance.judgments.title')"
          :description="t('page.performance.judgments.description')"
        >
          <template #actions>
            <div class="judgments-filters">
              <AppSelect
                v-model="judgmentUserId"
                :options="judgmentUserOptions"
                :placeholder="t('page.performance.judgments.filterUser')"
                clearable
                class="judgments-filter"
              />
              <AppSelect
                v-model="judgmentRoundId"
                :options="roundOptions"
                :placeholder="t('page.performance.judgments.filterRound')"
                clearable
                class="judgments-filter"
              />
            </div>
          </template>
        </SectionHeader>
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
          <template #cell-source="{ row }">
            <AppTag>{{ judgmentSourceLabel(String(row.source)) }}</AppTag>
          </template>
          <template #cell-reason="{ row }">
            {{ row.reason ?? t("page.performance.noValue") }}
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
  </div>
</template>

<style scoped>
.date-range {
  max-width: 280px;
}

.round-select {
  width: 220px;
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

.judgments-filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.judgments-filter {
  width: 180px;
}

.judgments-pagination {
  margin-top: var(--space-1);
}

.numeric {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

@media (max-width: 639px) {
  .date-range {
    max-width: 100%;
  }

  .round-select {
    width: 100%;
  }

  .judgments-filter {
    width: 100%;
  }
}
</style>
