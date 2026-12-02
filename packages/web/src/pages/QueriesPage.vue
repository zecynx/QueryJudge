<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import JudgmentDrilldown from "../components/JudgmentDrilldown.vue";
import QueryImportDialog from "../components/QueryImportDialog.vue";
import QuerySetWizardDialog from "../components/QuerySetWizardDialog.vue";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectId = route.params.id as string;

// Results browsing is PM/admin only (anti-pollution: raters must not see
// other judges' grades before rating). The API enforces 403 regardless.
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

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
}

const queries = ref<Query[]>([]);
const queriesTotal = ref(0);
const queriesPage = ref(1);
const queriesPageSize = 20;
const queriesLoading = ref(false);
const queriesError = ref("");
const importDialogVisible = ref(false);
const wizardVisible = ref(false);

function goQuerySets(): void {
  void router.push(`/projects/${projectId}/query-sets`);
}

// --- Results browsing (PM/admin) ---
const rounds = ref<Round[]>([]);
const drill = reactive<{ queryId: string | null; roundId: string | null }>({
  queryId: null,
  roundId: null,
});

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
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
  try {
    const res = await api<{ rounds: Round[] }>(`/api/projects/${projectId}/rounds`);
    rounds.value = res.rounds;
  } catch {
    // The switcher is an enhancement; row clicks still open the latest
    // round's results once rounds load on retry.
  }
}

/** Opens the per-round results for a query (PM/admin only). Defaults to
 * the latest round (the list arrives createdAt-ascending). */
function openResults(query: Query): void {
  if (!canManage.value) return;
  const latest = rounds.value[rounds.value.length - 1];
  if (!latest) return;
  drill.queryId = query.id;
  drill.roundId = latest.id;
}

const drillRoundName = computed(
  () => rounds.value.find((r) => r.id === drill.roundId)?.name ?? "",
);

watch(queriesPage, loadQueries);
watch(
  () => route.params.id,
  () => {
    queriesPage.value = 1;
    drill.queryId = null;
    drill.roundId = null;
    void loadQueries();
    if (canManage.value) void loadRounds();
  },
);

onMounted(() => {
  void loadQueries();
  if (canManage.value) void loadRounds();
});
</script>

<template>
  <div class="queries-page">
    <div class="page-header">
      <div class="page-header-main">
        <h1 class="page-title">{{ t("page.queries.title") }}</h1>
        <p class="page-subtitle">{{ t("page.queries.subtitle") }}</p>
      </div>
    </div>

    <el-card>
      <div class="tab-toolbar">
        <span class="total-text">
          {{ t("page.projectDetail.queries.total", { count: queriesTotal }) }}
        </span>
        <div class="toolbar-actions">
          <template v-if="canManage">
            <el-button @click="goQuerySets">{{ t("page.queries.sets") }}</el-button>
            <el-button type="primary" @click="wizardVisible = true">
              {{ t("page.querySets.create") }}
            </el-button>
          </template>
          <el-button type="primary" @click="importDialogVisible = true">
            {{ t("page.projectDetail.queries.import") }}
          </el-button>
        </div>
      </div>
      <el-alert v-if="queriesError" type="error" :title="queriesError" class="tab-error" />
      <el-table
        v-loading="queriesLoading"
        :data="queries"
        :row-class-name="canManage ? 'results-clickable' : ''"
        @row-click="openResults"
      >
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
    </el-card>

    <QueryImportDialog
      v-model="importDialogVisible"
      :project-id="projectId"
      @imported="loadQueries"
    />
    <QuerySetWizardDialog v-model="wizardVisible" :project-id="projectId" />
    <JudgmentDrilldown
      v-if="drill.queryId && drill.roundId"
      :round-id="drill.roundId"
      :query-id="drill.queryId"
      :round-name="drillRoundName"
      :rounds="rounds"
      @close="drill.queryId = null"
      @switch-round="(id: string) => (drill.roundId = id)"
    />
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
.toolbar-actions {
  display: flex;
  align-items: center;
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
:deep(.results-clickable) {
  cursor: pointer;
}
</style>
