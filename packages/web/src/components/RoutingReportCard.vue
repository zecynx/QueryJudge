<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
  /** Bumped by the parent after QC resamples / invalidation resolutions so
   *  the routing tallies reload against the changed round. */
  refreshNonce?: number;
}>();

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

// Management-only, mirroring the endpoint's requireRole gate. Raters and
// arbitrators must never see routing data (double-blind).
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

// Non-cascade rounds answer 404 not_cascade_round; the card simply stays
// invisible for them so the parent can mount it unconditionally.
const hidden = ref(false);
const report = ref<RoutingReport | null>(null);
const loading = ref(false);
const loadError = ref("");

const triggerRate = computed(() => {
  if (!report.value || report.value.total_pairs === 0) return null;
  return report.value.escalated / report.value.total_pairs;
});

const triggerItems = computed(() => {
  const triggers = report.value?.triggers;
  if (!triggers) return [];
  const escalated = report.value?.escalated ?? 0;
  return (
    [
      { key: "confidence", count: triggers.confidence },
      { key: "slice", count: triggers.slice },
      { key: "audit", count: triggers.audit },
    ] as const
  ).map((item) => ({
    ...item,
    share: escalated === 0 ? 0 : item.count / escalated,
  }));
});

function formatPercent(value: number | null): string {
  if (value === null) return t("page.roundDetail.routing.noData");
  return `${(value * 100).toFixed(1)}%`;
}

async function load(): Promise<void> {
  if (!canManage.value) return;
  loading.value = true;
  loadError.value = "";
  try {
    report.value = await api<RoutingReport>(
      `/api/rounds/${props.roundId}/routing-report`,
    );
  } catch (err) {
    if (
      err instanceof ApiError &&
      (err.code === "not_cascade_round" || err.code === "forbidden")
    ) {
      hidden.value = true;
      return;
    }
    loadError.value = t("page.roundDetail.routing.loadError");
  } finally {
    loading.value = false;
  }
}

watch(
  () => props.refreshNonce,
  () => {
    if (canManage.value && !hidden.value) void load();
  },
);

onMounted(() => {
  void load();
});
</script>

<template>
  <el-card v-if="canManage && !hidden" v-loading="loading" class="routing-card">
    <div class="routing-header">
      <h2 class="routing-title">{{ t("page.roundDetail.routing.title") }}</h2>
      <el-button size="small" text type="primary" :loading="loading" @click="load">
        {{ t("page.roundDetail.routing.refresh") }}
      </el-button>
    </div>

    <el-alert
      v-if="loadError"
      type="error"
      :title="loadError"
      class="routing-error"
      show-icon
      :closable="false"
    >
      <template #extra>
        <el-button size="small" @click="load">{{ t("page.roundDetail.routing.retry") }}</el-button>
      </template>
    </el-alert>

    <template v-if="!loadError && report">
      <div class="routing-metrics">
        <div class="routing-metric">
          <span class="routing-metric-label">{{ t("page.roundDetail.routing.triggerRate") }}</span>
          <span class="routing-metric-value">{{ formatPercent(triggerRate) }}</span>
          <span class="routing-metric-sub">
            {{
              t("page.roundDetail.routing.triggerRateDetail", {
                escalated: report.escalated,
                total: report.total_pairs,
              })
            }}
          </span>
        </div>
        <div class="routing-metric">
          <span class="routing-metric-label">{{ t("page.roundDetail.routing.secondVoteAgreement") }}</span>
          <span class="routing-metric-value">
            {{ formatPercent(report.second_vote_agreement_rate) }}
          </span>
        </div>
        <div class="routing-metric">
          <span class="routing-metric-label">{{ t("page.roundDetail.routing.auditDisagreement") }}</span>
          <span class="routing-metric-value">
            {{ formatPercent(report.audit_disagreement_rate) }}
          </span>
        </div>
        <div class="routing-metric">
          <span class="routing-metric-label">{{ t("page.roundDetail.routing.tokenSavings") }}</span>
          <span class="routing-metric-value">{{ formatPercent(report.token_savings) }}</span>
          <span class="routing-metric-sub">
            {{
              t("page.roundDetail.routing.tokenSavingsDetail", {
                single: report.single_vote,
                total: report.total_pairs,
              })
            }}
          </span>
        </div>
      </div>

      <div class="routing-triggers">
        <span class="routing-section-title">{{ t("page.roundDetail.routing.triggerTitle") }}</span>
        <div class="routing-trigger-list">
          <div v-for="item in triggerItems" :key="item.key" class="routing-trigger">
            <span class="routing-trigger-label">
              {{ t(`page.roundDetail.routing.trigger.${item.key}`) }}
            </span>
            <span class="routing-trigger-value">{{ item.count }}</span>
            <span class="routing-trigger-share">{{ formatPercent(item.share) }}</span>
          </div>
        </div>
      </div>

      <div class="routing-votes">
        <span class="routing-section-title">{{ t("page.roundDetail.routing.voteTitle") }}</span>
        <div class="routing-vote-list">
          <span>{{ t("page.roundDetail.routing.singleVote", { count: report.single_vote }) }}</span>
          <span>{{ t("page.roundDetail.routing.twoVote", { count: report.two_vote }) }}</span>
        </div>
      </div>

      <el-alert
        v-if="report.secondary_unavailable > 0"
        type="warning"
        :title="
          t('page.roundDetail.routing.secondaryUnavailable', {
            count: report.secondary_unavailable,
          })
        "
        class="routing-note"
        show-icon
        :closable="false"
      />
    </template>
  </el-card>
</template>

<style scoped>
.routing-card {
  margin-top: 16px;
}
.routing-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.routing-title {
  margin: 0;
  font-size: 16px;
}
.routing-error {
  margin-bottom: 12px;
}
.routing-metrics {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.routing-metric {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.routing-metric-label {
  font-size: 12px;
  color: var(--text-faint);
}
.routing-metric-value {
  font-size: 20px;
  font-weight: 600;
}
.routing-metric-sub {
  font-size: 12px;
  color: var(--text-faint);
}
.routing-triggers {
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.routing-section-title {
  display: block;
  font-size: 13px;
  color: var(--text-faint);
  margin-bottom: 8px;
}
.routing-trigger-list {
  display: flex;
  gap: 32px;
  flex-wrap: wrap;
}
.routing-trigger {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.routing-trigger-label {
  font-size: 13px;
  color: var(--text-muted);
}
.routing-trigger-value {
  font-size: 16px;
  font-weight: 600;
}
.routing-trigger-share {
  font-size: 12px;
  color: var(--text-faint);
}
.routing-votes {
  margin-top: 16px;
}
.routing-vote-list {
  display: flex;
  gap: 24px;
  font-size: 13px;
  color: var(--text-muted);
}
.routing-note {
  margin-top: 16px;
}
</style>
