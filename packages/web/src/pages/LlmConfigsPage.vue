<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { ElMessage } from "element-plus";
import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

type Provider = "openai_compatible" | "workers_ai";

interface LlmConfig {
  id: string;
  name: string;
  provider: Provider;
  endpoint: string | null;
  model: string;
  /** Masked by the API: "••••" when a key is stored, "" otherwise. */
  api_key: string;
  enabled: boolean;
  prompt_template: string;
  prompt_version: number;
  created_at: string;
  updated_at: string;
}

interface CalibrationRun {
  id: string;
  llm_config_id: string;
  config_name: string;
  model: string;
  status: string;
  prompt_version: number;
  total: number;
  done: number;
  correct: number;
  accuracy: number | null;
  /** Weighted Cohen's κ vs the golden expected grade; null for legacy runs. */
  kappa: number | null;
  /** Expected calibration error of the verbalized confidence; null when the
   *  run has no confidence data (old prompt template / coverage < 50%). */
  ece: number | null;
  /** 1 = confidence trigger usable, 0 = auto-disabled, null = no data. */
  confidence_gate: number | null;
  created_at: string;
}

interface PerGradeAccuracy {
  grade: number;
  total: number;
  correct: number;
  accuracy: number | null;
}

interface CalibrationItem {
  id: string;
  golden_task_id: string;
  query_text: string;
  product_title: string | null;
  expected_grade: number;
  llm_grade: number | null;
  correct: boolean | null;
  reason: string | null;
  status: string;
  error: string | null;
}

type TestResult =
  | { ok: true; grade: number; reason: string }
  | { ok: false; error: { code: string; message: string } };

const PROVIDERS: Provider[] = ["openai_compatible", "workers_ai"];
/** Template variables documented next to the prompt editor. These are code
 * identifiers, not copy, so they stay out of the locale file. */
const PROMPT_VARS = [
  "{{query}}",
  "{{title}}",
  "{{category}}",
  "{{price}}",
  "{{attrs}}",
  "{{grading}}",
  "{{max_grade}}",
];

const items = ref<LlmConfig[]>([]);
const loading = ref(false);
const loadError = ref("");
const deletingId = ref<string | null>(null);
const togglingId = ref<string | null>(null);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function providerLabel(provider: Provider): string {
  return provider === "workers_ai"
    ? t("page.llmConfigs.providerWorkersAi")
    : t("page.llmConfigs.providerOpenai");
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ configs: LlmConfig[] }>(
      `/api/projects/${projectId}/llm-configs`,
    );
    items.value = res.configs;
  } catch {
    loadError.value = t("page.llmConfigs.loadError");
  } finally {
    loading.value = false;
  }
}

// --- Create / edit dialog ---

const dialogVisible = ref(false);
const editingConfig = ref<LlmConfig | null>(null);
const formRef = ref<FormInstance>();
const form = reactive({
  name: "",
  provider: "openai_compatible" as Provider,
  endpoint: "",
  model: "",
  apiKey: "",
  promptTemplate: "",
});
const saving = ref(false);
const saveError = ref("");

const isEdit = computed(() => editingConfig.value !== null);

const formRules = computed<FormRules>(() => ({
  name: [{ required: true, message: t("page.llmConfigs.dialog.nameRequired"), trigger: "blur" }],
  endpoint:
    form.provider === "openai_compatible"
      ? [
          {
            required: true,
            message: t("page.llmConfigs.dialog.endpointRequired"),
            trigger: "blur",
          },
        ]
      : [],
  model: [{ required: true, message: t("page.llmConfigs.dialog.modelRequired"), trigger: "blur" }],
  // Edit mode must keep a non-empty template (the API requires min length 1);
  // create mode may leave it empty to get the server-side default.
  promptTemplate: isEdit.value
    ? [
        {
          required: true,
          message: t("page.llmConfigs.dialog.promptRequired"),
          trigger: "blur",
        },
      ]
    : [],
}));

function openCreate(): void {
  editingConfig.value = null;
  form.name = "";
  form.provider = "openai_compatible";
  form.endpoint = "";
  form.model = "";
  form.apiKey = "";
  form.promptTemplate = "";
  saveError.value = "";
  dialogVisible.value = true;
}

