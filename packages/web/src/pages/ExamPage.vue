<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import GradingPanel, { type GradingProduct } from "../components/GradingPanel.vue";
import {
  AppAlert,
  AppButton,
  AppProgress,
  AppSkeleton,
  AppTag,
  EmptyState,
  ErrorState,
  PageHeader,
  toast,
} from "../ui";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

interface ExamQuestion {
  assignment_id: string;
  query: { text: string };
  product: GradingProduct | null;
}

interface ExamResult {
  score: number;
  passed: boolean;
  total: number;
  correct: number;
}

interface NextResponse {
  question: ExamQuestion | null;
  result: ExamResult | null;
}

interface Project {
  id: string;
  gradingConfig: Record<string, unknown>;
  qcConfig: Record<string, unknown>;
}

/** Mirrors the backend parseLevels default. */
function parseLevels(config: Record<string, unknown>): number {
  const levels = config.levels;
  return typeof levels === "number" && Number.isInteger(levels) && levels > 0 ? levels : 4;
}

/** Mirrors the backend parseExamConfig defaults (30 questions, 0.85 pass). */
function parseExamConfig(config: Record<string, unknown>): {
  examSize: number;
  passScore: number;
} {
  const size = config.examSize;
  const pass = config.examPassScore;
  return {
    examSize: typeof size === "number" && Number.isInteger(size) && size > 0 ? size : 30,
    passScore: typeof pass === "number" && pass >= 0 && pass <= 1 ? pass : 0.85,
  };
}

type Phase = "loading" | "intro" | "question" | "result" | "pool_empty" | "load_error";

const phase = ref<Phase>("loading");
const levels = ref(4);
const examSize = ref(30);
const passPercent = ref(85);

const question = ref<ExamQuestion | null>(null);
const result = ref<ExamResult | null>(null);
/** Total questions of the current batch (from the idempotent exam/start). */
const total = ref(0);
/** Questions answered in this page session; a refresh restarts the counter
 * (the backend serves only unanswered questions, so grading stays correct —
 * the displayed position simply restarts). */
const answered = ref(0);

const starting = ref(false);
const submitting = ref(false);
const actionError = ref("");

const currentIndex = computed(() => Math.min(answered.value + 1, Math.max(total.value, 1)));
const progressPercent = computed(() =>
  total.value > 0 ? Math.round((answered.value / total.value) * 100) : 0,
);
const scorePercent = computed(() =>
  result.value ? Math.round(result.value.score * 100) : 0,
);

