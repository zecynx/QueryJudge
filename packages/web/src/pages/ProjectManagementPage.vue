<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { api } from "../api/client";
import { useCurrentProjectStore } from "../stores/currentProject";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppInput,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
  confirm,
  type FormInstance,
  type FormRules,
} from "../ui";

const { t } = useI18n();
const router = useRouter();
const currentProject = useCurrentProjectStore();

interface Project {
  id: string;
  name: string;
  createdAt: string;
}

const loading = ref(true);
const loadError = ref("");
const actionError = ref("");
const projects = ref<Project[]>([]);
const search = ref("");
const deletingId = ref<string | null>(null);

const dialogVisible = ref(false);
const submitting = ref(false);
const createError = ref("");
const formRef = ref<FormInstance>();
const form = reactive({ name: "" });

const renameVisible = ref(false);
const renameSubmitting = ref(false);
const renameError = ref("");
const renameFormRef = ref<FormInstance>();
const renameForm = reactive({ id: "", name: "" });

const rules: FormRules = {
  name: [{ required: true, message: t("page.projects.nameRequired"), trigger: "blur" }],
};

const columns = computed(() => [
  {
    key: "name",
    label: t("page.projects.name"),
    minWidth: 240,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  { key: "createdAt", label: t("page.projects.createdAt"), width: 200, mobile: { order: 10 } },
  {
    key: "actions",
    label: t("page.projects.colActions"),
    width: 170,
    align: "right" as const,
    mobile: { action: true },
  },
]);

const rows = computed<Record<string, unknown>[]>(() => {
  const query = search.value.trim().toLowerCase();
  return projects.value
    .filter((project) => query === "" || project.name.toLowerCase().includes(query))
    .map((project) => ({ ...project }));
});

function asProject(row: Record<string, unknown>): Project {
  return row as unknown as Project;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ projects: Project[] }>("/api/projects");
    projects.value = res.projects;
  } catch {
    loadError.value = t("page.projects.loadError");
  } finally {
    loading.value = false;
  }
}

/** Re-syncs the switcher's project list after any mutation; currentId is
 * re-resolved from the persisted choice (a deleted project falls back). */
async function resyncCurrentProject(): Promise<void> {
  currentProject.reset();
  await currentProject.ensureLoaded();
}

function openDialog(): void {
  form.name = "";
  createError.value = "";
  dialogVisible.value = true;
}

async function onSubmit(): Promise<void> {
  createError.value = "";
  try {
    await formRef.value?.validate();
  } catch {
    return;
  }
  submitting.value = true;
  try {
    await api("/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: form.name.trim() }),
    });
    dialogVisible.value = false;
    await load();
    await resyncCurrentProject();
  } catch {
    // Keep the dialog open so the admin can retry.
    createError.value = t("page.projects.createError");
  } finally {
    submitting.value = false;
  }
}

function openRename(row: Project): void {
  renameForm.id = row.id;
  renameForm.name = row.name;
  renameError.value = "";
  renameVisible.value = true;
}

function onRenameRow(row: Record<string, unknown>): void {
  openRename(asProject(row));
}

