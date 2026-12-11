<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import InvalidationQueue from "../components/InvalidationQueue.vue";
import QcPanel from "../components/QcPanel.vue";
import RoundCompare from "../components/RoundCompare.vue";
import RoundReport from "../components/RoundReport.vue";
import RoutingReportCard from "../components/RoutingReportCard.vue";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppDialog,
  AppProgress,
  AppSkeleton,
  AppTabs,
  CascadeFunnel,
  CoverageBar,
  ErrorState,
  MetricTile,
  PageHeader,
  StatusBadge,
} from "../ui";
import { roundModeLabel, type Coverage, type RoundSummary } from "../utils/dashboard";
import { roundKpis } from "../utils/roundKpis";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const roundId = route.params.roundId as string;
const projectId = route.params.id as string;

interface FetchStats {
  total: number;
  pending: number;
  success: number;
  failed: number;
}

interface RoundProgress {
  status: string;
  /** Owning project — the compare panel needs it to list sibling rounds. */
  project_id: string;
  total: number;
  pending: number;
  rating: number;
  arbitration: number;
  invalidated: number;
  finalized: number;
  percent: number;
  reuse: {
    reused: number;
    fresh_judged: number;
    invalidated_pending: number;
  };
  /** M6: fetch-job tallies for search-source rounds; null for file imports. */
  fetch: FetchStats | null;
  /** M7: llm-job tallies for rounds with LLM annotation; absent otherwise. */
  llm?: FetchStats | null;
}

interface MetricsReport {
  round_id: string;
  status: string;
  graded_pairs: number;
  total_pairs: number;
  coverage: Coverage;
}

interface RoutingReport {
  mode: string;
  total_pairs: number;
  single_vote: number;
  two_vote: number;
  escalated: number;
  triggers: { confidence: number; slice: number; audit: number };
  second_vote_agreement_rate: number | null;
  audit_disagreement_rate: number | null;
  secondary_unavailable: number;
  token_savings: number | null;
}

interface CoverageSegment {
  key: string;
  label: string;
  count: number;
  tone: "neutral" | "accent" | "grade-0" | "grade-1" | "grade-2" | "grade-3";
}

interface FunnelStage {
  key: string;
  label: string;
  count: number;
  detail?: string;
}

const progress = ref<RoundProgress | null>(null);
const loading = ref(false);
const loadError = ref("");
const starting = ref(false);
const startError = ref("");

const metricsReport = ref<MetricsReport | null>(null);
const metricsLoading = ref(false);
const metricsError = ref("");

const routingReport = ref<RoutingReport | null>(null);
const routingLoading = ref(false);
const routingError = ref("");
const routingUnavailable = ref(false);

const roundMode = ref<string | null>(null);
const jobOpen = ref(false);
const analysisOpen = ref(false);

// Retry of failed fetch jobs is PM/admin-only, same gate as the API.
const canManageRound = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
const canRate = computed(() => (auth.user?.roles ?? []).includes("rater"));
const canArbitrate = computed(() =>
  (auth.user?.roles ?? []).some((role) =>
    ["arbitrator", "tenant_admin", "project_manager"].includes(role),
  ),
);

const TAB_KEYS = ["overview", "quality", "metrics", "routing"] as const;
type TabKey = (typeof TAB_KEYS)[number];

function tabFromQuery(): TabKey {
  const raw = route.query.tab;
  if (typeof raw !== "string" || !TAB_KEYS.includes(raw as TabKey)) return "overview";
  if (raw !== "overview" && !canManageRound.value) return "overview";
  return raw as TabKey;
}

const activeTab = ref<TabKey>(tabFromQuery());

const tabs = computed(() => {
  const items = [{ key: "overview", label: t("page.roundDetail.tabs.overview") }];
  if (canManageRound.value) {
    items.push(
      { key: "quality", label: t("page.roundDetail.tabs.quality") },
      { key: "metrics", label: t("page.roundDetail.tabs.metrics") },
      { key: "routing", label: t("page.roundDetail.tabs.routing") },
    );
  }
  return items;
});

const statusCounts = computed(() => [
  { key: "pending", count: progress.value?.pending ?? 0 },
  { key: "rating", count: progress.value?.rating ?? 0 },
  { key: "arbitration", count: progress.value?.arbitration ?? 0 },
  { key: "finalized", count: progress.value?.finalized ?? 0 },
]);

