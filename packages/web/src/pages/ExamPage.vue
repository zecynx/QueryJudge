<script setup lang="ts">
import { ElMessage } from "element-plus";
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";
import GradingPanel, { type GradingProduct } from "../components/GradingPanel.vue";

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
      ElMessage.error(t("page.exam.intro.error"));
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

function goProject(): void {
  void router.push(`/projects/${projectId}`);
}

onMounted(() => {
  void load();
});
</script>

<template>
  <div class="exam-page">
    <div class="exam-header">
      <div class="exam-header-left">
        <el-button text class="back-button" @click="goProject">
          ← {{ t("page.exam.backToProject") }}
        </el-button>
        <h2 class="exam-title">{{ t("page.exam.title") }}</h2>
      </div>
      <el-tag v-if="phase === 'question'" type="info" effect="plain">
        {{ t("page.exam.progress", { current: currentIndex, total }) }}
      </el-tag>
    </div>

    <el-card v-if="phase === 'loading'" class="exam-panel">
      <el-skeleton :rows="6" animated />
    </el-card>

    <el-result
      v-else-if="phase === 'load_error'"
      icon="error"
      :title="t('page.exam.error.load')"
    >
      <template #extra>
        <el-button type="primary" @click="load()">{{ t("page.exam.retry") }}</el-button>
      </template>
    </el-result>

    <el-card v-else-if="phase === 'intro'" class="exam-panel">
      <div class="intro-body">
        <div class="intro-title">{{ t("page.exam.intro.title") }}</div>
        <p class="intro-description">
          {{
            t("page.exam.intro.description", {
              total: examSize,
              pass: passPercent,
            })
          }}
        </p>
        <el-alert
          v-if="actionError"
          type="error"
          :title="actionError"
          class="intro-error"
          show-icon
          :closable="false"
        />
        <el-button
          type="primary"
          size="large"
          :loading="starting"
          class="intro-start"
          @click="startExam"
        >
          {{ starting ? t("page.exam.intro.starting") : t("page.exam.intro.start") }}
        </el-button>
      </div>
    </el-card>

    <el-card v-else-if="phase === 'pool_empty'" class="exam-panel">
      <el-empty>
        <template #description>
          <div class="exam-empty">
            <p class="exam-empty-title">{{ t("page.exam.poolEmptyTitle") }}</p>
            <p class="exam-empty-hint">{{ t("page.exam.poolEmptyHint") }}</p>
          </div>
        </template>
      </el-empty>
    </el-card>

    <template v-else-if="phase === 'question' && question">
      <div class="exam-progress">
        <el-progress :percentage="progressPercent" :stroke-width="10" />
      </div>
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

    <el-result
      v-else-if="phase === 'result' && result"
      :icon="result.passed ? 'success' : 'warning'"
      :title="result.passed ? t('page.exam.result.passedTitle') : t('page.exam.result.failedTitle')"
    >
      <template #sub-title>
        <div class="result-detail">
          <div class="result-score">
            {{ t("page.exam.result.score") }}: {{ scorePercent }}%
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
        </div>
      </template>
      <template #extra>
        <el-button v-if="result.passed" type="primary" @click="goRating">
          {{ t("page.exam.result.goRating") }}
        </el-button>
        <el-button v-else type="primary" :loading="starting" @click="startExam">
          {{ t("page.exam.result.retake") }}
        </el-button>
        <el-button @click="goProject">{{ t("page.exam.result.backToProject") }}</el-button>
      </template>
    </el-result>
  </div>
</template>

<style scoped>
.exam-page {
  max-width: 860px;
  margin: 0 auto;
}
.exam-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.exam-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.back-button {
  padding-left: 0;
}
.exam-title {
  margin: 0;
  font-size: 20px;
}
.exam-panel {
  margin-bottom: 16px;
}
.exam-progress {
  margin-bottom: 16px;
}
.intro-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 24px 0;
}
.intro-title {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 12px;
}
.intro-description {
  margin: 0 0 20px;
  font-size: 14px;
  color: #606266;
  line-height: 1.8;
  text-align: center;
}
.intro-error {
  margin-bottom: 16px;
  max-width: 480px;
}
.intro-start {
  min-width: 160px;
}
.exam-empty-title {
  margin: 0;
  font-size: 16px;
  color: #606266;
}
.exam-empty-hint {
  margin: 4px 0 0;
  font-size: 13px;
  color: #909399;
}
.result-detail {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.result-score {
  font-size: 24px;
  font-weight: 600;
  color: #303133;
}
.result-correct {
  font-size: 14px;
  color: #606266;
}
.result-hint {
  margin: 8px 0 0;
  font-size: 13px;
  color: #909399;
}
</style>
