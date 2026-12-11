<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppDialog,
  AppSelect,
  AppSkeleton,
  DataTable,
  EmptyState,
  ErrorState,
  GradeBadge,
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

interface SerpPair {
  pair_id: string;
  rank: number;
  product: {
    product_id: string;
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
  };
  final_grade: number | null;
}

interface SerpState {
  open: boolean;
  queryText: string;
  loading: boolean;
  error: string;
  aName: string;
  bName: string;
  aPairs: SerpPair[];
  bPairs: SerpPair[];
}

const serp = ref<SerpState>({
  open: false,
  queryText: "",
  loading: false,
  error: "",
  aName: "",
  bName: "",
  aPairs: [],
  bPairs: [],
});

const overallDelta = computed(() => {
  if (!compare.value) return null;
  const { a, b } = compare.value;
  if (a.overall_ndcg_at_k === null || b.overall_ndcg_at_k === null) return null;
  return b.overall_ndcg_at_k - a.overall_ndcg_at_k;
});

const winTieLoss = computed(() => {
  if (!compare.value) return { win: 0, tie: 0, loss: 0 };
  let win = 0;
  let tie = 0;
  let loss = 0;
  for (const row of compare.value.per_query) {
    if (row.delta === null) continue;
    if (row.delta > 1e-6) win += 1;
    else if (row.delta < -1e-6) loss += 1;
    else tie += 1;
  }
  return { win, tie, loss };
});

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
    width: 280,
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

async function openSerpCompare(row: PerQueryRow): Promise<void> {
  if (!compare.value) return;
  const { a, b } = compare.value;
  serp.value = {
    open: true,
    queryText: row.query_text,
    loading: true,
    error: "",
    aName: a.name,
    bName: b.name,
    aPairs: [],
    bPairs: [],
  };
  try {
    const [resA, resB] = await Promise.all([
      api<{ pairs: SerpPair[] }>(`/api/rounds/${a.round_id}/queries/${row.query_id}/judgments`),
      api<{ pairs: SerpPair[] }>(`/api/rounds/${b.round_id}/queries/${row.query_id}/judgments`),
    ]);
    serp.value.aPairs = [...resA.pairs].sort((x, y) => x.rank - y.rank);
    serp.value.bPairs = [...resB.pairs].sort((x, y) => x.rank - y.rank);
  } catch {
    serp.value.error = t("page.roundDetail.compare.serpLoadError");
  } finally {
    serp.value.loading = false;
  }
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
        <MetricTile
          :label="t('page.roundDetail.compare.overallDeltaLabel')"
          :value="formatDelta(overallDelta)"
          :hint="t('page.roundDetail.compare.winTieLoss', winTieLoss)"
          :tone="overallDelta === null || Math.abs(overallDelta) < 1e-6 ? 'default' : overallDelta > 0 ? 'success' : 'warning'"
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
            :disabled="row.a === null || row.b === null"
            @click="openSerpCompare(asPerQueryRow(row))"
          >
            {{ t("page.roundDetail.compare.serpCompare") }}
          </AppButton>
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

    <AppDialog
      v-model="serp.open"
      :title="t('page.roundDetail.compare.serpTitle', { query: serp.queryText })"
      width="920px"
    >
      <AppSkeleton v-if="serp.loading" :rows="6" />
      <ErrorState v-else-if="serp.error" :title="serp.error" />
      <div v-else class="serp-diff">
        <div class="serp-col">
          <h4 class="serp-col__title">A · {{ serp.aName }}</h4>
          <p v-if="serp.aPairs.length === 0" class="serp-empty">
            {{ t("page.roundDetail.compare.serpEmpty") }}
          </p>
          <div v-else class="serp-list">
            <div v-for="pair in serp.aPairs" :key="pair.pair_id" class="serp-item">
              <span class="serp-rank">#{{ pair.rank }}</span>
              <div class="serp-item__body">
                <div class="serp-item__title">{{ pair.product.title }}</div>
                <div class="serp-item__meta">
                  <span v-if="pair.product.category">{{ pair.product.category }}</span>
                  <span v-if="pair.product.price">¥{{ pair.product.price }}</span>
                </div>
              </div>
              <GradeBadge v-if="pair.final_grade !== null" :grade="pair.final_grade" :max="3" />
              <span v-else class="serp-ungraded">—</span>
            </div>
          </div>
        </div>
        <div class="serp-col">
          <h4 class="serp-col__title">B · {{ serp.bName }}</h4>
          <p v-if="serp.bPairs.length === 0" class="serp-empty">
            {{ t("page.roundDetail.compare.serpEmpty") }}
          </p>
          <div v-else class="serp-list">
            <div v-for="pair in serp.bPairs" :key="pair.pair_id" class="serp-item">
              <span class="serp-rank">#{{ pair.rank }}</span>
              <div class="serp-item__body">
                <div class="serp-item__title">{{ pair.product.title }}</div>
                <div class="serp-item__meta">
                  <span v-if="pair.product.category">{{ pair.product.category }}</span>
                  <span v-if="pair.product.price">¥{{ pair.product.price }}</span>
                </div>
              </div>
              <GradeBadge v-if="pair.final_grade !== null" :grade="pair.final_grade" :max="3" />
              <span v-else class="serp-ungraded">—</span>
            </div>
          </div>
        </div>
      </div>
    </AppDialog>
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
.serp-diff {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
}
.serp-col {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.serp-col__title {
  margin: 0;
  padding-bottom: var(--space-2);
  border-bottom: 1px solid var(--line);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}
.serp-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  max-height: 460px;
  overflow-y: auto;
}
.serp-item {
  display: flex;
  align-items: center;
  gap: var(--space-3);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}
.serp-rank {
  flex: 0 0 auto;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  font-weight: 600;
}
.serp-item__body {
  flex: 1;
  min-width: 0;
}
.serp-item__title {
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.serp-item__meta {
  display: flex;
  gap: var(--space-2);
  color: var(--text-faint);
  font-size: 12px;
}
.serp-empty,
.serp-ungraded {
  color: var(--text-faint);
  font-size: 12px;
}
@media (max-width: 639px) {
  .compare-select {
    width: 100%;
  }
  .serp-diff {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