const reuseCounts = computed(() => [
  { key: "reused", count: progress.value?.reuse.reused ?? 0 },
  { key: "fresh", count: progress.value?.reuse.fresh_judged ?? 0 },
  { key: "pending", count: progress.value?.reuse.invalidated_pending ?? 0 },
]);

const isDraft = computed(() => progress.value?.status === "draft");
const isCollecting = computed(() => progress.value?.status === "collecting");

watch(isCollecting, (collecting) => {
  if (collecting) jobOpen.value = true;
});

/** Bumped whenever a QC resample or an invalidation resolution changes the
 *  round's finalized data; the report / compare panels watch it and reload
 *  so every panel reflects the same underlying judgments. */
const panelsNonce = ref(0);

function onRoundDataChanged(): void {
  panelsNonce.value += 1;
  void loadProgress();
  if (canManageRound.value) {
    void loadMetrics();
    void loadRouting();
  }
}

// The QC/report/compare panels only have data once rating starts; draft and
// collecting rounds both lack finalized pairs.
const showRatingPanels = computed(
  () => progress.value !== null && !isDraft.value && !isCollecting.value,
);

const fetchStats = computed(() => progress.value?.fetch ?? null);
const fetchPercent = computed(() => {
  const fetch = fetchStats.value;
  if (!fetch || fetch.total === 0) return 0;
  return Math.round((fetch.success / fetch.total) * 100);
});
const canRetryFetch = computed(
  () =>
    canManageRound.value &&
    (fetchStats.value?.failed ?? 0) > 0 &&
    (isCollecting.value || isDraft.value),
);

// M7: LLM vote progress + the PM/admin escape hatches (retry / fallback).
const llmStats = computed(() => progress.value?.llm ?? null);
const llmPercent = computed(() => {
  const llm = llmStats.value;
  if (!llm || llm.total === 0) return 0;
  return Math.round((llm.success / llm.total) * 100);
});
const canManageLlm = computed(
  () => canManageRound.value && (llmStats.value?.failed ?? 0) > 0,
);

const retryingFetch = ref(false);
const retryFetchError = ref("");
const retryFetchNotice = ref("");

function statusTone(status: string): "neutral" | "accent" | "success" | "warning" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  if (status === "collecting") return "accent";
  return "neutral";
}

function statusLabel(status: string): string {
  if (status === "collecting") return t("page.roundDetail.statusCollecting");
  if (status === "rating") return t("page.roundDetail.statusRating");
  if (status === "arbitrating") return t("page.roundDetail.statusArbitrating");
  if (status === "done") return t("page.roundDetail.statusDone");
  return t("page.roundDetail.statusDraft");
}

const progressTone = computed<"accent" | "success">(() =>
  progress.value?.status === "done" ? "success" : "accent",
);

const mode = computed(() => roundMode.value ?? routingReport.value?.mode ?? null);
const modeLabel = computed(() =>
  mode.value ? t(`page.dashboard.focus.mode.${roundModeLabel(mode.value)}`) : "",
);

const kpis = computed(() =>
  roundKpis(metricsReport.value?.coverage ?? null, routingReport.value, null),
);

function kpiValue(value: number | null): string | number {
  return value === null ? t("page.roundDetail.kpi.noData") : value;
}

const tokenSavingsValue = computed(() => {
  const value = kpis.value.tokenSavings;
  if (value === null || !Number.isFinite(value)) return t("page.roundDetail.kpi.noData");
  return `${(value * 100).toFixed(1)}%`;
});

const heroSummary = computed(() => {
  if (!progress.value) return "";
  if (kpis.value.aiOnly === null || kpis.value.humanInvolved === null) {
    return t("page.roundDetail.hero.summaryNoMetrics", {
      finalized: progress.value.finalized,
      total: progress.value.total,
    });
  }
  return t("page.roundDetail.hero.summary", {
    ai: kpis.value.aiOnly,
    human: kpis.value.humanInvolved,
    total: progress.value.total,
  });
});

