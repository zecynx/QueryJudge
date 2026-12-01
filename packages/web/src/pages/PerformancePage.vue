<script setup lang="ts">
import { ElMessage } from "element-plus";
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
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

// --- Filters ---

/** [start, end] as local-midnight Dates from the range picker. */
const dateRange = ref<[Date, Date] | null>(null);
const roundId = ref<string | undefined>(undefined);
const rounds = ref<Round[]>([]);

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
const loading = ref(false);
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
    const res = await fetch(`/api/projects/${projectId}/performance.csv${queryString()}`, {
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
    ElMessage.error(t("page.performance.csvError"));
  } finally {
    downloading.value = false;
  }
}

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
const judgmentUserId = ref<string | undefined>(undefined);
const judgmentRoundId = ref<string | undefined>(undefined);
const judgmentsLoading = ref(false);
const judgmentsError = ref("");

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
  <div class="performance-page">
    <div class="page-header">
      <div class="page-header-left">
        <el-button text class="back-button" @click="router.push(`/projects/${projectId}`)">
          ← {{ t("page.performance.backToProject") }}
        </el-button>
        <h1 class="page-title">{{ t("page.performance.title") }}</h1>
      </div>
    </div>

    <el-card class="filter-card">
      <div class="filter-bar">
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          :start-placeholder="t('page.performance.filter.startPlaceholder')"
          :end-placeholder="t('page.performance.filter.endPlaceholder')"
          :range-separator="t('page.performance.filter.rangeSeparator')"
          clearable
          class="date-range"
        />
        <el-select
          v-model="roundId"
          :placeholder="t('page.performance.filter.allRounds')"
          clearable
          class="round-select"
        >
          <el-option
            v-for="round in rounds"
            :key="round.id"
            :label="round.name"
            :value="round.id"
          />
        </el-select>
        <el-button type="primary" :loading="downloading" :disabled="downloading" @click="downloadCsv">
          {{ downloading ? t("page.performance.filter.downloading") : t("page.performance.filter.downloadCsv") }}
        </el-button>
      </div>
    </el-card>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />

    <template v-if="loading && !report">
      <el-card v-for="i in 3" :key="i" class="report-card">
        <el-skeleton :rows="6" animated />
      </el-card>
    </template>

    <template v-if="report">
      <!-- Raters leaderboard -->
      <el-card class="report-card">
        <h2 class="section-title">{{ t("page.performance.raters.title") }}</h2>
        <el-table v-loading="loading" :data="report.raters">
          <el-table-column prop="name" :label="t('page.performance.raters.colName')" min-width="140" show-overflow-tooltip />
          <el-table-column prop="completed" :label="t('page.performance.raters.colCompleted')" width="100" />
          <el-table-column :label="t('page.performance.raters.colDailyAvg')" width="110">
            <template #default="{ row }">{{ formatAvg(row.daily_avg) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.raters.colAgreement')" width="120">
            <template #default="{ row }">{{ formatRate(row.agreement_rate) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.raters.colOverturned')" width="130">
            <template #default="{ row }">{{ formatRate(row.overturned_rate) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.raters.colResampleOverturned')" width="120">
            <template #default="{ row }">{{ formatRate(row.resample_overturned_rate) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.raters.colGolden')" width="130">
            <template #default="{ row }">{{ formatRate(row.golden_accuracy) }}</template>
          </el-table-column>
          <template #empty>{{ t("page.performance.raters.empty") }}</template>
        </el-table>
      </el-card>

      <!-- Arbitrators leaderboard -->
      <el-card class="report-card">
        <h2 class="section-title">{{ t("page.performance.arbitrators.title") }}</h2>
        <el-table v-loading="loading" :data="report.arbitrators">
          <el-table-column prop="name" :label="t('page.performance.arbitrators.colName')" min-width="140" show-overflow-tooltip />
          <el-table-column prop="arbitrated" :label="t('page.performance.arbitrators.colArbitrated')" width="100" />
          <el-table-column :label="t('page.performance.arbitrators.colUpheld')" width="120">
            <template #default="{ row }">{{ formatRate(row.upheld_rate) }}</template>
          </el-table-column>
          <template #empty>{{ t("page.performance.arbitrators.empty") }}</template>
        </el-table>
      </el-card>

      <!-- LLM judges leaderboard -->
      <el-card class="report-card">
        <h2 class="section-title">{{ t("page.performance.llmJudges.title") }}</h2>
        <el-table v-loading="loading" :data="report.llm_judges">
          <el-table-column prop="name" :label="t('page.performance.llmJudges.colName')" min-width="140" show-overflow-tooltip />
          <el-table-column prop="model" :label="t('page.performance.llmJudges.colModel')" min-width="160" show-overflow-tooltip />
          <el-table-column prop="judged" :label="t('page.performance.llmJudges.colJudged')" width="100" />
          <el-table-column :label="t('page.performance.llmJudges.colOverturned')" width="120">
            <template #default="{ row }">{{ formatRate(row.overturned_rate) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.llmJudges.colFinalAgreement')" width="130">
            <template #default="{ row }">{{ formatRate(row.final_agreement_rate) }}</template>
          </el-table-column>
          <template #empty>{{ t("page.performance.llmJudges.empty") }}</template>
        </el-table>
      </el-card>

      <!-- Judgments drilldown -->
      <el-card class="report-card">
        <div class="judgments-header">
          <h2 class="section-title">{{ t("page.performance.judgments.title") }}</h2>
          <div class="judgments-filters">
            <el-select
              v-model="judgmentUserId"
              :placeholder="t('page.performance.judgments.filterUser')"
              clearable
              class="judgments-filter"
            >
              <el-option
                v-for="rater in report?.raters ?? []"
                :key="rater.user_id"
                :label="rater.name"
                :value="rater.user_id"
              />
            </el-select>
            <el-select
              v-model="judgmentRoundId"
              :placeholder="t('page.performance.judgments.filterRound')"
              clearable
              class="judgments-filter"
            >
              <el-option
                v-for="round in rounds"
                :key="round.id"
                :label="round.name"
                :value="round.id"
              />
            </el-select>
          </div>
        </div>
        <el-alert
          v-if="judgmentsError"
          type="error"
          :title="judgmentsError"
          class="judgments-error"
        />
        <el-table v-loading="judgmentsLoading" :data="judgmentRows">
          <el-table-column :label="t('page.performance.judgments.colTime')" width="170">
            <template #default="{ row }">{{ formatTime(row.created_at) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.performance.judgments.colJudge')" min-width="140" show-overflow-tooltip>
            <template #default="{ row }">{{ row.judge_name ?? t("page.performance.noValue") }}</template>
          </el-table-column>
          <el-table-column prop="round_name" :label="t('page.performance.judgments.colRound')" min-width="140" show-overflow-tooltip />
          <el-table-column prop="query_text" :label="t('page.performance.judgments.colQuery')" min-width="160" show-overflow-tooltip />
          <el-table-column :label="t('page.performance.judgments.colProduct')" min-width="160" show-overflow-tooltip>
            <template #default="{ row }">{{ row.product_title ?? t("page.performance.noValue") }}</template>
          </el-table-column>
          <el-table-column prop="grade" :label="t('page.performance.judgments.colGrade')" width="70" />
          <el-table-column :label="t('page.performance.judgments.colSource')" width="90">
            <template #default="{ row }">
              <el-tag effect="plain">{{ judgmentSourceLabel(row.source) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column :label="t('page.performance.judgments.colReason')" min-width="160" show-overflow-tooltip>
            <template #default="{ row }">{{ row.reason ?? t("page.performance.noValue") }}</template>
          </el-table-column>
          <template #empty>{{ t("page.performance.judgments.empty") }}</template>
        </el-table>
        <el-pagination
          v-model:current-page="judgmentPage"
          :total="judgmentTotal"
          :page-size="judgmentPageSize"
          layout="prev, pager, next"
          class="judgments-pagination"
        />
      </el-card>
    </template>
  </div>
</template>

<style scoped>
.performance-page {
  max-width: 1080px;
  margin: 0 auto;
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.back-button {
  padding-left: 0;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.filter-card {
  margin-bottom: 16px;
}
.filter-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.date-range {
  max-width: 280px;
}
.round-select {
  width: 220px;
}
.page-error {
  margin-bottom: 16px;
}
.report-card {
  margin-bottom: 16px;
}
.judgments-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.judgments-header .section-title {
  margin: 0;
}
.judgments-filters {
  display: flex;
  gap: 8px;
}
.judgments-filter {
  width: 180px;
}
.judgments-error {
  margin-bottom: 12px;
}
.judgments-pagination {
  margin-top: 12px;
  justify-content: flex-end;
}
.section-title {
  margin: 0 0 12px;
  font-size: 16px;
}
</style>
