<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { useArbitrationStore } from "../stores/arbitration";

const { t, te } = useI18n();
const route = useRoute();
const store = useArbitrationStore();

/** Grade chosen for the current case; reset whenever a new case arrives. */
const selectedGrade = ref<number | null>(null);
const reason = ref("");
const imageFailed = ref(false);

const currentCase = computed(() => store.case);
const projectId = computed(() => route.params.id as string);
const levels = computed(() => currentCase.value?.grading.levels ?? 0);
const gradeOptions = computed(() => Array.from({ length: levels.value }, (_, i) => i));
/** Highest selectable grade for the keyboard hint; falls back to the
 *  conventional 4-level scale when the case carries no levels data. */
const gradeHintMax = computed(() => Math.max((levels.value || 4) - 1, 0));
const attrs = computed(() => Object.entries(currentCase.value?.product.attrs ?? {}));
const judgments = computed(() => currentCase.value?.judgments ?? []);

/** Arbitration overrides are always auditable: the reason is mandatory for
 * every grade, not just low ones. */
const reasonMissing = computed(
  () => selectedGrade.value !== null && reason.value.trim() === "",
);
const canSubmit = computed(
  () =>
    currentCase.value !== null &&
    selectedGrade.value !== null &&
    !reasonMissing.value &&
    !store.submitting,
);

/** Grade copy reuses the rating workbench's locale keys so both pages can
 * never drift apart. Non-4-level scales fall back to a generic label. */
