<script setup lang="ts">
import { Close, Key, Menu, Plus, User } from "@element-plus/icons-vue";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { useDemoStatus } from "../composables/useDemoStatus";
import { useIsCompact } from "../composables/useMediaQuery";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { buildNavSections } from "../utils/nav";
import { pageViewKey } from "../utils/pageViewKey";
import BrandLockup from "./BrandLockup.vue";
import ThemeToggle from "./ThemeToggle.vue";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const currentProject = useCurrentProjectStore();
const { demo: isDemoInstance } = useDemoStatus();

const isCompact = useIsCompact();
const navOpen = ref(false);
const navToggleRef = ref<HTMLButtonElement | null>(null);
const mainRef = ref<HTMLElement | null>(null);

const roles = computed(() => auth.user?.roles ?? []);
const canManage = computed(() =>
  roles.value.some((role) => ["tenant_admin", "project_manager"].includes(role)),
);
const sections = computed(() => buildNavSections(roles.value, currentProject.currentId));
const userInitial = computed(() => auth.user?.name?.trim().charAt(0).toUpperCase() ?? "");

// A navigation drawer must never survive the navigation it triggered, and
// the same open state is meaningless once the permanent sidebar returns.
// The main column owns scrolling now, so reset it when the route changes.
watch(() => route.fullPath, () => {
  navOpen.value = false;
  mainRef.value?.scrollTo({ top: 0 });
});
watch(isCompact, (compact) => { if (!compact) navOpen.value = false; });

