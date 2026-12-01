<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

interface MyAssignment {
  assignment_id: string;
  status: "assigned" | "submitted" | "expired";
  source: "initial" | "resample";
  query_text: string;
  product_title: string | null;
  grade: number | null;
  reason: string | null;
  assigned_at: string;
  submitted_at: string | null;
}

const rows = ref<MyAssignment[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const statusFilter = ref("");
const loading = ref(false);
const loadError = ref("");

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN") : "—";
}

function statusLabel(status: MyAssignment["status"]): string {
  const key = `page.myRecords.status.${status}`;
  return te(key) ? t(key) : status;
}

function statusType(status: MyAssignment["status"]): "info" | "success" | "warning" {
  if (status === "submitted") return "success";
  if (status === "assigned") return "warning";
  return "info";
}

/** Reuses the rating grade copy (page.rating.grade*) like the other panels. */
function gradeLabel(grade: number | null): string {
  if (grade === null) return "—";
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const params = new URLSearchParams({
      limit: String(pageSize),
      offset: String((page.value - 1) * pageSize),
    });
    if (statusFilter.value) params.set("status", statusFilter.value);
    const res = await api<{ assignments: MyAssignment[]; total: number }>(
      `/api/projects/${projectId}/my/assignments?${params}`,
    );
    rows.value = res.assignments;
    total.value = res.total;
  } catch {
    loadError.value = t("page.myRecords.loadError");
  } finally {
    loading.value = false;
  }
}

watch([page, statusFilter], ([, nextStatus], [, prevStatus]) => {
  if (nextStatus !== prevStatus && page.value !== 1) {
    page.value = 1; // status change re-triggers via the page watcher
    return;
  }
  void load();
});
watch(
  () => route.params.id,
  () => {
    page.value = 1;
    statusFilter.value = "";
    void load();
  },
);

onMounted(load);
</script>

<template>
  <div class="my-records-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("page.myRecords.title") }}</h1>
      <el-select
        v-model="statusFilter"
        :placeholder="t('page.myRecords.filterStatus')"
        clearable
        class="status-filter"
      >
        <el-option :label="t('page.myRecords.status.assigned')" value="assigned" />
        <el-option :label="t('page.myRecords.status.submitted')" value="submitted" />
        <el-option :label="t('page.myRecords.status.expired')" value="expired" />
      </el-select>
    </div>
    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />
    <el-card>
      <el-table v-loading="loading" :data="rows">
        <el-table-column :label="t('page.myRecords.colStatus')" width="100">
          <template #default="{ row }">
            <el-tag :type="statusType(row.status)">{{ statusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="query_text" :label="t('page.myRecords.colQuery')" min-width="200" show-overflow-tooltip />
        <el-table-column :label="t('page.myRecords.colProduct')" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">{{ row.product_title ?? "—" }}</template>
        </el-table-column>
        <el-table-column :label="t('page.myRecords.colGrade')" width="110">
          <template #default="{ row }">{{ gradeLabel(row.grade) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.myRecords.colReason')" min-width="180" show-overflow-tooltip>
          <template #default="{ row }">{{ row.reason ?? "—" }}</template>
        </el-table-column>
        <el-table-column :label="t('page.myRecords.colSource')" width="90">
          <template #default="{ row }">
            <el-tag v-if="row.source === 'resample'" type="warning" effect="plain">
              {{ t("page.myRecords.resample") }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.myRecords.colSubmittedAt')" width="170">
          <template #default="{ row }">{{ formatTime(row.submitted_at) }}</template>
        </el-table-column>
        <template #empty>
          <el-empty :description="t('page.myRecords.empty')">
            <el-button type="primary" @click="router.push(`/projects/${projectId}/tasks`)">
              {{ t("page.myRecords.goRating") }}
            </el-button>
          </el-empty>
        </template>
      </el-table>
      <el-pagination
        v-model:current-page="page"
        :total="total"
        :page-size="pageSize"
        layout="prev, pager, next"
        class="page-pagination"
      />
    </el-card>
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
.status-filter {
  width: 160px;
}
.page-error {
  margin-bottom: 16px;
}
.page-pagination {
  margin-top: 12px;
  justify-content: flex-end;
}
</style>
