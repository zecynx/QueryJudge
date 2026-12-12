<script setup lang="ts">
import type { FormInstance, FormRules } from "../ui";
import { toast } from "../ui";
import { computed, onMounted, onUnmounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import { useIsPhone } from "../composables/useMediaQuery";
import {
  AppButton,
  AppDialog,
  AppSkeleton,
  DataTable,
  EmptyState,
  ErrorState,
  MetricTile,
  PageHeader,
  SectionHeader,
  StatusBadge,
} from "../ui";
import { gateLabel as rosterGateLabel, latestRunByConfig } from "../utils/llmRoster";

const { t } = useI18n();
const isPhone = useIsPhone();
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

function goGolden(): void {
  void router.push(`/projects/${projectId}/golden`);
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
    toast.error(t("page.llmConfigs.toggleError"));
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
      toast.error(t("page.llmConfigs.deleteInUse"));
    } else {
      toast.error(t("page.llmConfigs.deleteError"));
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
    toast.success(t("page.llmConfigs.calibrateStarted", { total: res.total }));
    await loadRuns(true);
  } catch (err) {
    if (err instanceof ApiError && err.code === "calibration_running") {
      toast.warning(t("page.llmConfigs.calibrateRunning"));
    } else if (err instanceof ApiError && err.code === "llm_disabled") {
      toast.warning(t("page.llmConfigs.calibrateDisabled"));
    } else if (err instanceof ApiError && err.code === "no_golden_tasks") {
      toast.error(t("page.llmConfigs.calibrateNoGolden"));
    } else if (err instanceof ApiError && err.code === "queue_not_configured") {
      toast.error(t("page.llmConfigs.calibrateQueueMissing"));
    } else {
      toast.error(t("page.llmConfigs.calibrateError"));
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

// --- Roster ---

/** The newest usable calibration run per config; only done runs that match the
 *  config's current model + prompt version can drive the roster gate. */
const latestRuns = computed(() => latestRunByConfig(runs.value, items.value));

function latestRunFor(config: LlmConfig): CalibrationRun | undefined {
  return latestRuns.value[config.id];
}

function rosterGate(config: LlmConfig): string {
  return rosterGateLabel(latestRunFor(config));
}

function rosterGateTone(config: LlmConfig): "success" | "danger" | "neutral" {
  const label = rosterGateLabel(latestRunFor(config));
  if (label === "通过") return "success";
  if (label === "未通过") return "danger";
  return "neutral";
}

function rosterGatePassed(config: LlmConfig): boolean {
  return rosterGateLabel(latestRunFor(config)) === "通过";
}

function rosterCalibrationDate(config: LlmConfig): string {
  const run = latestRunFor(config);
  if (!run) return t("page.llmConfigs.roster.noCalibration");
  return t("page.llmConfigs.roster.lastCalibration", {
    date: formatDate(run.created_at),
  });
}

function runStatusTone(status: string): "success" | "warning" | "neutral" {
  if (status === "done") return "success";
  if (status === "running") return "warning";
  return "neutral";
}

/** Keep the original raw run available inside DataTable cell slots. */
function runOf(row: Record<string, unknown>): CalibrationRun {
  return row.__run as CalibrationRun;
}

const calibrationColumns = computed(() => [
  {
    key: "config_name",
    label: t("page.llmConfigs.calibration.colConfig"),
    minWidth: 120,
    mobile: { primary: true },
  },
  {
    key: "model",
    label: t("page.llmConfigs.calibration.colModel"),
    minWidth: 140,
    mobile: { order: 10 },
  },
  {
    key: "status",
    label: t("page.llmConfigs.calibration.colStatus"),
    width: 96,
    mobile: { order: 60 },
  },
  {
    key: "accuracy",
    label: t("page.llmConfigs.calibration.colAccuracy"),
    width: 88,
    mono: true,
    mobile: { order: 20 },
  },
  {
    key: "kappa",
    label: t("page.llmConfigs.calibration.colKappa"),
    width: 96,
    mono: true,
    mobile: { order: 30 },
  },
  {
    key: "ece",
    label: t("page.llmConfigs.calibration.colEce"),
    width: 80,
    mono: true,
    mobile: { order: 40 },
  },
  {
    key: "gate",
    label: t("page.llmConfigs.calibration.colGate"),
    width: 96,
    mobile: { order: 50 },
  },
  {
    key: "created_at",
    label: t("page.llmConfigs.calibration.colCreatedAt"),
    width: 152,
    mono: true,
    mobile: { order: 70 },
  },
  {
    key: "detail",
    label: t("page.llmConfigs.colActions"),
    width: 80,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const calibrationRows = computed<Record<string, unknown>[]>(() =>
  runs.value.map((run) => ({
    ...run,
    accuracy: formatAccuracy(run.accuracy),
    kappa: formatKappa(run.kappa),
    ece: formatEce(run.ece),
    gate: confidenceGateLabel(run),
    created_at: formatDate(run.created_at),
    __run: run,
  })),
);

/** Confidence gate rendering: 1 usable, 0 auto-disabled, null no data. */
function confidenceGateLabel(run: CalibrationRun): string {
  if (run.confidence_gate === 1) return t("page.llmConfigs.calibration.gateAvailable");
  if (run.confidence_gate === 0) return t("page.llmConfigs.calibration.gateDisabled");
  return t("page.llmConfigs.calibration.gateUnavailable");
}

function confidenceGateTone(run: CalibrationRun): "success" | "danger" | "neutral" {
  if (run.confidence_gate === 1) return "success";
  if (run.confidence_gate === 0) return "danger";
  return "neutral";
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
  <div class="llm-configs-page qj-page qj-page--wide">
    <PageHeader
      :title="t('page.llmConfigs.title')"
      :subtitle="t('page.llmConfigs.subtitle')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openCreate">
          {{ t("page.llmConfigs.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <section class="roster-section">
      <SectionHeader
        :title="t('page.llmConfigs.roster.title')"
        :description="t('page.llmConfigs.roster.description')"
      >
        <template #actions>
          <span v-if="items.length > 0" class="roster-count">
            {{ t("page.llmConfigs.roster.count", { count: items.length }) }}
          </span>
        </template>
      </SectionHeader>

      <AppSkeleton v-if="loading" :rows="3" />
      <ErrorState v-else-if="loadError" :title="loadError" @retry="load" />
      <EmptyState
        v-else-if="items.length === 0"
        :title="t('page.llmConfigs.empty.title')"
        :description="t('page.llmConfigs.empty.description')"
      >
        <template #actions>
          <AppButton variant="primary" size="md" @click="openCreate">
            {{ t("page.llmConfigs.empty.create") }}
          </AppButton>
          <AppButton variant="secondary" size="md" @click="goGolden">
            {{ t("page.llmConfigs.empty.golden") }}
          </AppButton>
        </template>
      </EmptyState>

      <div v-else class="roster-grid">
        <article
          v-for="config in items"
          :key="config.id"
          class="roster-card"
          :class="{ 'roster-card--disabled': !config.enabled }"
        >
          <div class="roster-card__head">
            <div class="roster-card__identity">
              <h3 class="roster-card__name">{{ config.name }}</h3>
              <div class="roster-card__badges">
                <StatusBadge
                  :label="config.enabled ? t('page.llmConfigs.enabled') : t('page.llmConfigs.disabled')"
                  :tone="config.enabled ? 'success' : 'neutral'"
                />
                <StatusBadge :label="providerLabel(config.provider)" tone="accent" />
                <span class="roster-card__version">v{{ config.prompt_version }}</span>
              </div>
            </div>
            <div class="roster-card__gate">
              <span class="roster-card__gate-label">
                {{ t("page.llmConfigs.roster.gate") }}
              </span>
              <StatusBadge :label="rosterGate(config)" :tone="rosterGateTone(config)" />
              <span v-if="!rosterGatePassed(config)" class="roster-card__gate-hint">
                {{ t("page.llmConfigs.roster.gateHint") }}
              </span>
            </div>
          </div>

          <p class="roster-card__model">{{ config.model }}</p>

          <div class="roster-card__metrics">
            <MetricTile
              :label="t('page.llmConfigs.roster.accuracy')"
              :value="formatAccuracy(latestRunFor(config)?.accuracy ?? null)"
            />
            <MetricTile
              :label="t('page.llmConfigs.roster.kappa')"
              :value="formatKappa(latestRunFor(config)?.kappa ?? null)"
            />
            <MetricTile
              :label="t('page.llmConfigs.roster.ece')"
              :value="formatEce(latestRunFor(config)?.ece ?? null)"
            />
          </div>

          <p class="roster-card__calibration">{{ rosterCalibrationDate(config) }}</p>

          <div class="roster-card__actions">
            <AppButton
              variant="secondary"
              size="sm"
              :loading="calibratingId === config.id"
              :disabled="!config.enabled || calibratingId !== null"
              @click="startCalibration(config)"
            >
              {{ t("page.llmConfigs.calibrate") }}
            </AppButton>
            <AppButton variant="secondary" size="sm" @click="openTest(config)">
              {{ t("page.llmConfigs.test") }}
            </AppButton>
            <AppButton
              variant="ghost"
              size="sm"
              :loading="togglingId === config.id"
              :disabled="togglingId !== null"
              @click="toggleEnabled(config, !config.enabled)"
            >
              {{
                config.enabled
                  ? t("page.llmConfigs.toggleDisable")
                  : t("page.llmConfigs.toggleEnable")
              }}
            </AppButton>
            <AppButton variant="ghost" size="sm" @click="openEdit(config)">
              {{ t("page.llmConfigs.edit") }}
            </AppButton>
          </div>

          <div class="roster-card__footer">
            <el-popconfirm
              :title="t('page.llmConfigs.deleteConfirm', { name: config.name })"
              @confirm="remove(config)"
            >
              <template #reference>
                <AppButton
                  variant="ghost"
                  size="sm"
                  :loading="deletingId === config.id"
                  class="roster-card__delete"
                >
                  {{ t("page.llmConfigs.delete") }}
                </AppButton>
              </template>
            </el-popconfirm>
            <span class="roster-card__updated">
              {{
                t("page.llmConfigs.roster.updated", {
                  date: formatDate(config.updated_at),
                })
              }}
            </span>
          </div>
        </article>
      </div>
    </section>

    <section class="calibration-section">
      <SectionHeader
        :title="t('page.llmConfigs.calibration.title')"
        :description="t('page.llmConfigs.calibration.description')"
      >
        <template #actions>
          <AppButton
            variant="ghost"
            size="sm"
            :loading="runsLoading"
            @click="loadRuns()"
          >
            {{ t("page.llmConfigs.calibration.refresh") }}
          </AppButton>
        </template>
      </SectionHeader>

      <ErrorState v-if="runsError" :title="runsError" @retry="loadRuns()" />
      <DataTable
        :columns="calibrationColumns"
        :rows="calibrationRows"
        :loading="runsLoading"
        :empty-text="t('page.llmConfigs.calibration.empty')"
      >
        <template #cell-config_name="{ row }">
          <button
            v-if="runOf(row)"
            type="button"
            class="link-button"
            @click="openRunDetail(runOf(row))"
          >
            {{ runOf(row).config_name }}
          </button>
        </template>
        <template #cell-status="{ row }">
          <StatusBadge
            v-if="runOf(row)"
            :label="runStatusLabel(runOf(row).status)"
            :tone="runStatusTone(runOf(row).status)"
          />
        </template>
        <template #cell-kappa="{ row }">
          <template v-if="runOf(row)">
            <span :class="{ 'wrong-grade': isKappaBreached(runOf(row)) }">
              {{ String(row.kappa) }}
            </span>
            <div v-if="isKappaBreached(runOf(row))" class="kappa-warning">
              {{
                t("page.llmConfigs.calibration.kappaBreached", {
                  threshold: kappaThreshold.toFixed(2),
                })
              }}
            </div>
          </template>
        </template>
        <template #cell-gate="{ row }">
          <StatusBadge
            v-if="runOf(row)"
            :label="String(row.gate)"
            :tone="confidenceGateTone(runOf(row))"
          />
        </template>
        <template #cell-detail="{ row }">
          <AppButton
            v-if="runOf(row)"
            variant="ghost"
            size="sm"
            @click="openRunDetail(runOf(row))"
          >
            {{ t("page.llmConfigs.detail") }}
          </AppButton>
        </template>
      </DataTable>
    </section>

    <!-- Create / edit dialog -->
    <AppDialog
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
    </AppDialog>

    <!-- Test dialog: one live annotation through the saved config. -->
    <AppDialog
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
    </AppDialog>

    <!-- Calibration run detail: per-item expected vs LLM grade, wrong rows
         highlighted. -->
    <AppDialog
      v-model="detailVisible"
      :title="t('page.llmConfigs.calibration.detailTitle')"
      width="860px"
      :close-on-click-modal="false"
    >
      <template v-if="detailRun">
        <el-descriptions :column="isPhone ? 1 : 3" border class="detail-desc">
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
            <StatusBadge
              :label="confidenceGateLabel(detailRun)"
              :tone="confidenceGateTone(detailRun)"
            />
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
          <div class="qj-scroll-x">
            <el-table :data="detailPerGrade" class="per-grade-table">
              <el-table-column prop="grade" :label="t('page.llmConfigs.calibration.colGrade')" width="90" />
              <el-table-column prop="total" :label="t('page.llmConfigs.calibration.colTotal')" width="90" />
              <el-table-column prop="correct" :label="t('page.llmConfigs.calibration.colCorrect')" width="90" />
              <el-table-column :label="t('page.llmConfigs.calibration.colAccuracy')" width="110">
                <template #default="{ row }">{{ formatAccuracy(row.accuracy) }}</template>
              </el-table-column>
            </el-table>
          </div>
        </template>

        <el-alert v-if="detailError" type="error" :title="detailError" class="page-error" :closable="false" />
        <div v-loading="detailLoading" class="qj-scroll-x calibration-detail-scroll">
          <el-table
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
        </div>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.roster-section,
.calibration-section {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
}
.roster-count {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.roster-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: var(--space-3);
}
.roster-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  box-shadow: var(--shadow-card);
  transition: border-color var(--motion);
}
.roster-card:hover {
  border-color: var(--line-strong);
}
.roster-card--disabled {
  opacity: 0.78;
}
.roster-card__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-3);
}
.roster-card__identity {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}
.roster-card__name {
  margin: 0;
  overflow: hidden;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.roster-card__badges {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
}
.roster-card__version {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}
.roster-card__gate {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  flex-shrink: 0;
  gap: var(--space-1);
}
.roster-card__gate-label {
  color: var(--text-faint);
  font-size: 10px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}
.roster-card__gate-hint {
  max-width: 180px;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
  text-align: right;
}
.roster-card__model {
  margin: 0;
  overflow: hidden;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.roster-card__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--space-2);
}
.roster-card__calibration {
  margin: 0;
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.5;
}
.roster-card__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-2);
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}
.roster-card__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
}
.roster-card__delete {
  padding-left: 0;
  color: var(--text-faint);
}
.roster-card__delete:hover {
  color: var(--danger);
}
.roster-card__updated {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  text-align: right;
}
.link-button {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.link-button:hover {
  text-decoration: underline;
}
.link-button:focus-visible {
  outline: 1px solid var(--focus);
  outline-offset: 2px;
}
.page-error {
  margin-bottom: 16px;
}
.field-hint {
  font-size: 12px;
  color: var(--text-muted);
  line-height: 1.6;
}
.var-chip {
  display: inline-block;
  margin-right: 6px;
  padding: 0 4px;
  font-size: 11px;
  color: var(--text-muted);
  background: var(--surface-hover);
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
  color: var(--text-muted);
  background: var(--surface-hover);
  border-radius: 4px;
  white-space: pre-wrap;
}
.detail-desc {
  margin-bottom: 16px;
}
.kappa-warning {
  font-size: 12px;
  color: var(--warning);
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
  color: var(--danger);
  font-weight: 600;
}
:deep(.wrong-row) {
  background: color-mix(in srgb, var(--danger) 12%, transparent);
}

@media (max-width: 959px) {
  .roster-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 639px) {
  .roster-card__head {
    flex-direction: column;
  }
  .roster-card__gate {
    align-items: flex-start;
  }
  .roster-card__metrics {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .per-grade-table {
    min-width: 380px;
  }
  .detail-table {
    min-width: 720px;
  }
}
</style>