const coverageSegments = computed<CoverageSegment[]>(() => {
  const coverage = metricsReport.value?.coverage;
  if (!coverage) return [];
  return (
    [
      {
        key: "llm",
        label: t("page.roundDetail.report.coverage.llm"),
        count: coverage.llm,
        tone: "accent" as const,
      },
      {
        key: "human_llm",
        label: t("page.roundDetail.report.coverage.human_llm"),
        count: coverage.human_llm,
        tone: "grade-2" as const,
      },
      {
        key: "human_agreed",
        label: t("page.roundDetail.report.coverage.human_agreed"),
        count: coverage.human_agreed,
        tone: "grade-3" as const,
      },
      {
        key: "arbitration",
        label: t("page.roundDetail.report.coverage.arbitration"),
        count: coverage.arbitration,
        tone: "grade-1" as const,
      },
      {
        key: "reused",
        label: t("page.roundDetail.report.coverage.reused"),
        count: coverage.reused,
        tone: "neutral" as const,
      },
    ] satisfies CoverageSegment[]
  ).filter((segment) => segment.count > 0);
});

const funnelStages = computed<FunnelStage[]>(() => {
  const routing = routingReport.value;
  if (!routing) return [];
  const stages: FunnelStage[] = [
    {
      key: "total",
      label: t("page.roundDetail.funnel.total"),
      count: routing.total_pairs,
    },
    {
      key: "single",
      label: t("page.roundDetail.funnel.single"),
      count: routing.single_vote,
    },
    {
      key: "escalated",
      label: t("page.roundDetail.funnel.escalated"),
      count: routing.escalated,
      detail: t("page.roundDetail.funnel.triggerDetail", {
        confidence: routing.triggers.confidence,
        slice: routing.triggers.slice,
        audit: routing.triggers.audit,
      }),
    },
    {
      key: "twoVote",
      label: t("page.roundDetail.funnel.twoVote"),
      count: routing.two_vote,
    },
  ];
  if (kpis.value.humanInvolved !== null) {
    stages.push({
      key: "human",
      label: t("page.roundDetail.funnel.human"),
      count: kpis.value.humanInvolved,
    });
  }
  return stages;
});

/** While the round is collecting, the fetch queue advances in the
 *  background — poll quietly (no spinner flash) until it leaves that state. */
let pollTimer: ReturnType<typeof setInterval> | null = null;

/** Consecutive quiet-poll failures. After MAX_POLL_FAILURES the loop stops
 *  (a dead backend must not be hammered forever) and the error banner's
 *  manual retry takes over; any successful load resets both. */
const MAX_POLL_FAILURES = 3;
let pollFailures = 0;
const pollingStopped = ref(false);
/** Last status seen by loadProgress. A lifecycle transition (collecting →
 *  rating, draft → rating, rating → done) invalidates the once-fetched
 *  management sections, so managers reload them on the transition. */
let lastKnownStatus: string | null = null;

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function syncPolling(): void {
  if (progress.value?.status === "collecting") {
    if (pollTimer === null) {
      pollTimer = setInterval(() => {
        void pollProgress();
      }, 3000);
    }
  } else {
    stopPolling();
  }
}

async function pollProgress(): Promise<void> {
  if (await loadProgress(true)) return;
  pollFailures += 1;
  if (pollFailures >= MAX_POLL_FAILURES) {
    stopPolling();
    pollingStopped.value = true;
  }
}

async function loadProgress(quiet = false): Promise<boolean> {
  if (!quiet) loading.value = true;
  loadError.value = "";
  try {
    progress.value = await api<RoundProgress>(`/api/rounds/${roundId}/progress`);
    const nextStatus = progress.value.status;
    // Metrics/routing are empty while a round is still collecting. Reload
    // them whenever the lifecycle advances so the KPI row and funnel do not
    // freeze at their mount-time values. Non-managers never fetch them.
    if (
      canManageRound.value &&
      lastKnownStatus !== null &&
      lastKnownStatus !== nextStatus
    ) {
      void loadMetrics();
      void loadRouting();
    }
    lastKnownStatus = nextStatus;
    pollFailures = 0;
    pollingStopped.value = false;
    syncPolling();
    return true;
  } catch {
    loadError.value = t("page.roundDetail.loadError");
    return false;
  } finally {
    if (!quiet) loading.value = false;
  }
}

