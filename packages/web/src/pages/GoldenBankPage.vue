<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { ElMessage } from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import type { GradingProduct } from "../components/GradingPanel.vue";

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
const loading = ref(false);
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
  grade: null as number | null,
  rationale: "",
});
const adding = ref(false);
const addError = ref("");

const queryOptions = ref<QueryOption[]>([]);
const queriesLoading = ref(false);
const queriesError = ref("");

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
  addForm.grade = null;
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
            grade: addForm.grade,
            rationale,
          }
        : { from_pair_id: addForm.pairId.trim(), rationale };
    await api(`/api/projects/${projectId}/golden-tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    addDialogVisible.value = false;
    ElMessage.success(t("page.goldenBank.dialog.success"));
    await load();
  } catch (err) {
    addError.value = addErrorText(err);
  } finally {
    adding.value = false;
  }
}

// --- Row actions ---

async function onToggleActive(row: GoldenTask): Promise<void> {
  if (togglingId.value) return;
  togglingId.value = row.id;
  try {
    await api(`/api/projects/${projectId}/golden-tasks/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ active: !row.active }),
    });
    await load();
  } catch {
    ElMessage.error(t("page.goldenBank.toggleError"));
  } finally {
    togglingId.value = null;
  }
}

const editDialogVisible = ref(false);
const editTarget = ref<GoldenTask | null>(null);
const editRationale = ref("");
const editError = ref("");
const editing = ref(false);

