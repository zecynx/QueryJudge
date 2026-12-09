<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { api } from "../api/client";
import RoundCreateWizard from "../components/RoundCreateWizard.vue";
import {
  AppButton,
  AppProgress,
  DataTable,
  ErrorState,
  PageHeader,
  StatusBadge,
} from "../ui";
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

const columns = computed(() => [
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
]);

const rows = computed<Record<string, unknown>[]>(() =>
  rounds.value.map((round) => ({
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

watch(
  () => route.params.id,
  () => {
    void loadRounds();
  },
);

onMounted(loadRounds);
</script>

<template>
  <div class="rounds-page qj-page">
    <PageHeader :title="t('page.rounds.title')" :subtitle="t('page.rounds.subtitle')">
      <template #actions>
        <AppButton variant="primary" size="sm" @click="wizardVisible = true">
          {{ t("page.projectDetail.rounds.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="roundsError" :title="roundsError" @retry="loadRounds" />
    <DataTable
      v-else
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
      <template #cell-progress="{ row }">
        <AppProgress :value="progressOf(row).percent" />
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
.round-link {
  cursor: pointer;
  color: var(--el-color-primary);
}
.pairs-text {
  font-size: 12px;
  color: var(--text-muted);
}
</style>
