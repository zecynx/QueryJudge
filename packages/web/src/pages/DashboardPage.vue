<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppProgress,
  AppSkeleton,
  CascadeFunnel,
  CoverageBar,
  EmptyState,
  ErrorState,
  MetricTile,
  PageHeader,
  SectionHeader,
  StatusBadge,
} from "../ui";
import {
  coverageKpis,
  pickFocusRound,
  roundModeLabel,
  type Coverage,
  type RoundSummary,
} from "../utils/dashboard";
import { roundProgress } from "../utils/roundProgress";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

interface MetricsReport {
  round_id: string;
  status: string;
  graded_pairs: number;
  total_pairs: number;
  coverage: Coverage;
}

interface QcReport {
  totalJudged: number;
  agreed: number;
  agreementRate: number | null;
  kappa: number | null;
  kappaThresholdBreached: boolean;
  golden: { served: number; correct: number; accuracy: number | null };
  suspendedRaters: Array<{ user_id: string; name: string; reason: string | null }>;
  alerts: Array<{ user_id: string; reason: string; at: string | null }>;
  llmBreakerEvents: Array<{ id: string; action: "alert" | "suspend" }>;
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

interface LlmConfigSummary {
  id: string;
  name: string;
  enabled: boolean;
}

interface CoverageSegment {
  key: string;
  label: string;
  count: number;
  tone: "neutral" | "accent" | "grade-0" | "grade-1" | "grade-2" | "grade-3";
}

const projectId = computed(() => route.params.id as string);

const rounds = ref<RoundSummary[]>([]);
const roundsLoading = ref(true);
const roundsError = ref("");

const metricsReport = ref<MetricsReport | null>(null);
const metricsLoading = ref(false);
const metricsError = ref("");

const qcReport = ref<QcReport | null>(null);
const qcLoading = ref(false);
const qcError = ref("");

const routingReport = ref<RoutingReport | null>(null);
const routingLoading = ref(false);
const routingError = ref("");
const routingUnavailable = ref(false);

const llmConfigs = ref<LlmConfigSummary[]>([]);
const llmLoading = ref(false);
const llmError = ref("");

const roles = computed(() => auth.user?.roles ?? []);
const canManage = computed(() =>
  roles.value.some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
const canRate = computed(() => roles.value.includes("rater"));
const canArbitrate = computed(() =>
  roles.value.some((role) => ["arbitrator", "tenant_admin", "project_manager"].includes(role)),
);
const subtitle = computed(() =>
  canManage.value
    ? t("page.dashboard.subtitle")
    : t("page.dashboard.subtitleRater"),
);

const focusRound = computed(() => pickFocusRound(rounds.value));
const recentRounds = computed(() => {
  return [...rounds.value]
    .sort((a, b) => {
      const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      return Number.isFinite(diff) && diff !== 0 ? diff : a.id < b.id ? 1 : -1;
    })
    .slice(0, 5);
});

const focusProgress = computed(() =>
  focusRound.value ? progressOf(focusRound.value) : { percent: 0, total: 0 },
);
const focusFinalized = computed(() => focusRound.value?.pairCounts?.finalized ?? 0);
const focusProgressTone = computed<"accent" | "success">(() =>
  focusRound.value?.status === "done" ? "success" : "accent",
);
const showEmpty = computed(() => !roundsLoading.value && !roundsError.value && rounds.value.length === 0);

const kpis = computed(() => coverageKpis(metricsReport.value?.coverage ?? null));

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

const tokenSavings = computed(() => formatPercent(routingReport.value?.token_savings ?? null));

const routingTriggerRate = computed(() => {
  const report = routingReport.value;
  if (!report || report.total_pairs === 0) return t("page.dashboard.routing.noData");
  return formatPercent(report.escalated / report.total_pairs);
});

const routingTriggerHint = computed(() => {
  const report = routingReport.value;
  if (!report) return "";
  return t("page.dashboard.routing.triggerRateHint", {
    escalated: report.escalated,
    total: report.total_pairs,
  });
});

interface FunnelStage {
  key: string;
  label: string;
  count: number;
  detail?: string;
}

const routingStages = computed<FunnelStage[]>(() => {
  const report = routingReport.value;
  if (!report) return [];
  return [
    {
      key: "total",
      label: t("page.dashboard.routing.stageTotal"),
      count: report.total_pairs,
    },
    {
      key: "single",
      label: t("page.dashboard.routing.stageSingle"),
      count: report.single_vote,
    },
    {
      key: "escalated",
      label: t("page.dashboard.routing.stageEscalated"),
      count: report.escalated,
    },
    {
      key: "twoVote",
      label: t("page.dashboard.routing.stageTwoVote"),
      count: report.two_vote,
    },
  ];
});

const qcAgreementValue = computed(() => {
  const report = qcReport.value;
  if (!report || report.agreementRate === null) {
    return t("page.dashboard.quality.insufficient");
  }
  return formatPercent(report.agreementRate);
});

const qcAgreementHint = computed(() => {
  const report = qcReport.value;
  if (!report || report.agreementRate === null) return "";
  return t("page.dashboard.quality.agreementHint", {
    agreed: report.agreed,
    total: report.totalJudged,
  });
});

const qcKappaValue = computed(() => {
  const report = qcReport.value;
  if (!report || report.kappa === null) {
    return t("page.dashboard.quality.insufficient");
  }
  return report.kappa.toFixed(2);
});

const qcKappaHint = computed(() => {
  const report = qcReport.value;
  if (!report || report.kappa === null) return "";
  return t(
    report.kappaThresholdBreached
      ? "page.dashboard.quality.kappaBreached"
      : "page.dashboard.quality.kappaOk",
  );
});

const qcKappaTone = computed<"default" | "warning">(() =>
  qcReport.value?.kappaThresholdBreached ? "warning" : "default",
);

const qcGoldenValue = computed(() => {
  const report = qcReport.value;
  if (!report || report.golden.accuracy === null) {
    return t("page.dashboard.quality.notServed");
  }
  return formatPercent(report.golden.accuracy);
});

const qcGoldenHint = computed(() => {
  const report = qcReport.value;
  if (!report || report.golden.accuracy === null) return "";
  return t("page.dashboard.quality.goldenHint", {
    correct: report.golden.correct,
    served: report.golden.served,
  });
});

const qcSuspendedValue = computed(() => qcReport.value?.suspendedRaters.length ?? 0);

const qcSuspendedHint = computed(() => {
  const alerts = qcReport.value?.alerts.length ?? 0;
  return alerts === 0
    ? t("page.dashboard.quality.none")
    : t("page.dashboard.quality.suspendedHint", { count: alerts });
});

const qcSuspendedTone = computed<"default" | "warning">(() =>
  qcSuspendedValue.value > 0 ? "warning" : "default",
);

const resampleOverturns = computed(() => metricsReport.value?.coverage.resample_overturns ?? null);

const resampleValue = computed(() =>
  resampleOverturns.value === null
    ? t("page.dashboard.kpi.noData")
    : String(resampleOverturns.value),
);

const resampleHint = computed(() => {
  if (resampleOverturns.value === null) return "";
  return t("page.dashboard.quality.resampleHint", { count: resampleOverturns.value });
});

const aiEnabledCount = computed(() => llmConfigs.value.filter((config) => config.enabled).length);

interface FocusAction {
  label: string;
  path: string;
}

const focusAction = computed<FocusAction | null>(() => {
  const round = focusRound.value;
  if (!round) return null;
  if (round.status === "done") {
    return { label: t("page.dashboard.focus.open"), path: roundPath(round.id) };
  }
  if (canRate.value) {
    return { label: t("page.dashboard.focus.goRate"), path: projectPath("/tasks") };
  }
  if (canArbitrate.value) {
    return { label: t("page.dashboard.focus.goArbitrate"), path: projectPath("/arbitration") };
  }
  return { label: t("page.dashboard.focus.open"), path: roundPath(round.id) };
});

interface WorkEntry {
  key: string;
  label: string;
  path: string;
}

const workEntries = computed<WorkEntry[]>(() => {
  const entries: WorkEntry[] = [];
  if (canRate.value) {
    entries.push({
      key: "rate",
      label: t("page.dashboard.focus.goRate"),
      path: projectPath("/tasks"),
    });
  }
  if (canArbitrate.value) {
    entries.push({
      key: "arbitrate",
      label: t("page.dashboard.focus.goArbitrate"),
      path: projectPath("/arbitration"),
    });
  }
  if (canRate.value) {
    entries.push({
      key: "myRecords",
      label: t("page.dashboard.work.myRecords"),
      path: projectPath("/my"),
    });
  }
  entries.push({
    key: "rounds",
    label: t("page.dashboard.work.rounds"),
    path: projectPath("/rounds"),
  });
  return entries;
});

function projectPath(suffix: string): string {
  return `/projects/${projectId.value}${suffix}`;
}

function roundPath(roundId: string): string {
  return projectPath(`/rounds/${roundId}`);
}

function progressOf(round: RoundSummary): { percent: number; total: number } {
  return roundProgress({ pairCounts: round.pairCounts ?? {} });
}

function formatPercent(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return t("page.dashboard.kpi.noData");
  }
  return `${(value * 100).toFixed(1)}%`;
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("zh-CN");
}

function statusLabel(status: string): string {
  if (status === "collecting") return t("page.dashboard.focus.status.collecting");
  if (status === "rating") return t("page.dashboard.focus.status.rating");
  if (status === "arbitrating") return t("page.dashboard.focus.status.arbitrating");
  if (status === "done") return t("page.dashboard.focus.status.done");
  return t("page.dashboard.focus.status.draft");
}

function statusTone(status: string): "neutral" | "accent" | "success" | "warning" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  if (status === "collecting") return "accent";
  return "neutral";
}

