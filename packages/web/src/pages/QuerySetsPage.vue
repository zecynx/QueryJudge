<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { ApiError, api } from "../api/client";

const { t } = useI18n();
const route = useRoute();
const projectId = route.params.id as string;

interface QuerySetRow {
  id: string;
  name: string;
  description: string | null;
  method: string;
  member_count: number;
  referenced_rounds: number;
  created_at: string;
}

interface SetMember {
  query_id: string;
  text: string;
  stratum: string | null;
  inclusion_prob: number;
  source: string;
}

interface SetDetail {
  id: string;
  name: string;
  description: string | null;
  method: string;
  spec: Record<string, unknown>;
  member_count: number;
  created_at: string;
}

const sets = ref<QuerySetRow[]>([]);
const loading = ref(false);
const loadError = ref("");
const deletingId = ref<string | null>(null);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function methodLabel(method: string): string {
  if (method === "stratified") return t("page.querySets.methodStratified");
  if (method === "pps") return t("page.querySets.methodPps");
  return t("page.querySets.methodRandom");
}

/** Stratum display: the reserved null-frequency stratum and the server's
 * auto-tier keys get Chinese labels; user-defined manual keys pass through. */
function stratumLabel(key: string): string {
  if (key === "unknown") return t("page.querySets.detail.stratumUnknown");
  if (key === "head") return t("page.querySets.detail.stratumHead");
  if (key === "mid") return t("page.querySets.detail.stratumMid");
  if (key === "tail") return t("page.querySets.detail.stratumTail");
  return key;
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ sets: QuerySetRow[] }>(`/api/projects/${projectId}/query-sets`);
    sets.value = res.sets;
  } catch {
    loadError.value = t("page.querySets.loadError");
  } finally {
    loading.value = false;
  }
}

async function onDelete(row: QuerySetRow): Promise<void> {
  if (deletingId.value) return;
  deletingId.value = row.id;
  try {
    await api(`/api/projects/${projectId}/query-sets/${row.id}`, { method: "DELETE" });
    await load();
  } catch (err) {
    if (err instanceof ApiError && err.code === "set_in_use") {
      ElMessage.error(t("page.querySets.deleteInUse", { count: row.referenced_rounds }));
    } else {
      ElMessage.error(t("page.querySets.deleteError"));
    }
  } finally {
    deletingId.value = null;
  }
}

// --- Detail (in-page; the router only owns the list URL) ---

const detailId = ref<string | null>(null);
const detail = ref<SetDetail | null>(null);
const members = ref<SetMember[]>([]);
const membersTotal = ref(0);
const membersPage = ref(1);
const membersPageSize = 50;
const detailLoading = ref(false);
const detailError = ref("");

async function loadDetail(): Promise<void> {
  if (!detailId.value) return;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const offset = (membersPage.value - 1) * membersPageSize;
    const res = await api<{ set: SetDetail; members: SetMember[]; total: number }>(
      `/api/projects/${projectId}/query-sets/${detailId.value}?limit=${membersPageSize}&offset=${offset}`,
    );
    detail.value = res.set;
    members.value = res.members;
    membersTotal.value = res.total;
  } catch {
    detailError.value = t("page.querySets.detail.loadError");
  } finally {
    detailLoading.value = false;
  }
}

function openDetail(row: QuerySetRow): void {
  detailId.value = row.id;
  detail.value = null;
  members.value = [];
  membersTotal.value = 0;
  membersPage.value = 1;
  void loadDetail();
}

function closeDetail(): void {
  detailId.value = null;
  detail.value = null;
}

watch(membersPage, loadDetail);

/** Spec summary rows for the detail header. The stored spec keeps the
 * API's snake_case spelling plus the server's library_size / drawn_at
 * stamps (see worker query-sets.ts), so keys are read exactly so. */
const specSummary = computed<{ label: string; value: string }[]>(() => {
  const spec = detail.value?.spec;
  if (!spec) return [];
  const rows: { label: string; value: string }[] = [];
  const none = t("page.querySets.detail.spec.noValue");
  rows.push({ label: t("page.querySets.detail.spec.method"), value: methodLabel(detail.value!.method) });
  if (typeof spec.seed === "number") {
    rows.push({ label: t("page.querySets.detail.spec.seed"), value: String(spec.seed) });
  }
  if (typeof spec.size === "number") {
    rows.push({ label: t("page.querySets.detail.spec.size"), value: String(spec.size) });
  }
  const filters = spec.filters as Record<string, string> | undefined;
  const filterText = filters
    ? [
        filters.category ? `${t("page.querySets.detail.spec.category")}: ${filters.category}` : "",
        filters.query_type ? `${t("page.querySets.detail.spec.queryType")}: ${filters.query_type}` : "",
      ]
        .filter((part) => part !== "")
        .join("；")
    : "";
  rows.push({ label: t("page.querySets.detail.spec.filters"), value: filterText || t("page.querySets.detail.spec.filterNone") });
  const strata = spec.strata as
    | {
        mode?: string;
        quota?: Record<string, number>;
        boundaries?: { key: string; min_freq: number }[];
      }
    | undefined;
  if (strata) {
    rows.push({
      label: t("page.querySets.detail.spec.strataMode"),
      value:
        strata.mode === "manual"
          ? t("page.querySets.detail.spec.strataManual")
          : t("page.querySets.detail.spec.strataAuto"),
    });
    if (strata.boundaries && strata.boundaries.length > 0) {
      rows.push({
        label: t("page.querySets.detail.spec.boundaries"),
        value: strata.boundaries
          .map((b) =>
            t("page.querySets.detail.spec.boundaryItem", {
              key: stratumLabel(b.key),
              minFreq: b.min_freq,
            }),
          )
          .join("；"),
      });
    }
    if (strata.quota) {
      rows.push({
        label: t("page.querySets.detail.spec.quota"),
        value:
          Object.entries(strata.quota)
            .map(([key, value]) => `${stratumLabel(key)}: ${value}`)
            .join("；") || none,
      });
    }
  }
  if (typeof spec.library_size === "number") {
    rows.push({ label: t("page.querySets.detail.spec.librarySize"), value: String(spec.library_size) });
  }
  if (typeof spec.drawn_at === "string") {
    rows.push({ label: t("page.querySets.detail.spec.drawnAt"), value: formatDate(spec.drawn_at) });
  }
  return rows;
});

