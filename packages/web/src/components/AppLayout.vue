<script setup lang="ts">
import { Key } from "@element-plus/icons-vue";
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { useDemoStatus } from "../composables/useDemoStatus";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { buildNavSections } from "../utils/nav";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const currentProject = useCurrentProjectStore();
const { demo: isDemoInstance } = useDemoStatus();

const roles = computed(() => auth.user?.roles ?? []);
const canManage = computed(() =>
  roles.value.some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
const sections = computed(() => buildNavSections(roles.value, currentProject.currentId));

onMounted(() => {
  // The authenticated app is dark; public auth/landing pages use .dark-surface.
  document.documentElement.classList.add("dark");
  // Routes without a project id (members, settings) never trigger the
  // router's project guard, so the layout makes sure the list is loaded.
  void currentProject.ensureLoaded();
});

onBeforeUnmount(() => {
  document.documentElement.classList.remove("dark");
});

async function onSelectProject(id: string): Promise<void> {
  currentProject.setCurrent(id);
  if (route.params.roundId) {
    // A round belongs to the old project; land on the new project's list.
    await router.push(`/projects/${id}/rounds`);
    return;
  }
  if (route.params.id) {
    await router.replace({ params: { ...route.params, id }, query: route.query });
    return;
  }
  await router.push(`/projects/${id}`);
}

function onCreateEvaluation(): void {
  if (!currentProject.currentId) return;
  void router.push(`/projects/${currentProject.currentId}/rounds`);
}

async function onLogout(): Promise<void> {
  await auth.logout().catch(() => undefined);
  currentProject.reset();
  await router.replace("/login");
}
</script>

<template>
  <el-container class="app-layout">
    <el-header class="app-header" height="56px">
      <div class="app-brand"><img src="/logo.svg" width="24" height="24" alt="" aria-hidden="true" class="app-brand-logo">{{ t("layout.brand") }}</div>
      <div class="header-project">
        <el-select
          v-if="currentProject.projects.length > 0"
          :model-value="currentProject.currentId"
          class="project-switcher"
          @change="onSelectProject"
        >
          <el-option
            v-for="project in currentProject.projects"
            :key="project.id"
            :label="project.name"
            :value="project.id"
          />
        </el-select>
        <span v-else class="no-project">{{ t("layout.noProject") }}</span>
      </div>
      <div class="header-user">
        <el-button
          v-if="canManage && currentProject.currentId"
          type="primary"
          class="header-create-button"
          @click="onCreateEvaluation"
        >
          {{ t("layout.newEvaluation") }}
        </el-button>
        <el-tooltip :content="t('apiTokens.headerTooltip')" placement="bottom">
          <el-button
            class="header-token-button"
            link
            :aria-label="t('apiTokens.headerTooltip')"
            @click="router.push('/settings/tokens')"
          >
            <el-icon :size="18"><Key /></el-icon>
          </el-button>
        </el-tooltip>
        <div class="app-user">
          <div class="app-user-name">{{ auth.user?.name }}</div>
          <div class="app-user-email">{{ auth.user?.email }}</div>
        </div>
        <el-button class="logout-button" @click="onLogout">{{ t("layout.logout") }}</el-button>
      </div>
    </el-header>
    <el-container class="app-body">
      <el-aside width="220px" class="app-aside">
        <el-menu :default-active="route.path" router class="app-menu">
          <el-menu-item-group v-for="section in sections" :key="section.key">
            <template #title>{{ t(section.labelKey) }}</template>
            <el-menu-item v-for="item in section.items" :key="item.key" :index="item.path">
              {{ t(item.labelKey) }}
            </el-menu-item>
          </el-menu-item-group>
        </el-menu>
      </el-aside>
      <el-main class="app-main">
        <div v-if="isDemoInstance" class="demo-banner">{{ t("layout.demoBanner") }}</div>
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.app-layout {
  min-height: 100vh;
  flex-direction: column;
}
.app-header {
  display: flex;
  align-items: center;
  gap: 24px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.app-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 17px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--text);
}
.app-brand-logo {
  flex: none;
}
.header-project {
  flex: 1;
  display: flex;
  align-items: center;
}
.project-switcher {
  width: 280px;
}
.no-project {
  font-size: 13px;
  color: var(--text-faint);
}
.header-user {
  display: flex;
  align-items: center;
  gap: 12px;
}
.app-user {
  text-align: right;
}
.app-user-name {
  font-size: 14px;
  font-weight: 500;
}
.app-user-email {
  font-size: 12px;
  color: var(--text-faint);
}
.app-body {
  flex: 1;
}
.app-aside {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: var(--surface);
}
.app-menu {
  flex: 1;
  border-right: none;
}
.app-main {
  background: var(--bg);
}
.demo-banner {
  margin: -20px -20px 16px;
  padding: 8px 20px;
  background: var(--accent-soft);
  border-bottom: 1px solid var(--line);
  color: var(--accent);
  font-size: 13px;
}
</style>
