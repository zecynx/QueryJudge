<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { reasonRequired } from "../stores/rating";

/** Product snapshot shown next to the query. `null` means the snapshot is
 * missing (possible for golden/exam tasks); a placeholder is shown. */
export interface GradingProduct {
  title: string;
  category: string | null;
  image_url: string | null;
  price: number | null;
  attrs: Record<string, unknown> | null;
}

const { t, te } = useI18n();

const props = defineProps<{
  /** Identity of the graded item (e.g. assignment id); changing it resets
   * the form. */
  taskKey: string;
  queryText: string;
  product: GradingProduct | null;
  levels: number;
  submitting: boolean;
  /** When true, low grades (< 2) must carry a reason before submit. */
  requireReason: boolean;
  /** Already-localized error text; empty string hides the alert. */
  errorText: string;
  submitLabel: string;
  submittingLabel: string;
  reasonLabel: string;
  reasonPlaceholder: string;
}>();

const emit = defineEmits<{
  submit: [grade: number, reason: string];
}>();

/** Grade chosen for the current item; reset whenever taskKey changes. */
const selectedGrade = ref<number | null>(null);
const reason = ref("");
const imageFailed = ref(false);

const gradeOptions = computed(() => Array.from({ length: props.levels }, (_, i) => i));
const attrs = computed(() => Object.entries(props.product?.attrs ?? {}));

/** Highest selectable grade for the keyboard hint; falls back to the
 *  conventional 4-level scale when a caller has no levels data. */
const gradeHintMax = computed(() => Math.max((props.levels || 4) - 1, 0));

/** Local interception of the low-grade-reason rule; the request is never
 * sent without a reason when one is required. */
const reasonMissing = computed(
  () =>
    props.requireReason &&
    selectedGrade.value !== null &&
    reasonRequired(selectedGrade.value) &&
    reason.value.trim() === "",
);
const canSubmit = computed(
  () => selectedGrade.value !== null && !reasonMissing.value && !props.submitting,
);

/** Grade copy lives in the rating namespace (page.rating.grade*) so every
 * grading surface shares one wording; non-4-level scales fall back to a
 * generic label. */
function gradeLabel(grade: number): string {
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

function selectGrade(grade: number): void {
  if (props.submitting) return;
  selectedGrade.value = grade;
}

function onSubmit(): void {
  if (!canSubmit.value || selectedGrade.value === null) return;
  emit("submit", selectedGrade.value, reason.value);
}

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
  if (props.submitting) return;
  if (e.key === "Enter") {
    // Enter inside the reason field must not submit; Ctrl/Cmd+Enter does.
    if (isEditableTarget(e.target) && !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    onSubmit();
    return;
  }
  if (isEditableTarget(e.target)) return;
  if (e.key >= "0" && e.key <= "9") {
    const grade = Number(e.key);
    if (grade < props.levels) selectGrade(grade);
  }
}

// A fresh item resets the grading form and the image fallback.
watch(
  () => props.taskKey,
  () => {
    selectedGrade.value = null;
    reason.value = "";
    imageFailed.value = false;
  },
);

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <el-card class="grading-panel query-panel">
    <div class="query-label">{{ t("page.rating.queryLabel") }}</div>
    <div class="query-text">{{ queryText }}</div>
  </el-card>

  <el-card class="grading-panel product-panel">
    <div v-if="product" class="product-layout">
      <div class="product-image-wrap">
        <img
          v-if="product.image_url && !imageFailed"
          class="product-image"
          :src="product.image_url"
          :alt="product.title || t('page.rating.product.imageAlt')"
          @error="imageFailed = true"
        />
        <div v-else class="product-image product-image-fallback">
          {{ t("page.rating.product.imageFailed") }}
        </div>
      </div>
      <div class="product-info">
        <div class="product-title">{{ product.title }}</div>
        <div class="product-row">
          <span class="product-label">{{ t("page.rating.product.category") }}</span>
          <span>{{ product.category ?? "—" }}</span>
        </div>
        <div class="product-row">
          <span class="product-label">{{ t("page.rating.product.price") }}</span>
          <span class="product-price">
            <template v-if="product.price !== null">¥{{ product.price }}</template>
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
    <div v-else class="product-missing">{{ t("page.rating.product.missing") }}</div>
  </el-card>

  <el-card class="grading-panel">
    <el-alert
      v-if="errorText"
      type="error"
      :title="errorText"
      class="grading-error"
      show-icon
      :closable="false"
    />
    <div class="grade-buttons">
      <el-button
        v-for="grade in gradeOptions"
        :key="grade"
        size="large"
        class="grade-button"
        :class="[`grade-button--${grade}`, { 'is-selected': selectedGrade === grade }]"
        @click="selectGrade(grade)"
      >
        {{ gradeLabel(grade) }}
      </el-button>
    </div>
    <div class="grade-hint">{{ t("page.rating.gradeHint", { max: gradeHintMax }) }}</div>

    <template v-if="selectedGrade !== null && reasonRequired(selectedGrade)">
      <div class="reason-label">{{ reasonLabel }}</div>
      <el-input
        v-model="reason"
        type="textarea"
        :rows="3"
        :placeholder="reasonPlaceholder"
      />
      <div v-if="reasonMissing" class="reason-error">
        {{ t("page.rating.reasonRequired") }}
      </div>
    </template>

    <div class="submit-row">
      <el-button
        type="primary"
        size="large"
        :disabled="!canSubmit"
        :loading="submitting"
        class="submit-button"
        @click="onSubmit"
      >
        {{ submitting ? submittingLabel : submitLabel }}
      </el-button>
    </div>
  </el-card>
</template>

<style scoped>
.grading-panel {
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
.product-missing {
  padding: 24px 0;
  text-align: center;
  color: #909399;
  font-size: 14px;
}
.grading-error {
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
/* Grade scale colors: the only saturated elements on the desk — color
 * always encodes relevance. Unselected = grade-tinted outline; selected =
 * solid grade fill. */
.grade-button--0 {
  border-color: color-mix(in srgb, var(--grade-0) 55%, #fff);
}
.grade-button--1 {
  border-color: color-mix(in srgb, var(--grade-1) 55%, #fff);
}
.grade-button--2 {
  border-color: color-mix(in srgb, var(--grade-2) 55%, #fff);
}
.grade-button--3 {
  border-color: color-mix(in srgb, var(--grade-3) 55%, #fff);
}
.grade-button--0.is-selected {
  background: var(--grade-0);
  border-color: var(--grade-0);
  color: #fff;
}
.grade-button--1.is-selected {
  background: var(--grade-1);
  border-color: var(--grade-1);
  color: #fff;
}
.grade-button--2.is-selected {
  background: var(--grade-2);
  border-color: var(--grade-2);
  color: #fff;
}
.grade-button--3.is-selected {
  background: var(--grade-3);
  border-color: var(--grade-3);
  color: #fff;
}
.grade-button:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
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
</style>
