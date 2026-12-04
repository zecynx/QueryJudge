<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
  /** Round status — the resample trigger only shows for done rounds. The
   * parent only mounts this panel for non-draft rounds. */
  status: string;
}>();

const emit = defineEmits<{
  /** Emitted after a successful resample (or a 409 round_not_done race) so
   * the parent reloads the round progress / status. */
  resampled: [];
}>();

interface QcReport {
  totalJudged: number;
  agreed: number;
  agreementRate: number | null;
  kappa: number | null;
  kappaThresholdBreached: boolean;
  golden: { served: number; correct: number; accuracy: number | null };
  suspendedRaters: Array<{ user_id: string; name: string; reason: string | null }>;
  alerts: Array<{ user_id: string; reason: string; at: string | null }>;
  llmBreakerEvents: Array<{
    id: string;
    config_id: string | null;
    action: "alert" | "suspend";
    at: string;
    overturned: number | null;
    total: number | null;
  }>;
}

// Panel visibility mirrors the API's requireRole gate; the backend still
// enforces 403 regardless. Raters/arbitrators never see this section.
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

const report = ref<QcReport | null>(null);
const loading = ref(false);
const loadError = ref("");

const resampling = ref(false);
const resampleError = ref("");
const resampleDialogError = ref("");
const resampleResult = ref<{ sampled: number; skipped: number } | null>(null);
const resampleAlreadyInProgress = ref(false);
const resampleDialogVisible = ref(false);

const isDone = computed(() => props.status === "done");

/** The API's alert feed also contains suspended raters; they are already
 * listed above with names, so the alert list shows only the rest. */
const alertsOnly = computed(() => {
  if (!report.value) return [];
  const suspended = new Set(report.value.suspendedRaters.map((r) => r.user_id));
  return report.value.alerts.filter((a) => !suspended.has(a.user_id));
});

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function breakerReasonLabel(reason: string | null): string {
  if (reason === "consecutive") return t("page.roundDetail.qc.reasonConsecutive");
  if (reason === "window") return t("page.roundDetail.qc.reasonWindow");
  return t("page.roundDetail.qc.reasonUnknown");
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await api<QcReport>(`/api/rounds/${props.roundId}/qc`);
  } catch {
    loadError.value = t("page.roundDetail.qc.loadError");
  } finally {
    loading.value = false;
  }
}

function openResampleDialog(): void {
  if (resampling.value) return;
  resampleError.value = "";
  resampleDialogError.value = "";
  resampleDialogVisible.value = true;
}

async function confirmResample(): Promise<void> {
  if (resampling.value) return;
  resampling.value = true;
  resampleError.value = "";
  resampleDialogError.value = "";
  try {
    const res = await api<{ sampled: number; skipped: number; already_in_progress?: boolean }>(
      `/api/rounds/${props.roundId}/resample`,
      { method: "POST" },
    );
    resampleDialogVisible.value = false;
    if (res.already_in_progress) {
      resampleAlreadyInProgress.value = true;
    } else {
      resampleResult.value = { sampled: res.sampled, skipped: res.skipped };
    }
    emit("resampled");
  } catch (err) {
    if (err instanceof ApiError && err.code === "round_not_done") {
      // Race fallback: the button only shows for done rounds, so the round
      // must have moved on — surface this inline next to the button and
      // ask the parent to refresh its progress / status.
      resampleDialogVisible.value = false;
      resampleError.value = t("page.roundDetail.qc.resampleNotDone");
      emit("resampled");
    } else {
      resampleDialogError.value = t("page.roundDetail.qc.resampleError");
    }
  } finally {
    resampling.value = false;
  }
}

onMounted(() => {
  if (canManage.value) void load();
});
</script>

