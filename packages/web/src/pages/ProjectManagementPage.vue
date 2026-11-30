<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { ElMessageBox } from "element-plus";
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { api } from "../api/client";
import { useCurrentProjectStore } from "../stores/currentProject";

const { t } = useI18n();
const router = useRouter();
const currentProject = useCurrentProjectStore();

interface Project {
  id: string;
  name: string;
  createdAt: string;
}

const loading = ref(false);
const errorMessage = ref("");
const projects = ref<Project[]>([]);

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

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

async function load(): Promise<void> {
  loading.value = true;
  errorMessage.value = "";
  try {
    const res = await api<{ projects: Project[] }>("/api/projects");
    projects.value = res.projects;
  } catch {
    errorMessage.value = t("page.projects.loadError");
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
  await formRef.value?.validate();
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

async function onRename(): Promise<void> {
  renameError.value = "";
  await renameFormRef.value?.validate();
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
  try {
    await ElMessageBox.confirm(
      t("page.projects.deleteConfirm", { name: row.name }),
      t("page.projects.deleteTitle"),
      { type: "warning", confirmButtonText: t("page.projects.delete"), cancelButtonText: t("page.projects.cancel") },
    );
  } catch {
    return; // Cancelled.
  }
  try {
    await api(`/api/projects/${row.id}`, { method: "DELETE" });
    await load();
    await resyncCurrentProject();
  } catch {
    errorMessage.value = t("page.projects.deleteError");
  }
}

function openProject(row: Project): void {
  currentProject.setCurrent(row.id);
  router.push(`/projects/${row.id}/rounds`);
}

onMounted(load);
</script>

<template>
  <div class="project-manage-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("page.projects.title") }}</h1>
      <el-button type="primary" @click="openDialog">{{ t("page.projects.create") }}</el-button>
    </div>
    <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="page-error" />
    <el-card>
      <el-table v-loading="loading" :data="projects" highlight-current-row @row-click="openProject">
        <el-table-column prop="name" :label="t('page.projects.name')" min-width="240" class-name="clickable-cell" />
        <el-table-column :label="t('page.projects.createdAt')" width="200">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.projects.colActions')" width="160">
          <template #default="{ row }">
            <el-button text type="primary" @click.stop="openRename(row)">
              {{ t("page.projects.rename") }}
            </el-button>
            <el-button text type="danger" @click.stop="onDelete(row)">
              {{ t("page.projects.delete") }}
            </el-button>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.projects.empty") }}</template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="dialogVisible"
      :title="t('page.projects.dialogTitle')"
      width="420px"
      @closed="formRef?.resetFields()"
    >
      <el-alert v-if="createError" type="error" :title="createError" class="dialog-error" />
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="onSubmit"
      >
        <el-form-item :label="t('page.projects.nameLabel')" prop="name">
          <el-input
            v-model="form.name"
            :placeholder="t('page.projects.namePlaceholder')"
            maxlength="200"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">{{ t("page.projects.cancel") }}</el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="submitting"
          @click="onSubmit"
        >
          {{ submitting ? t("page.projects.submitting") : t("page.projects.submit") }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="renameVisible" :title="t('page.projects.renameTitle')" width="420px">
      <el-alert v-if="renameError" type="error" :title="renameError" class="dialog-error" />
      <el-form
        ref="renameFormRef"
        :model="renameForm"
        :rules="rules"
        label-position="top"
        @submit.prevent="onRename"
      >
        <el-form-item :label="t('page.projects.nameLabel')" prop="name">
          <el-input v-model="renameForm.name" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="renameVisible = false">{{ t("page.projects.cancel") }}</el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="renameSubmitting"
          :disabled="renameSubmitting"
          @click="onRename"
        >
          {{ renameSubmitting ? t("page.projects.submitting") : t("page.projects.submit") }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-error {
  margin-bottom: 16px;
}
.dialog-error {
  margin-bottom: 12px;
}
:deep(.clickable-cell) {
  cursor: pointer;
  color: var(--el-color-primary);
}
</style>