function openEdit(row: GoldenTask): void {
  editTarget.value = row;
  editRationale.value = row.rationale;
  editError.value = "";
  editDialogVisible.value = true;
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
  <div class="golden-bank-page">
    <div class="page-header">
      <div class="page-header-left">
        <el-button text class="back-button" @click="router.push(`/projects/${projectId}`)">
          ← {{ t("page.goldenBank.backToProject") }}
        </el-button>
        <h1 class="page-title">{{ t("page.goldenBank.title") }}</h1>
      </div>
      <el-button type="primary" @click="openAdd">{{ t("page.goldenBank.add") }}</el-button>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />

    <el-card>
      <el-table v-loading="loading" :data="items">
        <el-table-column
          prop="query_text"
          :label="t('page.goldenBank.colQuery')"
          min-width="200"
          show-overflow-tooltip
        />
        <el-table-column :label="t('page.goldenBank.colProduct')" min-width="220">
          <template #default="{ row }">
            <span v-if="row.product">{{ row.product.title }}</span>
            <span v-else class="product-missing">{{ t("page.goldenBank.productMissing") }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.goldenBank.colGrade')" width="130">
          <template #default="{ row }">
            <el-tag :type="row.grade >= 2 ? 'success' : 'danger'" effect="light">
              {{ gradeLabel(row.grade) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column
          prop="rationale"
          :label="t('page.goldenBank.colRationale')"
          min-width="220"
          show-overflow-tooltip
        />
        <el-table-column prop="use_count" :label="t('page.goldenBank.colUseCount')" width="100" />
        <el-table-column :label="t('page.goldenBank.colStatus')" width="100">
          <template #default="{ row }">
            <el-tag :type="row.active ? 'success' : 'info'" size="small">
              {{ row.active ? t("page.goldenBank.statusActive") : t("page.goldenBank.statusInactive") }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.goldenBank.colCreatedAt')" width="170">
          <template #default="{ row }">{{ formatDate(row.created_at) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.goldenBank.colActions')" width="150" fixed="right">
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              :loading="togglingId === row.id"
              @click="onToggleActive(row)"
            >
              {{ row.active ? t("page.goldenBank.deactivate") : t("page.goldenBank.activate") }}
            </el-button>
            <el-button link type="primary" @click="openEdit(row)">
              {{ t("page.goldenBank.editRationale") }}
            </el-button>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.goldenBank.empty") }}</template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="addDialogVisible"
      :title="t('page.goldenBank.dialog.title')"
      width="520px"
      @closed="addFormRef?.resetFields()"
    >
      <el-alert v-if="addError" type="error" :title="addError" class="dialog-error" />
      <el-form
        ref="addFormRef"
        :model="addForm"
        :rules="addRules"
        label-position="top"
        @submit.prevent="onAdd"
      >
        <el-form-item :label="t('page.goldenBank.dialog.modeLabel')">
          <el-radio-group v-model="addMode">
            <el-radio value="manual">{{ t("page.goldenBank.dialog.modeManual") }}</el-radio>
            <el-radio value="from_pair">{{ t("page.goldenBank.dialog.modeFromPair") }}</el-radio>
          </el-radio-group>
        </el-form-item>

        <template v-if="addMode === 'manual'">
          <el-form-item :label="t('page.goldenBank.dialog.queryLabel')" prop="queryId">
            <el-select
              v-model="addForm.queryId"
              filterable
              :loading="queriesLoading"
              :placeholder="t('page.goldenBank.dialog.queryPlaceholder')"
              class="dialog-field"
            >
              <el-option
                v-for="query in queryOptions"
                :key="query.id"
                :label="query.text"
                :value="query.id"
              />
            </el-select>
            <div v-if="queriesError" class="field-error">{{ queriesError }}</div>
          </el-form-item>
          <el-form-item :label="t('page.goldenBank.dialog.productIdLabel')" prop="productId">
            <el-input
              v-model="addForm.productId"
              :placeholder="t('page.goldenBank.dialog.productIdPlaceholder')"
            />
          </el-form-item>
          <el-form-item :label="t('page.goldenBank.dialog.gradeLabel')" prop="grade">
            <el-select
              v-model="addForm.grade"
              :placeholder="t('page.goldenBank.dialog.gradePlaceholder')"
              class="dialog-field"
            >
              <el-option
                v-for="grade in gradeOptions"
                :key="grade"
                :label="gradeLabel(grade)"
                :value="grade"
              />
            </el-select>
          </el-form-item>
        </template>

        <el-form-item v-else :label="t('page.goldenBank.dialog.pairIdLabel')" prop="pairId">
          <el-input
            v-model="addForm.pairId"
            :placeholder="t('page.goldenBank.dialog.pairIdPlaceholder')"
          />
          <div class="field-hint">{{ t("page.goldenBank.dialog.pairIdHint") }}</div>
        </el-form-item>

        <el-form-item :label="t('page.goldenBank.dialog.rationaleLabel')" prop="rationale">
          <el-input
            v-model="addForm.rationale"
            type="textarea"
            :rows="3"
            :placeholder="t('page.goldenBank.dialog.rationalePlaceholder')"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addDialogVisible = false">
          {{ t("page.goldenBank.dialog.cancel") }}
        </el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="adding"
          :disabled="adding"
          @click="onAdd"
        >
          {{ adding ? t("page.goldenBank.dialog.submitting") : t("page.goldenBank.dialog.submit") }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editDialogVisible" :title="t('page.goldenBank.edit.title')" width="520px">
      <el-alert v-if="editError" type="error" :title="editError" class="dialog-error" />
      <el-input
        v-model="editRationale"
        type="textarea"
        :rows="4"
        :placeholder="t('page.goldenBank.dialog.rationalePlaceholder')"
      />
      <template #footer>
        <el-button @click="editDialogVisible = false">
          {{ t("page.goldenBank.dialog.cancel") }}
        </el-button>
        <el-button type="primary" :loading="editing" :disabled="editing" @click="onEdit">
          {{ editing ? t("page.goldenBank.edit.submitting") : t("page.goldenBank.edit.submit") }}
        </el-button>
      </template>
    </el-dialog>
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
.back-button {
  padding-left: 0;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-error {
  margin-bottom: 16px;
}
.dialog-error {
  margin-bottom: 16px;
}
.dialog-field {
  width: 100%;
}
.field-hint {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
}
.field-error {
  margin-top: 4px;
  font-size: 12px;
  color: #f56c6c;
}
.product-missing {
  color: #909399;
}
</style>
