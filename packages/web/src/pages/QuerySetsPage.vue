<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { ApiError, api } from "../api/client";
import QuerySetWizardDialog from "../components/QuerySetWizardDialog.vue";
import {
  AppButton,
  AppInput,
  AppPagination,
  AppPopconfirm,
  AppTag,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
  SectionHeader,
  toast,
} from "../ui";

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
const search = ref("");
const loading = ref(false);
const loadError = ref("");
const deletingId = ref<string | null>(null);
const wizardVisible = ref(false);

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

const setColumns = computed(() => [
  {
    key: "name",
    label: t("page.querySets.colName"),
    minWidth: 200,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "method",
    label: t("page.querySets.colMethod"),
    width: 120,
    mobile: { order: 10 },
  },
  {
    key: "member_count",
    label: t("page.querySets.colMembers"),
    width: 100,
    mobile: { order: 20 },
  },
  {
    key: "referenced_rounds",
    label: t("page.querySets.colReferencedRounds"),
    width: 130,
    mobile: { order: 30 },
  },
  {
    key: "created_at",
    label: t("page.querySets.colCreatedAt"),
    width: 180,
    mobile: { order: 40 },
  },
  {
    key: "actions",
    label: t("page.querySets.colActions"),
    width: 100,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const setRows = computed<Record<string, unknown>[]>(() => {
  const query = search.value.trim().toLowerCase();
  return sets.value
    .filter((set) => query === "" || set.name.toLowerCase().includes(query))
    .map((set) => ({ ...set }));
});

const memberColumns = computed(() => [
  {
    key: "text",
    label: t("page.querySets.detail.colQuery"),
    minWidth: 280,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "stratum",
    label: t("page.querySets.detail.colStratum"),
    width: 140,
    mobile: { order: 10 },
  },
  {
    key: "inclusion_prob",
    label: t("page.querySets.detail.colInclusionProb"),
    width: 120,
    mobile: { order: 20 },
  },
]);

const memberRows = computed<Record<string, unknown>[]>(() =>
  members.value.map((member) => ({ ...member })),
);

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
      toast.error(t("page.querySets.deleteInUse", { count: row.referenced_rounds }));
    } else {
      toast.error(t("page.querySets.deleteError"));
    }
  } finally {
    deletingId.value = null;
  }
}

function onDeleteRow(row: Record<string, unknown>): void {
  void onDelete(row as unknown as QuerySetRow);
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

function onSetRowClick(row: Record<string, unknown>): void {
  openDetail(row as unknown as QuerySetRow);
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
  <div class="query-sets-page qj-page">
    <!-- List view -->
    <template v-if="!detailId">
      <PageHeader :title="t('page.querySets.title')" :subtitle="t('page.querySets.subtitle')">
        <template #actions>
          <AppButton variant="primary" size="sm" @click="wizardVisible = true">
            {{ t("page.querySets.create") }}
          </AppButton>
        </template>
      </PageHeader>

      <ErrorState v-if="loadError" :title="loadError" @retry="load" />

      <FilterBar>
        <AppInput
          v-model="search"
          :placeholder="t('page.querySets.searchPlaceholder')"
          clearable
          class="search-input"
        />
        <span class="total-text">
          {{ t("page.querySets.count", { count: setRows.length }) }}
        </span>
      </FilterBar>

      <DataTable
        v-if="loading || sets.length > 0"
        :columns="setColumns"
        :rows="setRows"
        :loading="loading"
        :empty-text="t('page.querySets.empty')"
        row-class-name="query-set-row"
        @row-click="onSetRowClick"
      >
        <template #cell-name="{ row }">
          <span class="link-text">{{ row.name }}</span>
        </template>
        <template #cell-method="{ row }">
          {{ methodLabel(String(row.method)) }}
        </template>
        <template #cell-created_at="{ row }">
          {{ formatDate(String(row.created_at)) }}
        </template>
        <template #cell-actions="{ row }">
          <AppPopconfirm
            :title="t('page.querySets.deleteConfirm', { name: String(row.name) })"
            @confirm="onDeleteRow(row)"
          >
            <AppButton
              variant="ghost"
              size="sm"
              class="row-action-danger"
              :loading="deletingId === row.id"
              @click.stop
            >
              {{ t("page.querySets.delete") }}
            </AppButton>
          </AppPopconfirm>
        </template>
      </DataTable>
      <EmptyState v-else :title="t('page.querySets.empty')" />
    </template>

    <!-- Detail view -->
    <template v-else>
      <PageHeader :title="detail?.name ?? ''">
        <template #meta>
          <AppTag v-if="detail">{{ methodLabel(detail.method) }}</AppTag>
        </template>
        <template #actions>
          <AppButton variant="ghost" size="sm" @click="closeDetail">
            ← {{ t("page.querySets.detail.back") }}
          </AppButton>
        </template>
      </PageHeader>

      <ErrorState v-if="detailError" :title="detailError" @retry="loadDetail" />

      <section v-if="detail" class="detail-card">
        <SectionHeader :title="t('page.querySets.detail.specTitle')" />
        <dl class="spec-grid">
          <div v-for="row in specSummary" :key="row.label" class="spec-item">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
        </dl>
      </section>

      <section class="detail-card">
        <SectionHeader :title="t('page.querySets.detail.membersTitle')">
          <template #actions>
            <span class="total-text">
              {{ t("page.querySets.detail.membersTotal", { count: membersTotal }) }}
            </span>
          </template>
        </SectionHeader>
        <DataTable
          :columns="memberColumns"
          :rows="memberRows"
          :loading="detailLoading"
          :empty-text="t('page.querySets.detail.empty')"
        >
          <template #cell-stratum="{ row }">
            {{
              row.stratum
                ? stratumLabel(String(row.stratum))
                : t("page.querySets.detail.spec.noValue")
            }}
          </template>
          <template #cell-inclusion_prob="{ row }">
            {{ formatProb(Number(row.inclusion_prob)) }}
          </template>
        </DataTable>
        <AppPagination
          v-if="membersTotal > membersPageSize"
          v-model:current-page="membersPage"
          :page-size="membersPageSize"
          :total="membersTotal"
          class="members-pagination"
        />
      </section>
    </template>

    <QuerySetWizardDialog
      v-model="wizardVisible"
      :project-id="projectId"
      @created="load"
    />
  </div>
</template>

<style scoped>
.search-input {
  width: 260px;
}

.total-text {
  color: var(--text-muted);
  font-size: 12px;
}

.detail-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  border: 1px solid var(--line);
  background: var(--surface);
}

.spec-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  padding: 0;
  border: 1px solid var(--line);
  background: var(--line);
}

.spec-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  background: var(--surface);
}

.spec-item dt {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.spec-item dd {
  margin: 0;
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.link-text {
  color: var(--accent);
}

.members-pagination {
  margin-top: var(--space-1);
}

:deep(.query-set-row) {
  cursor: pointer;
}

@media (max-width: 959px) {
  .spec-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 639px) {
  .search-input {
    width: 100%;
  }
}
</style>
