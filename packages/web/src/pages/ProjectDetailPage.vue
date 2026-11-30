<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import QueryImportDialog from "../components/QueryImportDialog.vue";
import RoundCreateWizard from "../components/RoundCreateWizard.vue";
import { useAuthStore } from "../stores/auth";
import { roundProgress } from "../utils/roundProgress";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectId = route.params.id as string;

// Entry visibility mirrors the API's role gates; the backend still
// enforces 403 regardless. Golden bank is PM/admin only; the exam is open
// to anyone who may rate (admin/PM qualify through the same exam).
const canManageGolden = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
const canTakeExam = computed(() =>
  (auth.user?.roles ?? []).some((role) =>
    ["rater", "tenant_admin", "project_manager"].includes(role),
  ),
);

interface Project {
  id: string;
  name: string;
  createdAt: string;
}

interface Query {
  id: string;
  text: string;
  category: string | null;
  queryType: string | null;
  frequency: number | null;
  createdAt: string;
}

interface Round {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  pairCounts: Record<string, number>;
}

const project = ref<Project | null>(null);
const projectError = ref("");
const activeTab = ref<"queries" | "rounds">("queries");

// --- Queries tab ---
const queries = ref<Query[]>([]);
const queriesTotal = ref(0);
const queriesPage = ref(1);
const queriesPageSize = 20;
const queriesLoading = ref(false);
const queriesError = ref("");
const importDialogVisible = ref(false);

// --- Rounds tab ---
const rounds = ref<Round[]>([]);
const roundsLoading = ref(false);
const roundsError = ref("");
const wizardVisible = ref(false);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

async function loadProject(): Promise<void> {
  projectError.value = "";
  try {
    project.value = await api<Project>(`/api/projects/${projectId}`);
  } catch {
    projectError.value = t("page.projectDetail.notFound");
  }
}

async function loadQueries(): Promise<void> {
  queriesLoading.value = true;
  queriesError.value = "";
  try {
    const offset = (queriesPage.value - 1) * queriesPageSize;
    const res = await api<{ queries: Query[]; total: number }>(
      `/api/projects/${projectId}/queries?limit=${queriesPageSize}&offset=${offset}`,
    );
    queries.value = res.queries;
    queriesTotal.value = res.total;
  } catch {
    queriesError.value = t("page.projectDetail.queries.loadError");
  } finally {
    queriesLoading.value = false;
  }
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
  router.push(`/rounds/${round.id}`);
}

watch(queriesPage, loadQueries);
watch(activeTab, (tab) => {
  if (tab === "rounds") {
    loadRounds();
  }
});

onMounted(() => {
  loadProject();
  loadQueries();
});
</script>

<template>
  <div class="project-detail-page">
    <div class="page-header">
      <div class="page-header-left">
        <el-button text class="back-button" @click="router.push('/projects')">
          ← {{ t("page.projectDetail.backToProjects") }}
        </el-button>
        <h1 class="page-title">{{ project?.name ?? "" }}</h1>
      </div>
      <div class="page-header-actions">
        <el-button v-if="canTakeExam" @click="router.push(`/projects/${projectId}/exam`)">
          {{ t("page.projectDetail.examEntry") }}
        </el-button>
        <el-button v-if="canManageGolden" @click="router.push(`/projects/${projectId}/search-sources`)">
          {{ t("page.projectDetail.searchSourcesEntry") }}
        </el-button>
        <el-button v-if="canManageGolden" @click="router.push(`/projects/${projectId}/llm-configs`)">
          {{ t("page.projectDetail.llmConfigsEntry") }}
        </el-button>
        <el-button v-if="canManageGolden" @click="router.push(`/projects/${projectId}/performance`)">
          {{ t("page.projectDetail.performanceEntry") }}
        </el-button>
        <el-button
          v-if="canManageGolden"
          type="primary"
          @click="router.push(`/projects/${projectId}/golden`)"
        >
          {{ t("page.projectDetail.goldenBankEntry") }}
        </el-button>
      </div>
    </div>

    <el-alert v-if="projectError" type="error" :title="projectError" class="page-error" />

    <el-card v-if="project">
      <el-tabs v-model="activeTab">
        <!-- Queries tab -->
        <el-tab-pane :label="t('page.projectDetail.tabQueries')" name="queries">
          <div class="tab-toolbar">
            <span class="total-text">
              {{ t("page.projectDetail.queries.total", { count: queriesTotal }) }}
            </span>
            <el-button type="primary" @click="importDialogVisible = true">
              {{ t("page.projectDetail.queries.import") }}
            </el-button>
          </div>
          <el-alert
            v-if="queriesError"
            type="error"
            :title="queriesError"
            class="tab-error"
          />
          <el-table v-loading="queriesLoading" :data="queries">
            <el-table-column prop="text" :label="t('page.projectDetail.queries.colText')" min-width="280" show-overflow-tooltip />
            <el-table-column prop="category" :label="t('page.projectDetail.queries.colCategory')" width="140" />
            <el-table-column prop="queryType" :label="t('page.projectDetail.queries.colQueryType')" width="140" />
            <el-table-column prop="frequency" :label="t('page.projectDetail.queries.colFrequency')" width="100" />
            <el-table-column :label="t('page.projectDetail.queries.colCreatedAt')" width="180">
              <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
            </el-table-column>
            <template #empty>{{ t("page.projectDetail.queries.empty") }}</template>
          </el-table>
          <el-pagination
            v-model:current-page="queriesPage"
            :total="queriesTotal"
            :page-size="queriesPageSize"
            layout="prev, pager, next"
            class="tab-pagination"
          />
        </el-tab-pane>

        <!-- Rounds tab -->
        <el-tab-pane :label="t('page.projectDetail.tabRounds')" name="rounds">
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
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <QueryImportDialog
      v-model="importDialogVisible"
      :project-id="projectId"
      @imported="loadQueries"
    />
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
.page-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.page-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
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
.tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.total-text {
  font-size: 13px;
  color: #606266;
}
.tab-error {
  margin-bottom: 12px;
}
.tab-pagination {
  margin-top: 12px;
  justify-content: flex-end;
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
