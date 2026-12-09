<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

const { t } = useI18n();
const router = useRouter();
</script>

<template>
  <div class="forbidden-page qj-page qj-page--narrow">
    <el-result icon="warning" :title="t('page.forbidden.title')">
      <template #sub-title>
        <p class="forbidden-hint">{{ t("page.forbidden.hint") }}</p>
      </template>
      <template #extra>
        <el-button type="primary" @click="router.push('/projects')">
          {{ t("page.forbidden.backToProjects") }}
        </el-button>
      </template>
    </el-result>
  </div>
</template>

<style scoped>
.forbidden-page {
  padding-top: 12vh;
}
.forbidden-hint {
  margin: 0;
  font-size: 14px;
  color: var(--text-muted);
}

@media (max-width: 639px) {
  .forbidden-page {
    padding-top: var(--space-6);
  }
  .forbidden-page :deep(.el-result__icon svg) {
    width: 56px;
    height: 56px;
  }
  .forbidden-page :deep(.el-result__extra) {
    width: 100%;
  }
  .forbidden-page :deep(.el-result__extra .el-button) {
    width: 100%;
  }
}
</style>
