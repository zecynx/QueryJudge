<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import RoundCreateWizard from "../components/RoundCreateWizard.vue";
import { roundProgress } from "../utils/roundProgress";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

interface Round {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  pairCounts: Record<string, number>;
}

const rounds = ref<Round[]>([]);
const roundsLoading = ref(false);
const roundsError = ref("");
const wizardVisible = ref(false);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

async function loadRounds(): Promise<void> {
  roundsLoading.value = true;
  roundsError.value = "";
  try {
    const res = await api<{ rounds: Round[] }>(`/api/projects/${projectId}/rounds`);
    rounds.value = res.rounds;
  } catch {
    roundsError.value = t("page.projectDetail.rounds.loadError");
  } finally {
    roundsLoading.value = false;
  }
}

function statusType(status: string): "info" | "warning" | "success" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  return "info";
}

function statusLabel(status: string): string {
  if (status === "collecting") return t("page.projectDetail.rounds.statusCollecting");
  if (status === "rating") return t("page.projectDetail.rounds.statusRating");
  if (status === "arbitrating") return t("page.projectDetail.rounds.statusArbitrating");
  if (status === "done") return t("page.projectDetail.rounds.statusDone");
  return t("page.projectDetail.rounds.statusDraft");
}

function openRound(round: Round): void {
  router.push(`/projects/${projectId}/rounds/${round.id}`);
}

watch(
  () => route.params.id,
  () => {
    void loadRounds();
  },
);

onMounted(loadRounds);
</script>

<template>
  <div class="rounds-page">
    <div class="page-header">
      <div class="page-header-main">
        <h1 class="page-title">{{ t("page.rounds.title") }}</h1>
        <p class="page-subtitle">{{ t("page.rounds.subtitle") }}</p>
      </div>
    </div>

    <el-card>
      <div class="tab-toolbar">
        <span></span>
        <el-button type="primary" @click="wizardVisible = true">
          {{ t("page.projectDetail.rounds.create") }}
        </el-button>
      </div>
      <el-alert v-if="roundsError" type="error" :title="roundsError" class="tab-error" />
      <el-table v-loading="roundsLoading" :data="rounds" @row-click="openRound">
        <el-table-column prop="name" :label="t('page.projectDetail.rounds.colName')" min-width="220" class-name="clickable-cell" />
        <el-table-column :label="t('page.projectDetail.rounds.colStatus')" width="110">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.projectDetail.rounds.colProgress')" min-width="220">
          <template #default="{ row }">
            <el-progress
              :percentage="roundProgress(row).percent"
              :stroke-width="10"
            />
            <span class="pairs-text">
              {{ t("page.projectDetail.rounds.pairsTotal", { count: roundProgress(row).total }) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.projectDetail.rounds.colCreatedAt')" width="180">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <template #empty>{{ t("page.projectDetail.rounds.empty") }}</template>
      </el-table>
    </el-card>

    <RoundCreateWizard v-model="wizardVisible" :project-id="projectId" @created="loadRounds" />
  </div>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.tab-error {
  margin-bottom: 12px;
}
.pairs-text {
  font-size: 12px;
  color: #909399;
}
:deep(.clickable-cell) {
  cursor: pointer;
  color: var(--el-color-primary);
}
</style>