function openEdit(config: LlmConfig): void {
  editingConfig.value = config;
  form.name = config.name;
  form.provider = config.provider;
  form.endpoint = config.endpoint ?? "";
  form.model = config.model;
  // The API masks the key as "••••"; leaving the field empty on submit keeps
  // the stored credential (same convention as search sources).
  form.apiKey = "";
  form.promptTemplate = config.prompt_template;
  saveError.value = "";
  dialogVisible.value = true;
}

async function submit(): Promise<void> {
  saveError.value = "";
  try {
    await formRef.value?.validate();
  } catch {
    return;
  }

  saving.value = true;
  try {
    if (isEdit.value) {
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        model: form.model.trim(),
        prompt_template: form.promptTemplate,
      };
      if (form.provider === "openai_compatible") {
        body.endpoint = form.endpoint.trim();
      }
      if (form.apiKey !== "") body.api_key = form.apiKey;
      await api(`/api/projects/${projectId}/llm-configs/${editingConfig.value!.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } else {
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        provider: form.provider,
        model: form.model.trim(),
      };
      if (form.provider === "openai_compatible") {
        body.endpoint = form.endpoint.trim();
      }
      if (form.apiKey !== "") body.api_key = form.apiKey;
      // Empty template on create → the server stores its default (v1).
      if (form.promptTemplate.trim() !== "") body.prompt_template = form.promptTemplate;
      await api(`/api/projects/${projectId}/llm-configs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }
    dialogVisible.value = false;
    await load();
  } catch (err) {
    if (err instanceof ApiError && err.code === "encryption_not_configured") {
      saveError.value = t("page.llmConfigs.dialog.saveErrorEncryption");
    } else {
      saveError.value = t("page.llmConfigs.dialog.saveError");
    }
  } finally {
    saving.value = false;
  }
}

// --- Enabled toggle ---

async function toggleEnabled(config: LlmConfig, enabled: boolean): Promise<void> {
  if (togglingId.value) return;
  togglingId.value = config.id;
  try {
    const updated = await api<LlmConfig>(
      `/api/projects/${projectId}/llm-configs/${config.id}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      },
    );
    Object.assign(config, updated);
  } catch {
    ElMessage.error(t("page.llmConfigs.toggleError"));
    await load();
  } finally {
    togglingId.value = null;
  }
}

// --- Delete ---

async function remove(config: LlmConfig): Promise<void> {
  deletingId.value = config.id;
  try {
    await api(`/api/projects/${projectId}/llm-configs/${config.id}`, {
      method: "DELETE",
    });
    await load();
  } catch (err) {
    if (err instanceof ApiError && err.code === "config_in_use") {
      ElMessage.error(t("page.llmConfigs.deleteInUse"));
    } else {
      ElMessage.error(t("page.llmConfigs.deleteError"));
    }
  } finally {
    deletingId.value = null;
  }
}

// --- Test dialog ---

const testVisible = ref(false);
const testTarget = ref<LlmConfig | null>(null);
const testForm = reactive({
  query: "",
  title: "",
  category: "",
  price: "",
  attrsText: "",
});
const testing = ref(false);
const testError = ref("");
const testResult = ref<TestResult | null>(null);

function openTest(config: LlmConfig): void {
  testTarget.value = config;
  testForm.query = "";
  testForm.title = "";
  testForm.category = "";
  testForm.price = "";
  testForm.attrsText = "";
  testError.value = "";
  testResult.value = null;
  testVisible.value = true;
}

async function runTest(): Promise<void> {
  if (!testTarget.value) return;
  testError.value = "";
  testResult.value = null;
  if (testForm.query.trim() === "") {
    testError.value = t("page.llmConfigs.testDialog.queryRequired");
    return;
  }
  if (testForm.title.trim() === "") {
    testError.value = t("page.llmConfigs.testDialog.titleRequired");
    return;
  }
  const product: Record<string, unknown> = { title: testForm.title.trim() };
  if (testForm.category.trim() !== "") product.category = testForm.category.trim();
  if (testForm.price.trim() !== "") product.price = testForm.price.trim();
  if (testForm.attrsText.trim() !== "") {
    try {
      product.attrs = JSON.parse(testForm.attrsText);
    } catch {
      testError.value = t("page.llmConfigs.testDialog.attrsInvalid");
      return;
    }
  }

  testing.value = true;
  try {
    testResult.value = await api<TestResult>(
      `/api/projects/${projectId}/llm-configs/${testTarget.value.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query_text: testForm.query.trim(), product }),
      },
    );
  } catch (err) {
    if (err instanceof ApiError && err.code === "encryption_not_configured") {
      testError.value = t("page.llmConfigs.dialog.saveErrorEncryption");
    } else {
      testError.value = t("page.llmConfigs.testDialog.requestError");
    }
  } finally {
    testing.value = false;
  }
}

