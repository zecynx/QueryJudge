<script setup lang="ts">
import { computed, onMounted, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import GradingPanel from "../components/GradingPanel.vue";
import { useRatingStore } from "../stores/rating";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const store = useRatingStore();

const task = computed(() => store.task);
const projectId = computed(() => route.params.id as string);

onMounted(() => {
  void store.start(projectId.value);
});
watch(projectId, (id) => {
  if (id) void store.start(id);
});

async function onSubmit(grade: number, reason: string): Promise<void> {
  await store.submit(grade, reason);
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

function goExam(): void {
  if (store.projectId) {
    void router.push(`/projects/${store.projectId}/exam`);
  }
}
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
          <el-button type="primary" @click="store.start(projectId)">{{ t("page.rating.retry") }}</el-button>
        </template>
      </el-result>
    </template>

    <el-card v-else-if="store.qualification === 'required'" class="rating-panel">
      <el-result icon="warning" :title="t('page.rating.qualification.requiredTitle')">
        <template #sub-title>
          <p class="qualification-hint">{{ t("page.rating.qualification.requiredHint") }}</p>
        </template>
        <template #extra>
          <el-button type="primary" @click="goExam">
            {{ t("page.rating.qualification.goExam") }}
          </el-button>
        </template>
      </el-result>
    </el-card>

    <el-card v-else-if="store.qualification === 'suspended'" class="rating-panel">
      <el-result icon="error" :title="t('page.rating.qualification.suspendedTitle')">
        <template #sub-title>
          <p class="qualification-hint">{{ t("page.rating.qualification.suspendedHint") }}</p>
        </template>
      </el-result>
    </el-card>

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

    <GradingPanel
      v-else
      :task-key="task.assignment_id"
      :query-text="task.query.text"
      :product="task.product"
      :levels="task.grading.levels"
      :submitting="store.submitting"
      require-reason
      :error-text="errorText"
      :submit-label="t('page.rating.submit')"
      :submitting-label="t('page.rating.submitting')"
      :reason-label="t('page.rating.reasonLabel')"
      :reason-placeholder="t('page.rating.reasonPlaceholder')"
      @submit="onSubmit"
    />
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
.qualification-hint {
  margin: 0;
  font-size: 14px;
  color: #909399;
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
