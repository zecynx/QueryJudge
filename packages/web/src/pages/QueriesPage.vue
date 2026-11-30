<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { api } from "../api/client";
import QueryImportDialog from "../components/QueryImportDialog.vue";

const { t } = useI18n();
const route = useRoute();
const projectId = route.params.id as string;

interface Query {
  id: string;
  text: string;
  category: string | null;
  queryType: string | null;
  frequency: number | null;
  createdAt: string;
}

const queries = ref<Query[]>([]);
const queriesTotal = ref(0);
const queriesPage = ref(1);
const queriesPageSize = 20;
const queriesLoading = ref(false);
const queriesError = ref("");
const importDialogVisible = ref(false);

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

watch(queriesPage, loadQueries);
watch(
  () => route.params.id,
  () => {
    queriesPage.value = 1;
    void loadQueries();
  },
);

onMounted(loadQueries);
</script>

<template>
  <div class="queries-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("page.queries.title") }}</h1>
    </div>

    <el-card>
      <div class="tab-toolbar">
        <span class="total-text">
          {{ t("page.projectDetail.queries.total", { count: queriesTotal }) }}
        </span>
        <el-button type="primary" @click="importDialogVisible = true">
          {{ t("page.projectDetail.queries.import") }}
        </el-button>
      </div>
      <el-alert v-if="queriesError" type="error" :title="queriesError" class="tab-error" />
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
    </el-card>

    <QueryImportDialog
      v-model="importDialogVisible"
      :project-id="projectId"
      @imported="loadQueries"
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
</style>