async function onRename(): Promise<void> {
  renameError.value = "";
  try {
    await renameFormRef.value?.validate();
  } catch {
    return;
  }
  renameSubmitting.value = true;
  try {
    await api(`/api/projects/${renameForm.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: renameForm.name.trim() }),
    });
    renameVisible.value = false;
    await load();
    await resyncCurrentProject();
  } catch {
    renameError.value = t("page.projects.renameError");
  } finally {
    renameSubmitting.value = false;
  }
}

async function onDelete(row: Project): Promise<void> {
  const confirmed = await confirm({
    title: t("page.projects.deleteTitle"),
    message: t("page.projects.deleteConfirm", { name: row.name }),
    confirmLabel: t("page.projects.delete"),
    cancelLabel: t("page.projects.cancel"),
  });
  if (!confirmed) return;

  actionError.value = "";
  deletingId.value = row.id;
  try {
    await api(`/api/projects/${row.id}`, { method: "DELETE" });
    await load();
    await resyncCurrentProject();
  } catch {
    actionError.value = t("page.projects.deleteError");
  } finally {
    deletingId.value = null;
  }
}

function onDeleteRow(row: Record<string, unknown>): void {
  void onDelete(asProject(row));
}

function openProject(row: Project): void {
  currentProject.setCurrent(row.id);
  void router.push(`/projects/${row.id}/rounds`);
}

function onRowClick(row: Record<string, unknown>): void {
  openProject(asProject(row));
}

watch(dialogVisible, (visible) => {
  if (!visible) formRef.value?.resetFields();
});
watch(renameVisible, (visible) => {
  if (!visible) renameFormRef.value?.resetFields();
});

onMounted(load);
</script>

<template>
  <div class="project-management-page qj-page">
    <PageHeader :title="t('page.projects.title')" :subtitle="t('page.projects.subtitle')">
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openDialog">
          {{ t("page.projects.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />
    <AppAlert v-if="actionError" type="error" :title="actionError" :closable="false" />

    <FilterBar>
      <AppInput
        v-model="search"
        :placeholder="t('page.projects.searchPlaceholder')"
        clearable
        class="search-input"
      />
      <span class="total-text">{{ t("page.projects.count", { count: rows.length }) }}</span>
    </FilterBar>

    <DataTable
      v-if="loading || projects.length > 0"
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :empty-text="t('page.projects.empty')"
      row-class-name="project-row"
      @row-click="onRowClick"
    >
      <template #cell-name="{ row }">
        <span class="project-link">{{ row.name }}</span>
      </template>
      <template #cell-createdAt="{ row }">
        {{ formatDate(String(row.createdAt)) }}
      </template>
      <template #cell-actions="{ row }">
        <div class="row-actions" @click.stop>
          <AppButton variant="ghost" size="sm" @click.stop="onRenameRow(row)">
            {{ t("page.projects.rename") }}
          </AppButton>
          <AppButton
            variant="danger-ghost"
            size="sm"
            :loading="deletingId === row.id"
            @click.stop="onDeleteRow(row)"
          >
            {{ t("page.projects.delete") }}
          </AppButton>
        </div>
      </template>
    </DataTable>
    <EmptyState
      v-else-if="!loadError"
      :title="t('page.projects.empty')"
      :description="t('page.projects.emptyHint')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openDialog">
          {{ t("page.projects.create") }}
        </AppButton>
      </template>
    </EmptyState>

    <AppDialog
      v-model="dialogVisible"
      :title="t('page.projects.dialogTitle')"
      width="420px"
    >
      <AppAlert
        v-if="createError"
        type="error"
        :title="createError"
        :closable="false"
      />
      <AppForm
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="onSubmit"
      >
        <AppFormItem :label="t('page.projects.nameLabel')" prop="name">
          <AppInput
            v-model="form.name"
            :placeholder="t('page.projects.namePlaceholder')"
            :maxlength="200"
          />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="dialogVisible = false">
          {{ t("page.projects.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="submitting"
          :disabled="submitting"
          @click="onSubmit"
        >
          {{ submitting ? t("page.projects.submitting") : t("page.projects.submit") }}
        </AppButton>
      </template>
    </AppDialog>

    <AppDialog
      v-model="renameVisible"
      :title="t('page.projects.renameTitle')"
      width="420px"
    >
      <AppAlert
        v-if="renameError"
        type="error"
        :title="renameError"
        :closable="false"
      />
      <AppForm
        ref="renameFormRef"
        :model="renameForm"
        :rules="rules"
        label-position="top"
        @submit.prevent="onRename"
      >
        <AppFormItem :label="t('page.projects.nameLabel')" prop="name">
          <AppInput v-model="renameForm.name" :maxlength="200" />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="renameVisible = false">
          {{ t("page.projects.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="renameSubmitting"
          :disabled="renameSubmitting"
          @click="onRename"
        >
          {{ renameSubmitting ? t("page.projects.saving") : t("page.projects.save") }}
        </AppButton>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.search-input {
  width: 260px;
}

.total-text {
  color: var(--text-muted);
  font-size: 12px;
}

.project-link {
  color: var(--accent);
  font-weight: 500;
}

:deep(.project-row) {
  cursor: pointer;
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-1);
}

@media (max-width: 639px) {
  .search-input {
    width: 100%;
  }

  .app-form :deep(.el-input) {
    width: 100%;
  }
}
</style>
