<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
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
  <el-dialog
    v-model="visible"
    :title="t('page.querySets.wizard.title')"
    width="680px"
    :close-on-click-modal="false"
  >
    <template v-if="phase === 'done'">
      <el-alert
        type="success"
        :title="t('page.querySets.wizard.success', { name: createdName })"
        show-icon
        :closable="false"
      />
    </template>

    <template v-else>
      <el-steps :active="step" align-center class="wizard-steps">
        <el-step v-for="title in stepTitles" :key="title" :title="title" />
      </el-steps>

      <el-alert v-if="stepError" type="error" :title="stepError" class="wizard-error" />

      <!-- Step 0: filters -->
      <el-form v-if="step === 0" label-position="top">
        <el-form-item :label="t('page.querySets.wizard.categoryLabel')">
          <el-input
            v-model="filters.category"
            :placeholder="t('page.querySets.wizard.categoryPlaceholder')"
          />
        </el-form-item>
        <el-form-item :label="t('page.querySets.wizard.queryTypeLabel')">
          <el-input
            v-model="filters.queryType"
            :placeholder="t('page.querySets.wizard.queryTypePlaceholder')"
          />
        </el-form-item>
      </el-form>

      <!-- Step 1: method (+ stratified mode/boundaries) -->
      <template v-else-if="step === 1">
        <el-form label-position="top">
          <el-form-item :label="t('page.querySets.wizard.methodLabel')">
            <el-radio-group v-model="method">
              <el-radio value="random">
                {{ t("page.querySets.wizard.methodRandom") }}
                <span class="method-hint">{{ t("page.querySets.wizard.methodRandomHint") }}</span>
              </el-radio>
              <el-radio value="stratified">
                {{ t("page.querySets.wizard.methodStratified") }}
                <span class="method-hint">{{ t("page.querySets.wizard.methodStratifiedHint") }}</span>
              </el-radio>
              <el-radio value="pps">
                {{ t("page.querySets.wizard.methodPps") }}
                <span class="method-hint">{{ t("page.querySets.wizard.methodPpsHint") }}</span>
              </el-radio>
            </el-radio-group>
          </el-form-item>

          <template v-if="method === 'stratified'">
            <el-form-item :label="t('page.querySets.wizard.strataModeLabel')">
              <el-radio-group v-model="strataMode">
                <el-radio value="auto_quantile">
                  {{ t("page.querySets.wizard.strataAuto") }}
                  <span class="method-hint">{{ t("page.querySets.wizard.strataAutoHint") }}</span>
                </el-radio>
                <el-radio value="manual">
                  {{ t("page.querySets.wizard.strataManual") }}
                  <span class="method-hint">{{ t("page.querySets.wizard.strataManualHint") }}</span>
                </el-radio>
              </el-radio-group>
            </el-form-item>

            <el-form-item
              v-if="strataMode === 'manual'"
              :label="t('page.querySets.wizard.boundariesLabel')"
            >
              <div class="boundaries">
                <div
                  v-for="(boundary, index) in manualBoundaries"
                  :key="index"
                  class="boundary-row"
                >
                  <el-input
                    v-model="boundary.key"
                    :placeholder="t('page.querySets.wizard.boundaryKeyPlaceholder')"
                    class="boundary-key"
                  />
                  <el-input-number
                    v-model="boundary.minFreq"
                    :min="0"
                    :placeholder="t('page.querySets.wizard.boundaryMinFreqPlaceholder')"
                    class="boundary-freq"
                  />
                  <el-button text type="danger" @click="removeBoundary(index)">
                    {{ t("page.querySets.wizard.removeBoundary") }}
                  </el-button>
                </div>
                <el-button text type="primary" @click="addBoundary">
                  + {{ t("page.querySets.wizard.addBoundary") }}
                </el-button>
              </div>
            </el-form-item>
          </template>
        </el-form>
      </template>

      <!-- Step 2: size / per-stratum quotas, previewed on entry -->
      <template v-else-if="step === 2">
        <el-form label-position="top">
          <el-form-item
            v-if="method !== 'stratified'"
            :label="t('page.querySets.wizard.sizeLabel')"
          >
            <el-input-number v-model="size" :min="1" :max="50000" :step="1" step-strictly />
          </el-form-item>
        </el-form>

        <el-alert v-if="previewError" type="error" :title="previewError" class="wizard-error" />
        <div v-else v-loading="previewLoading" class="preview-panel">
          <template v-if="previewStats">
            <el-descriptions :column="2" border class="preview-desc">
              <el-descriptions-item :label="t('page.querySets.wizard.frameSize')">
                {{ previewStats.frameSize }}
              </el-descriptions-item>
              <el-descriptions-item :label="t('page.querySets.wizard.estimatedSize')">
                {{ estimatedSize }}
              </el-descriptions-item>
            </el-descriptions>
            <el-alert
              v-if="method === 'pps' && previewStats.excludedNullFrequency > 0"
              type="info"
              :title="t('page.querySets.wizard.excludedNull', { count: previewStats.excludedNullFrequency })"
              class="preview-note"
              show-icon
              :closable="false"
            />
            <el-alert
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
              show-icon
              :closable="false"
            />

            <template v-if="method === 'stratified'">
              <div class="quota-header">
                <span class="quota-title">{{ t("page.querySets.wizard.quotaTitle") }}</span>
                <el-tooltip placement="top" :show-after="100" popper-class="quota-help-popper">
                  <template #content>
                    <div class="quota-help">
                      <div class="quota-help-title">{{ t("page.querySets.wizard.quotaHelpTitle") }}</div>
                      <div>{{ t("page.querySets.wizard.quotaHelpProportional") }}</div>
                      <div>{{ t("page.querySets.wizard.quotaHelpDiscovery") }}</div>
                      <div>{{ t("page.querySets.wizard.quotaHelpFloor") }}</div>
                    </div>
                  </template>
                  <span class="quota-help-trigger" aria-label="help">?</span>
                </el-tooltip>
                <el-button size="small" :loading="previewLoading" @click="runPreview">
                  {{ t("page.querySets.wizard.previewRefresh") }}
                </el-button>
              </div>
              <el-alert
                v-if="previewStale"
                type="warning"
                :title="t('page.querySets.wizard.previewStale')"
                class="preview-note"
                show-icon
                :closable="false"
              />
              <el-table :data="previewStats.strata" size="small">
                <el-table-column :label="t('page.querySets.wizard.colStratum')" min-width="120">
                  <template #default="{ row }">{{ stratumLabel(row.key) }}</template>
                </el-table-column>
                <el-table-column prop="population" :label="t('page.querySets.wizard.colPopulation')" width="120" />
                <el-table-column :label="t('page.querySets.wizard.colQuota')" width="180">
                  <template #default="{ row }">
                    <el-input-number
                      v-model="quota[row.key]"
                      :min="0"
                      :max="row.population"
                      :step="1"
                      step-strictly
                      size="small"
                      @change="onQuotaEdited"
                    />
                  </template>
                </el-table-column>
              </el-table>
            </template>
          </template>
          <el-alert
            v-else-if="method !== 'stratified' && !previewLoading"
            type="info"
            :title="t('page.querySets.wizard.previewPending')"
            show-icon
            :closable="false"
          />
        </div>
      </template>

      <!-- Step 3: seed -->
      <el-form v-else-if="step === 3" label-position="top">
        <el-form-item :label="t('page.querySets.wizard.seedLabel')">
          <div class="seed-row">
            <el-input-number
              v-model="seed"
              :min="0"
              :max="2 ** 31 - 1"
              :step="1"
              step-strictly
              class="seed-input"
            />
            <el-button @click="seed = generateSeed()">
              {{ t("page.querySets.wizard.regenerate") }}
            </el-button>
          </div>
          <div class="field-hint">{{ t("page.querySets.wizard.seedHint") }}</div>
        </el-form-item>
      </el-form>

      <!-- Step 4: confirm preview + name -->
      <template v-else>
        <el-alert v-if="confirmError" type="error" :title="confirmError" class="wizard-error" />
        <div v-loading="confirmLoading">
          <template v-if="confirmStats">
            <el-descriptions :column="2" border class="preview-desc">
              <el-descriptions-item :label="t('page.querySets.detail.spec.method')">
                {{ methodLabel(method) }}
              </el-descriptions-item>
              <el-descriptions-item :label="t('page.querySets.detail.spec.seed')">
                {{ seed }}
              </el-descriptions-item>
              <el-descriptions-item :label="t('page.querySets.wizard.frameSize')">
                {{ confirmStats.frameSize }}
              </el-descriptions-item>
              <el-descriptions-item :label="t('page.querySets.wizard.estimatedSize')">
                {{ confirmEstimatedSize }}
              </el-descriptions-item>
            </el-descriptions>
            <el-alert
              v-if="confirmEstimatedSize !== null && needsSizeWarning(confirmEstimatedSize)"
              type="warning"
              :title="t('page.querySets.wizard.largeSetWarning', { count: confirmEstimatedSize })"
              class="preview-note"
              show-icon
              :closable="false"
            />
            <el-table
              v-if="method === 'stratified'"
              :data="confirmStats.strata"
              size="small"
              class="confirm-strata"
            >
              <el-table-column :label="t('page.querySets.wizard.colStratum')" min-width="120">
                <template #default="{ row }">{{ stratumLabel(row.key) }}</template>
              </el-table-column>
              <el-table-column prop="population" :label="t('page.querySets.wizard.colPopulation')" width="120" />
              <el-table-column prop="quota" :label="t('page.querySets.wizard.colQuota')" width="120" />
            </el-table>
          </template>
        </div>

        <el-form label-position="top" class="name-form">
          <el-form-item :label="t('page.querySets.wizard.nameLabel')" required>
            <el-input
              v-model="name"
              :placeholder="t('page.querySets.wizard.namePlaceholder')"
              maxlength="200"
            />
          </el-form-item>
          <el-form-item :label="t('page.querySets.wizard.descriptionLabel')">
            <el-input
              v-model="description"
              type="textarea"
              :rows="2"
              :placeholder="t('page.querySets.wizard.descriptionPlaceholder')"
            />
          </el-form-item>
        </el-form>
        <el-alert v-if="submitError" type="error" :title="submitError" class="wizard-error" />
      </template>
    </template>

    <template #footer>
      <template v-if="phase === 'done'">
        <el-button type="primary" @click="goSets">
          {{ t("page.querySets.wizard.viewSets") }}
        </el-button>
        <el-button @click="visible = false">{{ t("page.querySets.wizard.close") }}</el-button>
      </template>
      <template v-else-if="step === 0">
        <el-button @click="visible = false">{{ t("page.querySets.wizard.cancel") }}</el-button>
        <el-button type="primary" @click="goNext">{{ t("page.querySets.wizard.next") }}</el-button>
      </template>
      <template v-else-if="step < 4">
        <el-button @click="goBack">{{ t("page.querySets.wizard.back") }}</el-button>
        <el-button type="primary" @click="goNext">{{ t("page.querySets.wizard.next") }}</el-button>
      </template>
      <template v-else>
        <el-button :disabled="submitting" @click="goBack">
          {{ t("page.querySets.wizard.back") }}
        </el-button>
        <el-button type="primary" :loading="submitting" :disabled="submitting" @click="onSubmit">
          {{ submitting ? t("page.querySets.wizard.submitting") : t("page.querySets.wizard.submit") }}
        </el-button>
      </template>
    </template>
  </el-dialog>
