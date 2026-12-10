<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppSkeleton,
  AppTag,
  ErrorState,
  MetricTile,
  SectionHeader,
} from "../ui";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
  /** Round status — the resample trigger only shows for done rounds. The
   * parent only mounts this panel for non-draft rounds. */
  status: string;
  /** Judging mode; selects the agreement/kappa source shown on the panel. */
  mode?: string | null;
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
  llm: {
    pairs: number;
    agreed: number;
    agreementRate: number | null;
    kappa: number | null;
  } | null;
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

const isLlmMode = computed(
  () => props.mode === "llm_cascade" || props.mode === "llm_panel",
);

const agreementLabel = computed(() => {
  if (props.mode === "llm_cascade") return t("page.roundDetail.qc.secondVoteAgreement");
  if (props.mode === "llm_panel") return t("page.roundDetail.qc.agreementLlm");
  return t("page.roundDetail.qc.agreementHuman");
});

const effectiveAgreement = computed<number | null>(() =>
  isLlmMode.value
    ? (report.value?.llm?.agreementRate ?? null)
    : (report.value?.agreementRate ?? null),
);

const effectiveAgreementDetail = computed(() => {
  const current = report.value;
  if (!current) return "";
  if (isLlmMode.value) {
    const llm = current.llm;
    if (!llm || llm.agreementRate === null) return "";
    return t(
      props.mode === "llm_cascade"
        ? "page.roundDetail.qc.secondVoteDetail"
        : "page.roundDetail.qc.agreementLlmDetail",
      { agreed: llm.agreed, total: llm.pairs },
    );
  }
  if (current.agreementRate === null) return "";
  return t("page.roundDetail.qc.agreementHumanDetail", {
    agreed: current.agreed,
    total: current.totalJudged,
  });
});

const effectiveKappa = computed<number | null>(() =>
  isLlmMode.value ? (report.value?.llm?.kappa ?? null) : (report.value?.kappa ?? null),
);

const kappaLabel = computed(() => {
  if (props.mode === "llm_cascade") return t("page.roundDetail.qc.secondVoteKappa");
  if (props.mode === "llm_panel") return t("page.roundDetail.qc.kappaLlm");
  return t("page.roundDetail.qc.kappaHuman");
});

const kappaHint = computed(() => {
  const current = report.value;
  if (!current) return undefined;
  if (isLlmMode.value) {
    const llm = current.llm;
    if (!llm || llm.kappa === null) return undefined;
    return t("page.roundDetail.qc.kappaLlmHint", { pairs: llm.pairs });
  }
  return current.kappaThresholdBreached
    ? t("page.roundDetail.qc.kappaBreached")
    : undefined;
});

