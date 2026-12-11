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
  llm: {
    pairs: number;
    agreed: number;
    agreementRate: number | null;
    kappa: number | null;
  } | null;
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

interface DashboardHealth {
  agreement: { rate: number | null; agreed: number; judged: number };
  llm: {
    pairs: number;
    agreed: number;
    agreementRate: number | null;
    kappa: number | null;
  } | null;
  golden: { accuracy: number | null; correct: number; served: number };
  routing: {
    total: number;
    escalated: number;
    rate: number | null;
    token_savings: number | null;
    two_vote: number;
    second_vote_agreed: number;
    second_vote_agreement_rate: number | null;
  } | null;
}

interface DashboardResponse {
  rounds: RoundSummary[];
  focus_round_id: string | null;
  health: DashboardHealth | null;
  llm_configs: LlmConfigSummary[];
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
const focusRoundId = ref<string | null>(null);
const dashboardHealth = ref<DashboardHealth | null>(null);
const focusDetailsOpen = ref(false);
const focusDetailsLoaded = ref(false);
const roundsOpen = ref(false);
const aiOpen = ref(false);
let loadGeneration = 0;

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
const focusDescription = computed(() =>
  t(
    canManage.value
      ? "page.dashboard.focus.description"
      : "page.dashboard.focus.descriptionRater",
  ),
);

watch(
  canManage,
  (manager) => {
    roundsOpen.value = !manager;
  },
  { immediate: true },
);

const focusRound = computed(() => {
  if (focusRoundId.value) {
    const match = rounds.value.find((round) => round.id === focusRoundId.value);
    if (match) return match;
  }
  return pickFocusRound(rounds.value);
});
const recentRounds = computed(() => {
  return [...rounds.value]
    .sort((a, b) => {
      const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
      return Number.isFinite(diff) && diff !== 0 ? diff : a.id < b.id ? 1 : -1;
    })
    .slice(0, 5);
});

const recentDraft = computed<RoundSummary | null>(() => {
  return (
    [...rounds.value]
      .filter((round) => round.status === "draft")
      .sort((a, b) => {
        const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
        return Number.isFinite(diff) && diff !== 0 ? diff : a.id < b.id ? 1 : -1;
      })[0] ?? null
  );
});

const recentDraftProgress = computed(() =>
  recentDraft.value ? progressOf(recentDraft.value) : { percent: 0, total: 0 },
);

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

const qcAgreementLabel = computed(() => {
  if (focusMode.value === "llm_cascade") {
    return t("page.dashboard.quality.secondVoteAgreement");
  }
  if (focusMode.value === "llm_panel") {
    return t("page.dashboard.quality.agreementLlm");
  }
  return t("page.dashboard.quality.agreementHuman");
});

const qcAgreementValue = computed(() => {
  const report = qcReport.value;
  if (isLlmAgreementMode.value) {
    const rate = report?.llm?.agreementRate;
    return rate == null ? t("page.dashboard.quality.insufficient") : formatPercent(rate);
  }
  if (!report || report.agreementRate === null) {
    return t("page.dashboard.quality.insufficient");
  }
  return formatPercent(report.agreementRate);
});

const qcAgreementHint = computed(() => {
  const report = qcReport.value;
  if (isLlmAgreementMode.value) {
    const llm = report?.llm;
    if (!llm || llm.agreementRate === null) return "";
    return t(
      focusMode.value === "llm_cascade"
        ? "page.dashboard.quality.secondVoteHint"
        : "page.dashboard.quality.agreementLlmHint",
      { agreed: llm.agreed, total: llm.pairs },
    );
  }
  if (!report || report.agreementRate === null) return "";
  return t("page.dashboard.quality.agreementHumanHint", {
    agreed: report.agreed,
    total: report.totalJudged,
  });
});

const qcKappaLabel = computed(() => {
  if (focusMode.value === "llm_cascade") {
    return t("page.dashboard.quality.secondVoteKappa");
  }
  if (focusMode.value === "llm_panel") {
    return t("page.dashboard.quality.kappaLlm");
  }
  return t("page.dashboard.quality.kappaHuman");
});

const qcKappaValue = computed(() => {
  const report = qcReport.value;
  const kappa = isLlmAgreementMode.value ? report?.llm?.kappa : report?.kappa;
  if (kappa == null) return t("page.dashboard.quality.insufficient");
  return kappa.toFixed(2);
});

const qcKappaHint = computed(() => {
  const report = qcReport.value;
  if (isLlmAgreementMode.value) {
    const llm = report?.llm;
    if (!llm || llm.kappa === null) return "";
    return t("page.dashboard.quality.kappaLlmHint", { pairs: llm.pairs });
  }
  if (!report || report.kappa === null) return "";
  return t(
    report.kappaThresholdBreached
      ? "page.dashboard.quality.kappaBreached"
      : "page.dashboard.quality.kappaOk",
  );
});

const qcKappaTone = computed<"default" | "warning">(() =>
  !isLlmAgreementMode.value && qcReport.value?.kappaThresholdBreached
    ? "warning"
    : "default",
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

const focusMode = computed(() => focusRound.value?.judging?.mode ?? null);
const isLlmAgreementMode = computed(
  () => focusMode.value === "llm_cascade" || focusMode.value === "llm_panel",
);

const healthAgreementLabel = computed(() => {
  if (focusMode.value === "llm_cascade") {
    return t("page.dashboard.quality.secondVoteAgreement");
  }
  if (focusMode.value === "llm_panel") {
    return t("page.dashboard.quality.agreementLlm");
  }
  return t("page.dashboard.quality.agreementHuman");
});

const healthAgreementValue = computed(() => {
  let rate: number | null | undefined;
  if (focusMode.value === "llm_cascade") {
    rate = dashboardHealth.value?.routing?.second_vote_agreement_rate;
  } else if (focusMode.value === "llm_panel") {
    rate = dashboardHealth.value?.llm?.agreementRate;
  } else {
    rate = dashboardHealth.value?.agreement.rate;
  }
  return rate == null
    ? t("page.dashboard.quality.insufficient")
    : formatPercent(rate);
});

const healthAgreementHint = computed(() => {
  if (focusMode.value === "llm_cascade") {
    const routing = dashboardHealth.value?.routing;
    if (!routing || routing.two_vote === 0) return "";
    return t("page.dashboard.quality.secondVoteHint", {
      agreed: routing.second_vote_agreed,
      total: routing.two_vote,
    });
  }
  if (focusMode.value === "llm_panel") {
    const llm = dashboardHealth.value?.llm;
    if (!llm || llm.pairs === 0) return "";
    return t("page.dashboard.quality.agreementLlmHint", {
      agreed: llm.agreed,
      total: llm.pairs,
    });
  }
  const agreement = dashboardHealth.value?.agreement;
  if (!agreement || agreement.judged === 0) return "";
  return t("page.dashboard.quality.agreementHumanHint", {
    agreed: agreement.agreed,
    total: agreement.judged,
  });
});

const healthGoldenValue = computed(() =>
  dashboardHealth.value?.golden.accuracy == null
    ? t("page.dashboard.quality.notServed")
    : formatPercent(dashboardHealth.value.golden.accuracy),
);
const healthGoldenHint = computed(() => {
  const golden = dashboardHealth.value?.golden;
  if (!golden || golden.served === 0) return "";
  return t("page.dashboard.quality.goldenHint", {
    correct: golden.correct,
    served: golden.served,
  });
});

const healthRoutingValue = computed(() => {
  const routing = dashboardHealth.value?.routing;
  if (!routing || routing.rate == null) return t("page.dashboard.kpi.noData");
  return formatPercent(routing.rate);
});
const healthRoutingHint = computed(() => {
  const routing = dashboardHealth.value?.routing;
  if (!routing) return t("page.dashboard.routing.unavailable");
  return t("page.dashboard.routing.triggerRateHint", {
    escalated: routing.escalated,
    total: routing.total,
  });
});

const healthTokenSavingsValue = computed(() =>
  formatPercent(dashboardHealth.value?.routing?.token_savings ?? null),
);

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

function openDraft(roundId: string): void {
  void router.push(`${roundPath(roundId)}?tab=quality`);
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

function isStale(generation: number): boolean {
  return generation !== loadGeneration;
}

async function loadRounds(generation: number): Promise<void> {
  roundsLoading.value = true;
  roundsError.value = "";
  try {
    const res = await api<{ rounds: RoundSummary[] }>(`/api/projects/${projectId.value}/rounds`);
    if (isStale(generation)) return;
    rounds.value = res.rounds;
  } catch {
    if (isStale(generation)) return;
    rounds.value = [];
    roundsError.value = t("page.dashboard.rounds.loadError");
  } finally {
    if (!isStale(generation)) roundsLoading.value = false;
  }
}

async function loadDashboard(generation: number): Promise<void> {
  roundsLoading.value = true;
  roundsError.value = "";
  try {
    const res = await api<DashboardResponse>(
      `/api/projects/${projectId.value}/dashboard`,
    );
    if (isStale(generation)) return;
    rounds.value = res.rounds;
    focusRoundId.value = res.focus_round_id;
    dashboardHealth.value = res.health;
    llmConfigs.value = res.llm_configs;
  } catch {
    if (isStale(generation)) return;
    rounds.value = [];
    dashboardHealth.value = null;
    llmConfigs.value = [];
    roundsError.value = t("page.dashboard.rounds.loadError");
  } finally {
    if (!isStale(generation)) roundsLoading.value = false;
  }
}

async function loadMetrics(roundId: string, generation: number): Promise<void> {
  metricsLoading.value = true;
  metricsError.value = "";
  try {
    const report = await api<MetricsReport>(`/api/rounds/${roundId}/metrics`);
    if (isStale(generation)) return;
    metricsReport.value = report;
  } catch {
    if (isStale(generation)) return;
    metricsReport.value = null;
    metricsError.value = t("page.dashboard.kpi.loadError");
  } finally {
    if (!isStale(generation)) metricsLoading.value = false;
  }
}

async function loadQc(roundId: string, generation: number): Promise<void> {
  qcLoading.value = true;
  qcError.value = "";
  try {
    const report = await api<QcReport>(`/api/rounds/${roundId}/qc`);
    if (isStale(generation)) return;
    qcReport.value = report;
  } catch {
    if (isStale(generation)) return;
    qcReport.value = null;
    qcError.value = t("page.dashboard.quality.loadError");
  } finally {
    if (!isStale(generation)) qcLoading.value = false;
  }
}

async function loadRouting(roundId: string, generation: number): Promise<void> {
  routingLoading.value = true;
  routingError.value = "";
  routingUnavailable.value = false;
  try {
    const report = await api<RoutingReport>(`/api/rounds/${roundId}/routing-report`);
    if (isStale(generation)) return;
    routingReport.value = report;
  } catch (err) {
    if (isStale(generation)) return;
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
    if (!isStale(generation)) routingLoading.value = false;
  }
}

async function loadFocusSections(generation = loadGeneration): Promise<void> {
  const focus = focusRound.value;
  if (!canManage.value || !focus) return;
  await Promise.allSettled([
    loadMetrics(focus.id, generation),
    loadQc(focus.id, generation),
    loadRouting(focus.id, generation),
  ]);
}

async function load(): Promise<void> {
  const generation = ++loadGeneration;
  resetFocusSections();
  focusDetailsOpen.value = false;
  focusDetailsLoaded.value = false;
  roundsOpen.value = !canManage.value;
  aiOpen.value = false;
  dashboardHealth.value = null;
  focusRoundId.value = null;
  if (canManage.value) {
    await loadDashboard(generation);
  } else {
    await loadRounds(generation);
  }
}

function toggleFocusDetails(): void {
  focusDetailsOpen.value = !focusDetailsOpen.value;
  if (focusDetailsOpen.value && !focusDetailsLoaded.value) {
    focusDetailsLoaded.value = true;
    void loadFocusSections();
  }
}

function retryMetrics(): void {
  const focus = focusRound.value;
  if (focus) void loadMetrics(focus.id, loadGeneration);
}

function retryQc(): void {
  const focus = focusRound.value;
  if (focus) void loadQc(focus.id, loadGeneration);
}

function retryRouting(): void {
  const focus = focusRound.value;
  if (focus) void loadRouting(focus.id, loadGeneration);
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
  <div class="dashboard-page qj-page">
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
          @click="go(`${projectPath('/rounds')}?create=1`)"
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
          @click="go(`${projectPath('/rounds')}?create=1`)"
        >
          {{ t("page.dashboard.empty.action") }}
        </AppButton>
      </template>
    </EmptyState>

    <template v-else-if="focusRound">
      <section id="focus-module" class="dashboard-section">
        <SectionHeader
          :title="t('page.dashboard.focus.title')"
          :description="focusDescription"
        />
        <article class="focus-card dashboard-focus-card">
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
            <AppProgress
              :value="focusProgress.percent"
              :tone="focusProgressTone"
              :label="t('page.dashboard.focus.progressLabel', { name: focusRound.name })"
            />
          </div>

          <div class="focus-card__actions">
            <AppButton variant="secondary" size="sm" @click="openRound(focusRound.id)">
              {{ t("page.dashboard.focus.open") }}
            </AppButton>
          </div>
          <div v-if="canManage" id="focus-health" class="focus-card__health">
            <SectionHeader
              :title="t('page.dashboard.health.title')"
              :description="t('page.dashboard.health.description')"
            />
            <div class="metric-grid health-grid">
              <MetricTile
                :label="healthAgreementLabel"
                :value="healthAgreementValue"
                :hint="healthAgreementHint"
              />
              <MetricTile
                :label="t('page.dashboard.quality.golden')"
                :value="healthGoldenValue"
                :hint="healthGoldenHint"
              />
              <MetricTile
                :label="t('page.dashboard.routing.triggerRate')"
                :value="healthRoutingValue"
                :hint="healthRoutingHint"
              />
              <MetricTile
                :label="t('page.dashboard.kpi.tokenSavings')"
                :value="healthTokenSavingsValue"
              />
            </div>
          </div>
          <div v-if="canManage" class="focus-card__details">
            <button
              type="button"
              class="advanced-toggle"
              :aria-expanded="focusDetailsOpen"
              :aria-controls="focusDetailsOpen ? 'focus-details' : undefined"
              @click="toggleFocusDetails"
            >
              <span class="advanced-toggle__copy">
                <span class="advanced-toggle__title">
                  {{ t("page.dashboard.advanced.title") }}
                </span>
                <span class="advanced-toggle__desc">
                  {{ t("page.dashboard.advanced.description") }}
                </span>
              </span>
              <span class="advanced-toggle__action">
                {{
                  focusDetailsOpen
                    ? t("page.dashboard.disclosure.collapse")
                    : t("page.dashboard.disclosure.expand")
                }}
              </span>
            </button>
            <div
              v-if="focusDetailsOpen"
              id="focus-details"
              class="advanced-body focus-card__details-body"
            >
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
                :label="qcAgreementLabel"
                :value="qcAgreementValue"
                :hint="qcAgreementHint"
              />
              <MetricTile
                :label="qcKappaLabel"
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

            </div>
          </div>
        </article>
      </section>

      <section
        v-if="canManage && recentDraft && recentDraft.id !== focusRound.id"
        class="dashboard-section"
      >
        <SectionHeader
          :title="t('page.dashboard.draft.title')"
          :description="t('page.dashboard.draft.description')"
        />
        <article class="focus-card dashboard-draft-card">
          <div class="focus-card__head">
            <div class="focus-card__identity">
              <h3 class="focus-card__name">{{ recentDraft.name }}</h3>
              <div class="focus-card__badges">
                <StatusBadge :label="statusLabel(recentDraft.status)" :tone="statusTone(recentDraft.status)" />
                <StatusBadge
                  v-if="modeLabel(recentDraft)"
                  :label="modeLabel(recentDraft)"
                  tone="accent"
                />
              </div>
            </div>
            <AppButton variant="primary" size="sm" @click="openDraft(recentDraft.id)">
              {{ t("page.dashboard.draft.continue") }}
            </AppButton>
          </div>
          <div class="focus-card__progress">
            <div class="focus-card__progress-head">
              <span class="focus-card__percent">{{ recentDraftProgress.percent }}%</span>
              <span class="focus-card__progress-label">
                {{
                  t("page.dashboard.draft.finalized", {
                    finalized: recentDraft.pairCounts?.finalized ?? 0,
                    total: recentDraftProgress.total,
                  })
                }}
              </span>
            </div>
            <AppProgress
              :value="recentDraftProgress.percent"
              :tone="'accent'"
              :label="t('page.dashboard.focus.progressLabel', { name: recentDraft.name })"
            />
          </div>
          <div class="focus-card__actions">
            <span class="dashboard-draft-card__invalidations">
              {{
                t("page.dashboard.draft.invalidations", {
                  count: recentDraft.pairCounts?.invalidated ?? 0,
                })
              }}
            </span>
            <span class="dashboard-draft-card__created">
              {{ formatDate(recentDraft.createdAt) }}
            </span>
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

      <section id="dashboard-rounds-section" class="dashboard-section">
        <SectionHeader
          :title="t('page.dashboard.rounds.title')"
          :description="t('page.dashboard.rounds.description')"
        >
          <template #actions>
            <AppButton
              variant="ghost"
              size="sm"
              aria-controls="dashboard-rounds"
              :aria-expanded="roundsOpen"
              @click="roundsOpen = !roundsOpen"
            >
              {{
                roundsOpen
                  ? t("page.dashboard.disclosure.collapse")
                  : t("page.dashboard.disclosure.expand")
              }}
            </AppButton>
          </template>
        </SectionHeader>
        <div v-if="roundsOpen" id="dashboard-rounds">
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
        </div>
      </section>

      <section v-if="canManage" id="dashboard-ai-section" class="dashboard-section">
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
            <AppButton
              variant="ghost"
              size="sm"
              aria-controls="dashboard-ai"
              :aria-expanded="aiOpen"
              @click="aiOpen = !aiOpen"
            >
              {{
                aiOpen
                  ? t("page.dashboard.disclosure.collapse")
                  : t("page.dashboard.disclosure.expand")
              }}
            </AppButton>
          </template>
        </SectionHeader>

        <div v-if="aiOpen" id="dashboard-ai" class="ai-strip">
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
  </div>
</template>

<style scoped>
.dashboard-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}

.focus-card__health,
.focus-card__details {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.focus-card__details-body {
  gap: var(--space-4);
}

.advanced-toggle {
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

.advanced-toggle:hover {
  background: var(--surface-hover);
}

.advanced-toggle:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.advanced-toggle__copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.advanced-toggle__title {
  font-size: 13px;
  font-weight: 600;
}

.advanced-toggle__desc {
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

.advanced-toggle__action {
  flex-shrink: 0;
  color: var(--accent);
  font-size: 12px;
}

.advanced-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-6);
  min-width: 0;
}

@media (max-width: 639px) {
  .advanced-toggle {
    align-items: flex-start;
    flex-direction: column;
    gap: var(--space-1);
  }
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

.dashboard-draft-card {
  border-left-color: var(--text-muted);
}

.dashboard-draft-card__invalidations {
  color: var(--warning, #b45309);
  font-size: 12px;
}

.dashboard-draft-card__created {
  color: var(--text-muted);
  font-size: 12px;
  margin-left: auto;
}

.entry-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr));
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
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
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

@media (max-width: 959px) {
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

@media (max-width: 639px) {
  .focus-card__name {
    white-space: normal;
  }
}
</style>