function post<T = unknown>(path: string, body?: unknown): Promise<T> {
  return api<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** Loads the next unanswered question (or the batch result) into state. */
async function loadNext(): Promise<void> {
  const next = await api<NextResponse>(`/api/projects/${projectId}/exam/next`);
  if (next.question) {
    question.value = next.question;
    phase.value = "question";
    return;
  }
  question.value = null;
  if (next.result) {
    result.value = next.result;
    phase.value = "result";
  } else {
    phase.value = "intro";
  }
}

/** Initial load: project config (levels / exam size / pass score) plus the
 * current exam state. Mounting never creates an exam — GET exam/next is
 * side-effect free, and the intro's explicit button calls exam/start. */
async function load(): Promise<void> {
  phase.value = "loading";
  actionError.value = "";
  try {
    const [project, next] = await Promise.all([
      api<Project>(`/api/projects/${projectId}`),
      api<NextResponse>(`/api/projects/${projectId}/exam/next`),
    ]);
    levels.value = parseLevels(project.gradingConfig);
    const examConfig = parseExamConfig(project.qcConfig);
    examSize.value = examConfig.examSize;
    passPercent.value = Math.round(examConfig.passScore * 100);

    if (next.question) {
      question.value = next.question;
      // exam/start is idempotent while questions remain unanswered; this
      // only recovers the batch size for the progress display.
      const started = await post<{ exam: { total: number } }>(
        `/api/projects/${projectId}/exam/start`,
      );
      total.value = started.exam.total;
      phase.value = "question";
    } else if (next.result) {
      result.value = next.result;
      total.value = next.result.total;
      phase.value = "result";
    } else {
      phase.value = "intro";
    }
  } catch {
    phase.value = "load_error";
  }
}

/** Starts (or resumes) an exam. Also used by the retake button: a finished
 * batch lets exam/start draw a fresh one. */
async function startExam(): Promise<void> {
  if (starting.value) return;
  starting.value = true;
  actionError.value = "";
  try {
    const started = await post<{ exam: { total: number } }>(
      `/api/projects/${projectId}/exam/start`,
    );
    total.value = started.exam.total;
    answered.value = 0;
    result.value = null;
    await loadNext();
  } catch (err) {
    if (err instanceof ApiError && err.code === "golden_pool_empty") {
      phase.value = "pool_empty";
    } else if (phase.value === "result") {
      // The result screen has no inline alert slot; surface retake
      // failures as a toast instead.
      toast.error(t("page.exam.intro.error"));
    } else {
      actionError.value = t("page.exam.intro.error");
    }
  } finally {
    starting.value = false;
  }
}

async function onSubmit(grade: number, reason: string): Promise<void> {
  if (!question.value || submitting.value) return;
  submitting.value = true;
  actionError.value = "";
  try {
    const trimmed = reason.trim();
    await post(`/api/exam/${question.value.assignment_id}/submit`, {
      grade,
      reason: trimmed === "" ? undefined : trimmed,
    });
    answered.value += 1;
    await loadNext();
  } catch (err) {
    if (err instanceof ApiError && err.code === "already_submitted") {
      // The assignment is already spent (e.g. a second tab); advance
      // instead of dead-ending the candidate.
      await loadNext().catch(() => undefined);
    } else if (err instanceof ApiError && err.code === "invalid_grade") {
      actionError.value = t("page.exam.error.invalidGrade");
    } else if (err instanceof ApiError && err.status === 404) {
      // Stale assignment; reload the current exam state.
      await load().catch(() => undefined);
    } else {
      actionError.value = t("page.exam.error.submit");
    }
  } finally {
    submitting.value = false;
  }
}

function goRating(): void {
  void router.push(`/projects/${projectId}/tasks`);
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="exam-page qj-page qj-page--narrow">
    <PageHeader :title="t('page.exam.title')">
      <template #meta>
        <AppTag v-if="phase === 'question'" tone="neutral">
          {{ t("page.exam.progress", { current: currentIndex, total }) }}
        </AppTag>
      </template>
    </PageHeader>

    <section v-if="phase === 'loading'" class="exam-panel">
      <AppSkeleton :rows="6" />
    </section>

    <ErrorState
      v-else-if="phase === 'load_error'"
      :title="t('page.exam.error.load')"
      :retry-label="t('page.exam.retry')"
      @retry="load"
    />

    <section v-else-if="phase === 'intro'" class="exam-panel exam-intro">
      <h2 class="intro-title">{{ t("page.exam.intro.title") }}</h2>
      <p class="intro-description">
        {{
          t("page.exam.intro.description", {
            total: examSize,
            pass: passPercent,
          })
        }}
      </p>
      <AppAlert
        v-if="actionError"
        type="error"
        :title="actionError"
        :closable="false"
        class="intro-error"
      />
      <AppButton
        variant="primary"
        class="intro-start"
        :loading="starting"
        :disabled="starting"
        @click="startExam"
      >
        {{ starting ? t("page.exam.intro.starting") : t("page.exam.intro.start") }}
      </AppButton>
    </section>

    <EmptyState
      v-else-if="phase === 'pool_empty'"
      :title="t('page.exam.poolEmptyTitle')"
      :description="t('page.exam.poolEmptyHint')"
    />

    <template v-else-if="phase === 'question' && question">
      <AppProgress
        :value="progressPercent"
        show-label
        :label="t('page.exam.progressLabel')"
      />
      <GradingPanel
        :task-key="question.assignment_id"
        :query-text="question.query.text"
        :product="question.product"
        :levels="levels"
        :submitting="submitting"
        :require-reason="false"
        :error-text="actionError"
        :submit-label="t('page.exam.submit')"
        :submitting-label="t('page.exam.submitting')"
        :reason-label="t('page.exam.reasonLabel')"
        :reason-placeholder="t('page.exam.reasonPlaceholder')"
        @submit="onSubmit"
      />
    </template>

    <section
      v-else-if="phase === 'result' && result"
      class="exam-panel exam-result"
      :class="result.passed ? 'exam-result--passed' : 'exam-result--failed'"
    >
      <h2 class="result-title">
        {{ result.passed ? t("page.exam.result.passedTitle") : t("page.exam.result.failedTitle") }}
      </h2>
      <div class="result-score">
        <span class="result-score-label">{{ t("page.exam.result.score") }}</span>
        <span class="result-score-value">{{ scorePercent }}%</span>
      </div>
      <div class="result-correct">
        {{ t("page.exam.result.correct", { correct: result.correct, total: result.total }) }}
      </div>
      <p class="result-hint">
        {{
          result.passed
            ? t("page.exam.result.passedHint")
            : t("page.exam.result.failedHint", { pass: passPercent })
        }}
      </p>
      <div class="result-actions">
        <AppButton v-if="result.passed" variant="primary" @click="goRating">
          {{ t("page.exam.result.goRating") }}
        </AppButton>
        <AppButton
          v-else
          variant="primary"
          :loading="starting"
          :disabled="starting"
          @click="startExam"
        >
          {{ t("page.exam.result.retake") }}
        </AppButton>
      </div>
    </section>
  </div>
</template>

<style scoped>
.exam-panel {
  padding: var(--space-6);
  border: 1px solid var(--line);
  background: var(--surface);
}

.exam-intro {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}

.intro-title {
  margin: 0 0 var(--space-3);
  color: var(--text);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.intro-description {
  max-width: 58ch;
  margin: 0 0 var(--space-6);
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.8;
}

.intro-error {
  width: 100%;
  max-width: 480px;
  margin-bottom: var(--space-4);
}

.intro-start {
  min-width: 160px;
  height: 40px;
}

.exam-result {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: var(--space-2);
  border-left: 3px solid var(--success);
}

.exam-result--failed {
  border-left-color: var(--warning);
}

.result-title {
  margin: 0;
  color: var(--text);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.result-score {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
  margin-top: var(--space-2);
}

.result-score-label {
  color: var(--text-faint);
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.1em;
  text-transform: uppercase;
}

.result-score-value {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 40px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  line-height: 1;
}

.result-correct {
  color: var(--text-muted);
  font-size: 13px;
}

.result-hint {
  max-width: 58ch;
  margin: var(--space-2) 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.result-actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-4);
}

@media (max-width: 639px) {
  .exam-panel {
    padding: var(--space-4);
  }

  .intro-start {
    width: 100%;
    min-width: 0;
  }

  .result-score-value {
    font-size: 32px;
  }
}
</style>