function gradeLabel(grade: number): string {
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

function selectGrade(grade: number): void {
  if (store.submitting) return;
  selectedGrade.value = grade;
  if (store.error === "reason_required") store.clearError();
}

async function onSubmit(): Promise<void> {
  if (!canSubmit.value || selectedGrade.value === null) return;
  await store.submit(selectedGrade.value, reason.value);
}

/** Map the store's error code onto its locale key. */
const errorText = computed(() => {
  switch (store.error) {
    case "load_error":
      return t("page.arbitration.loadError");
    case "invalid_grade":
      return t("page.arbitration.error.invalidGrade");
    case "reason_required":
      return t("page.arbitration.error.reasonRequired");
    case "not_arbitration":
      return t("page.arbitration.error.notArbitration");
    case "forbidden":
      return t("page.arbitration.error.forbidden");
    case "submit_error":
      return t("page.arbitration.error.submit");
    default:
      return "";
  }
});

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function onKeydown(e: KeyboardEvent): void {
  if (!currentCase.value || store.submitting) return;
  if (e.key === "Enter") {
    // Enter inside the reason field must not submit; Ctrl/Cmd+Enter does.
    if (isEditableTarget(e.target) && !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    void onSubmit();
    return;
  }
  if (isEditableTarget(e.target)) return;
  if (e.key >= "0" && e.key <= "9") {
    const grade = Number(e.key);
    if (grade < levels.value) selectGrade(grade);
  }
}

// A fresh case resets the verdict form and the image fallback.
watch(currentCase, () => {
  selectedGrade.value = null;
  reason.value = "";
  imageFailed.value = false;
});

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  void store.start(projectId.value);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
watch(projectId, (id) => {
  if (id) void store.start(id);
});
</script>

<template>
  <div class="arbitration-page">
    <div class="arbitration-header">
      <h2 class="arbitration-title">{{ t("page.arbitration.title") }}</h2>
      <el-tag type="info" effect="plain">{{ t("page.arbitration.blindTag") }}</el-tag>
    </div>

    <el-card v-if="store.loading" class="arbitration-panel">
      <el-skeleton :rows="6" animated />
    </el-card>

    <template v-else-if="store.error === 'load_error'">
      <el-result icon="error" :title="t('page.arbitration.loadError')">
        <template #extra>
          <el-button type="primary" @click="store.start(projectId)">{{ t("page.arbitration.retry") }}</el-button>
        </template>
      </el-result>
    </template>

    <el-card v-else-if="!currentCase" class="arbitration-panel">
      <el-empty>
        <template #description>
          <div class="arbitration-empty">
            <p class="arbitration-empty-title">{{ t("page.arbitration.empty") }}</p>
            <p class="arbitration-empty-hint">{{ t("page.arbitration.emptyHint") }}</p>
          </div>
        </template>
      </el-empty>
    </el-card>

    <template v-else>
      <el-card class="arbitration-panel query-panel">
        <div class="query-label">{{ t("page.arbitration.queryLabel") }}</div>
        <div class="query-text">{{ currentCase.query.text }}</div>
      </el-card>

      <el-card class="arbitration-panel product-panel">
        <div class="product-layout">
          <div class="product-image-wrap">
            <img
              v-if="currentCase.product.image_url && !imageFailed"
              class="product-image"
              :src="currentCase.product.image_url"
              :alt="currentCase.product.title || t('page.rating.product.imageAlt')"
              @error="imageFailed = true"
            />
            <div v-else class="product-image product-image-fallback">
              {{ t("page.rating.product.imageFailed") }}
            </div>
          </div>
          <div class="product-info">
            <div class="product-title">{{ currentCase.product.title }}</div>
            <div class="product-row">
              <span class="product-label">{{ t("page.rating.product.category") }}</span>
              <span>{{ currentCase.product.category ?? "—" }}</span>
            </div>
            <div class="product-row">
              <span class="product-label">{{ t("page.rating.product.price") }}</span>
              <span class="product-price">
                <template v-if="currentCase.product.price !== null">¥{{ currentCase.product.price }}</template>
                <template v-else>{{ t("page.rating.product.noPrice") }}</template>
              </span>
            </div>
            <div v-if="attrs.length > 0" class="product-attrs">
              <div class="product-label">{{ t("page.rating.product.attrs") }}</div>
              <div v-for="[key, value] in attrs" :key="key" class="product-row">
                <span class="product-label">{{ key }}</span>
                <span>{{ String(value) }}</span>
              </div>
            </div>
          </div>
        </div>
      </el-card>

      <div class="judgments-title">{{ t("page.arbitration.judgmentsTitle") }}</div>
      <div class="judgments-grid">
        <el-card v-for="judgment in judgments" :key="judgment.label" class="judgment-card">
          <div class="judgment-head">
            <span class="judgment-label">{{ judgment.label }}</span>
            <el-tag :type="judgment.grade >= 2 ? 'success' : 'danger'" effect="light">
              {{ gradeLabel(judgment.grade) }}
            </el-tag>
          </div>
          <div class="judgment-reason">
            <template v-if="judgment.reason">{{ judgment.reason }}</template>
            <template v-else>
              <span class="judgment-no-reason">{{ t("page.arbitration.noReason") }}</span>
            </template>
          </div>
        </el-card>
      </div>

      <el-card class="arbitration-panel">
        <el-alert
          v-if="store.error && store.error !== 'load_error'"
          type="error"
          :title="errorText"
          class="arbitration-error"
          show-icon
          :closable="false"
        />
        <div class="grade-buttons">
          <el-button
            v-for="grade in gradeOptions"
            :key="grade"
            size="large"
            :type="selectedGrade === grade ? 'primary' : 'default'"
            class="grade-button"
            @click="selectGrade(grade)"
          >
            {{ gradeLabel(grade) }}
          </el-button>
        </div>
        <div class="grade-hint">{{ t("page.arbitration.gradeHint", { max: gradeHintMax }) }}</div>

        <template v-if="selectedGrade !== null">
          <div class="reason-label">{{ t("page.arbitration.reasonLabel") }}</div>
          <el-input
            v-model="reason"
            type="textarea"
            :rows="3"
            :placeholder="t('page.arbitration.reasonPlaceholder')"
          />
          <div v-if="reasonMissing || store.error === 'reason_required'" class="reason-error">
            {{ t("page.arbitration.reasonRequired") }}
          </div>
        </template>

        <div class="submit-row">
          <el-button
            type="primary"
            size="large"
            :disabled="!canSubmit"
            :loading="store.submitting"
            class="submit-button"
            @click="onSubmit"
          >
            {{ store.submitting ? t("page.arbitration.submitting") : t("page.arbitration.submit") }}
          </el-button>
        </div>
      </el-card>
    </template>
  </div>
</template>

<style scoped>
.arbitration-page {
  max-width: 860px;
  margin: 0 auto;
}
.arbitration-header {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}
.arbitration-title {
  margin: 0;
  font-size: 20px;
}
.arbitration-panel {
  margin-bottom: 16px;
}
.query-label,
.product-label,
.reason-label {
  font-size: 13px;
  color: #909399;
}
.query-label {
  margin-bottom: 4px;
}
.query-text {
  font-size: 22px;
  font-weight: 600;
  line-height: 1.5;
  word-break: break-all;
}
.product-layout {
  display: flex;
  gap: 20px;
}
.product-image-wrap {
  flex: 0 0 200px;
}
.product-image {
  width: 200px;
  height: 200px;
  object-fit: contain;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  background: #fafafa;
}
.product-image-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: #c0c4cc;
  font-size: 13px;
}
.product-info {
  flex: 1;
  min-width: 0;
}
.product-title {
  font-size: 16px;
  font-weight: 600;
  margin-bottom: 12px;
  word-break: break-all;
}
.product-row {
  display: flex;
  gap: 8px;
  margin-bottom: 6px;
  font-size: 14px;
  word-break: break-all;
}
.product-label {
  flex: 0 0 auto;
  min-width: 36px;
}
.product-price {
  font-weight: 600;
}
.product-attrs {
  margin-top: 8px;
}
.judgments-title {
  margin: 4px 0 10px;
  font-size: 14px;
  font-weight: 600;
  color: #606266;
}
.judgments-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  margin-bottom: 16px;
}
.judgment-card :deep(.el-card__body) {
  padding: 16px;
}
.judgment-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.judgment-label {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--el-color-primary-light-8);
  color: var(--el-color-primary);
  font-weight: 600;
}
.judgment-reason {
  font-size: 14px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
}
.judgment-no-reason {
  color: #909399;
}
.arbitration-error {
  margin-bottom: 12px;
}
.grade-buttons {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
}
.grade-button {
  flex: 1;
  min-width: 120px;
}
.grade-hint {
  margin-top: 8px;
  font-size: 12px;
  color: #909399;
}
.reason-label {
  margin: 16px 0 6px;
}
.reason-error {
  margin-top: 4px;
  font-size: 12px;
  color: #f56c6c;
}
.submit-row {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}
.submit-button {
  min-width: 160px;
}
.arbitration-empty-title {
  margin: 0;
  font-size: 16px;
  color: #606266;
}
.arbitration-empty-hint {
  margin: 4px 0 0;
  font-size: 13px;
  color: #909399;
}
</style>