onMounted(() => {
  // Routes without a project id (members, settings) never trigger the
  // router's project guard, so the layout makes sure the list is loaded.
  void currentProject.ensureLoaded();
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
  void router.push(`/projects/${currentProject.currentId}/rounds?create=1`);
}

async function onLogout(): Promise<void> {
  await auth.logout().catch(() => undefined);
  currentProject.reset();
  await router.replace("/login");
}

function onNavSelect(): void {
  navOpen.value = false;
}

/** Element Plus restores focus to whatever was focused before the drawer
 * opened (often <body> on a touch tap). Move it back to the hamburger after
 * the drawer's leave transition has finished. */
function onDrawerClosed(): void {
  if (!isCompact.value) return;
  void nextTick(() => navToggleRef.value?.focus());
}

function onUserCommand(command: string): void {
  if (command === "tokens") {
    void router.push("/settings/tokens");
    return;
  }
  if (command === "logout") {
    void onLogout();
  }
}
</script>

<template>
  <el-container class="app-layout">
    <el-header class="app-header">
      <div class="header-main">
        <button
          ref="navToggleRef"
          class="nav-toggle"
          type="button"
          :aria-label="navOpen ? t('layout.closeNav') : t('layout.openNav')"
          :aria-expanded="navOpen"
          aria-controls="app-nav-drawer"
          @click="navOpen = !navOpen"
        >
          <el-icon :size="20"><Close v-if="navOpen" /><Menu v-else /></el-icon>
        </button>
        <div class="app-brand"><BrandLockup :width="102" :height="16" /></div>
      </div>
      <div class="header-project">
        <el-select
          v-if="currentProject.projects.length > 0"
          :model-value="currentProject.currentId"
          class="project-switcher"
          :aria-label="t('layout.projectSwitcher')"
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
          :aria-label="t('layout.newEvaluation')"
          @click="onCreateEvaluation"
        >
          <el-icon class="header-create-icon"><Plus /></el-icon>
          <span class="header-create-label">{{ t("layout.newEvaluation") }}</span>
        </el-button>
        <ThemeToggle />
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
        <el-dropdown
          class="header-user-menu"
          trigger="click"
          @command="onUserCommand"
        >
          <button
            class="user-menu"
            type="button"
            :aria-label="auth.user?.name ?? t('layout.userMenu')"
          >
            <span v-if="userInitial" class="user-menu__initial" aria-hidden="true">{{ userInitial }}</span>
            <el-icon v-else :size="18"><User /></el-icon>
          </button>
          <template #dropdown>
            <el-dropdown-menu class="user-menu__list">
              <el-dropdown-item class="user-menu__identity" disabled>
                <span class="user-menu__name">{{ auth.user?.name }}</span>
                <span class="user-menu__email">{{ auth.user?.email }}</span>
              </el-dropdown-item>
              <el-dropdown-item command="tokens">{{ t("layout.navTokens") }}</el-dropdown-item>
              <el-dropdown-item command="logout" divided>{{ t("layout.logout") }}</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button class="logout-button" @click="onLogout">{{ t("layout.logout") }}</el-button>
      </div>
    </el-header>
    <el-container class="app-body">
      <el-aside class="app-aside">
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
        <div ref="mainRef" class="app-main__scroll">
          <div v-if="isDemoInstance" class="demo-banner">{{ t("layout.demoBanner") }}</div>
          <router-view :key="pageViewKey(route.params)" />
        </div>
      </el-main>
    </el-container>
  </el-container>

  <el-drawer
    v-if="isCompact"
    id="app-nav-drawer"
    v-model="navOpen"
    class="app-nav-drawer"
    direction="ltr"
    size="280px"
    :with-header="false"
    :append-to-body="true"
    :aria-label="t('layout.openNav')"
    @closed="onDrawerClosed"
  >
    <div class="app-nav-drawer__inner">
      <div class="nav-drawer-head">
        <div class="app-brand"><BrandLockup :width="102" :height="16" /></div>
        <button
          class="nav-drawer-close"
          type="button"
          :aria-label="t('layout.closeNav')"
          @click="navOpen = false"
        >
          <el-icon :size="18"><Close /></el-icon>
        </button>
      </div>
      <el-menu
        :default-active="route.path"
        router
        class="app-menu nav-drawer-menu"
        @select="onNavSelect"
      >
        <el-menu-item-group v-for="section in sections" :key="section.key">
          <template #title>{{ t(section.labelKey) }}</template>
          <el-menu-item v-for="item in section.items" :key="item.key" :index="item.path">
            {{ t(item.labelKey) }}
          </el-menu-item>
        </el-menu-item-group>
      </el-menu>
      <div class="nav-drawer-foot">
        <div class="app-user nav-drawer-user">
          <div class="app-user-name">{{ auth.user?.name }}</div>
          <div class="app-user-email">{{ auth.user?.email }}</div>
        </div>
        <el-button class="nav-drawer-logout" @click="onLogout">{{ t("layout.logout") }}</el-button>
      </div>
    </div>
  </el-drawer>
</template>

<style scoped>
.app-layout {
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  flex-direction: column;
}
.app-header {
  --el-header-height: var(--shell-header);
  flex-shrink: 0;
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 24px;
  padding: 0 var(--page-pad);
  border-bottom: 1px solid var(--line);
  background: var(--surface);
}
.header-main {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.nav-toggle,
.nav-drawer-close {
  display: none;
  align-items: center;
  justify-content: center;
  width: var(--tap-primary);
  height: var(--tap-primary);
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}
.nav-toggle:hover,
.nav-drawer-close:hover {
  background: var(--surface-hover);
  border-color: var(--line-strong);
  color: var(--text);
}
.nav-toggle:focus-visible,
.nav-drawer-close:focus-visible,
.user-menu:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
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
.header-project {
  flex: 1;
  display: flex;
  align-items: center;
  min-width: 0;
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
.header-create-icon {
  display: none;
}
/* Element Plus still adds 6px before the label when the icon slot exists,
   even while that icon is display:none. The label is only visible without
   the icon, so drop the icon-adjacent margin at every width. */
.header-create-button .header-create-label {
  margin-left: 0;
}
.header-user-menu {
  display: none;
}
/* 40px hit areas at every width; the icon glyphs keep their own sizes. */
.header-token-button {
  width: var(--tap-primary);
  height: var(--tap-primary);
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  color: var(--text-muted);
}
.header-token-button:hover {
  background: var(--surface-hover);
  border-color: var(--line-strong);
  color: var(--text);
}
.app-header :deep(.theme-toggle) {
  width: var(--tap-primary);
  height: var(--tap-primary);
}
.user-menu {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--tap-primary);
  height: var(--tap-primary);
  padding: 0;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  color: var(--text);
  cursor: pointer;
}
.user-menu__initial {
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
}
.user-menu__identity {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  line-height: 1.4;
}
.user-menu__name {
  font-size: 14px;
  font-weight: 500;
}
.user-menu__email {
  font-size: 12px;
  color: var(--text-faint);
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
  min-height: 0;
  overflow: hidden;
}
.app-aside {
  --el-aside-width: var(--shell-aside);
  height: 100%;
  overflow-y: auto;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: var(--surface);
}
.app-menu {
  flex: 1;
  padding: var(--space-3) 0;
  border-right: none;
  background: transparent;
  --el-menu-bg-color: transparent;
  --el-menu-hover-bg-color: var(--surface-hover);
  --el-menu-text-color: var(--text);
  --el-menu-active-color: var(--accent-on-tint);
  --el-menu-item-height: var(--nav-item-height);
  --el-menu-base-level-padding: 10px;
}
.app-menu :deep(.el-menu-item-group + .el-menu-item-group) {
  margin-top: var(--space-2);
  padding-top: var(--space-2);
  border-top: 1px solid var(--line);
}
.app-menu :deep(.el-menu-item-group__title) {
  padding: 4px 16px 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-faint);
  user-select: none;
  cursor: default;
}
.app-menu :deep(.el-menu-item) {
  height: var(--nav-item-height);
  line-height: var(--nav-item-height);
  margin: 2px 10px;
  padding: 0 10px;
  border-radius: var(--radius-sm);
  font-size: 13.5px;
  font-weight: 400;
  color: var(--text-muted);
  transition:
    background var(--motion),
    color var(--motion);
}
.app-menu :deep(.el-menu-item:hover) {
  background: var(--surface-hover);
  color: var(--text);
}
.app-menu :deep(.el-menu-item.is-active) {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
  color: var(--accent-on-tint);
  font-weight: 600;
}
.app-main {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  padding: 0;
  background: var(--bg);
}
.app-main__scroll {
  box-sizing: border-box;
  height: 100%;
  overflow-y: auto;
  padding: var(--page-pad);
}
.demo-banner {
  margin: calc(-1 * var(--page-pad)) calc(-1 * var(--page-pad)) var(--space-4);
  padding: 8px var(--page-pad);
  background: var(--accent-soft);
  border-bottom: 1px solid var(--line);
  color: var(--accent-on-tint);
  font-size: 13px;
}

/* Drawer shell ----------------------------------------------------------
   el-drawer renders its panel through a Teleport root, so the panel does not
   inherit this component's scope id. These rules must stay global. */
:global(.app-nav-drawer) {
  max-width: 84vw;
  display: flex;
  flex-direction: column;
}
:global(.app-nav-drawer .el-drawer__body) {
  display: flex;
  flex-direction: column;
  padding: 0;
}
.app-nav-drawer__inner {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
  background: var(--surface);
}
.nav-drawer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--line);
}
.nav-drawer-head .nav-drawer-close {
  display: inline-flex;
}
.nav-drawer-menu {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
}
.nav-drawer-foot {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: 16px;
  border-top: 1px solid var(--line);
}
.nav-drawer-user {
  text-align: left;
}

