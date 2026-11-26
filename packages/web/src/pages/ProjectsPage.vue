<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { api } from "../api/client";

const { t } = useI18n();
const router = useRouter();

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
  } catch {
    // Keep the dialog open so the admin can retry.
    createError.value = t("page.projects.createError");
  } finally {
    submitting.value = false;
  }
}

function openProject(row: Project): void {
  router.push(`/projects/${row.id}`);
}

onMounted(load);
</script>

<template>
  <div class="projects-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("page.projects.title") }}</h1>
      <el-button type="primary" @click="openDialog">{{ t("page.projects.create") }}</el-button>
    </div>
    <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="page-error" />
    <el-card>
      <el-table v-loading="loading" :data="projects" highlight-current-row @row-click="openProject">
        <el-table-column prop="name" :label="t('page.projects.name')" min-width="240" />
        <el-table-column :label="t('page.projects.createdAt')" width="200">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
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
  margin-bottom: 16px;
}
:deep(.el-table__row) {
  cursor: pointer;
}
</style>
