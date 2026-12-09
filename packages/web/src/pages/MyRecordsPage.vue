<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import {
  AppButton,
  AppPagination,
  AppSelect,
  AppTag,
  DataTable,
  EmptyState,
  ErrorState,
  PageHeader,
} from "../ui";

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
const loading = ref(true);
const loadError = ref("");

const STATUS_OPTIONS: MyAssignment["status"][] = ["assigned", "submitted", "expired"];

const statusOptions = computed(() =>
  STATUS_OPTIONS.map((status) => ({
    value: status,
    label: statusLabel(status),
  })),
);

const columns = computed(() => [
  {
    key: "status",
    label: t("page.myRecords.colStatus"),
    width: 100,
    fixed: "left" as const,
    mobile: { order: 20 },
  },
  {
    key: "query_text",
    label: t("page.myRecords.colQuery"),
    minWidth: 220,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "product_title",
    label: t("page.myRecords.colProduct"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  {
    key: "grade",
    label: t("page.myRecords.colGrade"),
    width: 110,
    mobile: { order: 30 },
  },
  {
    key: "reason",
    label: t("page.myRecords.colReason"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { order: 50 },
  },
  {
    key: "source",
    label: t("page.myRecords.colSource"),
    width: 90,
    mobile: { order: 40 },
  },
  {
    key: "submitted_at",
    label: t("page.myRecords.colSubmittedAt"),
    width: 170,
    mobile: { order: 60 },
  },
]);

const tableRows = computed<Record<string, unknown>[]>(
  () => rows.value as unknown as Record<string, unknown>[],
);

function formatTime(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN") : "—";
}

function statusLabel(status: string): string {
  const key = `page.myRecords.status.${status}`;
  return te(key) ? t(key) : status;
}

function statusTone(status: string): "neutral" | "success" | "warning" {
  if (status === "submitted") return "success";
  if (status === "assigned") return "warning";
  return "neutral";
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

function goRating(): void {
  void router.push(`/projects/${projectId}/tasks`);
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
  <div class="my-records-page qj-page">
    <PageHeader
      :title="t('page.myRecords.title')"
      :subtitle="t('page.myRecords.subtitle')"
    >
      <template #actions>
        <AppSelect
          v-model="statusFilter"
          :options="statusOptions"
          :placeholder="t('page.myRecords.filterStatus')"
          clearable
          class="status-filter"
        />
      </template>
    </PageHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />

    <DataTable
      v-if="loading || rows.length > 0"
      :columns="columns"
      :rows="tableRows"
      :loading="loading"
      :empty-text="t('page.myRecords.empty')"
    >
      <template #cell-status="{ row }">
        <AppTag :tone="statusTone(String(row.status))">
          {{ statusLabel(String(row.status)) }}
        </AppTag>
      </template>
      <template #cell-product_title="{ row }">
        {{ row.product_title ?? "—" }}
      </template>
      <template #cell-grade="{ row }">
        {{ gradeLabel(typeof row.grade === "number" ? row.grade : null) }}
      </template>
      <template #cell-reason="{ row }">
        {{ row.reason ?? "—" }}
      </template>
      <template #cell-source="{ row }">
        <AppTag v-if="row.source === 'resample'" tone="warning">
          {{ t("page.myRecords.resample") }}
        </AppTag>
      </template>
      <template #cell-submitted_at="{ row }">
        {{
          formatTime(row.submitted_at ? String(row.submitted_at) : null)
        }}
      </template>
    </DataTable>

    <EmptyState
      v-else-if="!loadError"
      :title="t('page.myRecords.empty')"
      :description="t('page.myRecords.emptyHint')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="goRating">
          {{ t("page.myRecords.goRating") }}
        </AppButton>
      </template>
    </EmptyState>

    <AppPagination
      v-if="total > pageSize"
      v-model:current-page="page"
      :page-size="pageSize"
      :total="total"
      class="page-pagination"
    />
  </div>
</template>

<style scoped>
.status-filter {
  width: 160px;
}

.page-pagination {
  margin-top: var(--space-1);
}

@media (max-width: 639px) {
  .status-filter {
    width: 100%;
  }
}
</style>