<template>
  <el-card v-if="canManage" v-loading="loading" class="qc-panel">
    <div class="qc-header">
      <h2 class="qc-title">{{ t("page.roundDetail.qc.title") }}</h2>
      <el-button size="small" text type="primary" :loading="loading" @click="load">
        {{ t("page.roundDetail.qc.refresh") }}
      </el-button>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="qc-error" show-icon :closable="false">
      <template #extra>
        <el-button size="small" @click="load">{{ t("page.roundDetail.qc.retry") }}</el-button>
      </template>
    </el-alert>

    <template v-if="!loadError && report">
      <div class="qc-metrics">
        <div class="qc-metric">
          <span class="qc-metric-label">{{ t("page.roundDetail.qc.agreement") }}</span>
          <span class="qc-metric-value">
            {{ report.agreementRate === null ? t("page.roundDetail.qc.noData") : formatPercent(report.agreementRate) }}
          </span>
          <span v-if="report.agreementRate !== null" class="qc-metric-sub">
            {{ t("page.roundDetail.qc.agreementDetail", { agreed: report.agreed, total: report.totalJudged }) }}
          </span>
        </div>
        <div class="qc-metric">
          <span class="qc-metric-label">{{ t("page.roundDetail.qc.kappa") }}</span>
          <span class="qc-metric-value" :class="{ breached: report.kappaThresholdBreached }">
            {{ report.kappa === null ? t("page.roundDetail.qc.kappaInsufficient") : report.kappa.toFixed(2) }}
          </span>
          <span v-if="report.kappaThresholdBreached" class="qc-metric-sub breached">
            {{ t("page.roundDetail.qc.kappaBreached") }}
          </span>
        </div>
        <div class="qc-metric">
          <span class="qc-metric-label">{{ t("page.roundDetail.qc.golden") }}</span>
          <span class="qc-metric-value">
            {{ report.golden.accuracy === null ? t("page.roundDetail.qc.goldenNotServed") : formatPercent(report.golden.accuracy) }}
          </span>
          <span v-if="report.golden.accuracy !== null" class="qc-metric-sub">
            {{ t("page.roundDetail.qc.goldenDetail", { correct: report.golden.correct, served: report.golden.served }) }}
          </span>
        </div>
      </div>

      <div class="qc-breaker">
        <span class="qc-section-title">{{ t("page.roundDetail.qc.suspendedTitle") }}</span>
        <div v-if="report.suspendedRaters.length > 0" class="qc-entry-list">
          <div v-for="rater in report.suspendedRaters" :key="rater.user_id" class="qc-entry">
            <span class="qc-entry-name">{{ rater.name }}</span>
            <el-tag type="danger" size="small">{{ breakerReasonLabel(rater.reason) }}</el-tag>
          </div>
        </div>
        <span v-else class="qc-empty">{{ t("page.roundDetail.qc.suspendedEmpty") }}</span>

        <template v-if="alertsOnly.length > 0">
          <span class="qc-section-title qc-alerts-title">{{ t("page.roundDetail.qc.alertsTitle") }}</span>
          <div class="qc-entry-list">
            <div v-for="alert in alertsOnly" :key="alert.user_id" class="qc-entry">
              <el-tag type="warning" size="small">{{ breakerReasonLabel(alert.reason) }}</el-tag>
              <span class="qc-entry-user">{{ alert.user_id }}</span>
              <span v-if="alert.at" class="qc-entry-time">{{ formatDate(alert.at) }}</span>
            </div>
          </div>
        </template>

        <template v-if="report.llmBreakerEvents.length > 0">
          <span class="qc-section-title qc-alerts-title">{{ t("page.roundDetail.qc.llmBreakerTitle") }}</span>
          <div class="qc-entry-list">
            <div v-for="event in report.llmBreakerEvents" :key="event.id" class="qc-entry">
              <el-tag :type="event.action === 'suspend' ? 'danger' : 'warning'" size="small">
                {{ t(event.action === "suspend"
                  ? "page.roundDetail.qc.llmBreakerSuspend"
                  : "page.roundDetail.qc.llmBreakerAlert") }}
              </el-tag>
              <span class="qc-entry-user">{{ event.config_id }}</span>
              <span v-if="event.overturned !== null && event.total !== null" class="qc-entry-user">
                {{ t("page.roundDetail.qc.llmBreakerDetail", {
                  overturned: event.overturned,
                  total: event.total,
                }) }}
              </span>
              <span class="qc-entry-time">{{ formatDate(event.at) }}</span>
            </div>
          </div>
        </template>
      </div>

      <div v-if="isDone" class="qc-resample">
        <el-alert
          v-if="resampleResult"
          type="success"
          :title="t('page.roundDetail.qc.resampleResult', { sampled: resampleResult.sampled, skipped: resampleResult.skipped })"
          class="qc-resample-status"
          show-icon
          :closable="false"
        />
        <el-alert
          v-else-if="resampleAlreadyInProgress"
          type="info"
          :title="t('page.roundDetail.qc.resampleInProgress')"
          class="qc-resample-status"
          show-icon
          :closable="false"
        />
        <el-alert
          v-if="resampleError"
          type="error"
          :title="resampleError"
          class="qc-resample-status"
          show-icon
          :closable="false"
        />
        <el-button type="primary" @click="openResampleDialog">
          {{ t("page.roundDetail.qc.resample") }}
        </el-button>
      </div>
    </template>

    <el-dialog
      v-model="resampleDialogVisible"
      :title="t('page.roundDetail.qc.resampleDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <p class="resample-hint">{{ t("page.roundDetail.qc.resampleDialogHint") }}</p>
      <div v-if="resampleDialogError" class="resample-dialog-error">{{ resampleDialogError }}</div>
      <template #footer>
        <el-button @click="resampleDialogVisible = false">
          {{ t("page.roundDetail.qc.cancel") }}
        </el-button>
        <el-button type="primary" :loading="resampling" @click="confirmResample">
          {{ t("page.roundDetail.qc.resampleConfirm") }}
        </el-button>
      </template>
    </el-dialog>
  </el-card>
</template>

<style scoped>
.qc-panel {
  margin-top: 16px;
}
.qc-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.qc-title {
  margin: 0;
  font-size: 16px;
}
.qc-error {
  margin-bottom: 12px;
}
.qc-metrics {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.qc-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.qc-metric-label {
  font-size: 12px;
  color: var(--text-faint);
}
.qc-metric-value {
  font-size: 20px;
  font-weight: 600;
}
.qc-metric-value.breached {
  color: var(--danger);
}
.qc-metric-sub {
  font-size: 12px;
  color: var(--text-faint);
}
.qc-metric-sub.breached {
  color: var(--danger);
}
.qc-breaker {
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.qc-section-title {
  display: block;
  font-size: 13px;
  color: var(--text-faint);
  margin-bottom: 8px;
}
.qc-alerts-title {
  margin-top: 12px;
}
.qc-entry-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qc-entry {
  display: flex;
  align-items: center;
  gap: 8px;
}
.qc-entry-name {
  font-size: 13px;
}
.qc-entry-user {
  font-size: 12px;
  color: var(--text-muted);
  word-break: break-all;
}
.qc-entry-time {
  font-size: 12px;
  color: var(--text-faint);
}
.qc-empty {
  font-size: 13px;
  color: var(--text-faint);
}
.qc-resample {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.qc-resample-status {
  margin-bottom: 12px;
}
.resample-hint {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-muted);
}
.resample-dialog-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--danger);
}
</style>