function modeLabel(round: RoundSummary): string {
  const mode = round.judging?.mode;
  if (!mode) return "";
  return t(`page.dashboard.focus.mode.${roundModeLabel(mode)}`);
}

function go(path: string): void {
  void router.push(path);
}

function openRound(roundId: string): void {
  go(roundPath(roundId));
}

function resetFocusSections(): void {
  metricsReport.value = null;
  metricsLoading.value = false;
  metricsError.value = "";
  qcReport.value = null;
  qcLoading.value = false;
  qcError.value = "";
  routingReport.value = null;
  routingLoading.value = false;
  routingError.value = "";
  routingUnavailable.value = false;
}

async function loadRounds(): Promise<void> {
  roundsLoading.value = true;
  roundsError.value = "";
  try {
    const res = await api<{ rounds: RoundSummary[] }>(`/api/projects/${projectId.value}/rounds`);
    rounds.value = res.rounds;
  } catch {
    rounds.value = [];
    roundsError.value = t("page.dashboard.rounds.loadError");
  } finally {
    roundsLoading.value = false;
  }
}

async function loadLlmConfigs(): Promise<void> {
  llmLoading.value = true;
  llmError.value = "";
  try {
    const res = await api<{ configs: LlmConfigSummary[] }>(
      `/api/projects/${projectId.value}/llm-configs`,
    );
    llmConfigs.value = res.configs;
  } catch {
    llmConfigs.value = [];
    llmError.value = t("page.dashboard.ai.loadError");
  } finally {
    llmLoading.value = false;
  }
}

