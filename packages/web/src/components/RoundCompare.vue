<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import JudgmentDrilldown from "./JudgmentDrilldown.vue";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
  projectId: string;
  /** Bumped by the parent after QC resamples / invalidation resolutions so
   *  an active comparison reloads against the changed finalized data. */
  refreshNonce?: number;
}>();

interface RoundOption {
  id: string;
  name: string;
  status: string;
}

interface CompareSide {
  round_id: string;
  name: string;
  overall_ndcg_at_k: number | null;
}

interface PerQueryRow {
  query_id: string;
  query_text: string;
  a: number | null;
  b: number | null;
  delta: number | null;
}

interface CompareResult {
  a: CompareSide;
  b: CompareSide;
  k: number;
  shared_queries: number;
  per_query: PerQueryRow[];
}

// Panel visibility mirrors the API's requireRole gate; the backend still
// enforces 403 regardless. Raters/arbitrators never see this section.
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

const rounds = ref<RoundOption[]>([]);
const roundsError = ref("");
const otherRoundId = ref("");
const k = ref(10);
const compare = ref<CompareResult | null>(null);
const loading = ref(false);
const loadError = ref("");

interface DrillTarget {
  roundId: string;
  roundName: string;
  queryId: string;
}
const drillTarget = ref<DrillTarget | null>(null);

/** Candidates for side B: every sibling round except the one on screen. */
const otherRounds = computed(() => rounds.value.filter((r) => r.id !== props.roundId));

function statusLabel(status: string): string {
  if (status === "rating") return t("page.roundDetail.statusRating");
  if (status === "arbitrating") return t("page.roundDetail.statusArbitrating");
  if (status === "done") return t("page.roundDetail.statusDone");
  return t("page.roundDetail.statusDraft");
}

function statusType(status: string): "info" | "warning" | "success" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  return "info";
}

function formatValue(value: number | null): string {
  if (value === null) return t("page.roundDetail.compare.noValue");
  return value.toFixed(4);
}

function formatOverall(value: number | null): string {
  if (value === null) return t("page.roundDetail.compare.noData");
  return value.toFixed(4);
}

