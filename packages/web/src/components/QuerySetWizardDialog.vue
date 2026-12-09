<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppInput,
  AppNumberInput,
  AppSkeleton,
  AppTextarea,
  DataTable,
  SectionHeader,
} from "../ui";
import {
  buildSpec,
  needsSizeWarning,
  type WizardState,
} from "../utils/querySetWizard";

const { t } = useI18n();
const router = useRouter();

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  /** Emitted once a set has been created so the parent can react (the
   * wizard itself shows the success screen with a link to the list). */
  created: [];
}>();

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

/** The preview endpoint passes the sampling core's DrawStats through
 * untranslated, so `stats` contents stay camelCase while `estimated_size`
 * is snake_case — the mixed casing is intentional (worker query-sets.ts),
 * mirror it exactly. */
interface PreviewStats {
  frameSize: number;
  excludedNullFrequency: number;
  strata: { key: string; population: number; quota: number }[];
  boundaries?: { key: string; minFreq: number }[];
}

// Wizard steps (pinned): 0 filters → 1 method (stratified also picks
// auto/manual + boundaries) → 2 quotas (preview on entry) → 3 seed →
// 4 preview-confirm + name + submit.
const step = ref(0);
const stepError = ref("");
const phase = ref<"form" | "done">("form");

const filters = reactive({ category: "", queryType: "" });
const method = ref<"random" | "stratified" | "pps">("random");
const strataMode = ref<"auto_quantile" | "manual">("auto_quantile");
const manualBoundaries = ref<{ key: string; minFreq: number | undefined }[]>([]);
const size = ref<number | undefined>(undefined);
const quota = reactive<Record<string, number>>({});
// Initialized eagerly so an already-open dialog (mounted with modelValue
// true) still has a valid seed; reset() regenerates it on every open.
const seed = ref<number | undefined>(generateSeed());
const name = ref("");
const description = ref("");

// Step-2 preview state.
const previewStats = ref<PreviewStats | null>(null);
const estimatedSize = ref<number | null>(null);
const previewLoading = ref(false);
const previewError = ref("");
const previewStale = ref(false);

// Step-4 confirm state (preview of the exact spec that will be posted).
const confirmStats = ref<PreviewStats | null>(null);
const confirmEstimatedSize = ref<number | null>(null);
const confirmLoading = ref(false);
const confirmError = ref("");

const submitting = ref(false);
const submitError = ref("");
const createdName = ref("");

const stepTitles = computed(() => [
  t("page.querySets.wizard.stepFilters"),
  t("page.querySets.wizard.stepMethod"),
  t("page.querySets.wizard.stepQuota"),
  t("page.querySets.wizard.stepSeed"),
  t("page.querySets.wizard.stepConfirm"),
]);

const methodOptions = computed(() => [
  {
    value: "random" as const,
    label: t("page.querySets.wizard.methodRandom"),
    hint: t("page.querySets.wizard.methodRandomHint"),
  },
  {
    value: "stratified" as const,
    label: t("page.querySets.wizard.methodStratified"),
    hint: t("page.querySets.wizard.methodStratifiedHint"),
  },
  {
    value: "pps" as const,
    label: t("page.querySets.wizard.methodPps"),
    hint: t("page.querySets.wizard.methodPpsHint"),
  },
]);

const strataModeOptions = computed(() => [
  {
    value: "auto_quantile" as const,
    label: t("page.querySets.wizard.strataAuto"),
    hint: t("page.querySets.wizard.strataAutoHint"),
  },
  {
    value: "manual" as const,
    label: t("page.querySets.wizard.strataManual"),
    hint: t("page.querySets.wizard.strataManualHint"),
  },
]);

const previewColumns = computed(() => [
  { key: "stratum", label: t("page.querySets.wizard.colStratum"), minWidth: 120 },
  { key: "population", label: t("page.querySets.wizard.colPopulation"), width: 120 },
  { key: "quota", label: t("page.querySets.wizard.colQuota"), width: 180 },
]);

const confirmColumns = computed(() => [
  { key: "stratum", label: t("page.querySets.wizard.colStratum"), minWidth: 120 },
  { key: "population", label: t("page.querySets.wizard.colPopulation"), width: 120 },
  { key: "quota", label: t("page.querySets.wizard.colQuota"), width: 120 },
]);