async function loadMetrics(roundId: string): Promise<void> {
  metricsLoading.value = true;
  metricsError.value = "";
  try {
    metricsReport.value = await api<MetricsReport>(`/api/rounds/${roundId}/metrics`);
  } catch {
    metricsReport.value = null;
    metricsError.value = t("page.dashboard.kpi.loadError");
  } finally {
    metricsLoading.value = false;
  }
}

async function loadQc(roundId: string): Promise<void> {
  qcLoading.value = true;
  qcError.value = "";
  try {
    qcReport.value = await api<QcReport>(`/api/rounds/${roundId}/qc`);
  } catch {
    qcReport.value = null;
    qcError.value = t("page.dashboard.quality.loadError");
  } finally {
    qcLoading.value = false;
  }
}

async function loadRouting(roundId: string): Promise<void> {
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
      routingError.value = t("page.dashboard.routing.loadError");
    }
  } finally {
    routingLoading.value = false;
  }
}

async function loadFocusSections(): Promise<void> {
  const focus = focusRound.value;
  if (!canManage.value || !focus) return;
  await Promise.allSettled([
    loadMetrics(focus.id),
    loadQc(focus.id),
    loadRouting(focus.id),
  ]);
}

async function load(): Promise<void> {
  resetFocusSections();
  roundsLoading.value = true;
  roundsError.value = "";

  const startup: Promise<void>[] = [loadRounds()];
  if (canManage.value) startup.push(loadLlmConfigs());
  await Promise.allSettled(startup);

  await loadFocusSections();
}

function retryMetrics(): void {
  const focus = focusRound.value;
  if (focus) void loadMetrics(focus.id);
}

function retryQc(): void {
  const focus = focusRound.value;
  if (focus) void loadQc(focus.id);
}

function retryRouting(): void {
  const focus = focusRound.value;
  if (focus) void loadRouting(focus.id);
}

function retryLlm(): void {
  void loadLlmConfigs();
}

watch(
  () => route.params.id,
  () => {
    void load();
  },
);