// --- Calibration ---

const runs = ref<CalibrationRun[]>([]);
const runsLoading = ref(false);
const runsError = ref("");
const calibratingId = ref<string | null>(null);
/** Project QC κ threshold; the backend defaults to 0.6 when qc_config omits
 *  it. Used for the soft κ warning on calibration runs. */
const kappaThreshold = ref(0.6);

/** The calibration view lives on the LLM config page, which already has the
 *  project id from the route; the threshold is read from the project's
 *  qc_config (readable by PM/admin, same as the rest of this page). */
async function loadKappaThreshold(): Promise<void> {
  try {
    const project = await api<{ qcConfig: Record<string, unknown> }>(
      `/api/projects/${projectId}`,
    );
    const value = project.qcConfig?.kappaThreshold;
    if (typeof value === "number" && value >= 0 && value <= 1) {
      kappaThreshold.value = value;
    }
  } catch {
    // Keep the 0.6 fallback; the warning is advisory only.
  }
}

async function loadRuns(quiet = false): Promise<void> {
  if (!quiet) runsLoading.value = true;
  runsError.value = "";
  try {
    const res = await api<{ runs: CalibrationRun[] }>(
      `/api/projects/${projectId}/llm-calibrations`,
    );
    runs.value = res.runs;
    syncPolling();
  } catch {
    runsError.value = t("page.llmConfigs.calibration.loadError");
  } finally {
    if (!quiet) runsLoading.value = false;
  }
}

async function startCalibration(config: LlmConfig): Promise<void> {
  if (calibratingId.value) return;
  calibratingId.value = config.id;
  try {
    const res = await api<{ run_id: string; total: number }>(
      `/api/projects/${projectId}/llm-configs/${config.id}/calibrations`,
      { method: "POST" },
    );
    ElMessage.success(t("page.llmConfigs.calibrateStarted", { total: res.total }));
    await loadRuns(true);
  } catch (err) {
    if (err instanceof ApiError && err.code === "calibration_running") {
      ElMessage.warning(t("page.llmConfigs.calibrateRunning"));
    } else if (err instanceof ApiError && err.code === "llm_disabled") {
      ElMessage.warning(t("page.llmConfigs.calibrateDisabled"));
    } else if (err instanceof ApiError && err.code === "no_golden_tasks") {
      ElMessage.error(t("page.llmConfigs.calibrateNoGolden"));
    } else if (err instanceof ApiError && err.code === "queue_not_configured") {
      ElMessage.error(t("page.llmConfigs.calibrateQueueMissing"));
    } else {
      ElMessage.error(t("page.llmConfigs.calibrateError"));
    }
  } finally {
    calibratingId.value = null;
  }
}

/** Runs advance in the background (queue consumers) — poll quietly while any
 *  run is still running, same pattern as the round detail fetch progress. */
let pollTimer: ReturnType<typeof setInterval> | null = null;

