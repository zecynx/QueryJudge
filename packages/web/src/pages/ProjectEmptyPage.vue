<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const router = useRouter();
const auth = useAuthStore();

const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
</script>

<template>
  <div class="project-empty-page qj-page qj-page--narrow">
    <el-empty :description="t('page.projectEmpty.description')">
      <el-button v-if="canManage" type="primary" @click="router.push('/settings/projects')">
        {{ t("page.projectEmpty.create") }}
      </el-button>
      <p v-else class="empty-hint">{{ t("page.projectEmpty.contactAdmin") }}</p>
    </el-empty>
  </div>
</template>

<style scoped>
.project-empty-page {
  padding-top: 12vh;
}
.empty-hint {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

@media (max-width: 639px) {
  .project-empty-page {
    padding-top: var(--space-6);
  }
  .project-empty-page :deep(.el-empty__image) {
    width: 100px;
  }
  .project-empty-page :deep(.el-button) {
    width: 100%;
  }
}
</style>
