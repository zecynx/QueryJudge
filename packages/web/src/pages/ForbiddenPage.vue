<script setup lang="ts">
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

const { t } = useI18n();
const router = useRouter();
</script>

<template>
  <div class="forbidden-page">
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
  max-width: 860px;
  margin: 0 auto;
}
.forbidden-hint {
  margin: 0;
  font-size: 14px;
  color: var(--text-muted);
}
</style>