async function loadMetrics(): Promise<void> {
  metricsLoading.value = true;
  metricsError.value = "";
  try {
    metricsReport.value = await api<MetricsReport>(`/api/rounds/${roundId}/metrics`);
  } catch {
    metricsReport.value = null;
    metricsError.value = t("page.roundDetail.kpi.loadError");
  } finally {
    metricsLoading.value = false;
  }
}

async function loadRouting(): Promise<void> {
  routingLoading.value = true;
  routingError.value = "";
  routingUnavailable.value = false;
  try {
    routingReport.value = await api<RoutingReport>(`/api/rounds/${roundId}/routing-report`);
  } catch (err) {
    routingReport.value = null;
    if (
      err instanceof ApiError &&
      (err.code === "not_cascade_round" || err.code === "forbidden")
    ) {
      routingUnavailable.value = true;
    } else {
      routingError.value = t("page.roundDetail.funnel.loadError");
    }
  } finally {
    routingLoading.value = false;
  }
}

/** Judging mode is management metadata hidden from the blind roles. The
 *  progress endpoint does not carry it, so managers read the round summary;
 *  a failure simply leaves the badge off instead of blanking the page. */
async function loadRoundMode(): Promise<void> {
  try {
    const res = await api<{ rounds: RoundSummary[] }>(`/api/projects/${projectId}/rounds`);
    roundMode.value = res.rounds.find((round) => round.id === roundId)?.judging?.mode ?? null;
  } catch {
    roundMode.value = null;
  }
}

function loadManagementSections(): void {
  if (!canManageRound.value) return;
  void Promise.allSettled([loadMetrics(), loadRouting(), loadRoundMode()]);
}

function retryMetrics(): void {
  if (canManageRound.value) void loadMetrics();
}

function retryRouting(): void {
  if (canManageRound.value) void loadRouting();
}

/** Manual retry of failed fetch jobs (M6): the backend resets them to
 *  pending and redispatches; a draft round drops back to collecting. */
async function onRetryFetch(): Promise<void> {
  if (retryingFetch.value) return;
  retryingFetch.value = true;
  retryFetchError.value = "";
  retryFetchNotice.value = "";
  try {
    const res = await api<{ retried: number }>(`/api/rounds/${roundId}/fetch/retry`, {
      method: "POST",
    });
    retryFetchNotice.value = t("page.roundDetail.fetch.retried", { count: res.retried });
    await loadProgress(true);
  } catch {
    retryFetchError.value = t("page.roundDetail.fetch.retryError");
  } finally {
    retryingFetch.value = false;
  }
}

const retryingLlm = ref(false);
const llmActionError = ref("");
const llmActionNotice = ref("");
const fallbackDialogVisible = ref(false);
const fallingBack = ref(false);
const fallbackError = ref("");

/** Manual retry of failed llm annotation jobs (M7): the backend resets them
 *  to pending and redispatches. */
async function onRetryLlm(): Promise<void> {
  if (retryingLlm.value) return;
  retryingLlm.value = true;
  llmActionError.value = "";
  llmActionNotice.value = "";
  try {
    const res = await api<{ retried: number }>(`/api/rounds/${roundId}/annotate/retry`, {
      method: "POST",
    });
    llmActionNotice.value = t("page.roundDetail.llm.retried", { count: res.retried });
    await loadProgress(true);
  } catch {
    llmActionError.value = t("page.roundDetail.llm.retryError");
  } finally {
    retryingLlm.value = false;
  }
}

function openFallbackDialog(): void {
  fallbackDialogVisible.value = true;
  fallbackError.value = "";
}

/** Human fallback (M7): voteless pairs with permanently failed llm jobs go
 *  back to two-human dispatch and their llm jobs are removed. */
async function onFallback(): Promise<void> {
  if (fallingBack.value) return;
  fallingBack.value = true;
  fallbackError.value = "";
  try {
    const res = await api<{ demoted: number }>(`/api/rounds/${roundId}/annotate/fallback`, {
      method: "POST",
    });
    fallbackDialogVisible.value = false;
    llmActionError.value = "";
    llmActionNotice.value = t("page.roundDetail.llm.fallbackDone", { count: res.demoted });
    await loadProgress(true);
  } catch {
    fallbackError.value = t("page.roundDetail.llm.fallbackError");
  } finally {
    fallingBack.value = false;
  }
}

