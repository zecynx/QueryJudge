<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppSkeleton,
  ErrorState,
  MetricTile,
  SectionHeader,
} from "../ui";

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
  <section v-if="canManage && !hidden" class="routing-card">
    <SectionHeader :title="t('page.roundDetail.routing.title')">
      <template #actions>
        <AppButton variant="ghost" size="sm" :loading="loading" @click="load">
          {{ t("page.roundDetail.routing.refresh") }}
        </AppButton>
      </template>
    </SectionHeader>

    <AppSkeleton v-if="loading && !report" :rows="3" />
    <ErrorState v-else-if="loadError" :title="loadError" @retry="load" />

    <template v-else-if="report">
      <div class="routing-metrics">
        <MetricTile
          :label="t('page.roundDetail.routing.triggerRate')"
          :value="formatPercent(triggerRate)"
          :hint="
            t('page.roundDetail.routing.triggerRateDetail', {
              escalated: report.escalated,
              total: report.total_pairs,
            })
          "
        />
        <MetricTile
          :label="t('page.roundDetail.routing.secondVoteAgreement')"
          :value="formatPercent(report.second_vote_agreement_rate)"
        />
        <MetricTile
          :label="t('page.roundDetail.routing.auditDisagreement')"
          :value="formatPercent(report.audit_disagreement_rate)"
        />
        <MetricTile
          :label="t('page.roundDetail.routing.tokenSavings')"
          :value="formatPercent(report.token_savings)"
          :hint="
            t('page.roundDetail.routing.tokenSavingsDetail', {
              single: report.single_vote,
              total: report.total_pairs,
            })
          "
        />
      </div>

      <div class="routing-triggers">
        <h3 class="routing-section-title">{{ t("page.roundDetail.routing.triggerTitle") }}</h3>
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
        <h3 class="routing-section-title">{{ t("page.roundDetail.routing.voteTitle") }}</h3>
        <div class="routing-vote-list">
          <span>{{ t("page.roundDetail.routing.singleVote", { count: report.single_vote }) }}</span>
          <span>{{ t("page.roundDetail.routing.twoVote", { count: report.two_vote }) }}</span>
        </div>
      </div>

      <AppAlert
        v-if="report.secondary_unavailable > 0"
        type="warning"
        :title="
          t('page.roundDetail.routing.secondaryUnavailable', {
            count: report.secondary_unavailable,
          })
        "
        class="routing-note"
        :closable="false"
      />
    </template>
  </section>
</template>

<style scoped>
.routing-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  margin-top: var(--space-4);
}
.routing-metrics {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr));
  gap: var(--space-3);
}
.routing-triggers {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}
.routing-section-title {
  margin: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.4;
  text-transform: uppercase;
}
.routing-trigger-list {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2) var(--space-8);
}
.routing-trigger {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.routing-trigger-label {
  color: var(--text-muted);
  font-size: 13px;
}
.routing-trigger-value {
  font-family: var(--font-mono);
  font-size: 16px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.routing-trigger-share {
  color: var(--text-faint);
  font-size: 12px;
}
.routing-votes {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}
.routing-vote-list {
  display: flex;
  gap: var(--space-6);
  color: var(--text-muted);
  font-size: 13px;
}
.routing-note {
  margin-top: var(--space-1);
}
@media (max-width: 639px) {
  .routing-vote-list {
    flex-wrap: wrap;
  }
}
</style>
