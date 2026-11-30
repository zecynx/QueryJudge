<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { useDemoStatus } from "../composables/useDemoStatus";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const { demo: isDemoInstance } = useDemoStatus();

// Menu hiding is UX only; the API enforces roles (403) regardless.
const isTenantAdmin = computed(() => (auth.user?.roles ?? []).includes("tenant_admin"));
const isRater = computed(() => (auth.user?.roles ?? []).includes("rater"));
// Arbitration is served to every role the backend admits on the endpoint.
const canArbitrate = computed(() =>
  (auth.user?.roles ?? []).some((role) =>
    ["arbitrator", "tenant_admin", "project_manager"].includes(role),
  ),
);

async function onLogout(): Promise<void> {
  await auth.logout().catch(() => undefined);
  await router.replace("/login");
}
</script>

<template>
  <el-container class="app-layout">
    <el-aside width="220px" class="app-aside">
      <div class="app-brand">{{ t("layout.brand") }}</div>
      <el-menu :default-active="route.path" router class="app-menu">
        <el-menu-item index="/projects">{{ t("layout.navProjects") }}</el-menu-item>
        <el-menu-item v-if="isRater" index="/tasks">{{ t("layout.navRating") }}</el-menu-item>
        <el-menu-item v-if="canArbitrate" index="/arbitration">
          {{ t("layout.navArbitration") }}
        </el-menu-item>
        <el-menu-item v-if="isTenantAdmin" index="/members">
          {{ t("layout.navMembers") }}
        </el-menu-item>
      </el-menu>
      <div class="app-aside-footer">
        <div class="app-user">
          <div class="app-user-name">{{ auth.user?.name }}</div>
          <div class="app-user-email">{{ auth.user?.email }}</div>
        </div>
        <el-button class="logout-button" @click="onLogout">{{ t("layout.logout") }}</el-button>
      </div>
    </el-aside>
    <el-main class="app-main">
      <div v-if="isDemoInstance" class="demo-banner">{{ t("layout.demoBanner") }}</div>
      <router-view />
    </el-main>
  </el-container>
</template>

<style scoped>
.app-layout {
  min-height: 100vh;
}
.app-aside {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: #fff;
}
.app-brand {
  padding: 16px;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ink);
  border-bottom: 1px solid var(--line);
}
.app-menu {
  flex: 1;
  border-right: none;
}
.app-aside-footer {
  padding: 16px;
  border-top: 1px solid #e4e7ed;
}
.app-user {
  margin-bottom: 8px;
}
.app-user-name {
  font-size: 14px;
  font-weight: 500;
}
.app-user-email {
  font-size: 12px;
  color: #909399;
  word-break: break-all;
}
.logout-button {
  width: 100%;
}
.app-main {
  background: var(--paper);
}
.demo-banner {
  margin: -20px -20px 16px;
  padding: 8px 20px;
  background: var(--el-color-primary-light-9);
  border-bottom: 1px solid var(--el-color-primary-light-7);
  color: var(--grade-3);
  font-size: 13px;
}
</style>