const previewRows = computed<Record<string, unknown>[]>(() =>
  (previewStats.value?.strata ?? []).map((stratum) => ({ ...stratum })),
);

const confirmRows = computed<Record<string, unknown>[]>(() =>
  (confirmStats.value?.strata ?? []).map((stratum) => ({ ...stratum })),
);

function generateSeed(): number {
  return Math.floor(Math.random() * 2 ** 31);
}

function reset(): void {
  step.value = 0;
  stepError.value = "";
  phase.value = "form";
  filters.category = "";
  filters.queryType = "";
  method.value = "random";
  strataMode.value = "auto_quantile";
  manualBoundaries.value = [];
  size.value = undefined;
  for (const key of Object.keys(quota)) delete quota[key];
  seed.value = generateSeed();
  name.value = "";
  description.value = "";
  previewStats.value = null;
  estimatedSize.value = null;
  previewLoading.value = false;
  previewError.value = "";
  previewStale.value = false;
  confirmStats.value = null;
  confirmEstimatedSize.value = null;
  confirmLoading.value = false;
  confirmError.value = "";
  submitting.value = false;
  submitError.value = "";
  createdName.value = "";
}

watch(visible, (open) => {
  if (open) reset();
});

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "quota_exceeds_population":
        return t("page.querySets.wizard.error.quotaExceedsPopulation");
      case "empty_frame":
        return t("page.querySets.wizard.error.emptyFrame");
      case "invalid_spec":
        return t("page.querySets.wizard.error.invalidSpec");
      case "set_too_large":
        return t("page.querySets.wizard.error.setTooLarge");
      default:
        break;
    }
  }
  return t("page.querySets.wizard.error.generic");
}

/** Maps the wizard's form state onto Task 8's WizardState for buildSpec.
 * Boundary keys are trimmed here — the same normalization validBoundaries()
 * applies for the preview spec — so the previewed and the created spec
 * never drift apart on whitespace-padded keys (server 400s untrimmed). */
function wizardState(): WizardState {
  return {
    method: method.value,
    category: filters.category,
    queryType: filters.queryType,
    size: size.value,
    strataMode: strataMode.value,
    manualBoundaries: manualBoundaries.value.map((b) => ({
      key: b.key.trim(),
      minFreq: b.minFreq ?? Number.NaN,
    })),
    quota: { ...quota },
    seed: seed.value ?? Number.NaN,
  };
}

function validBoundaries(): { key: string; minFreq: number }[] {
  return manualBoundaries.value
    .filter(
      (b) =>
        b.key.trim() !== "" &&
        typeof b.minFreq === "number" &&
        Number.isFinite(b.minFreq) &&
        b.minFreq >= 0,
    )
    .map((b) => ({ key: b.key.trim(), minFreq: b.minFreq as number }));
}

function hasValidBoundaries(): boolean {
  const valid = validBoundaries();
  if (valid.length === 0 || valid.length !== manualBoundaries.value.length) return false;
  return new Set(valid.map((b) => b.key)).size === valid.length;
}

/** Builds the snake_case preview spec from the current form state, or null
 * when the state cannot produce a meaningful preview yet (random/pps
 * without a valid size; manual stratified without complete boundaries). */
function buildPreviewSpec(): Record<string, unknown> | null {
  const specFilters: Record<string, string> = {};
  if (filters.category.trim() !== "") specFilters.category = filters.category.trim();
  if (filters.queryType.trim() !== "") specFilters.query_type = filters.queryType.trim();
  const withFilters = (spec: Record<string, unknown>): Record<string, unknown> => {
    if (Object.keys(specFilters).length > 0) spec.filters = specFilters;
    return spec;
  };

  if (method.value === "stratified") {
    const strata: Record<string, unknown> = { mode: strataMode.value, quota: { ...quota } };
    if (strataMode.value === "manual") {
      const boundaries = validBoundaries();
      if (boundaries.length === 0) return null;
      strata.boundaries = boundaries.map((b) => ({ key: b.key, min_freq: b.minFreq }));
    }
    return withFilters({ method: "stratified", seed: seed.value ?? 0, strata });
  }

  if (
    typeof size.value !== "number" ||
    !Number.isInteger(size.value) ||
    size.value < 1 ||
    size.value > 50000
  ) {
    return null;
  }
  return withFilters({ method: method.value, size: size.value, seed: seed.value ?? 0 });
}

