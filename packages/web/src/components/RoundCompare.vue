<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppSelect,
  AppSkeleton,
  DataTable,
  EmptyState,
  ErrorState,
  MetricTile,
  SectionHeader,
} from "../ui";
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
const roundsLoading = ref(false);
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

const roundOptions = computed(() =>
  otherRounds.value.map((round) => ({
    value: round.id,
    label: `${round.name} · ${statusLabel(round.status)}`,
  })),
);

const kOptions = [
  { value: "5", label: "5" },
  { value: "10", label: "10" },
  { value: "20", label: "20" },
];

const compareColumns = computed(() => [
  { key: "query_text", label: t("page.roundDetail.compare.colQuery"), minWidth: 240 },
  { key: "a", label: `A · ${compare.value?.a.name ?? ""}`, width: 120 },
  { key: "b", label: `B · ${compare.value?.b.name ?? ""}`, width: 120 },
  { key: "delta", label: t("page.roundDetail.compare.colDelta"), width: 130 },
  {
    key: "actions",
    label: t("page.roundDetail.compare.colActions"),
    width: 200,
    mobile: { action: true },
  },
]);

const compareRows = computed(
  () => (compare.value?.per_query ?? []) as unknown as Record<string, unknown>[],
);

function statusLabel(status: string): string {
  if (status === "rating") return t("page.roundDetail.statusRating");
  if (status === "arbitrating") return t("page.roundDetail.statusArbitrating");
  if (status === "done") return t("page.roundDetail.statusDone");
  return t("page.roundDetail.statusDraft");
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
  roundsLoading.value = true;
  roundsError.value = "";
  try {
    const res = await api<{ rounds: RoundOption[] }>(`/api/projects/${props.projectId}/rounds`);
    rounds.value = res.rounds;
  } catch {
    roundsError.value = t("page.roundDetail.compare.roundsLoadError");
  } finally {
    roundsLoading.value = false;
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

function onRoundChange(value: string | string[]): void {
  otherRoundId.value = Array.isArray(value) ? (value[0] ?? "") : value;
  void loadCompare();
}

function onKChange(value: string | string[]): void {
  const raw = Array.isArray(value) ? value[0] : value;
  const next = Number(raw);
  if (!Number.isFinite(next)) return;
  k.value = next;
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

function asPerQueryRow(row: Record<string, unknown>): PerQueryRow {
  return row as unknown as PerQueryRow;
}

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
  <section v-if="canManage" class="compare-panel">
    <SectionHeader :title="t('page.roundDetail.compare.title')" />

    <div class="compare-controls">
      <AppSelect
        :model-value="otherRoundId"
        :options="roundOptions"
        :placeholder="t('page.roundDetail.compare.selectPlaceholder')"
        class="compare-select"
        clearable
        @update:model-value="onRoundChange"
      />
      <div class="compare-control">
        <span class="compare-control-label">{{ t("page.roundDetail.compare.kLabel") }}</span>
        <AppSelect
          :model-value="String(k)"
          :options="kOptions"
          class="compare-k-select"
          @update:model-value="onKChange"
        />
      </div>
    </div>

    <AppSkeleton v-if="roundsLoading" :rows="2" />
    <ErrorState
      v-else-if="roundsError"
      :title="roundsError"
      @retry="loadRounds"
    />
    <ErrorState
      v-else-if="loadError"
      :title="loadError"
      @retry="loadCompare"
    />
    <EmptyState
      v-else-if="otherRounds.length === 0"
      :title="t('page.roundDetail.compare.noOtherRounds')"
    />

    <AppSkeleton v-else-if="loading && !compare" :rows="3" />

    <template v-else-if="compare">
      <div class="compare-overall">
        <MetricTile
          :label="`A · ${compare.a.name}`"
          :value="formatOverall(compare.a.overall_ndcg_at_k)"
          :hint="t('page.roundDetail.compare.ndcgLabel', { k: compare.k })"
        />
        <MetricTile
          :label="`B · ${compare.b.name}`"
          :value="formatOverall(compare.b.overall_ndcg_at_k)"
          :hint="t('page.roundDetail.compare.ndcgLabel', { k: compare.k })"
        />
      </div>

      <div class="compare-shared">
        {{
          t("page.roundDetail.compare.sharedHint", {
            shared: compare.shared_queries,
            total: compare.per_query.length,
          })
        }}
      </div>

      <DataTable
        :columns="compareColumns"
        :rows="compareRows"
        :loading="loading"
        :empty-text="t('page.roundDetail.compare.emptyQueries')"
      >
        <template #cell-a="{ row }">
          {{ formatValue(row.a as number | null) }}
        </template>
        <template #cell-b="{ row }">
          {{ formatValue(row.b as number | null) }}
        </template>
        <template #cell-delta="{ row }">
          <span :class="deltaClass(row.delta as number | null)">
            {{ formatDelta(row.delta as number | null) }}
          </span>
        </template>
        <template #cell-actions="{ row }">
          <AppButton
            variant="ghost"
            size="sm"
            :disabled="row.a === null"
            @click="openDrill('a', asPerQueryRow(row))"
          >
            {{ t("page.roundDetail.compare.drillA") }}
          </AppButton>
          <AppButton
            variant="ghost"
            size="sm"
            :disabled="row.b === null"
            @click="openDrill('b', asPerQueryRow(row))"
          >
            {{ t("page.roundDetail.compare.drillB") }}
          </AppButton>
        </template>
      </DataTable>
    </template>

    <JudgmentDrilldown
      v-if="drillTarget"
      :round-id="drillTarget.roundId"
      :query-id="drillTarget.queryId"
      :round-name="drillTarget.roundName"
      @close="drillTarget = null"
    />
  </section>
</template>

<style scoped>
.compare-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  margin-top: var(--space-4);
}
.compare-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-3);
}
.compare-select {
  width: 260px;
}
.compare-k-select {
  width: 88px;
}
.compare-control {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.compare-control-label {
  color: var(--text-faint);
  font-size: 12px;
}
.compare-overall {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: var(--space-3);
}
.compare-shared {
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.6;
}
.delta-up {
  color: var(--success);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.delta-down {
  color: var(--danger);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.delta-neutral {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}
@media (max-width: 639px) {
  .compare-select {
    width: 100%;
  }
}
</style>
