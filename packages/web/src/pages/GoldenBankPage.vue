<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import type { GradingProduct } from "../components/GradingPanel.vue";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppInput,
  AppSelect,
  AppTag,
  AppTextarea,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
  toast,
  type FormInstance,
  type FormRules,
} from "../ui";

const { t, te } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

interface GoldenTask {
  id: string;
  query_text: string;
  product: GradingProduct | null;
  grade: number;
  rationale: string;
  use_count: number;
  active: boolean;
  created_at: string;
}

interface QueryOption {
  id: string;
  text: string;
}

const items = ref<GoldenTask[]>([]);
const search = ref("");
const loading = ref(true);
const loadError = ref("");
const levels = ref(4);
const togglingId = ref<string | null>(null);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

/** Grade copy reuses the rating workbench's locale keys (page.rating.grade*)
 * so the bank and the grading surfaces can never drift apart. */
function gradeLabel(grade: number): string {
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

const gradeOptions = computed(() => Array.from({ length: levels.value }, (_, i) => i));
const gradeSelectOptions = computed(() =>
  gradeOptions.value.map((grade) => ({ value: String(grade), label: gradeLabel(grade) })),
);

const columns = computed(() => [
  {
    key: "query_text",
    label: t("page.goldenBank.colQuery"),
    minWidth: 200,
    fixed: "left" as const,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  {
    key: "productTitle",
    label: t("page.goldenBank.colProduct"),
    minWidth: 220,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  { key: "grade", label: t("page.goldenBank.colGrade"), width: 130, mobile: { order: 20 } },
  {
    key: "rationale",
    label: t("page.goldenBank.colRationale"),
    minWidth: 220,
    overflowTooltip: true,
    mobile: { order: 30 },
  },
  {
    key: "use_count",
    label: t("page.goldenBank.colUseCount"),
    width: 100,
    mobile: { order: 40 },
  },
  { key: "status", label: t("page.goldenBank.colStatus"), width: 100, mobile: { order: 50 } },
  {
    key: "created_at",
    label: t("page.goldenBank.colCreatedAt"),
    width: 170,
    mobile: { order: 60 },
  },
  {
    key: "actions",
    label: t("page.goldenBank.colActions"),
    width: 160,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const filteredItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter((item) =>
    [item.query_text, item.product?.title ?? ""].join(" ").toLowerCase().includes(query),
  );
});

const rows = computed<Record<string, unknown>[]>(() =>
  filteredItems.value.map((item) => ({
    ...item,
    productTitle: item.product?.title ?? "",
  })),
);

function goCalibrate(): void {
  void router.push(`/projects/${projectId}/llm-configs`);
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ items: GoldenTask[] }>(
      `/api/projects/${projectId}/golden-tasks`,
    );
    items.value = res.items;
  } catch {
    loadError.value = t("page.goldenBank.loadError");
  } finally {
    loading.value = false;
  }
}

// --- Add dialog ---

type AddMode = "manual" | "from_pair";

const addDialogVisible = ref(false);
const addMode = ref<AddMode>("manual");
const addFormRef = ref<FormInstance>();
const addForm = reactive({
  queryId: "",
  productId: "",
  pairId: "",
  grade: "",
  rationale: "",
});
const adding = ref(false);
const addError = ref("");

const queryOptions = ref<QueryOption[]>([]);
const queriesLoading = ref(false);
const queriesError = ref("");

const modeOptions = computed(() => [
  { value: "manual", label: t("page.goldenBank.dialog.modeManual") },
  { value: "from_pair", label: t("page.goldenBank.dialog.modeFromPair") },
]);

const querySelectOptions = computed(() =>
  queryOptions.value.map((query) => ({ value: query.id, label: query.text })),
);

const addRules = computed<FormRules>(() => ({
  queryId:
    addMode.value === "manual"
      ? [{ required: true, message: t("page.goldenBank.dialog.queryRequired"), trigger: "change" }]
      : [],
  productId:
    addMode.value === "manual"
      ? [
          { required: true, message: t("page.goldenBank.dialog.productIdRequired"), trigger: "blur" },
        ]
      : [],
  pairId:
    addMode.value === "from_pair"
      ? [{ required: true, message: t("page.goldenBank.dialog.pairIdRequired"), trigger: "blur" }]
      : [],
  grade:
    addMode.value === "manual"
      ? [{ required: true, message: t("page.goldenBank.dialog.gradeRequired"), trigger: "change" }]
      : [],
  rationale: [
    { required: true, message: t("page.goldenBank.dialog.rationaleRequired"), trigger: "blur" },
  ],
}));

/** Query options for the manual mode are loaded lazily on first dialog open
 * (one page of up to 500, the API's per-page cap). */
async function loadQueryOptions(): Promise<void> {
  if (queryOptions.value.length > 0 || queriesLoading.value) return;
  queriesLoading.value = true;
  queriesError.value = "";
  try {
    const res = await api<{ queries: QueryOption[]; total: number }>(
      `/api/projects/${projectId}/queries?limit=500&offset=0`,
    );
    queryOptions.value = res.queries;
  } catch {
    queriesError.value = t("page.goldenBank.dialog.queryLoadError");
  } finally {
    queriesLoading.value = false;
  }
}

function openAdd(): void {
  addMode.value = "manual";
  addForm.queryId = "";
  addForm.productId = "";
  addForm.pairId = "";
  addForm.grade = "";
  addForm.rationale = "";
  addError.value = "";
  addDialogVisible.value = true;
  void loadQueryOptions();
}

function addErrorText(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "rationale_required":
        return t("page.goldenBank.dialog.error.rationaleRequired");
      case "invalid_grade":
        return t("page.goldenBank.dialog.error.invalidGrade");
      case "not_found":
        return t("page.goldenBank.dialog.error.notFound");
      case "pair_not_finalized":
        return t("page.goldenBank.dialog.error.pairNotFinalized");
      default:
        break;
    }
  }
  return t("page.goldenBank.dialog.error.generic");
}