/** Starts a draft round. This is also the only way to launch rounds whose
 *  wizard was cancelled mid-flow (the wizard normally starts the round right
 *  after import). */
async function onStart(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  startError.value = "";
  try {
    await api(`/api/rounds/${roundId}/start`, { method: "POST" });
    await loadProgress();
  } catch (err) {
    if (err instanceof ApiError && err.code === "no_pairs") {
      startError.value = t("page.roundDetail.startNoPairs");
    } else if (err instanceof ApiError && err.code === "unresolved_invalidations") {
      startError.value = t("page.roundDetail.startUnresolvedInvalidations");
    } else if (err instanceof ApiError && err.code === "round_not_draft") {
      // Another manager started it meanwhile; refresh instead of erroring.
      await loadProgress();
    } else {
      startError.value = t("page.roundDetail.startError");
    }
  } finally {
    starting.value = false;
  }
}

function goRating(): void {
  void router.push(`/projects/${projectId}/tasks`);
}

function goArbitration(): void {
  void router.push(`/projects/${projectId}/arbitration`);
}

onMounted(() => {
  activeTab.value = tabFromQuery();
  void loadProgress();
  loadManagementSections();
});
onUnmounted(stopPolling);
</script>

<template>
  <div class="round-detail-page qj-page qj-page--wide">
    <PageHeader :title="t('page.roundDetail.title')">
      <template #meta>
        <StatusBadge
          v-if="progress"
          :label="statusLabel(progress.status)"
          :tone="statusTone(progress.status)"
        />
        <StatusBadge v-if="modeLabel" :label="modeLabel" tone="accent" />
      </template>
      <template #actions>
        <template v-if="progress">
          <AppButton v-if="isDraft" variant="primary" size="sm" :loading="starting" @click="onStart">
            {{ starting ? t("page.roundDetail.starting") : t("page.roundDetail.start") }}
          </AppButton>
          <AppButton v-if="canRate" variant="secondary" size="sm" @click="goRating">
            {{ t("page.roundDetail.goRating") }}
          </AppButton>
          <AppButton v-if="canArbitrate" variant="secondary" size="sm" @click="goArbitration">
            {{ t("page.roundDetail.goArbitration") }}
          </AppButton>
        </template>
      </template>
    </PageHeader>

    <ErrorState
      v-if="loadError"
      :title="loadError"
      :description="pollingStopped ? t('page.roundDetail.pollingStopped') : undefined"
      @retry="loadProgress"
    />

    <AppTabs v-model="activeTab" :items="tabs" />

    <!-- 概览 -->
    <template v-if="activeTab === 'overview'">
      <AppSkeleton v-if="loading && !progress" :rows="4" />

      <article v-if="progress" class="hero">
        <div class="hero__head">
          <div class="hero__main">
            <p class="hero__summary">{{ heroSummary }}</p>
            <span class="hero__meta">
              {{ t("page.roundDetail.pairsTotal", { count: progress.total }) }}
              ·
              {{ t("page.roundDetail.hero.finalized", { finalized: progress.finalized }) }}
            </span>
          </div>
          <span class="hero__percent">{{ progress.percent }}%</span>
        </div>
        <AppProgress
          :value="progress.percent"
          :tone="progressTone"
          :label="t('page.roundDetail.hero.progressLabel')"
        />

        <el-alert
          v-if="startError"
          type="error"
          :title="startError"
          class="start-error"
          show-icon
          :closable="false"
        />
      </article>

      <section v-if="canManageRound" class="workbench-section">
        <div class="section-head">
          <h2 class="section-title">{{ t("page.roundDetail.kpi.title") }}</h2>
          <p class="section-desc">{{ t("page.roundDetail.kpi.description") }}</p>
        </div>

        <AppSkeleton v-if="metricsLoading && !metricsReport" :rows="2" />
        <ErrorState v-else-if="metricsError" :title="metricsError" @retry="retryMetrics" />
        <div class="metric-grid">
          <template v-if="metricsReport">
            <MetricTile
              :label="t('page.roundDetail.kpi.aiOnly')"
              :value="kpiValue(kpis.aiOnly)"
              :hint="t('page.roundDetail.kpi.aiOnlyHint')"
            />
            <MetricTile
              :label="t('page.roundDetail.kpi.aiInvolved')"
              :value="kpiValue(kpis.aiInvolved)"
              :hint="t('page.roundDetail.kpi.aiInvolvedHint')"
            />
            <MetricTile
              :label="t('page.roundDetail.kpi.humanInvolved')"
              :value="kpiValue(kpis.humanInvolved)"
              :hint="t('page.roundDetail.kpi.humanInvolvedHint')"
            />
            <MetricTile
              :label="t('page.roundDetail.kpi.arbitration')"
              :value="kpiValue(kpis.arbitration)"
            />
            <MetricTile
              :label="t('page.roundDetail.kpi.reused')"
              :value="kpiValue(kpis.reused)"
              :hint="t('page.roundDetail.kpi.reusedHint')"
            />
          </template>
          <MetricTile
            :label="t('page.roundDetail.kpi.tokenSavings')"
            :value="tokenSavingsValue"
          />
        </div>
      </section>

      <section class="overview-toggle-wrap">
        <button
          type="button"
          class="overview-toggle"
          :aria-expanded="jobOpen"
          :aria-controls="jobOpen ? 'round-task-progress' : undefined"
          @click="jobOpen = !jobOpen"
        >
          <span class="overview-toggle__copy">
            <span class="overview-toggle__title">
              {{ t("page.roundDetail.job.title") }}
            </span>
            <span class="overview-toggle__desc">
              {{ t("page.roundDetail.job.description") }}
            </span>
          </span>
          <span class="overview-toggle__action">
            {{
              jobOpen
                ? t("page.roundDetail.advanced.collapse")
                : t("page.roundDetail.advanced.expand")
            }}
          </span>
        </button>
      </section>

      <div v-if="jobOpen" id="round-task-progress" class="overview-details">
        <div v-if="fetchStats && isCollecting" class="fetch-area">
          <div class="fetch-title">{{ t("page.roundDetail.fetch.title") }}</div>
          <el-progress
            :percentage="fetchPercent"
            :stroke-width="14"
            class="fetch-bar"
            :aria-label="t('page.roundDetail.fetch.title')"
          />
          <div class="fetch-meta">
            <span>{{ t("page.roundDetail.fetch.progress", { success: fetchStats.success, total: fetchStats.total }) }}</span>
            <span>{{ t("page.roundDetail.fetch.pending", { count: fetchStats.pending }) }}</span>
            <span v-if="fetchStats.failed > 0" class="fetch-failed">
              {{ t("page.roundDetail.fetch.failed", { count: fetchStats.failed }) }}
            </span>
          </div>
          <div class="fetch-hint">{{ t("page.roundDetail.fetch.collectingHint") }}</div>
          <div v-if="canRetryFetch" class="fetch-actions">
            <el-button size="small" type="warning" :loading="retryingFetch" @click="onRetryFetch">
              {{ retryingFetch ? t("page.roundDetail.fetch.retrying") : t("page.roundDetail.fetch.retry") }}
            </el-button>
          </div>
          <el-alert v-if="retryFetchError" type="error" :title="retryFetchError" class="fetch-alert" :closable="false" />
          <el-alert v-if="retryFetchNotice" type="success" :title="retryFetchNotice" class="fetch-alert" :closable="false" />
        </div>
        <!-- Once collecting finishes the area collapses to a one-line final
             tally (plus the retry action while the round is still draft). -->
        <div v-else-if="fetchStats" class="fetch-final">
          <span>
            {{ t("page.roundDetail.fetch.finalLine", { success: fetchStats.success, total: fetchStats.total, failed: fetchStats.failed }) }}
          </span>
          <el-button
            v-if="canRetryFetch"
            size="small"
            type="warning"
            :loading="retryingFetch"
            @click="onRetryFetch"
          >
            {{ retryingFetch ? t("page.roundDetail.fetch.retrying") : t("page.roundDetail.fetch.retry") }}
          </el-button>
          <el-alert v-if="retryFetchError" type="error" :title="retryFetchError" class="fetch-alert" :closable="false" />
          <el-alert v-if="retryFetchNotice" type="success" :title="retryFetchNotice" class="fetch-alert" :closable="false" />
        </div>

        <!-- M7: LLM vote progress for rounds with LLM annotation. Shown
             whenever llm jobs exist; the retry/fallback actions appear once
             jobs have permanently failed (PM/admin only). -->
        <div v-if="llmStats" class="fetch-area">
          <div class="fetch-title">{{ t("page.roundDetail.llm.title") }}</div>
          <el-progress
            :percentage="llmPercent"
            :stroke-width="14"
            class="fetch-bar"
            :aria-label="t('page.roundDetail.llm.title')"
          />
          <div class="fetch-meta">
            <span>{{ t("page.roundDetail.llm.progress", { success: llmStats.success, total: llmStats.total }) }}</span>
            <span>{{ t("page.roundDetail.llm.pending", { count: llmStats.pending }) }}</span>
            <span v-if="llmStats.failed > 0" class="fetch-failed">
              {{ t("page.roundDetail.llm.failed", { count: llmStats.failed }) }}
            </span>
          </div>
          <div class="fetch-hint">{{ t("page.roundDetail.llm.hint") }}</div>
          <div v-if="canManageLlm" class="fetch-actions">
            <el-button size="small" type="warning" :loading="retryingLlm" @click="onRetryLlm">
              {{ retryingLlm ? t("page.roundDetail.llm.retrying") : t("page.roundDetail.llm.retry") }}
            </el-button>
            <el-button size="small" type="danger" @click="openFallbackDialog">
              {{ t("page.roundDetail.llm.fallback") }}
            </el-button>
          </div>
          <el-alert v-if="llmActionError" type="error" :title="llmActionError" class="fetch-alert" :closable="false" />
          <el-alert v-if="llmActionNotice" type="success" :title="llmActionNotice" class="fetch-alert" :closable="false" />
        </div>

        <div class="status-counts">
          <div v-for="item in statusCounts" :key="item.key" class="status-count">
            <span class="status-count-label">{{ t(`page.roundDetail.count.${item.key}`) }}</span>
            <span class="status-count-value">{{ item.count }}</span>
          </div>
        </div>

        <div class="reuse-stats">
          <span class="reuse-stats-title">{{ t("page.roundDetail.reuse.title") }}</span>
          <div class="status-counts reuse-stats-counts">
            <div v-for="item in reuseCounts" :key="item.key" class="status-count">
              <span class="status-count-label">{{ t(`page.roundDetail.reuse.${item.key}`) }}</span>
              <span class="status-count-value">{{ item.count }}</span>
            </div>
          </div>
        </div>
      </div>

      <section v-if="canManageRound" class="overview-toggle-wrap">
        <button
          type="button"
          class="overview-toggle"
          :aria-expanded="analysisOpen"
          :aria-controls="analysisOpen ? 'round-analysis' : undefined"
          @click="analysisOpen = !analysisOpen"
        >
          <span class="overview-toggle__copy">
            <span class="overview-toggle__title">
              {{ t("page.roundDetail.analysis.title") }}
            </span>
            <span class="overview-toggle__desc">
              {{ t("page.roundDetail.analysis.description") }}
            </span>
          </span>
          <span class="overview-toggle__action">
            {{
              analysisOpen
                ? t("page.roundDetail.advanced.collapse")
                : t("page.roundDetail.advanced.expand")
            }}
          </span>
        </button>
      </section>

      <div
        v-if="canManageRound && analysisOpen"
        id="round-analysis"
        class="overview-details"
      >
        <section v-if="metricsReport" class="workbench-section">
          <h2 class="section-title">{{ t("page.roundDetail.kpi.coverage") }}</h2>
          <CoverageBar
            v-if="coverageSegments.length > 0"
            :segments="coverageSegments"
          />
          <p v-else class="muted">{{ t("page.roundDetail.kpi.noData") }}</p>
        </section>

        <section class="workbench-section">
          <h2 class="section-title">{{ t("page.roundDetail.funnel.title") }}</h2>

          <AppSkeleton v-if="routingLoading && !routingReport" :rows="3" />
          <ErrorState v-else-if="routingError" :title="routingError" @retry="retryRouting" />
          <p v-else-if="routingUnavailable" class="muted">
            {{ t("page.roundDetail.funnel.unavailable") }}
          </p>
          <CascadeFunnel v-else-if="funnelStages.length > 0" :stages="funnelStages" />
          <p v-else class="muted">{{ t("page.roundDetail.kpi.noData") }}</p>
        </section>
      </div>
    </template>

    <!-- 质量 -->
    <template v-if="activeTab === 'quality' && canManageRound">
      <QcPanel
        v-if="progress && showRatingPanels"
        :round-id="roundId"
        :status="progress.status"
        :mode="mode"
        @resampled="onRoundDataChanged"
      />
      <InvalidationQueue :round-id="roundId" @resolved="onRoundDataChanged" />
    </template>

    <!-- 指标 -->
    <template v-if="activeTab === 'metrics' && canManageRound">
      <RoundReport
        v-if="showRatingPanels"
        :round-id="roundId"
        :project-id="projectId"
        :refresh-nonce="panelsNonce"
      />
      <RoundCompare
        v-if="progress && showRatingPanels"
        :round-id="roundId"
        :project-id="progress.project_id"
        :refresh-nonce="panelsNonce"
      />
    </template>

    <!-- 路由 -->
    <template v-if="activeTab === 'routing' && canManageRound">
      <RoutingReportCard
        v-if="showRatingPanels"
        :round-id="roundId"
        :refresh-nonce="panelsNonce"
      />
    </template>

    <!-- Fallback confirm: spells out the consequence before demoting. -->
    <AppDialog
      v-model="fallbackDialogVisible"
      :title="t('page.roundDetail.llm.fallbackDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <p class="fallback-hint">{{ t("page.roundDetail.llm.fallbackDialogHint") }}</p>
      <el-alert v-if="fallbackError" type="error" :title="fallbackError" :closable="false" />
      <template #footer>
        <el-button @click="fallbackDialogVisible = false">
          {{ t("page.roundDetail.llm.fallbackCancel") }}
        </el-button>
        <el-button type="danger" :loading="fallingBack" @click="onFallback">
          {{ fallingBack ? t("page.roundDetail.llm.fallingBack") : t("page.roundDetail.llm.fallbackConfirm") }}
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.hero {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  background: var(--surface);
}
.hero__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}
.hero__main {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}
.hero__summary {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
}
.hero__meta {
  color: var(--text-muted);
  font-size: 12px;
}
.hero__percent {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 28px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.1;
}
.overview-toggle-wrap {
  min-width: 0;
}