const kappaTone = computed<"danger" | "default">(() =>
  !isLlmMode.value && report.value?.kappaThresholdBreached ? "danger" : "default",
);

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
  <section v-if="canManage" class="qc-panel">
    <SectionHeader :title="t('page.roundDetail.qc.title')">
      <template #actions>
        <AppButton variant="ghost" size="sm" :loading="loading" @click="load">
          {{ t("page.roundDetail.qc.refresh") }}
        </AppButton>
      </template>
    </SectionHeader>

    <AppSkeleton v-if="loading && !report" :rows="4" />
    <ErrorState v-else-if="loadError" :title="loadError" @retry="load" />

    <template v-else-if="report">
      <div class="qc-metrics">
        <MetricTile
          :label="agreementLabel"
          :value="
            effectiveAgreement === null
              ? t('page.roundDetail.qc.kappaInsufficient')
              : formatPercent(effectiveAgreement)
          "
          :hint="effectiveAgreementDetail || undefined"
        />
        <MetricTile
          :label="kappaLabel"
          :value="
            effectiveKappa === null
              ? t('page.roundDetail.qc.kappaInsufficient')
              : effectiveKappa.toFixed(2)
          "
          :hint="kappaHint"
          :tone="kappaTone"
        />
        <MetricTile
          :label="t('page.roundDetail.qc.golden')"
          :value="
            report.golden.accuracy === null
              ? t('page.roundDetail.qc.goldenNotServed')
              : formatPercent(report.golden.accuracy)
          "
          :hint="
            report.golden.accuracy !== null
              ? t('page.roundDetail.qc.goldenDetail', {
                  correct: report.golden.correct,
                  served: report.golden.served,
                })
              : undefined
          "
        />
      </div>

      <div class="qc-breaker">
        <h3 class="qc-section-title">{{ t("page.roundDetail.qc.suspendedTitle") }}</h3>
        <div v-if="report.suspendedRaters.length > 0" class="qc-entry-list">
          <div v-for="rater in report.suspendedRaters" :key="rater.user_id" class="qc-entry">
            <span class="qc-entry-name">{{ rater.name }}</span>
            <AppTag tone="danger" size="sm">{{ breakerReasonLabel(rater.reason) }}</AppTag>
          </div>
        </div>
        <p v-else class="qc-empty">{{ t("page.roundDetail.qc.suspendedEmpty") }}</p>

        <template v-if="alertsOnly.length > 0">
          <h3 class="qc-section-title qc-alerts-title">
            {{ t("page.roundDetail.qc.alertsTitle") }}
          </h3>
          <div class="qc-entry-list">
            <div v-for="alert in alertsOnly" :key="alert.user_id" class="qc-entry">
              <AppTag tone="warning" size="sm">{{ breakerReasonLabel(alert.reason) }}</AppTag>
              <span class="qc-entry-user">{{ alert.user_id }}</span>
              <span v-if="alert.at" class="qc-entry-time">{{ formatDate(alert.at) }}</span>
            </div>
          </div>
        </template>

        <template v-if="report.llmBreakerEvents.length > 0">
          <h3 class="qc-section-title qc-alerts-title">
            {{ t("page.roundDetail.qc.llmBreakerTitle") }}
          </h3>
          <div class="qc-entry-list">
            <div v-for="event in report.llmBreakerEvents" :key="event.id" class="qc-entry">
              <AppTag :tone="event.action === 'suspend' ? 'danger' : 'warning'" size="sm">
                {{
                  t(
                    event.action === "suspend"
                      ? "page.roundDetail.qc.llmBreakerSuspend"
                      : "page.roundDetail.qc.llmBreakerAlert",
                  )
                }}
              </AppTag>
              <span class="qc-entry-user">{{ event.config_id }}</span>
              <span v-if="event.overturned !== null && event.total !== null" class="qc-entry-user">
                {{
                  t("page.roundDetail.qc.llmBreakerDetail", {
                    overturned: event.overturned,
                    total: event.total,
                  })
                }}
              </span>
              <span class="qc-entry-time">{{ formatDate(event.at) }}</span>
            </div>
          </div>
        </template>
      </div>

      <div v-if="isDone" class="qc-resample">
        <AppAlert
          v-if="resampleResult"
          type="success"
          :title="
            t('page.roundDetail.qc.resampleResult', {
              sampled: resampleResult.sampled,
              skipped: resampleResult.skipped,
            })
          "
          class="qc-resample-status"
          :closable="false"
        />
        <AppAlert
          v-else-if="resampleAlreadyInProgress"
          type="info"
          :title="t('page.roundDetail.qc.resampleInProgress')"
          class="qc-resample-status"
          :closable="false"
        />
        <AppAlert
          v-if="resampleError"
          type="error"
          :title="resampleError"
          class="qc-resample-status"
          :closable="false"
        />
        <AppButton variant="primary" @click="openResampleDialog">
          {{ t("page.roundDetail.qc.resample") }}
        </AppButton>
      </div>
    </template>

    <AppDialog
      v-model="resampleDialogVisible"
      :title="t('page.roundDetail.qc.resampleDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <p class="resample-hint">{{ t("page.roundDetail.qc.resampleDialogHint") }}</p>
      <p v-if="resampleDialogError" class="resample-dialog-error">
        {{ resampleDialogError }}
      </p>
      <template #footer>
        <AppButton variant="secondary" @click="resampleDialogVisible = false">
          {{ t("page.roundDetail.qc.cancel") }}
        </AppButton>
        <AppButton variant="primary" :loading="resampling" @click="confirmResample">
          {{ t("page.roundDetail.qc.resampleConfirm") }}
        </AppButton>
      </template>
    </AppDialog>
  </section>
</template>

<style scoped>
.qc-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  margin-top: var(--space-4);
}
.qc-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: var(--space-3);
}
.qc-breaker {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.qc-section-title {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.4;
  text-transform: uppercase;
}
.qc-alerts-title {
  margin-top: var(--space-2);
}
.qc-entry-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.qc-entry {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.qc-entry-name {
  font-size: 13px;
}
.qc-entry-user {
  color: var(--text-muted);
  font-size: 12px;
  word-break: break-all;
}
.qc-entry-time {
  color: var(--text-faint);
  font-size: 12px;
}
.qc-empty {
  margin: 0;
  color: var(--text-faint);
  font-size: 13px;
}
.qc-resample {
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.qc-resample-status {
  margin-bottom: var(--space-3);
}
.resample-hint {
  margin: 0 0 var(--space-3);
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
}
.resample-dialog-error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
@media (max-width: 639px) {
  .qc-entry {
    flex-wrap: wrap;
  }
}
</style>
