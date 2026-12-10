<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import RoundCreateWizard from "../components/RoundCreateWizard.vue";
import { useAuthStore } from "../stores/auth";
import {
  AppButton,
  AppProgress,
  AppSelect,
  DataTable,
  ErrorState,
  FilterBar,
  PageHeader,
  StatusBadge,
} from "../ui";
import { roundProgress } from "../utils/roundProgress";
import { roundModeLabel } from "../utils/dashboard";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const projectId = route.params.id as string;

const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

interface Round {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  pairCounts: Record<string, number>;
  judging?: { mode?: string };
}

const rounds = ref<Round[]>([]);
const roundsLoading = ref(false);
const roundsError = ref("");
const wizardVisible = ref(false);
const statusFilter = ref("");

const columns = computed(() => {
  const base = [
    {
      key: "name",
      label: t("page.projectDetail.rounds.colName"),
      minWidth: 220,
      mobile: { primary: true },
    },
    {
      key: "status",
      label: t("page.projectDetail.rounds.colStatus"),
      width: 110,
      mobile: { order: 10 },
    },
    {
      key: "progress",
      label: t("page.projectDetail.rounds.colProgress"),
      minWidth: 220,
      mobile: { order: 20 },
    },
    {
      key: "createdAt",
      label: t("page.projectDetail.rounds.colCreatedAt"),
      width: 180,
      mobile: { order: 30 },
    },
  ];
  if (!canManage.value) return base;
  return [
    base[0],
    {
      key: "mode",
      label: t("page.projectDetail.rounds.colMode"),
      width: 110,
      mobile: { order: 15 },
    },
    ...base.slice(1),
  ];
});

function modeLabel(round: Round): string {
  const mode = round.judging?.mode;
  if (!mode) return "";
  return t(`page.dashboard.focus.mode.${roundModeLabel(mode)}`);
}

const statusOptions = computed(() =>
  [...new Set(rounds.value.map((round) => round.status))].map((status) => ({
    value: status,
    label: statusLabel(status),
  })),
);

const filteredRounds = computed(() =>
  statusFilter.value
    ? rounds.value.filter((round) => round.status === statusFilter.value)
    : rounds.value,
);

const rows = computed<Record<string, unknown>[]>(() =>
  filteredRounds.value.map((round) => ({
    ...round,
    // Derived once per row per load; the cell slot renders both values.
    progress: roundProgress(round),
  })),
);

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

function statusTone(status: string): "neutral" | "success" | "warning" {
  if (status === "rating" || status === "arbitrating") return "warning";
  if (status === "done") return "success";
  return "neutral";
}

function statusLabel(status: string): string {
  if (status === "collecting") return t("page.projectDetail.rounds.statusCollecting");
  if (status === "rating") return t("page.projectDetail.rounds.statusRating");
  if (status === "arbitrating") return t("page.projectDetail.rounds.statusArbitrating");
  if (status === "done") return t("page.projectDetail.rounds.statusDone");
  return t("page.projectDetail.rounds.statusDraft");
}

function progressOf(row: Record<string, unknown>): { percent: number; total: number } {
  return row.progress as { percent: number; total: number };
}

function openRound(round: Round): void {
  router.push(`/projects/${projectId}/rounds/${round.id}`);
}

function onRowClick(row: Record<string, unknown>): void {
  openRound(row as unknown as Round);
}

function openCreate(): void {
  if (!canManage.value) return;
  wizardVisible.value = true;
  if (route.query.create) {
    const query = { ...route.query };
    delete query.create;
    void router.replace({ query });
  }
}

watch(
  () => route.params.id,
  () => {
    void loadRounds();
  },
);

watch(
  () => route.query.create,
  (value) => {
    if (value === "1") openCreate();
  },
);

onMounted(() => {
  void loadRounds();
  if (route.query.create === "1") openCreate();
});
</script>

<template>
  <div class="rounds-page qj-page">
    <PageHeader :title="t('page.rounds.title')" :subtitle="t('page.rounds.subtitle')">
      <template #actions>
        <AppButton v-if="canManage" variant="primary" size="sm" @click="openCreate">
          {{ t("page.projectDetail.rounds.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="roundsError" :title="roundsError" @retry="loadRounds" />
    <FilterBar v-else>
      <AppSelect
        v-model="statusFilter"
        :options="statusOptions"
        :placeholder="t('page.rounds.filterStatus')"
        clearable
        :aria-label="t('page.rounds.filterStatus')"
        class="status-filter"
      />
      <span class="rounds-count">
        {{ t("page.rounds.count", { count: filteredRounds.length }) }}
      </span>
    </FilterBar>
    <DataTable
      v-if="!roundsError"
      :columns="columns"
      :rows="rows"
      :loading="roundsLoading"
      :empty-text="t('page.projectDetail.rounds.empty')"
      row-key="id"
      @row-click="onRowClick"
    >
      <template #cell-name="{ row }">
        <span class="round-link">{{ row.name }}</span>
      </template>
      <template #cell-status="{ row }">
        <StatusBadge :label="statusLabel(String(row.status))" :tone="statusTone(String(row.status))" />
      </template>
      <template #cell-mode="{ row }">
        {{ modeLabel(row as unknown as Round) }}
      </template>
      <template #cell-progress="{ row }">
        <AppProgress
          :value="progressOf(row).percent"
          :label="t('page.projectDetail.rounds.progressLabel', { name: String(row.name) })"
        />
        <span class="pairs-text">
          {{ t("page.projectDetail.rounds.pairsTotal", { count: progressOf(row).total }) }}
        </span>
      </template>
      <template #cell-createdAt="{ row }">
        {{ formatDate(String(row.createdAt)) }}
      </template>
    </DataTable>

    <RoundCreateWizard v-model="wizardVisible" :project-id="projectId" @created="loadRounds" />
  </div>
</template>

<style scoped>
.status-filter {
  width: 180px;
}

.rounds-count {
  color: var(--text-muted);
  font-size: 12px;
}

.round-link {
  cursor: pointer;
  color: var(--el-color-primary);
}
.pairs-text {
  font-size: 12px;
  color: var(--text-muted);
}

@media (max-width: 639px) {
  .status-filter {
    width: 100%;
  }
}
</style>