function stopPolling(): void {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function syncPolling(): void {
  const anyRunning = runs.value.some((run) => run.status === "running");
  if (anyRunning) {
    if (pollTimer === null) {
      pollTimer = setInterval(() => {
        void loadRuns(true);
        // Keep an open detail dialog of a still-running run live as well.
        if (detailVisible.value && detailRun.value?.status === "running") {
          void refreshDetail(true);
        }
      }, 3000);
    }
  } else {
    stopPolling();
  }
}

function runStatusType(status: string): "warning" | "success" | "info" {
  if (status === "running") return "warning";
  if (status === "done") return "success";
  return "info";
}

function runStatusLabel(status: string): string {
  if (status === "running") return t("page.llmConfigs.calibration.statusRunning");
  if (status === "done") return t("page.llmConfigs.calibration.statusDone");
  return status;
}

function formatAccuracy(accuracy: number | null): string {
  if (accuracy === null) return t("page.llmConfigs.calibration.noValue");
  return `${(accuracy * 100).toFixed(1)}%`;
}

function formatKappa(kappa: number | null): string {
  if (kappa === null) return t("page.llmConfigs.calibration.noValue");
  return kappa.toFixed(2);
}

function formatEce(ece: number | null): string {
  if (ece === null) return t("page.llmConfigs.calibration.noValue");
  return ece.toFixed(3);
}

function isKappaBreached(run: CalibrationRun): boolean {
  return run.kappa !== null && run.kappa < kappaThreshold.value;
}

/** Confidence gate rendering: 1 usable, 0 auto-disabled, null no data. */
function gateLabel(run: CalibrationRun): string {
  if (run.confidence_gate === 1) return t("page.llmConfigs.calibration.gateAvailable");
  if (run.confidence_gate === 0) return t("page.llmConfigs.calibration.gateDisabled");
  return t("page.llmConfigs.calibration.gateUnavailable");
}

function gateTagType(run: CalibrationRun): "success" | "danger" | "info" {
  if (run.confidence_gate === 1) return "success";
  if (run.confidence_gate === 0) return "danger";
  return "info";
}

/** Reason shown next to the disabled badge: the only disable rule is ECE over
 *  the hard threshold (0.15), matching the backend. */
function gateDisabledReason(run: CalibrationRun): string {
  return t("page.llmConfigs.calibration.gateDisabledReason", {
    ece: run.ece === null ? t("page.llmConfigs.calibration.noValue") : run.ece.toFixed(3),
  });
}

// --- Calibration detail dialog ---

const detailVisible = ref(false);
const detailRun = ref<CalibrationRun | null>(null);
const detailItems = ref<CalibrationItem[]>([]);
const detailPerGrade = ref<PerGradeAccuracy[]>([]);
const detailLoading = ref(false);
const detailError = ref("");

async function refreshDetail(quiet = false): Promise<void> {
  if (!detailRun.value) return;
  if (!quiet) detailLoading.value = true;
  detailError.value = "";
  try {
    const res = await api<{
      run: CalibrationRun;
      items: CalibrationItem[];
      per_grade: PerGradeAccuracy[];
    }>(`/api/projects/${projectId}/llm-calibrations/${detailRun.value.id}`);
    detailRun.value = res.run;
    detailItems.value = res.items;
    detailPerGrade.value = res.per_grade;
  } catch {
    detailError.value = t("page.llmConfigs.calibration.detailError");
  } finally {
    if (!quiet) detailLoading.value = false;
  }
}

function openRunDetail(run: CalibrationRun): void {
  detailRun.value = run;
  detailItems.value = [];
  detailPerGrade.value = [];
  detailError.value = "";
  detailVisible.value = true;
  void refreshDetail();
}

/** Wrong answers (expected ≠ llm grade) get a highlighted row. */
function itemRowClass({ row }: { row: CalibrationItem }): string {
  return row.correct === false ? "wrong-row" : "";
}

function itemStatusType(status: string): "info" | "success" | "danger" {
  if (status === "done") return "success";
  if (status === "failed") return "danger";
  return "info";
}

function itemStatusLabel(status: string): string {
  if (status === "done") return t("page.llmConfigs.calibration.itemDone");
  if (status === "failed") return t("page.llmConfigs.calibration.itemFailed");
  return t("page.llmConfigs.calibration.itemPending");
}

onMounted(() => {
  load();
  loadRuns();
  void loadKappaThreshold();
});
onUnmounted(stopPolling);
</script>

<template>
  <div class="llm-configs-page">
    <div class="page-header">
      <div class="page-header-left">
        <h1 class="page-title">{{ t("page.llmConfigs.title") }}</h1>
      </div>
      <div class="page-header-actions">
        <el-button type="primary" @click="openCreate">
          {{ t("page.llmConfigs.create") }}
        </el-button>
      </div>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />

    <el-card>
      <el-table v-loading="loading" :data="items">
        <el-table-column prop="name" :label="t('page.llmConfigs.colName')" min-width="160" show-overflow-tooltip />
        <el-table-column :label="t('page.llmConfigs.colProvider')" width="140">
          <template #default="{ row }">{{ providerLabel(row.provider) }}</template>
        </el-table-column>
        <el-table-column prop="model" :label="t('page.llmConfigs.colModel')" min-width="180" show-overflow-tooltip />
        <el-table-column :label="t('page.llmConfigs.colEnabled')" width="90">
          <template #default="{ row }">
            <el-switch
              :model-value="row.enabled"
              :loading="togglingId === row.id"
              @change="(value: boolean) => toggleEnabled(row, value)"
            />
          </template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.colPromptVersion')" width="100">
          <template #default="{ row }">v{{ row.prompt_version }}</template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.colUpdatedAt')" width="180">
          <template #default="{ row }">{{ formatDate(row.updated_at) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.colActions')" width="240">
          <template #default="{ row }">
            <el-button size="small" text type="primary" @click="openEdit(row)">
              {{ t("page.llmConfigs.edit") }}
            </el-button>
            <el-button size="small" text type="primary" @click="openTest(row)">
              {{ t("page.llmConfigs.test") }}
            </el-button>
            <el-button
              size="small"
              text
              type="primary"
              :loading="calibratingId === row.id"
              :disabled="!row.enabled"
              @click="startCalibration(row)"
            >
              {{ t("page.llmConfigs.calibrate") }}
            </el-button>
            <el-popconfirm
              :title="t('page.llmConfigs.deleteConfirm', { name: row.name })"
              @confirm="remove(row)"
            >
              <template #reference>
                <el-button size="small" text type="danger" :loading="deletingId === row.id">
                  {{ t("page.llmConfigs.delete") }}
                </el-button>
              </template>
            </el-popconfirm>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.llmConfigs.empty") }}</template>
      </el-table>
    </el-card>

    <!-- Calibration runs: per-model golden-task scores for comparison. -->
    <el-card class="calibration-card">
      <div class="calibration-header">
        <h2 class="calibration-title">{{ t("page.llmConfigs.calibration.title") }}</h2>
        <el-button size="small" text type="primary" :loading="runsLoading" @click="loadRuns()">
          {{ t("page.llmConfigs.calibration.refresh") }}
        </el-button>
      </div>
      <el-alert v-if="runsError" type="error" :title="runsError" class="page-error" :closable="false" />
      <el-table v-loading="runsLoading" :data="runs" @row-click="openRunDetail">
        <el-table-column prop="config_name" :label="t('page.llmConfigs.calibration.colConfig')" min-width="140" show-overflow-tooltip class-name="clickable-cell" />
        <el-table-column prop="model" :label="t('page.llmConfigs.calibration.colModel')" min-width="160" show-overflow-tooltip />
        <el-table-column :label="t('page.llmConfigs.calibration.colStatus')" width="110">
          <template #default="{ row }">
            <el-tag :type="runStatusType(row.status)">{{ runStatusLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.calibration.colAccuracy')" width="120">
          <template #default="{ row }">{{ formatAccuracy(row.accuracy) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.calibration.colKappa')" width="140">
          <template #default="{ row }">
            <span :class="{ 'wrong-grade': isKappaBreached(row) }">{{ formatKappa(row.kappa) }}</span>
            <div v-if="isKappaBreached(row)" class="kappa-warning">
              {{ t("page.llmConfigs.calibration.kappaBreached", { threshold: kappaThreshold.toFixed(2) }) }}
            </div>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.calibration.colEce')" width="100">
          <template #default="{ row }">{{ formatEce(row.ece) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.calibration.colGate')" width="130">
          <template #default="{ row }">
            <el-tag size="small" :type="gateTagType(row)">{{ gateLabel(row) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.llmConfigs.calibration.colCreatedAt')" width="180">
          <template #default="{ row }">{{ formatDate(row.created_at) }}</template>
        </el-table-column>
        <template #empty>{{ t("page.llmConfigs.calibration.empty") }}</template>
      </el-table>
    </el-card>

    <!-- Create / edit dialog -->
    <el-dialog
      v-model="dialogVisible"
      :title="isEdit ? t('page.llmConfigs.dialog.editTitle') : t('page.llmConfigs.dialog.createTitle')"
      width="680px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="formRules" label-position="top">
        <el-form-item :label="t('page.llmConfigs.dialog.nameLabel')" prop="name">
          <el-input v-model="form.name" :placeholder="t('page.llmConfigs.dialog.namePlaceholder')" maxlength="200" />
        </el-form-item>
        <el-form-item :label="t('page.llmConfigs.dialog.providerLabel')">
          <el-radio-group v-model="form.provider">
            <el-radio v-for="provider in PROVIDERS" :key="provider" :value="provider">
              {{ providerLabel(provider) }}
            </el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item
          v-if="form.provider === 'openai_compatible'"
          :label="t('page.llmConfigs.dialog.endpointLabel')"
          prop="endpoint"
        >
          <el-input
            v-model="form.endpoint"
            :placeholder="t('page.llmConfigs.dialog.endpointPlaceholder')"
            maxlength="2000"
          />
        </el-form-item>
        <el-form-item :label="t('page.llmConfigs.dialog.modelLabel')" prop="model">
          <el-input v-model="form.model" :placeholder="t('page.llmConfigs.dialog.modelPlaceholder')" maxlength="200" />
        </el-form-item>
        <el-form-item v-if="form.provider === 'openai_compatible'" :label="t('page.llmConfigs.dialog.apiKeyLabel')">
          <el-input
            v-model="form.apiKey"
            type="password"
            show-password
            :placeholder="isEdit ? t('page.llmConfigs.dialog.apiKeyPlaceholderEdit') : t('page.llmConfigs.dialog.apiKeyPlaceholderCreate')"
            maxlength="2000"
          />
        </el-form-item>
        <el-form-item prop="promptTemplate">
          <template #label>
            <span>{{ t("page.llmConfigs.dialog.promptLabel") }}</span>
            <el-tag v-if="isEdit" size="small" class="version-tag">
              {{ t("page.llmConfigs.dialog.promptVersion", { version: editingConfig?.prompt_version }) }}
            </el-tag>
          </template>
          <el-input v-model="form.promptTemplate" type="textarea" :rows="8" spellcheck="false" class="json-input" />
          <div class="field-hint">
            {{ isEdit ? t("page.llmConfigs.dialog.promptVersionHint") : t("page.llmConfigs.dialog.promptCreateHint") }}
          </div>
          <div class="field-hint">
            {{ t("page.llmConfigs.dialog.promptVarsLabel") }}
            <code v-for="variable in PROMPT_VARS" :key="variable" class="var-chip">{{ variable }}</code>
          </div>
        </el-form-item>
      </el-form>

      <el-alert v-if="saveError" type="error" :title="saveError" class="save-error" :closable="false" />

      <template #footer>
        <el-button @click="dialogVisible = false">{{ t("page.llmConfigs.dialog.cancel") }}</el-button>
        <el-button type="primary" :loading="saving" :disabled="saving" @click="submit">
          {{ saving ? t("page.llmConfigs.dialog.submitting") : t("page.llmConfigs.dialog.submit") }}
        </el-button>
      </template>
    </el-dialog>

    <!-- Test dialog: one live annotation through the saved config. -->
    <el-dialog
      v-model="testVisible"
      :title="t('page.llmConfigs.testDialog.title')"
      width="560px"
      :close-on-click-modal="false"
    >
      <el-form label-position="top">
        <el-form-item :label="t('page.llmConfigs.testDialog.queryLabel')">
          <el-input v-model="testForm.query" :placeholder="t('page.llmConfigs.testDialog.queryPlaceholder')" maxlength="1000" />
        </el-form-item>
        <el-form-item :label="t('page.llmConfigs.testDialog.titleLabel')">
          <el-input v-model="testForm.title" :placeholder="t('page.llmConfigs.testDialog.titlePlaceholder')" maxlength="500" />
        </el-form-item>
        <div class="test-row">
          <el-form-item :label="t('page.llmConfigs.testDialog.categoryLabel')" class="test-field">
            <el-input v-model="testForm.category" maxlength="500" />
          </el-form-item>
          <el-form-item :label="t('page.llmConfigs.testDialog.priceLabel')" class="test-field">
            <el-input v-model="testForm.price" maxlength="100" />
          </el-form-item>
        </div>
        <el-form-item :label="t('page.llmConfigs.testDialog.attrsLabel')">
          <el-input v-model="testForm.attrsText" type="textarea" :rows="3" spellcheck="false" class="json-input" />
        </el-form-item>
      </el-form>

      <el-alert v-if="testError" type="error" :title="testError" class="test-result" :closable="false" />
      <template v-if="testResult">
        <el-alert
          v-if="testResult.ok"
          type="success"
          :title="t('page.llmConfigs.testDialog.successTitle', { grade: testResult.grade })"
          class="test-result"
          :closable="false"
        />
        <el-alert
          v-else
          type="error"
          :title="testResult.error.message"
          class="test-result"
          :closable="false"
        />
        <div v-if="testResult.ok" class="test-reason">{{ testResult.reason }}</div>
      </template>

      <template #footer>
        <el-button @click="testVisible = false">{{ t("page.llmConfigs.testDialog.cancel") }}</el-button>
        <el-button type="primary" :loading="testing" :disabled="testing" @click="runTest">
          {{ testing ? t("page.llmConfigs.testDialog.running") : t("page.llmConfigs.testDialog.run") }}
        </el-button>
      </template>
    </el-dialog>

    <!-- Calibration run detail: per-item expected vs LLM grade, wrong rows
         highlighted. -->
    <el-dialog
      v-model="detailVisible"
      :title="t('page.llmConfigs.calibration.detailTitle')"
      width="860px"
      :close-on-click-modal="false"
    >
      <template v-if="detailRun">
        <el-descriptions :column="3" border class="detail-desc">
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colConfig')">
            {{ detailRun.config_name }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colModel')">
            {{ detailRun.model }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.colPromptVersion')">
            v{{ detailRun.prompt_version }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colStatus')">
            <el-tag :type="runStatusType(detailRun.status)">{{ runStatusLabel(detailRun.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colAccuracy')">
            {{ formatAccuracy(detailRun.accuracy) }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colKappa')">
            <span :class="{ 'wrong-grade': isKappaBreached(detailRun) }">{{ formatKappa(detailRun.kappa) }}</span>
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colEce')">
            {{ formatEce(detailRun.ece) }}
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colGate')">
            <el-tag size="small" :type="gateTagType(detailRun)">{{ gateLabel(detailRun) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item :label="t('page.llmConfigs.calibration.colProgress')">
            {{ detailRun.done }} / {{ detailRun.total }}
          </el-descriptions-item>
        </el-descriptions>

        <el-alert
          v-if="detailRun.confidence_gate === 0"
          type="warning"
          :title="t('page.llmConfigs.calibration.gateDisabledBadge')"
          :description="gateDisabledReason(detailRun)"
          class="calibration-alert"
          show-icon
          :closable="false"
        />
        <el-alert
          v-if="isKappaBreached(detailRun)"
          type="warning"
          :title="t('page.llmConfigs.calibration.kappaBreached', { threshold: kappaThreshold.toFixed(2) })"
          class="calibration-alert"
          show-icon
          :closable="false"
        />

        <template v-if="detailPerGrade.length > 0">
          <div class="per-grade-title">{{ t("page.llmConfigs.calibration.perGradeTitle") }}</div>
          <el-table :data="detailPerGrade" class="per-grade-table">
            <el-table-column prop="grade" :label="t('page.llmConfigs.calibration.colGrade')" width="90" />
            <el-table-column prop="total" :label="t('page.llmConfigs.calibration.colTotal')" width="90" />
            <el-table-column prop="correct" :label="t('page.llmConfigs.calibration.colCorrect')" width="90" />
            <el-table-column :label="t('page.llmConfigs.calibration.colAccuracy')" width="110">
              <template #default="{ row }">{{ formatAccuracy(row.accuracy) }}</template>
            </el-table-column>
          </el-table>
        </template>

        <el-alert v-if="detailError" type="error" :title="detailError" class="page-error" :closable="false" />
        <el-table
          v-loading="detailLoading"
          :data="detailItems"
          :row-class-name="itemRowClass"
          class="detail-table"
        >
          <el-table-column prop="query_text" :label="t('page.llmConfigs.calibration.colQuery')" min-width="140" show-overflow-tooltip />
          <el-table-column :label="t('page.llmConfigs.calibration.colProduct')" min-width="160" show-overflow-tooltip>
            <template #default="{ row }">
              {{ row.product_title ?? t("page.llmConfigs.calibration.noTitle") }}
            </template>
          </el-table-column>
          <el-table-column :label="t('page.llmConfigs.calibration.colExpected')" width="90">
            <template #default="{ row }">{{ row.expected_grade }}</template>
          </el-table-column>
          <el-table-column :label="t('page.llmConfigs.calibration.colLlm')" width="90">
            <template #default="{ row }">
              <span :class="{ 'wrong-grade': row.correct === false }">
                {{ row.llm_grade ?? t("page.llmConfigs.calibration.noValue") }}
              </span>
            </template>
          </el-table-column>
          <el-table-column :label="t('page.llmConfigs.calibration.colReason')" min-width="200" show-overflow-tooltip>
            <template #default="{ row }">
              <span :class="{ 'wrong-grade': row.correct === false }">
                {{ row.reason ?? row.error ?? t("page.llmConfigs.calibration.noValue") }}
              </span>
            </template>
          </el-table-column>
          <el-table-column :label="t('page.llmConfigs.calibration.colItemStatus')" width="90">
            <template #default="{ row }">
              <el-tag size="small" :type="itemStatusType(row.status)">{{ itemStatusLabel(row.status) }}</el-tag>
            </template>
          </el-table-column>
          <template #empty>{{ t("page.llmConfigs.calibration.emptyItems") }}</template>
        </el-table>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.llm-configs-page {
  max-width: 1080px;
  margin: 0 auto;
}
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
.field-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.6;
}
.var-chip {
  display: inline-block;
  margin-right: 6px;
  padding: 0 4px;
  font-size: 11px;
  background: #f5f7fa;
  border-radius: 4px;
}
.version-tag {
  margin-left: 8px;
}
.json-input :deep(textarea) {
  font-family: monospace;
  font-size: 12px;
}
.save-error {
  margin-top: 12px;
}
.test-row {
  display: flex;
  gap: 12px;
}
.test-field {
  flex: 1;
}
.test-result {
  margin-top: 8px;
}
.test-reason {
  margin-top: 8px;
  padding: 8px 12px;
  font-size: 13px;
  color: #606266;
  background: #f5f7fa;
  border-radius: 4px;
  white-space: pre-wrap;
}
.calibration-card {
  margin-top: 16px;
}
.calibration-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.calibration-title {
  margin: 0;
  font-size: 16px;
}
.detail-desc {
  margin-bottom: 16px;
}
.kappa-warning {
  font-size: 12px;
  color: var(--el-color-warning);
  line-height: 1.4;
}
.calibration-alert {
  margin-bottom: 12px;
}
.per-grade-title {
  margin: 16px 0 8px;
  font-size: 14px;
  font-weight: 500;
}
.per-grade-table {
  width: 100%;
  margin-bottom: 16px;
}
.detail-table {
  width: 100%;
}
.wrong-grade {
  color: var(--el-color-danger);
  font-weight: 600;
}
:deep(.wrong-row) {
  background: #fef0f0;
}
:deep(.clickable-cell) {
  cursor: pointer;
  color: var(--el-color-primary);
}
</style>