async function onAdd(): Promise<void> {
  addError.value = "";
  const valid = await addFormRef.value?.validate().catch(() => false);
  if (!valid) return;
  adding.value = true;
  try {
    const rationale = addForm.rationale.trim();
    const body =
      addMode.value === "manual"
        ? {
            query_id: addForm.queryId,
            product_id: addForm.productId.trim(),
            grade: Number(addForm.grade),
            rationale,
          }
        : { from_pair_id: addForm.pairId.trim(), rationale };
    await api(`/api/projects/${projectId}/golden-tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    addDialogVisible.value = false;
    toast.success(t("page.goldenBank.dialog.success"));
    await load();
  } catch (err) {
    addError.value = addErrorText(err);
  } finally {
    adding.value = false;
  }
}

// --- Row actions ---

function asTask(row: Record<string, unknown>): GoldenTask {
  return row as unknown as GoldenTask;
}

async function onToggleActive(task: GoldenTask): Promise<void> {
  if (togglingId.value) return;
  togglingId.value = task.id;
  try {
    await api(`/api/projects/${projectId}/golden-tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !task.active }),
    });
    await load();
  } catch {
    toast.error(t("page.goldenBank.toggleError"));
  } finally {
    togglingId.value = null;
  }
}

function onToggleRow(row: Record<string, unknown>): void {
  void onToggleActive(asTask(row));
}

const editDialogVisible = ref(false);
const editTarget = ref<GoldenTask | null>(null);
const editRationale = ref("");
const editError = ref("");
const editing = ref(false);

function openEdit(task: GoldenTask): void {
  editTarget.value = task;
  editRationale.value = task.rationale;
  editError.value = "";
  editDialogVisible.value = true;
}