</template>

<style scoped>
.wizard-steps {
  margin-bottom: 24px;
}
.wizard-error {
  margin-bottom: 16px;
}
.method-hint {
  margin-left: 8px;
  font-size: 12px;
  color: #909399;
}
.boundaries {
  width: 100%;
}
.boundary-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.boundary-key {
  flex: 1;
}
.boundary-freq {
  width: 180px;
}
.preview-panel {
  min-height: 60px;
}
.preview-desc {
  margin-bottom: 12px;
}
.preview-note {
  margin-bottom: 12px;
}
.quota-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 0;
}
.quota-title {
  font-size: 13px;
  font-weight: 500;
}
.quota-help-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  /* quota-header 是 space-between 布局：把按钮顶回右侧，触发器贴着标题 */
  margin-right: auto;
  margin-left: 6px;
  border: 1px solid var(--el-text-color-secondary);
  border-radius: 50%;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1;
  cursor: help;
}
.seed-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.seed-input {
  width: 240px;
}
.field-hint {
  margin-top: 4px;
  font-size: 12px;
  color: #909399;
}
.confirm-strata {
  margin-bottom: 12px;
}
.name-form {
  margin-top: 16px;
}
</style>

<!-- tooltip 内容 teleport 到 body，scoped 样式够不到，popper 样式单独走全局块 -->
<style>
.quota-help-popper {
  max-width: 320px;
}
.quota-help-popper .quota-help {
  line-height: 1.7;
}
.quota-help-popper .quota-help-title {
  font-weight: 600;
  margin-bottom: 2px;
}
</style>