onMounted(load);
</script>

<template>
  <div class="dashboard-page">
    <PageHeader
      :title="t('page.dashboard.title')"
      :subtitle="subtitle"
    >
      <template #actions>
        <AppButton variant="secondary" size="sm" @click="go(projectPath('/rounds'))">
          {{ t("page.dashboard.viewAllRounds") }}
        </AppButton>
        <AppButton
          v-if="canManage"
          variant="primary"
          size="sm"
          @click="go(projectPath('/rounds'))"
        >
          {{ t("page.dashboard.createRound") }}
        </AppButton>
      </template>
    </PageHeader>

    <section v-if="roundsLoading" class="dashboard-section">
      <SectionHeader :title="t('page.dashboard.focus.title')" />
      <AppSkeleton :rows="5" />
    </section>

    <ErrorState
      v-else-if="roundsError"
      class="dashboard-section"
      :title="roundsError"
      @retry="load"
    />

    <EmptyState
      v-else-if="showEmpty"
      class="dashboard-section"
      :title="t('page.dashboard.empty.title')"
      :description="t('page.dashboard.empty.description')"
    >
      <template #actions>
        <AppButton
          v-if="canManage"
          variant="primary"
          size="md"
          @click="go(projectPath('/rounds'))"
        >
          {{ t("page.dashboard.empty.action") }}
        </AppButton>
      </template>
    </EmptyState>

    <template v-else-if="focusRound">
      <section class="dashboard-section">
        <SectionHeader
          :title="t('page.dashboard.focus.title')"
          :description="t('page.dashboard.focus.description')"
        />
        <article class="focus-card">
          <div class="focus-card__head">
            <div class="focus-card__identity">
              <h3 class="focus-card__name">{{ focusRound.name }}</h3>
              <div class="focus-card__badges">
                <StatusBadge
                  :label="statusLabel(focusRound.status)"
                  :tone="statusTone(focusRound.status)"
                />
                <StatusBadge
                  v-if="modeLabel(focusRound)"
                  :label="modeLabel(focusRound)"
                  tone="accent"
                />
              </div>
            </div>
            <AppButton
              v-if="focusAction"
              variant="primary"
              size="sm"
              @click="go(focusAction.path)"
            >
              {{ focusAction.label }}
            </AppButton>
          </div>

          <div class="focus-card__progress">
            <div class="focus-card__progress-head">
              <span class="focus-card__percent">{{ focusProgress.percent }}%</span>
              <span class="focus-card__progress-label">
                {{
                  t("page.dashboard.focus.progress", {
                    finalized: focusFinalized,
                    total: focusProgress.total,
                  })
                }}
              </span>
            </div>
            <AppProgress :value="focusProgress.percent" :tone="focusProgressTone" />
          </div>

          <div class="focus-card__actions">
            <AppButton variant="secondary" size="sm" @click="openRound(focusRound.id)">
              {{ t("page.dashboard.focus.open") }}
            </AppButton>
          </div>
        </article>
      </section>

      <section v-if="!canManage && workEntries.length > 0" class="dashboard-section">
        <SectionHeader
          :title="t('page.dashboard.work.title')"
          :description="t('page.dashboard.work.description')"
        />
        <div class="entry-grid">
          <button
            v-for="entry in workEntries"
            :key="entry.key"
            type="button"
            class="entry-card"
            @click="go(entry.path)"
          >
            <span class="entry-card__label">{{ entry.label }}</span>
            <span class="entry-card__arrow" aria-hidden="true">→</span>
          </button>
        </div>
      </section>

      <section class="dashboard-section">
        <SectionHeader
          :title="t('page.dashboard.rounds.title')"
          :description="t('page.dashboard.rounds.description')"
        />
        <div v-if="recentRounds.length > 0" class="round-list">
          <button
            v-for="row in recentRounds"
            :key="row.id"
            type="button"
            class="round-row"
            :class="{ 'round-row--focus': row.id === focusRound.id }"
            @click="openRound(row.id)"
          >
            <span class="round-row__identity">
              <span class="round-row__name">{{ row.name }}</span>
              <span class="round-row__meta">
                <StatusBadge :label="statusLabel(row.status)" :tone="statusTone(row.status)" />
                <span v-if="modeLabel(row)" class="round-row__mode">{{ modeLabel(row) }}</span>
                <span v-if="row.id === focusRound.id" class="round-row__focus">
                  {{ t("page.dashboard.rounds.focus") }}
                </span>
                <span class="round-row__date">{{ formatDate(row.createdAt) }}</span>
              </span>
            </span>
            <span class="round-row__progress">
              <span class="round-row__progress-text">
                {{
                  t("page.dashboard.rounds.pairs", {
                    finalized: row.pairCounts?.finalized ?? 0,
                    total: progressOf(row).total,
                  })
                }}
              </span>
              <span class="round-row__track" aria-hidden="true">
                <span
                  class="round-row__bar"
                  :style="{ width: `${progressOf(row).percent}%` }"
                />
              </span>
            </span>
          </button>
        </div>
        <p v-else class="muted">{{ t("page.dashboard.rounds.empty") }}</p>
      </section>

      <template v-if="canManage">
        <section class="dashboard-section">
          <SectionHeader
            :title="t('page.dashboard.kpi.title')"
            :description="t('page.dashboard.kpi.description')"
          />

          <AppSkeleton v-if="metricsLoading" :rows="3" />
          <ErrorState
            v-else-if="metricsError"
            :title="metricsError"
            @retry="retryMetrics"
          />
          <div class="metric-grid">
            <template v-if="metricsReport">
              <MetricTile
                :label="t('page.dashboard.kpi.aiOnly')"
                :value="kpis.aiOnly"
                :hint="t('page.dashboard.kpi.aiOnlyHint')"
              />
              <MetricTile
                :label="t('page.dashboard.kpi.aiInvolved')"
                :value="kpis.aiInvolved"
                :hint="t('page.dashboard.kpi.aiInvolvedHint')"
              />
              <MetricTile
                :label="t('page.dashboard.kpi.humanInvolved')"
                :value="kpis.humanInvolved"
                :hint="t('page.dashboard.kpi.humanInvolvedHint')"
              />
              <MetricTile
                :label="t('page.dashboard.kpi.arbitration')"
                :value="kpis.arbitration"
              />
              <MetricTile
                :label="t('page.dashboard.kpi.reused')"
                :value="kpis.reused"
                :hint="t('page.dashboard.kpi.reusedHint')"
              />
            </template>
            <MetricTile
              :label="t('page.dashboard.kpi.tokenSavings')"
              :value="tokenSavings"
            />
          </div>

          <div v-if="metricsReport" class="coverage-block">
            <SectionHeader :title="t('page.dashboard.kpi.coverage')" />
            <CoverageBar
              v-if="coverageSegments.length > 0"
              :segments="coverageSegments"
            />
            <p v-else class="muted">{{ t("page.dashboard.kpi.noData") }}</p>
          </div>
        </section>

        <section class="dashboard-section">
          <SectionHeader
            :title="t('page.dashboard.quality.title')"
            :description="t('page.dashboard.quality.description')"
          />

          <AppSkeleton v-if="qcLoading" :rows="3" />
          <ErrorState v-else-if="qcError" :title="qcError" @retry="retryQc" />
          <div v-else class="metric-grid">
            <MetricTile
              :label="t('page.dashboard.quality.agreement')"
              :value="qcAgreementValue"
              :hint="qcAgreementHint"
            />
            <MetricTile
              :label="t('page.dashboard.quality.kappa')"
              :value="qcKappaValue"
              :hint="qcKappaHint"
              :tone="qcKappaTone"
            />
            <MetricTile
              :label="t('page.dashboard.quality.golden')"
              :value="qcGoldenValue"
              :hint="qcGoldenHint"
            />
            <MetricTile
              :label="t('page.dashboard.quality.suspended')"
              :value="qcSuspendedValue"
              :hint="qcSuspendedHint"
              :tone="qcSuspendedTone"
            />
            <MetricTile
              :label="t('page.dashboard.quality.resample')"
              :value="resampleValue"
              :hint="resampleHint"
            />
          </div>
        </section>

        <section class="dashboard-section">
          <SectionHeader :title="t('page.dashboard.routing.title')" />

          <AppSkeleton v-if="routingLoading" :rows="2" />
          <ErrorState
            v-else-if="routingError"
            :title="routingError"
            @retry="retryRouting"
          />
          <p v-else-if="routingUnavailable" class="muted">
            {{ t("page.dashboard.routing.unavailable") }}
          </p>
          <div v-else-if="routingReport" class="routing-block">
            <div class="metric-grid">
              <MetricTile
                :label="t('page.dashboard.routing.triggerRate')"
                :value="routingTriggerRate"
                :hint="routingTriggerHint"
              />
              <MetricTile
                :label="t('page.dashboard.routing.secondVote')"
                :value="formatPercent(routingReport.second_vote_agreement_rate)"
              />
              <MetricTile
                :label="t('page.dashboard.routing.audit')"
                :value="formatPercent(routingReport.audit_disagreement_rate)"
              />
            </div>
            <div class="routing-funnel">
              <SectionHeader :title="t('page.dashboard.routing.funnelTitle')" />
              <CascadeFunnel :stages="routingStages" />
            </div>
          </div>
        </section>

        <section class="dashboard-section">
          <SectionHeader
            :title="t('page.dashboard.ai.title')"
            :description="t('page.dashboard.ai.description')"
          >
            <template #actions>
              <AppButton
                variant="ghost"
                size="sm"
                @click="go(projectPath('/llm-configs'))"
              >
                {{ t("page.dashboard.ai.manage") }}
              </AppButton>
            </template>
          </SectionHeader>

          <AppSkeleton v-if="llmLoading" :rows="2" />
          <ErrorState v-else-if="llmError" :title="llmError" @retry="retryLlm" />
          <div v-else class="ai-strip">
            <p v-if="llmConfigs.length === 0" class="muted">
              {{ t("page.dashboard.ai.empty") }}
            </p>
            <template v-else>
              <p class="ai-strip__line">
                {{
                  t("page.dashboard.ai.enabled", {
                    enabled: aiEnabledCount,
                    total: llmConfigs.length,
                  })
                }}
              </p>
              <p v-if="aiEnabledCount < 2" class="ai-strip__hint">
                {{ t("page.dashboard.ai.cascadeHint") }}
              </p>
            </template>
          </div>
        </section>
      </template>
    </template>
  </div>