function onEditRow(row: Record<string, unknown>): void {
  openEdit(asTask(row));
}

async function onEdit(): Promise<void> {
  if (!editTarget.value || editing.value) return;
  const rationale = editRationale.value.trim();
  if (rationale === "") {
    editError.value = t("page.goldenBank.edit.rationaleRequired");
    return;
  }
  editing.value = true;
  editError.value = "";
  try {
    await api(`/api/projects/${projectId}/golden-tasks/${editTarget.value.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rationale }),
    });
    editDialogVisible.value = false;
    await load();
  } catch {
    editError.value = t("page.goldenBank.edit.error");
  } finally {
    editing.value = false;
  }
}

onMounted(async () => {
  await load();
  // Grade options need the project's grading levels; failure keeps the
  // default 4-level scale (the backend re-validates on submit anyway).
  try {
    const project = await api<{ gradingConfig: Record<string, unknown> }>(
      `/api/projects/${projectId}`,
    );
    const value = project.gradingConfig.levels;
    if (typeof value === "number" && Number.isInteger(value) && value > 0) {
      levels.value = value;
    }
  } catch {
    // Keep the default scale.
  }
});
</script>

<template>
  <div class="golden-bank-page qj-page">
    <PageHeader :title="t('page.goldenBank.title')" :subtitle="t('page.goldenBank.subtitle')">
      <template #actions>
        <AppButton variant="secondary" size="sm" @click="goCalibrate">
          {{ t("page.goldenBank.calibrate") }}
        </AppButton>
        <AppButton variant="primary" size="sm" @click="openAdd">
          {{ t("page.goldenBank.add") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />

    <FilterBar>
      <AppInput
        v-model="search"
        :placeholder="t('page.goldenBank.searchPlaceholder')"
        clearable
        class="search-input"
      />
      <span class="total-text">
        {{ t("page.goldenBank.count", { count: filteredItems.length }) }}
      </span>
    </FilterBar>

    <DataTable
      v-if="loading || items.length > 0"
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :empty-text="t('page.goldenBank.empty')"
    >
      <template #cell-productTitle="{ row }">
        <span v-if="row.productTitle">{{ row.productTitle }}</span>
        <span v-else class="product-missing">{{ t("page.goldenBank.productMissing") }}</span>
      </template>
      <template #cell-grade="{ row }">
        <AppTag :tone="Number(row.grade) >= 2 ? 'success' : 'danger'">
          {{ gradeLabel(Number(row.grade)) }}
        </AppTag>
      </template>
      <template #cell-status="{ row }">
        <AppTag :tone="row.active ? 'success' : 'neutral'">
          {{
            row.active
              ? t("page.goldenBank.statusActive")
              : t("page.goldenBank.statusInactive")
          }}
        </AppTag>
      </template>
      <template #cell-created_at="{ row }">
        {{ formatDate(String(row.created_at)) }}
      </template>
      <template #cell-actions="{ row }">
        <div class="row-actions">
          <AppButton
            variant="ghost"
            size="sm"
            :loading="togglingId === row.id"
            @click="onToggleRow(row)"
          >
            {{ row.active ? t("page.goldenBank.deactivate") : t("page.goldenBank.activate") }}
          </AppButton>
          <AppButton variant="ghost" size="sm" @click="onEditRow(row)">
            {{ t("page.goldenBank.editRationale") }}
          </AppButton>
        </div>
      </template>
    </DataTable>
    <EmptyState
      v-else-if="!loadError"
      :title="t('page.goldenBank.empty')"
      :description="t('page.goldenBank.emptyHint')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openAdd">
          {{ t("page.goldenBank.add") }}
        </AppButton>
        <AppButton variant="secondary" size="sm" @click="goCalibrate">
          {{ t("page.goldenBank.calibrate") }}
        </AppButton>
      </template>
    </EmptyState>

    <AppDialog
      v-model="addDialogVisible"
      :title="t('page.goldenBank.dialog.title')"
      width="520px"
    >
      <AppAlert v-if="addError" type="error" :title="addError" :closable="false" />
      <AppForm
        ref="addFormRef"
        :model="addForm"
        :rules="addRules"
        label-position="top"
        @submit.prevent="onAdd"
      >
        <AppFormItem :label="t('page.goldenBank.dialog.modeLabel')">
          <AppSelect v-model="addMode" :options="modeOptions" class="dialog-field" />
        </AppFormItem>

        <template v-if="addMode === 'manual'">
          <AppFormItem :label="t('page.goldenBank.dialog.queryLabel')" prop="queryId">
            <AppSelect
              v-model="addForm.queryId"
              :options="querySelectOptions"
              filterable
              :placeholder="t('page.goldenBank.dialog.queryPlaceholder')"
              class="dialog-field"
            />
            <div v-if="queriesLoading" class="field-hint">
              {{ t("page.goldenBank.dialog.queryLoading") }}
            </div>
            <div v-if="queriesError" class="field-error">{{ queriesError }}</div>
          </AppFormItem>
          <AppFormItem :label="t('page.goldenBank.dialog.productIdLabel')" prop="productId">
            <AppInput
              v-model="addForm.productId"
              :placeholder="t('page.goldenBank.dialog.productIdPlaceholder')"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.goldenBank.dialog.gradeLabel')" prop="grade">
            <AppSelect
              v-model="addForm.grade"
              :options="gradeSelectOptions"
              :placeholder="t('page.goldenBank.dialog.gradePlaceholder')"
              class="dialog-field"
            />
          </AppFormItem>
        </template>

        <AppFormItem
          v-else
          :label="t('page.goldenBank.dialog.pairIdLabel')"
          prop="pairId"
        >
          <AppInput
            v-model="addForm.pairId"
            :placeholder="t('page.goldenBank.dialog.pairIdPlaceholder')"
          />
          <div class="field-hint">{{ t("page.goldenBank.dialog.pairIdHint") }}</div>
        </AppFormItem>

        <AppFormItem
          :label="t('page.goldenBank.dialog.rationaleLabel')"
          prop="rationale"
        >
          <AppTextarea
            v-model="addForm.rationale"
            :rows="3"
            :placeholder="t('page.goldenBank.dialog.rationalePlaceholder')"
          />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="addDialogVisible = false">
          {{ t("page.goldenBank.dialog.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="adding"
          :disabled="adding"
          @click="onAdd"
        >
          {{ adding ? t("page.goldenBank.dialog.submitting") : t("page.goldenBank.dialog.submit") }}
        </AppButton>
      </template>
    </AppDialog>

    <AppDialog
      v-model="editDialogVisible"
      :title="t('page.goldenBank.edit.title')"
      width="520px"
    >
      <AppAlert v-if="editError" type="error" :title="editError" :closable="false" />
      <AppTextarea
        v-model="editRationale"
        :rows="4"
        :placeholder="t('page.goldenBank.dialog.rationalePlaceholder')"
      />
      <template #footer>
        <AppButton variant="secondary" @click="editDialogVisible = false">
          {{ t("page.goldenBank.dialog.cancel") }}
        </AppButton>
        <AppButton variant="primary" :loading="editing" :disabled="editing" @click="onEdit">
          {{ editing ? t("page.goldenBank.edit.submitting") : t("page.goldenBank.edit.submit") }}
        </AppButton>
      </template>
    </AppDialog>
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

.dialog-field {
  width: 100%;
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.field-hint {
  margin-top: var(--space-1);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

.field-error {
  margin-top: var(--space-1);
  color: var(--danger);
  font-size: 12px;
  line-height: 1.4;
}

.product-missing {
  color: var(--text-muted);
}

@media (max-width: 639px) {
  .search-input {
    width: 100%;
  }
}
</style>