/** Step-2 preview: shows frame size / per-stratum populations so quotas can
 * be set against real numbers. Also seeds quota keys for newly seen strata. */
async function runPreview(): Promise<void> {
  const spec = buildPreviewSpec();
  if (!spec) {
    previewStats.value = null;
    estimatedSize.value = null;
    return;
  }
  previewLoading.value = true;
  previewError.value = "";
  try {
    const res = await api<{ stats: PreviewStats; estimated_size: number }>(
      `/api/projects/${props.projectId}/query-sets/preview`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spec }),
      },
    );
    previewStats.value = res.stats;
    estimatedSize.value = res.estimated_size;
    previewStale.value = false;
    if (method.value === "stratified") {
      for (const stratum of res.stats.strata) {
        if (!(stratum.key in quota)) quota[stratum.key] = 0;
      }
    }
  } catch (err) {
    previewStats.value = null;
    estimatedSize.value = null;
    previewError.value = errorText(err);
  } finally {
    previewLoading.value = false;
  }
}

// Random/pps: the size input lives on the quota step, so preview fires as
// soon as a valid size is entered (stratified previews on step entry).
watch(size, () => {
  if (step.value === 2 && method.value !== "stratified") void runPreview();
});

function onQuotaEdited(): void {
  if (previewStats.value) previewStale.value = true;
}

function onQuotaUpdate(key: string, value: number | undefined): void {
  quota[key] = value ?? 0;
  onQuotaEdited();
}

function stratumLabel(key: string): string {
  if (key === "unknown") return t("page.querySets.detail.stratumUnknown");
  if (key === "head") return t("page.querySets.detail.stratumHead");
  if (key === "mid") return t("page.querySets.detail.stratumMid");
  if (key === "tail") return t("page.querySets.detail.stratumTail");
  return key;
}

function methodLabel(value: string): string {
  if (value === "stratified") return t("page.querySets.methodStratified");
  if (value === "pps") return t("page.querySets.methodPps");
  return t("page.querySets.methodRandom");
}

function addBoundary(): void {
  manualBoundaries.value.push({ key: "", minFreq: undefined });
}

function removeBoundary(index: number): void {
  manualBoundaries.value.splice(index, 1);
}

function goBack(): void {
  stepError.value = "";
  step.value -= 1;
}

function goNext(): void {
  stepError.value = "";
  if (step.value === 1) {
    if (method.value === "stratified" && strataMode.value === "manual" && !hasValidBoundaries()) {
      stepError.value = t("page.querySets.wizard.boundariesIncomplete");
      return;
    }
    step.value = 2;
    void runPreview();
    return;
  }
  if (step.value === 2 || step.value === 3) {
    // buildSpec owns the pinned Chinese validation messages (Task 8).
    const res = buildSpec(wizardState());
    if (!res.ok) {
      stepError.value = res.errors.join("；");
      return;
    }
    if (step.value === 2) {
      step.value = 3;
      return;
    }
    step.value = 4;
    void runFinalPreview(res.spec);
    return;
  }
  step.value += 1;
}

/** Step-4 confirm preview: runs the exact spec buildSpec produced (the same
 * object the create POST sends verbatim). */
async function runFinalPreview(spec: Record<string, unknown>): Promise<void> {
  confirmLoading.value = true;
  confirmError.value = "";
  try {
    const res = await api<{ stats: PreviewStats; estimated_size: number }>(
      `/api/projects/${props.projectId}/query-sets/preview`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ spec }),
      },
    );
    confirmStats.value = res.stats;
    confirmEstimatedSize.value = res.estimated_size;
  } catch (err) {
    confirmStats.value = null;
    confirmEstimatedSize.value = null;
    confirmError.value = errorText(err);
  } finally {
    confirmLoading.value = false;
  }
}

