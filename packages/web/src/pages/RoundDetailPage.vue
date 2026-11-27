<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import InvalidationQueue from "../components/InvalidationQueue.vue";
import QcPanel from "../components/QcPanel.vue";
import RoundCompare from "../components/RoundCompare.vue";
import RoundReport from "../components/RoundReport.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const roundId = route.params.id as string;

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
}

const progress = ref<RoundProgress | null>(null);
const loading = ref(false);
const loadError = ref("");
const starting = ref(false);
const startError = ref("");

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

function statusType(status: string): "info" | "warning" | "success" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  return "info";
}

function statusLabel(status: string): string {
  if (status === "rating") return t("page.roundDetail.statusRating");
  if (status === "arbitrating") return t("page.roundDetail.statusArbitrating");
  if (status === "done") return t("page.roundDetail.statusDone");
  return t("page.roundDetail.statusDraft");
}

async function loadProgress(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    progress.value = await api<RoundProgress>(`/api/rounds/${roundId}/progress`);
  } catch {
    loadError.value = t("page.roundDetail.loadError");
  } finally {
    loading.value = false;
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
  void router.push("/tasks");
}

function goArbitration(): void {
  void router.push("/arbitration");
}

onMounted(loadProgress);
</script>

<template>
  <div class="round-detail-page">
    <div class="page-header">
      <div class="page-header-left">
        <el-button text class="back-button" @click="router.push('/projects')">
          ← {{ t("page.roundDetail.backToProjects") }}
        </el-button>
        <h1 class="page-title">{{ t("page.roundDetail.title") }}</h1>
        <el-tag v-if="progress" :type="statusType(progress.status)">
          {{ statusLabel(progress.status) }}
        </el-tag>
      </div>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error">
      <template #extra>
        <el-button size="small" @click="loadProgress">{{ t("page.roundDetail.retry") }}</el-button>
      </template>
    </el-alert>

    <el-card v-loading="loading" class="progress-card">
      <template v-if="progress">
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

    <!-- QC has no data for draft rounds; mount the panel once the round
         leaves draft (it self-gates to PM/admin like the queue below). -->
    <QcPanel v-if="progress && !isDraft" :round-id="roundId" :status="progress.status" @resampled="loadProgress" />

    <!-- Metrics report likewise only has data once pairs finalize; it
         self-gates to PM/admin exactly like the QC panel above. -->
    <RoundReport v-if="progress && !isDraft" :round-id="roundId" />

    <!-- Version comparison against a sibling round (same PM/admin gating
         as the report above). -->
    <RoundCompare v-if="progress && !isDraft" :round-id="roundId" :project-id="progress.project_id" />

    <InvalidationQueue :round-id="roundId" @resolved="loadProgress" />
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
.back-button {
  padding-left: 0;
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
.actions-row {
  display: flex;
  gap: 12px;
}
</style>
