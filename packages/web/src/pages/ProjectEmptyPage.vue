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
  <div class="project-empty-page">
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
  display: flex;
  justify-content: center;
  padding-top: 12vh;
}
.empty-hint {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}
</style>