async function onSubmit(): Promise<void> {
  submitError.value = "";
  if (name.value.trim() === "") {
    submitError.value = t("page.querySets.wizard.nameRequired");
    return;
  }
  // The create POST sends buildSpec's output verbatim (never the preview's).
  const res = buildSpec(wizardState());
  if (!res.ok) {
    submitError.value = res.errors.join("；");
    return;
  }
  submitting.value = true;
  try {
    const body: Record<string, unknown> = { name: name.value.trim(), spec: res.spec };
    if (description.value.trim() !== "") body.description = description.value.trim();
    const created = await api<{ set: { id: string; name: string } }>(
      `/api/projects/${props.projectId}/query-sets`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    createdName.value = created.set.name;
    phase.value = "done";
    emit("created");
  } catch (err) {
    submitError.value = errorText(err);
  } finally {
    submitting.value = false;
  }
}

function goSets(): void {
  visible.value = false;
  void router.push(`/projects/${props.projectId}/query-sets`);
}
</script>

<template>
  <AppDialog
    v-model="visible"
    :title="t('page.querySets.wizard.title')"
    width="680px"
    :close-on-click-modal="false"
  >
    <template v-if="phase === 'done'">
      <AppAlert
        type="success"
        :title="t('page.querySets.wizard.success', { name: createdName })"
        :closable="false"
      />
    </template>

    <template v-else>
      <ol class="wizard-steps" :aria-label="t('page.querySets.wizard.title')">
        <li
          v-for="(title, index) in stepTitles"
          :key="title"
          class="wizard-step"
          :class="{ 'is-active': index === step, 'is-done': index < step }"
          :aria-current="index === step ? 'step' : undefined"
        >
          <span class="wizard-step__index">{{ index + 1 }}</span>
          <span class="wizard-step__label">{{ title }}</span>
        </li>
      </ol>

      <AppAlert
        v-if="stepError"
        type="error"
        :title="stepError"
        class="wizard-error"
        :closable="false"
      />

      <!-- Step 0: filters -->
      <AppForm v-if="step === 0" :model="filters" label-position="top">
        <AppFormItem :label="t('page.querySets.wizard.categoryLabel')">
          <AppInput
            v-model="filters.category"
            :placeholder="t('page.querySets.wizard.categoryPlaceholder')"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.querySets.wizard.queryTypeLabel')">
          <AppInput
            v-model="filters.queryType"
            :placeholder="t('page.querySets.wizard.queryTypePlaceholder')"
          />
        </AppFormItem>
      </AppForm>

      <!-- Step 1: method (+ stratified mode/boundaries) -->
      <template v-else-if="step === 1">
        <fieldset class="option-group">
          <legend class="field-label">{{ t("page.querySets.wizard.methodLabel") }}</legend>
          <div class="option-grid">
            <label
              v-for="option in methodOptions"
              :key="option.value"
              class="option"
              :class="{ 'is-selected': method === option.value }"
            >
              <input
                v-model="method"
                class="option__input"
                type="radio"
                name="query-set-method"
                :value="option.value"
              />
              <span class="option__marker" aria-hidden="true"></span>
              <span class="option__body">
                <span class="option__title">{{ option.label }}</span>
                <span class="option__hint">{{ option.hint }}</span>
              </span>
            </label>
          </div>
        </fieldset>

        <template v-if="method === 'stratified'">
          <fieldset class="option-group">
            <legend class="field-label">
              {{ t("page.querySets.wizard.strataModeLabel") }}
            </legend>
            <div class="option-grid">
              <label
                v-for="option in strataModeOptions"
                :key="option.value"
                class="option"
                :class="{ 'is-selected': strataMode === option.value }"
              >
                <input
                  v-model="strataMode"
                  class="option__input"
                  type="radio"
                  name="query-set-strata-mode"
                  :value="option.value"
                />
                <span class="option__marker" aria-hidden="true"></span>
                <span class="option__body">
                  <span class="option__title">{{ option.label }}</span>
                  <span class="option__hint">{{ option.hint }}</span>
                </span>
              </label>
            </div>
          </fieldset>

          <div v-if="strataMode === 'manual'" class="field">
            <span class="field-label">{{ t("page.querySets.wizard.boundariesLabel") }}</span>
            <div class="boundaries">
              <div
                v-for="(boundary, index) in manualBoundaries"
                :key="index"
                class="boundary-row"
              >
                <AppInput
                  v-model="boundary.key"
                  :placeholder="t('page.querySets.wizard.boundaryKeyPlaceholder')"
                  class="boundary-key"
                />
                <AppNumberInput
                  v-model="boundary.minFreq"
                  :min="0"
                  :placeholder="t('page.querySets.wizard.boundaryMinFreqPlaceholder')"
                  class="boundary-freq"
                />
                <AppButton variant="ghost" size="sm" @click="removeBoundary(index)">
                  {{ t("page.querySets.wizard.removeBoundary") }}
                </AppButton>
              </div>
              <AppButton variant="ghost" size="sm" @click="addBoundary">
                + {{ t("page.querySets.wizard.addBoundary") }}
              </AppButton>
            </div>
          </div>
        </template>
      </template>

      <!-- Step 2: size / per-stratum quotas, previewed on entry -->
      <template v-else-if="step === 2">
        <AppForm v-if="method !== 'stratified'" :model="{ size: size ?? 0 }" label-position="top">
          <AppFormItem :label="t('page.querySets.wizard.sizeLabel')">
            <AppNumberInput
              v-model="size"
              :min="1"
              :max="50000"
              :step="1"
              step-strictly
              class="size-input"
            />
          </AppFormItem>
        </AppForm>

        <AppAlert
          v-if="previewError"
          type="error"
          :title="previewError"
          class="wizard-error"
          :closable="false"
        />
        <div v-else class="preview-panel" :aria-busy="previewLoading">
          <AppSkeleton v-if="previewLoading" :rows="3" />
          <template v-else-if="previewStats">
            <dl class="meta-grid">
              <div class="meta-item">
                <dt>{{ t("page.querySets.wizard.frameSize") }}</dt>
                <dd>{{ previewStats.frameSize }}</dd>
              </div>
              <div class="meta-item">
                <dt>{{ t("page.querySets.wizard.estimatedSize") }}</dt>
                <dd>{{ estimatedSize }}</dd>
              </div>
            </dl>
            <AppAlert
              v-if="method === 'pps' && previewStats.excludedNullFrequency > 0"
              type="info"
              :title="
                t('page.querySets.wizard.excludedNull', {
                  count: previewStats.excludedNullFrequency,
                })
              "
              class="preview-note"
              :closable="false"
            />
            <AppAlert
              v-if="
                method === 'stratified' &&
                (previewStats.strata.find((s) => s.key === 'unknown')?.population ?? 0) > 0
              "
              type="info"
              :title="
                t('page.querySets.wizard.unknownHint', {
                  count: previewStats.strata.find((s) => s.key === 'unknown')?.population,
                })
              "
              class="preview-note"
              :closable="false"
            />

            <template v-if="method === 'stratified'">
              <SectionHeader :title="t('page.querySets.wizard.quotaTitle')">
                <template #actions>
                  <span class="quota-help">
                    <button
                      type="button"
                      class="quota-help-trigger"
                      aria-label="help"
                    >
                      ?
                    </button>
                    <span class="quota-help-popover" role="tooltip">
                      <span class="quota-help-title">
                        {{ t("page.querySets.wizard.quotaHelpTitle") }}
                      </span>
                      <span>{{ t("page.querySets.wizard.quotaHelpProportional") }}</span>
                      <span>{{ t("page.querySets.wizard.quotaHelpDiscovery") }}</span>
                      <span>{{ t("page.querySets.wizard.quotaHelpFloor") }}</span>
                    </span>
                  </span>
                  <AppButton
                    variant="secondary"
                    size="sm"
                    :loading="previewLoading"
                    @click="runPreview"
                  >
                    {{ t("page.querySets.wizard.previewRefresh") }}
                  </AppButton>
                </template>
              </SectionHeader>
              <AppAlert
                v-if="previewStale"
                type="warning"
                :title="t('page.querySets.wizard.previewStale')"
                class="preview-note"
                :closable="false"
              />
              <DataTable :columns="previewColumns" :rows="previewRows">
                <template #cell-stratum="{ row }">
                  {{ stratumLabel(String(row.key)) }}
                </template>
                <template #cell-quota="{ row }">
                  <AppNumberInput
                    :model-value="quota[String(row.key)] ?? 0"
                    :min="0"
                    :max="Number(row.population)"
                    :step="1"
                    step-strictly
                    size="small"
                    @update:model-value="onQuotaUpdate(String(row.key), $event)"
                  />
                </template>
              </DataTable>
            </template>
          </template>
          <AppAlert
            v-else-if="method !== 'stratified' && !previewLoading"
            type="info"
            :title="t('page.querySets.wizard.previewPending')"
            :closable="false"
          />
        </div>
      </template>

      <!-- Step 3: seed -->
      <AppForm
        v-else-if="step === 3"
        :model="{ seed: seed ?? 0 }"
        label-position="top"
      >
        <AppFormItem :label="t('page.querySets.wizard.seedLabel')">
          <div class="seed-row">
            <AppNumberInput
              v-model="seed"
              :min="0"
              :max="2 ** 31 - 1"
              :step="1"
              step-strictly
              class="seed-input"
            />
            <AppButton variant="secondary" @click="seed = generateSeed()">
              {{ t("page.querySets.wizard.regenerate") }}
            </AppButton>
          </div>
          <div class="field-hint">{{ t("page.querySets.wizard.seedHint") }}</div>
        </AppFormItem>
      </AppForm>

      <!-- Step 4: confirm preview + name -->
      <template v-else>
        <AppAlert
          v-if="confirmError"
          type="error"
          :title="confirmError"
          class="wizard-error"
          :closable="false"
        />
        <AppSkeleton v-if="confirmLoading" :rows="3" />
        <template v-else-if="confirmStats">
          <dl class="meta-grid">
            <div class="meta-item">
              <dt>{{ t("page.querySets.detail.spec.method") }}</dt>
              <dd>{{ methodLabel(method) }}</dd>
            </div>
            <div class="meta-item">
              <dt>{{ t("page.querySets.detail.spec.seed") }}</dt>
              <dd>{{ seed }}</dd>
            </div>
            <div class="meta-item">
              <dt>{{ t("page.querySets.wizard.frameSize") }}</dt>
              <dd>{{ confirmStats.frameSize }}</dd>
            </div>
            <div class="meta-item">
              <dt>{{ t("page.querySets.wizard.estimatedSize") }}</dt>
              <dd>{{ confirmEstimatedSize }}</dd>
            </div>
          </dl>
          <AppAlert
            v-if="confirmEstimatedSize !== null && needsSizeWarning(confirmEstimatedSize)"
            type="warning"
            :title="
              t('page.querySets.wizard.largeSetWarning', {
                count: confirmEstimatedSize,
              })
            "
            class="preview-note"
            :closable="false"
          />
          <DataTable
            v-if="method === 'stratified'"
            :columns="confirmColumns"
            :rows="confirmRows"
            class="confirm-strata"
          >
            <template #cell-stratum="{ row }">
              {{ stratumLabel(String(row.key)) }}
            </template>
          </DataTable>
        </template>

        <AppForm
          :model="{ name, description }"
          label-position="top"
          class="name-form"
        >
          <AppFormItem :label="t('page.querySets.wizard.nameLabel')" required>
            <AppInput
              v-model="name"
              :placeholder="t('page.querySets.wizard.namePlaceholder')"
              :maxlength="200"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.querySets.wizard.descriptionLabel')">
            <AppTextarea
              v-model="description"
              :rows="2"
              :placeholder="t('page.querySets.wizard.descriptionPlaceholder')"
            />
          </AppFormItem>
        </AppForm>
        <AppAlert
          v-if="submitError"
          type="error"
          :title="submitError"
          class="wizard-error"
          :closable="false"
        />
      </template>
    </template>

    <template #footer>
      <template v-if="phase === 'done'">
        <AppButton variant="primary" @click="goSets">
          {{ t("page.querySets.wizard.viewSets") }}
        </AppButton>
        <AppButton variant="secondary" @click="visible = false">
          {{ t("page.querySets.wizard.close") }}
        </AppButton>
      </template>
      <template v-else-if="step === 0">
        <AppButton variant="secondary" @click="visible = false">
          {{ t("page.querySets.wizard.cancel") }}
        </AppButton>
        <AppButton variant="primary" @click="goNext">
          {{ t("page.querySets.wizard.next") }}
        </AppButton>
      </template>
      <template v-else-if="step < 4">
        <AppButton variant="secondary" @click="goBack">
          {{ t("page.querySets.wizard.back") }}
        </AppButton>
        <AppButton variant="primary" @click="goNext">
          {{ t("page.querySets.wizard.next") }}
        </AppButton>
      </template>
      <template v-else>
        <AppButton variant="secondary" :disabled="submitting" @click="goBack">
          {{ t("page.querySets.wizard.back") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="submitting"
          :disabled="submitting"
          @click="onSubmit"
        >
          {{
            submitting
              ? t("page.querySets.wizard.submitting")
              : t("page.querySets.wizard.submit")
          }}
        </AppButton>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.wizard-steps {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-2);
  margin: 0 0 var(--space-6);
  padding: 0;
  list-style: none;
}

.wizard-step {
  display: flex;
  align-items: center;
  flex: 1 1 0;
  gap: var(--space-2);
  min-width: 96px;
  padding-bottom: var(--space-2);
  border-bottom: 2px solid var(--line);
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.4;
}

.wizard-step.is-active {
  border-bottom-color: var(--accent);
  color: var(--text);
}

.wizard-step.is-done {
  border-bottom-color: var(--line-strong);
  color: var(--text-muted);
}

.wizard-step__label {
  min-width: 0;
  overflow-wrap: anywhere;
}

.wizard-step__index {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  border: 1px solid currentColor;
  font-family: var(--font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.wizard-error {
  margin-bottom: var(--space-4);
}

.field {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin-bottom: var(--space-4);
}

.field-label {
  padding: 0;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

.option-group {
  margin: 0 0 var(--space-4);
  padding: 0;
  border: 0;
}

.option-group .field-label {
  margin-bottom: var(--space-2);
}

.option-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
  gap: var(--space-2);
}

.option {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: var(--space-2);
  padding: var(--space-3);
  border: 1px solid var(--line);
  background: var(--surface);
  cursor: pointer;
  transition:
    border-color var(--motion),
    background-color var(--motion);
}

.option:hover {
  border-color: var(--line-strong);
  background: var(--surface-hover);
}

.option.is-selected {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.option:focus-within {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.option__input {
  position: absolute;
  width: 1px;
  height: 1px;
  opacity: 0;
  pointer-events: none;
}

.option__marker {
  flex-shrink: 0;
  width: 12px;
  height: 12px;
  margin-top: 2px;
  border: 1px solid var(--line-strong);
  background: transparent;
}

.option.is-selected .option__marker {
  border-color: var(--accent);
  background: var(--accent);
  box-shadow: inset 0 0 0 3px var(--surface);
}

.option__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.option__title {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
}

.option__hint {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.boundaries {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  width: 100%;
}

.boundary-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}

.boundary-key {
  flex: 1;
}

.boundary-freq {
  width: 180px;
}

.size-input {
  width: 220px;
}

.preview-panel {
  min-height: 60px;
}

.meta-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  margin: 0 0 var(--space-3);
  padding: 0;
  border: 1px solid var(--line);
  background: var(--line);
}

.meta-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  background: var(--surface);
}

.meta-item dt {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.meta-item dd {
  margin: 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 14px;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
}

.preview-note {
  margin-bottom: var(--space-3);
}

.quota-help {
  position: relative;
  display: inline-flex;
}

.quota-help-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 1px solid var(--line-strong);
  background: transparent;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1;
  cursor: help;
}

.quota-help-trigger:hover,
.quota-help-trigger:focus-visible {
  border-color: var(--accent);
  color: var(--accent);
  outline: none;
}

.quota-help-popover {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 2px;
  width: min(320px, calc(100vw - 48px));
  padding: var(--space-3);
  border: 1px solid var(--line-strong);
  background: var(--surface-raised);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
  opacity: 0;
  visibility: hidden;
  transition:
    opacity var(--motion),
    visibility var(--motion);
}

.quota-help:hover .quota-help-popover,
.quota-help:focus-within .quota-help-popover {
  opacity: 1;
  visibility: visible;
}

.quota-help-title {
  color: var(--text);
  font-weight: 600;
}

.seed-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.seed-input {
  width: 240px;
}

.field-hint {
  margin-top: var(--space-1);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
}

.confirm-strata {
  margin-bottom: var(--space-3);
}

.name-form {
  margin-top: var(--space-4);
}

@media (max-width: 639px) {
  .wizard-steps {
    margin-bottom: var(--space-4);
  }

  .wizard-step {
    flex: 1 1 40%;
  }

  .meta-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .boundary-row {
    align-items: stretch;
    flex-direction: column;
  }

  .boundary-freq,
  .seed-input,
  .size-input {
    width: 100%;
  }
}
</style>
