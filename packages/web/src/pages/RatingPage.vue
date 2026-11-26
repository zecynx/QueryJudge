<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { reasonRequired, useRatingStore } from "../stores/rating";

const { t, te } = useI18n();
const store = useRatingStore();

/** Grade chosen for the current task; reset whenever a new task arrives. */
const selectedGrade = ref<number | null>(null);
const reason = ref("");
const imageFailed = ref(false);

const task = computed(() => store.task);
const levels = computed(() => task.value?.grading.levels ?? 0);
const gradeOptions = computed(() => Array.from({ length: levels.value }, (_, i) => i));
const attrs = computed(() => Object.entries(task.value?.product.attrs ?? {}));

/** Low grades need a reason; enforced locally before any request is sent. */
const reasonMissing = computed(
  () => selectedGrade.value !== null && reasonRequired(selectedGrade.value) && reason.value.trim() === "",
);
const canSubmit = computed(
  () =>
    task.value !== null &&
    selectedGrade.value !== null &&
    !reasonMissing.value &&
    !store.submitting,
);

/** Button copy covers the standard 4-level scale; other level counts fall
 * back to a generic label. */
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
      return t("page.rating.loadError");
    case "invalid_grade":
      return t("page.rating.error.invalidGrade");
    case "reason_required":
      return t("page.rating.error.reasonRequired");
    case "already_submitted":
      return t("page.rating.error.alreadySubmitted");
    case "submit_error":
      return t("page.rating.error.submit");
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
  if (!task.value || store.submitting) return;
  if (e.key === "Enter") {
    // Enter inside the reason field must not submit; Ctrl/Cmd+Enter does.
    if (isEditableTarget(e.target) && !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    void onSubmit();
    return;
  }
  if (isEditableTarget(e.target)) return;
  if (e.key >= "0" && e.key <= "3") {
    const grade = Number(e.key);
    if (grade < levels.value) selectGrade(grade);
  }
}

// A fresh task resets the grading form and the image fallback.
watch(task, () => {
  selectedGrade.value = null;
  reason.value = "";
  imageFailed.value = false;
});

onMounted(() => {
  window.addEventListener("keydown", onKeydown);
  void store.start();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="rating-page">
    <div class="rating-header">
      <h2 class="rating-title">{{ t("page.rating.title") }}</h2>
    </div>

    <el-card v-if="store.loading" class="rating-panel">
      <el-skeleton :rows="6" animated />
    </el-card>

    <template v-else-if="store.error === 'load_error'">
      <el-result icon="error" :title="t('page.rating.loadError')">
        <template #extra>
          <el-button type="primary" @click="store.start()">{{ t("page.rating.retry") }}</el-button>
        </template>
      </el-result>
    </template>

    <el-card v-else-if="!task" class="rating-panel">
      <el-empty>
        <template #description>
          <div class="rating-empty">
            <p class="rating-empty-title">{{ t("page.rating.empty") }}</p>
            <p class="rating-empty-hint">{{ t("page.rating.emptyHint") }}</p>
          </div>
        </template>
      </el-empty>
    </el-card>

    <template v-else>
      <el-card class="rating-panel query-panel">
        <div class="query-label">{{ t("page.rating.queryLabel") }}</div>
        <div class="query-text">{{ task.query.text }}</div>
      </el-card>

      <el-card class="rating-panel product-panel">
        <div class="product-layout">
          <div class="product-image-wrap">
            <img
              v-if="task.product.image_url && !imageFailed"
              class="product-image"
              :src="task.product.image_url"
              :alt="task.product.title || t('page.rating.product.imageAlt')"
              @error="imageFailed = true"
            />
            <div v-else class="product-image product-image-fallback">
              {{ t("page.rating.product.imageFailed") }}
            </div>
          </div>
          <div class="product-info">
            <div class="product-title">{{ task.product.title }}</div>
            <div class="product-row">
              <span class="product-label">{{ t("page.rating.product.category") }}</span>
              <span>{{ task.product.category ?? "—" }}</span>
            </div>
            <div class="product-row">
              <span class="product-label">{{ t("page.rating.product.price") }}</span>
              <span class="product-price">
                <template v-if="task.product.price !== null">¥{{ task.product.price }}</template>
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

      <el-card class="rating-panel">
        <el-alert
          v-if="store.error && store.error !== 'load_error'"
          type="error"
          :title="errorText"
          class="rating-error"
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
        <div class="grade-hint">{{ t("page.rating.gradeHint") }}</div>

        <template v-if="selectedGrade !== null && reasonRequired(selectedGrade)">
          <div class="reason-label">{{ t("page.rating.reasonLabel") }}</div>
          <el-input
            v-model="reason"
            type="textarea"
            :rows="3"
            :placeholder="t('page.rating.reasonPlaceholder')"
          />
          <div v-if="reasonMissing || store.error === 'reason_required'" class="reason-error">
            {{ t("page.rating.reasonRequired") }}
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
            {{ store.submitting ? t("page.rating.submitting") : t("page.rating.submit") }}
          </el-button>
        </div>
      </el-card>
    </template>
  </div>
</template>

<style scoped>
.rating-page {
  max-width: 860px;
  margin: 0 auto;
}
.rating-header {
  margin-bottom: 12px;
}
.rating-title {
  margin: 0;
  font-size: 20px;
}
.rating-panel {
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
.rating-error {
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
.rating-empty-title {
  margin: 0;
  font-size: 16px;
  color: #606266;
}
.rating-empty-hint {
  margin: 4px 0 0;
  font-size: 13px;
  color: #909399;
}
</style>
