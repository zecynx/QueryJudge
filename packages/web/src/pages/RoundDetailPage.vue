<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import InvalidationQueue from "../components/InvalidationQueue.vue";
import QcPanel from "../components/QcPanel.vue";
import RoundCompare from "../components/RoundCompare.vue";
import RoundReport from "../components/RoundReport.vue";
import RoutingReportCard from "../components/RoutingReportCard.vue";
import { useAuthStore } from "../stores/auth";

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
  /** M7: llm-job tallies for rounds with LLM annotation; null otherwise. */
  llm: FetchStats | null;
}

const progress = ref<RoundProgress | null>(null);
const loading = ref(false);
const loadError = ref("");
const starting = ref(false);
const startError = ref("");

// Retry of failed fetch jobs is PM/admin-only, same gate as the API.
const canManageRound = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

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

/** Bumped whenever a QC resample or an invalidation resolution changes the
 *  round's finalized data; the report / compare panels watch it and reload
 *  so every panel reflects the same underlying judgments. */
const panelsNonce = ref(0);

function onRoundDataChanged(): void {
  panelsNonce.value += 1;
  void loadProgress();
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

function statusType(status: string): "info" | "warning" | "success" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  return "info";
}

function statusLabel(status: string): string {
  if (status === "collecting") return t("page.roundDetail.statusCollecting");
  if (status === "rating") return t("page.roundDetail.statusRating");
  if (status === "arbitrating") return t("page.roundDetail.statusArbitrating");
  if (status === "done") return t("page.roundDetail.statusDone");
  return t("page.roundDetail.statusDraft");
}

/** While the round is collecting, the fetch queue advances in the
 *  background — poll quietly (no spinner flash) until it leaves that state. */
let pollTimer: ReturnType<typeof setInterval> | null = null;

/** Consecutive quiet-poll failures. After MAX_POLL_FAILURES the loop stops
 *  (a dead backend must not be hammered forever) and the error banner's
 *  manual retry takes over; any successful load resets both. */
const MAX_POLL_FAILURES = 3;
let pollFailures = 0;
const pollingStopped = ref(false);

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
 * wizard was cancelled mid-flow (the wizard normally starts the round right
 * after import). */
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

onMounted(loadProgress);
onUnmounted(stopPolling);
</script>

<template>
  <div class="round-detail-page">
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">{{ t("page.roundDetail.title") }}</h1>
        <el-tag v-if="progress" :type="statusType(progress.status)">
          {{ statusLabel(progress.status) }}
        </el-tag>
      </div>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error">
      <template v-if="pollingStopped" #default>
        {{ t("page.roundDetail.pollingStopped") }}
      </template>
      <template #extra>
        <el-button size="small" @click="loadProgress">{{ t("page.roundDetail.retry") }}</el-button>
      </template>
    </el-alert>

    <el-card v-loading="loading" class="progress-card">
      <template v-if="progress">
        <!-- M6: live fetch progress while the search-source round collects. -->
        <div v-if="fetchStats && isCollecting" class="fetch-area">
          <div class="fetch-title">{{ t("page.roundDetail.fetch.title") }}</div>
          <el-progress :percentage="fetchPercent" :stroke-width="14" class="fetch-bar" />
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
          <el-progress :percentage="llmPercent" :stroke-width="14" class="fetch-bar" />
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

        <div class="progress-head">
          <span class="progress-percent">{{ progress.percent }}%</span>
          <span class="progress-total">
            {{ t("page.roundDetail.pairsTotal", { count: progress.total }) }}
          </span>
        </div>
        <el-progress :percentage="progress.percent" :stroke-width="14" class="progress-bar" />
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

        <el-alert
          v-if="startError"
          type="error"
          :title="startError"
          class="start-error"
          show-icon
          :closable="false"
        />
        <div class="actions-row">
          <el-button
            v-if="isDraft"
            type="primary"
            :loading="starting"
            @click="onStart"
          >
            {{ starting ? t("page.roundDetail.starting") : t("page.roundDetail.start") }}
          </el-button>
          <el-button @click="goRating">{{ t("page.roundDetail.goRating") }}</el-button>
          <el-button @click="goArbitration">{{ t("page.roundDetail.goArbitration") }}</el-button>
        </div>
      </template>
    </el-card>

    <!-- QC has no data for draft/collecting rounds; mount the panel once the
         round starts rating (it self-gates to PM/admin like the queue below).
         Resamples refresh progress AND the report/compare panels via the
         nonce. -->
    <QcPanel v-if="progress && showRatingPanels" :round-id="roundId" :status="progress.status" @resampled="onRoundDataChanged" />

    <!-- Metrics report likewise only has data once pairs finalize; it
         self-gates to PM/admin exactly like the QC panel above. -->
    <RoundReport v-if="showRatingPanels" :round-id="roundId" :refresh-nonce="panelsNonce" />

    <!-- Cascade routing report (management only). The card hides itself for
         non-cascade rounds (404 not_cascade_round) and never renders for
         raters/arbitrators, keeping the blind view intact. -->
    <RoutingReportCard
      v-if="showRatingPanels"
      :round-id="roundId"
      :refresh-nonce="panelsNonce"
    />

    <!-- Version comparison against a sibling round (same PM/admin gating
         as the report above). -->
    <RoundCompare v-if="progress && showRatingPanels" :round-id="roundId" :project-id="progress.project_id" :refresh-nonce="panelsNonce" />

    <InvalidationQueue :round-id="roundId" @resolved="onRoundDataChanged" />

    <!-- Fallback confirm: spells out the consequence before demoting. -->
    <el-dialog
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
    </el-dialog>
  </div>
</template>

<style scoped>
.round-detail-page {
  max-width: 860px;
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
  gap: 12px;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-error {
  margin-bottom: 16px;
}
.progress-card {
  min-height: 200px;
}
.progress-head {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 8px;
}
.progress-percent {
  font-size: 28px;
  font-weight: 600;
}
.progress-total {
  font-size: 13px;
  color: #909399;
}
.progress-bar {
  margin-bottom: 16px;
}
.status-counts {
  display: flex;
  gap: 24px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.reuse-stats {
  margin-bottom: 20px;
  padding-top: 16px;
  border-top: 1px solid #ebeef5;
}
.reuse-stats-title {
  display: block;
  font-size: 13px;
  color: #909399;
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
  color: #909399;
}
.status-count-value {
  font-size: 20px;
  font-weight: 600;
}
.start-error {
  margin-bottom: 12px;
}
.fetch-area {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid #ebeef5;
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
  gap: 16px;
  font-size: 13px;
  color: #606266;
  margin-bottom: 8px;
}
.fetch-failed {
  color: var(--el-color-danger);
  font-weight: 600;
}
.fetch-hint {
  font-size: 12px;
  color: #909399;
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
  margin-bottom: 20px;
  padding-bottom: 12px;
  border-bottom: 1px solid #ebeef5;
  font-size: 13px;
  color: #606266;
}
.fetch-final .fetch-alert {
  width: 100%;
}
.fallback-hint {
  margin: 0 0 12px;
  font-size: 13px;
  color: #606266;
  line-height: 1.6;
}
.actions-row {
  display: flex;
  gap: 12px;
}
</style>