function formatProb(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

watch(
  () => route.params.id,
  () => {
    closeDetail();
    void load();
  },
);

onMounted(load);
</script>

<template>
  <div class="query-sets-page">
    <!-- List view -->
    <template v-if="!detailId">
      <div class="page-header">
        <div class="page-header-main">
          <h1 class="page-title">{{ t("page.querySets.title") }}</h1>
          <p class="page-subtitle">{{ t("page.querySets.subtitle") }}</p>
        </div>
      </div>

      <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />

      <el-card>
        <el-table v-loading="loading" :data="sets" @row-click="openDetail">
          <el-table-column prop="name" :label="t('page.querySets.colName')" min-width="200" show-overflow-tooltip class-name="clickable-cell" />
          <el-table-column :label="t('page.querySets.colMethod')" width="120">
            <template #default="{ row }">{{ methodLabel(row.method) }}</template>
          </el-table-column>
          <el-table-column prop="member_count" :label="t('page.querySets.colMembers')" width="100" />
          <el-table-column prop="referenced_rounds" :label="t('page.querySets.colReferencedRounds')" width="130" />
          <el-table-column :label="t('page.querySets.colCreatedAt')" width="180">
            <template #default="{ row }">{{ formatDate(row.created_at) }}</template>
          </el-table-column>
          <el-table-column :label="t('page.querySets.colActions')" width="100" fixed="right">
            <template #default="{ row }">
              <el-popconfirm
                :title="t('page.querySets.deleteConfirm', { name: row.name })"
                @confirm="onDelete(row)"
              >
                <template #reference>
                  <el-button
                    size="small"
                    text
                    type="danger"
                    :loading="deletingId === row.id"
                    @click.stop
                  >
                    {{ t("page.querySets.delete") }}
                  </el-button>
                </template>
              </el-popconfirm>
            </template>
          </el-table-column>
          <template #empty>{{ t("page.querySets.empty") }}</template>
        </el-table>
      </el-card>
    </template>

    <!-- Detail view -->
    <template v-else>
      <div class="page-header">
        <div class="page-header-left">
          <el-button text type="primary" @click="closeDetail">
            ← {{ t("page.querySets.detail.back") }}
          </el-button>
          <h1 class="page-title">{{ detail?.name ?? "" }}</h1>
          <el-tag v-if="detail" size="small" effect="light">{{ methodLabel(detail.method) }}</el-tag>
        </div>
      </div>

      <el-alert v-if="detailError" type="error" :title="detailError" class="page-error" />

      <el-card v-if="detail" class="spec-card">
        <div class="card-title">{{ t("page.querySets.detail.specTitle") }}</div>
        <el-descriptions :column="2" border>
          <el-descriptions-item
            v-for="row in specSummary"
            :key="row.label"
            :label="row.label"
          >
            {{ row.value }}
          </el-descriptions-item>
        </el-descriptions>
      </el-card>

      <el-card v-loading="detailLoading">
        <div class="members-header">
          <span class="card-title">{{ t("page.querySets.detail.membersTitle") }}</span>
          <span class="total-text">
            {{ t("page.querySets.detail.membersTotal", { count: membersTotal }) }}
          </span>
        </div>
        <el-table :data="members">
          <el-table-column prop="text" :label="t('page.querySets.detail.colQuery')" min-width="280" show-overflow-tooltip />
          <el-table-column :label="t('page.querySets.detail.colStratum')" width="140">
            <template #default="{ row }">
              {{ row.stratum ? stratumLabel(row.stratum) : t("page.querySets.detail.spec.noValue") }}
            </template>
          </el-table-column>
          <el-table-column :label="t('page.querySets.detail.colInclusionProb')" width="120">
            <template #default="{ row }">{{ formatProb(row.inclusion_prob) }}</template>
          </el-table-column>
          <template #empty>{{ t("page.querySets.detail.empty") }}</template>
        </el-table>
        <el-pagination
          v-model:current-page="membersPage"
          :total="membersTotal"
          :page-size="membersPageSize"
          layout="prev, pager, next"
          class="members-pagination"
        />
      </el-card>
    </template>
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
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-error {
  margin-bottom: 16px;
}
.spec-card {
  margin-bottom: 16px;
}
.card-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 12px;
}
.members-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.total-text {
  font-size: 13px;
  color: #606266;
}
.members-pagination {
  margin-top: 12px;
  justify-content: flex-end;
}
:deep(.clickable-cell) {
  cursor: pointer;
  color: var(--el-color-primary);
}
</style>