.overview-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-4);
  width: 100%;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  text-align: left;
  cursor: pointer;
}

.overview-toggle:hover {
  background: var(--surface-hover);
}

.overview-toggle:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.overview-toggle__copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.overview-toggle__title {
  font-size: 13px;
  font-weight: 600;
}

.overview-toggle__desc {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

.overview-toggle__action {
  flex-shrink: 0;
  color: var(--accent);
  font-size: 12px;
}

.overview-details {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
}

@media (max-width: 639px) {
  .overview-toggle {
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-1);
  }
}

.workbench-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}
.section-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.section-title {
  margin: 0;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}
.section-subtitle {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}
.section-desc {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}
.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: var(--space-3);
}
.coverage-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.muted {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.status-counts {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
}
.reuse-stats {
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.reuse-stats-title {
  display: block;
  font-size: 13px;
  color: var(--text-muted);
  margin-bottom: 8px;
}
.reuse-stats-counts {
  margin-bottom: 0;
}
.status-count {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.status-count-label {
  font-size: 12px;
  color: var(--text-muted);
}
.status-count-value {
  font-size: 20px;
  font-weight: 600;
}
.start-error {
  margin-bottom: 0;
}
.fetch-area {
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.fetch-title {
  font-size: 14px;
  font-weight: 500;
  margin-bottom: 8px;
}
.fetch-bar {
  margin-bottom: 8px;
}
.fetch-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 13px;
  color: var(--text-muted);
  margin-bottom: 8px;
}
.fetch-failed {
  color: var(--el-color-danger);
  font-weight: 600;
}
.fetch-hint {
  font-size: 12px;
  color: var(--text-muted);
  margin-bottom: 8px;
}
.fetch-actions {
  margin-top: 4px;
}
.fetch-alert {
  margin-top: 8px;
}
.fetch-final {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
  color: var(--text-muted);
}
.fetch-final .fetch-alert {
  width: 100%;
}
.fallback-hint {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.6;
}
@media (max-width: 959px) {
  .hero__head {
    flex-direction: column;
  }
}
@media (max-width: 639px) {
  .status-counts {
    gap: var(--space-4);
  }
}
</style>
