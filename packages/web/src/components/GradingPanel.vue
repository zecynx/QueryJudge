<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { reasonRequired } from "../stores/rating";
import { AppButton, GradeScale, QueryProductCard } from "../ui";

/** Product snapshot shown next to the query. `null` means the snapshot is
 * missing (possible for golden/exam tasks); a placeholder is shown. */
export interface GradingProduct {
  title: string;
  category: string | null;
  image_url: string | null;
  price: number | null;
  attrs: Record<string, unknown> | null;
}

const { t } = useI18n();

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

// A fresh item resets the grading form.
watch(
  () => props.taskKey,
  () => {
    selectedGrade.value = null;
    reason.value = "";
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
  <div class="grading-workspace">
    <div class="grading-workspace__card">
      <QueryProductCard :query-text="queryText" :product="product" />
    </div>

    <section class="grading-panel">
    <el-alert
      v-if="errorText"
      type="error"
      :title="errorText"
      class="grading-error"
      show-icon
      :closable="false"
    />

    <div class="grade-grid">
      <GradeScale
        v-model="selectedGrade"
        :levels="levels"
        :disabled="submitting"
      />
    </div>
    <div class="grade-hint">{{ t("page.rating.gradeHint", { max: gradeHintMax }) }}</div>

    <template v-if="selectedGrade !== null && reasonRequired(selectedGrade)">
      <label class="reason-label" for="grading-reason">{{ reasonLabel }}</label>
      <el-input
        id="grading-reason"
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
      <AppButton
        class="submit-button"
        variant="primary"
        :disabled="!canSubmit"
        :loading="submitting"
        @click="onSubmit"
      >
        {{ submitting ? submittingLabel : submitLabel }}
      </AppButton>
    </div>
    </section>
  </div>
</template>

<style scoped>
.grading-workspace {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(320px, 0.85fr);
  gap: var(--space-4);
  align-items: start;
}

.grading-workspace__card {
  min-width: 0;
}

.grading-panel {
  position: sticky;
  top: var(--space-6);
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

@media (max-width: 959px) {
  .grading-workspace {
    grid-template-columns: minmax(0, 1fr);
  }

  .grading-panel {
    position: static;
  }
}

.grading-error {
  margin-bottom: var(--space-3);
}

.grade-hint {
  margin-top: var(--space-2);
  color: var(--text-faint);
  font-size: 12px;
}

.reason-label {
  display: block;
  margin: var(--space-4) 0 var(--space-2);
  color: var(--text-muted);
  font-size: 13px;
}

.reason-error {
  margin-top: var(--space-1);
  color: var(--danger);
  font-size: 12px;
}

.submit-row {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--space-6);
}

.submit-button {
  min-width: 160px;
}

@media (max-width: 639px) {
  .submit-row {
    position: sticky;
    bottom: 0;
    z-index: 2;
    background: var(--bg);
    border-top: 1px solid var(--line);
    padding: var(--space-3) 0 max(var(--space-2), env(safe-area-inset-bottom));
    margin-top: var(--space-4);
  }

  .submit-button {
    width: 100%;
    min-width: 0;
  }
}
</style>