/** Signed delta (b − a): gains green, declines red, zero/unknown neutral. */
function formatDelta(value: number | null): string {
  if (value === null) return t("page.roundDetail.compare.noValue");
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${sign}${Math.abs(value).toFixed(4)}`;
}

function deltaClass(value: number | null): string {
  if (value === null || value === 0) return "delta-neutral";
  return value > 0 ? "delta-up" : "delta-down";
}

async function loadRounds(): Promise<void> {
  roundsError.value = "";
  try {
    const res = await api<{ rounds: RoundOption[] }>(`/api/projects/${props.projectId}/rounds`);
    rounds.value = res.rounds;
  } catch {
    roundsError.value = t("page.roundDetail.compare.roundsLoadError");
  }
}

async function loadCompare(): Promise<void> {
  if (!otherRoundId.value) {
    compare.value = null;
    return;
  }
  loading.value = true;
  loadError.value = "";
  try {
    compare.value = await api<CompareResult>(
      `/api/rounds/${props.roundId}/compare/${otherRoundId.value}?k=${k.value}`,
    );
  } catch {
    compare.value = null;
    loadError.value = t("page.roundDetail.compare.loadError");
  } finally {
    loading.value = false;
  }
}

function onKChange(): void {
  if (otherRoundId.value) void loadCompare();
}

// Parent-driven refresh: a resample / invalidation resolution elsewhere on
// the page changed the finalized pairs this comparison reads. No-op until a
// sibling round is selected.
watch(
  () => props.refreshNonce,
  () => {
    if (canManage.value) void loadCompare();
  },
);

function openDrill(side: "a" | "b", row: PerQueryRow): void {
  if (!compare.value) return;
  const source = compare.value[side];
  drillTarget.value = {
    roundId: source.round_id,
    roundName: source.name,
    queryId: row.query_id,
  };
}

onMounted(() => {
  if (canManage.value) void loadRounds();
});
</script>

<template>
  <el-card v-if="canManage" v-loading="loading" class="compare-panel">
    <div class="compare-header">
      <h2 class="compare-title">{{ t("page.roundDetail.compare.title") }}</h2>
      <div class="compare-controls">
        <el-select
          v-model="otherRoundId"
          :placeholder="t('page.roundDetail.compare.selectPlaceholder')"
          class="compare-select"
          clearable
          @change="loadCompare"
        >
          <el-option v-for="round in otherRounds" :key="round.id" :label="round.name" :value="round.id">
            <span class="option-name">{{ round.name }}</span>
            <el-tag :type="statusType(round.status)" size="small" class="option-tag">
              {{ statusLabel(round.status) }}
            </el-tag>
          </el-option>
        </el-select>
        <div class="compare-control">
          <span class="compare-control-label">{{ t("page.roundDetail.compare.kLabel") }}</span>
          <el-radio-group v-model="k" size="small" @change="onKChange">
            <el-radio-button v-for="option in [5, 10, 20]" :key="option" :value="option">
              {{ option }}
            </el-radio-button>
          </el-radio-group>
        </div>
      </div>
    </div>

    <el-alert
      v-if="roundsError"
      type="error"
      :title="roundsError"
      class="compare-error"
      show-icon
      :closable="false"
    >
      <template #extra>
        <el-button size="small" @click="loadRounds">{{ t("page.roundDetail.compare.retry") }}</el-button>
      </template>
    </el-alert>

    <el-alert
      v-else-if="loadError"
      type="error"
      :title="loadError"
      class="compare-error"
      show-icon
      :closable="false"
    >
      <template #extra>
        <el-button size="small" @click="loadCompare">{{ t("page.roundDetail.compare.retry") }}</el-button>
      </template>
    </el-alert>

    <span v-else-if="otherRounds.length === 0" class="compare-empty">
      {{ t("page.roundDetail.compare.noOtherRounds") }}
    </span>

    <template v-else-if="compare">
      <div class="compare-overall">
        <div class="overall-card">
          <span class="overall-name">A · {{ compare.a.name }}</span>
          <span class="overall-label">
            {{ t("page.roundDetail.compare.ndcgLabel", { k: compare.k }) }}
          </span>
          <span class="overall-value">{{ formatOverall(compare.a.overall_ndcg_at_k) }}</span>
        </div>
        <div class="overall-card">
          <span class="overall-name">B · {{ compare.b.name }}</span>
          <span class="overall-label">
            {{ t("page.roundDetail.compare.ndcgLabel", { k: compare.k }) }}
          </span>
          <span class="overall-value">{{ formatOverall(compare.b.overall_ndcg_at_k) }}</span>
        </div>
      </div>

      <div class="compare-shared">
        {{
          t("page.roundDetail.compare.sharedHint", {
            shared: compare.shared_queries,
            total: compare.per_query.length,
          })
        }}
      </div>

      <el-table :data="compare.per_query" size="small">
        <el-table-column prop="query_text" :label="t('page.roundDetail.compare.colQuery')" min-width="240" />
        <el-table-column :label="`A · ${compare.a.name}`" width="120">
          <template #default="{ row }">{{ formatValue(row.a) }}</template>
        </el-table-column>
        <el-table-column :label="`B · ${compare.b.name}`" width="120">
          <template #default="{ row }">{{ formatValue(row.b) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.compare.colDelta')" width="130">
          <template #default="{ row }">
            <span :class="deltaClass(row.delta)">{{ formatDelta(row.delta) }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.compare.colActions')" width="200">
          <template #default="{ row }">
            <el-button size="small" text type="primary" :disabled="row.a === null" @click="openDrill('a', row)">
              {{ t("page.roundDetail.compare.drillA") }}
            </el-button>
            <el-button size="small" text type="primary" :disabled="row.b === null" @click="openDrill('b', row)">
              {{ t("page.roundDetail.compare.drillB") }}
            </el-button>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.roundDetail.compare.emptyQueries") }}</template>
      </el-table>
    </template>

    <JudgmentDrilldown
      v-if="drillTarget"
      :round-id="drillTarget.roundId"
      :query-id="drillTarget.queryId"
      :round-name="drillTarget.roundName"
      @close="drillTarget = null"
    />
  </el-card>
</template>

<style scoped>
.compare-panel {
  margin-top: 16px;
}
.compare-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 12px;
}
.compare-title {
  margin: 0;
  font-size: 16px;
}
.compare-controls {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.compare-select {
  width: 260px;
}
.option-name {
  float: left;
}
.option-tag {
  float: right;
  margin-top: 4px;
}
.compare-control {
  display: flex;
  align-items: center;
  gap: 8px;
}
.compare-control-label {
  font-size: 12px;
  color: #909399;
}
.compare-error {
  margin-bottom: 12px;
}
.compare-empty {
  font-size: 13px;
  color: #909399;
}
.compare-overall {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.overall-card {
  flex: 1;
  min-width: 220px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 16px;
  border: 1px solid #ebeef5;
  border-radius: 4px;
}
.overall-name {
  font-size: 13px;
  font-weight: 600;
}
.overall-label {
  font-size: 12px;
  color: #909399;
}
.overall-value {
  font-size: 20px;
  font-weight: 600;
}
.compare-shared {
  font-size: 12px;
  color: #909399;
  margin-bottom: 12px;
}
.delta-up {
  color: #67c23a;
  font-weight: 600;
}
.delta-down {
  color: #f56c6c;
  font-weight: 600;
}
.delta-neutral {
  color: #909399;
}
</style>
