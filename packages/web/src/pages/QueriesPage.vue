<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import JudgmentDrilldown from "../components/JudgmentDrilldown.vue";
import QueryImportDialog from "../components/QueryImportDialog.vue";
import QuerySetWizardDialog from "../components/QuerySetWizardDialog.vue";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppInput,
  AppPagination,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
} from "../ui";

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
const queriesError = ref("");
const queriesLoading = ref(false);
const search = ref("");
let searchTimer: ReturnType<typeof setTimeout> | null = null;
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

const queryColumns = computed(() => [
  {
    key: "text",
    label: t("page.projectDetail.queries.colText"),
    minWidth: 280,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "category",
    label: t("page.projectDetail.queries.colCategory"),
    width: 140,
    mobile: { order: 10 },
  },
  {
    key: "queryType",
    label: t("page.projectDetail.queries.colQueryType"),
    width: 140,
    mobile: { order: 20 },
  },
  {
    key: "frequency",
    label: t("page.projectDetail.queries.colFrequency"),
    width: 100,
    mobile: { order: 30 },
  },
  {
    key: "createdAt",
    label: t("page.projectDetail.queries.colCreatedAt"),
    width: 180,
    mobile: { order: 40 },
  },
]);

const queryRows = computed<Record<string, unknown>[]>(() =>
  queries.value.map((query) => ({
    ...query,
    createdAt: formatDate(query.createdAt),
  })),
);

const emptyText = computed(() =>
  search.value.trim()
    ? t("page.projectDetail.queries.noMatch")
    : t("page.projectDetail.queries.empty"),
);

async function loadQueries(): Promise<void> {
  queriesLoading.value = true;
  queriesError.value = "";
  try {
    const offset = (queriesPage.value - 1) * queriesPageSize;
    const params = new URLSearchParams({
      limit: String(queriesPageSize),
      offset: String(offset),
    });
    if (search.value.trim()) params.set("q", search.value.trim());
    const res = await api<{ queries: Query[]; total: number }>(
      `/api/projects/${projectId}/queries?${params}`,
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

function onRowClick(row: Record<string, unknown>): void {
  openResults(row as unknown as Query);
}

const drillRoundName = computed(
  () => rounds.value.find((r) => r.id === drill.roundId)?.name ?? "",
);

watch(queriesPage, loadQueries);
watch(search, () => {
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    searchTimer = null;
    if (queriesPage.value !== 1) {
      queriesPage.value = 1;
      return;
    }
    void loadQueries();
  }, 250);
});
onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer);
});
watch(
  () => route.params.id,
  () => {
    queriesPage.value = 1;
    search.value = "";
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
  <div class="queries-page qj-page">
    <PageHeader :title="t('page.queries.title')" :subtitle="t('page.queries.subtitle')">
      <template #actions>
        <AppButton v-if="canManage" variant="secondary" size="sm" @click="goQuerySets">
          {{ t("page.queries.sets") }}
        </AppButton>
        <AppButton
          v-if="canManage"
          variant="secondary"
          size="sm"
          @click="wizardVisible = true"
        >
          {{ t("page.querySets.create") }}
        </AppButton>
        <AppButton variant="primary" size="sm" v-if="canManage" @click="importDialogVisible = true">
          {{ t("page.projectDetail.queries.import") }}
        </AppButton>
      </template>
    </PageHeader>

    <FilterBar>
      <AppInput
        v-model="search"
        :placeholder="t('page.projectDetail.queries.searchPlaceholder')"
        clearable
        class="search-input"
      />
      <span class="total-text">
        {{ t("page.projectDetail.queries.total", { count: queriesTotal }) }}
      </span>
    </FilterBar>

    <ErrorState
      v-if="queriesError"
      :title="queriesError"
      class="tab-error"
      @retry="loadQueries"
    />

    <DataTable
      v-if="queriesLoading || queries.length > 0"
      :columns="queryColumns"
      :rows="queryRows"
      :loading="queriesLoading"
      :row-class-name="canManage ? 'results-clickable' : ''"
      :empty-text="emptyText"
      @row-click="onRowClick"
    />
    <EmptyState v-else :title="t('page.projectDetail.queries.empty')" />

    <AppPagination
      v-if="queriesTotal > queriesPageSize"
      v-model:current-page="queriesPage"
      :page-size="queriesPageSize"
      :total="queriesTotal"
      class="tab-pagination"
    />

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
.search-input {
  width: 280px;
}

.total-text {
  color: var(--text-muted);
  font-size: 12px;
}

.tab-error {
  margin: 0;
}

.tab-pagination {
  margin-top: var(--space-1);
}

:deep(.results-clickable) {
  cursor: pointer;
}

@media (max-width: 639px) {
  .search-input {
    width: 100%;
  }
}
</style>