/* Ladder: <1280 compact sidebar, no email ------------------------------ */
@media (max-width: 1279px) {
  .app-aside {
    --el-aside-width: var(--shell-aside-compact);
  }
  .project-switcher {
    width: 100%;
    max-width: 240px;
  }
  /* Header identity only — the drawer footer keeps its own identity block. */
  .header-user .app-user-email {
    display: none;
  }
}

/* Ladder: <960 drawer navigation, avatar menu -------------------------- */
@media (max-width: 959px) {
  .app-aside {
    display: none;
  }
  .app-header {
    gap: 12px;
  }
  .header-project {
    min-width: 120px;
  }
  .project-switcher {
    width: 100%;
    max-width: none;
  }
  .nav-toggle {
    display: inline-flex;
  }
  .header-user-menu {
    display: inline-flex;
  }
  /* Header identity only: the drawer still renders .nav-drawer-user. */
  .header-user .app-user,
  .header-token-button,
  .logout-button {
    display: none;
  }
  .header-create-label {
    display: none;
  }
  .header-create-icon {
    display: inline-flex;
  }
  .header-create-button {
    width: var(--tap-primary);
    height: var(--tap-primary);
    padding: 0;
  }
}

/* Ladder: <640 two-row phone header ------------------------------------ */
@media (max-width: 639px) {
  .app-header {
    --el-header-height: auto;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "main user"
      "project project";
    grid-template-rows: var(--shell-header-phone) 44px;
    row-gap: 4px;
    height: auto;
  }
  .header-main {
    grid-area: main;
    gap: 8px;
  }
  .header-project {
    grid-area: project;
  }
  .header-user {
    grid-area: user;
    gap: 8px;
  }
  /* Phone row order: theme · new (icon) · avatar menu. */
  .header-create-button {
    order: 1;
  }
  .header-user-menu {
    order: 2;
  }
  .project-switcher {
    width: 100%;
    max-width: none;
  }
}
</style>