</template>

<style scoped>
.dashboard-page {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  max-width: 1120px;
  margin: 0 auto;
}

.dashboard-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.focus-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-left: 3px solid var(--accent);
  background: var(--surface);
}

.focus-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
}

.focus-card__identity {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.focus-card__name {
  margin: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.focus-card__badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.focus-card__progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.focus-card__progress-head {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.focus-card__percent {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 22px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.focus-card__progress-label {
  color: var(--text-muted);
  font-size: 12px;
}

.focus-card__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
}

.entry-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: var(--space-3);
}

.entry-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  min-height: 64px;
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.entry-card:hover {
  background: var(--surface-hover);
}

.entry-card:focus-visible {
  outline: 1px solid var(--focus);
  outline-offset: 2px;
}

.entry-card__label {
  font-size: 13px;
  font-weight: 500;
}

.entry-card__arrow {
  color: var(--accent);
  font-family: var(--font-mono);
}

.round-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  background: var(--surface);
}

.round-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(180px, 280px);
  gap: var(--space-4);
  align-items: center;
  width: 100%;
  padding: var(--space-3) var(--space-4);
  border: 0;
  border-bottom: 1px solid var(--line);
  background: transparent;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.round-row:last-child {
  border-bottom: 0;
}

.round-row:hover {
  background: var(--surface-hover);
}

.round-row:focus-visible {
  outline: 1px solid var(--focus);
  outline-offset: -1px;
}

.round-row--focus {
  box-shadow: inset 3px 0 0 var(--accent);
}

.round-row__identity {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.round-row__name {
  overflow: hidden;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.round-row__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  color: var(--text-muted);
  font-size: 11px;
}

.round-row__mode {
  color: var(--text-muted);
}

.round-row__focus {
  padding: 0 4px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-size: 10px;
  line-height: 1.4;
}

.round-row__date {
  color: var(--text-faint);
  font-family: var(--font-mono);
}

.round-row__progress {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  min-width: 0;
}

.round-row__progress-text {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.round-row__track {
  width: 100%;
  height: 4px;
  overflow: hidden;
  background: var(--surface-hover);
}

.round-row__bar {
  display: block;
  height: 100%;
  background: var(--accent);
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: var(--space-3);
}

.coverage-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-top: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.routing-block {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.routing-funnel {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.ai-strip {
  padding: var(--space-3) var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
}

.ai-strip__line {
  margin: 0;
  color: var(--text);
  font-size: 13px;
}

.ai-strip__hint {
  margin: var(--space-1) 0 0;
  color: var(--warning);
  font-size: 12px;
}

.muted {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

@media (max-width: 960px) {
  .focus-card__head {
    flex-direction: column;
  }

  .round-row {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-2);
  }

  .round-row__progress-text {
    text-align: left;
  }
}
</style>
