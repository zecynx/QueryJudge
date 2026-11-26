<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api, ApiError } from "../api/client";

const { t } = useI18n();

const props = defineProps<{
  modelValue: boolean;
  projectId: string;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: boolean];
  imported: [];
}>();

interface ImportResult {
  imported: number;
  duplicates: number;
  skipped: number;
}

const visible = computed({
  get: () => props.modelValue,
  set: (value: boolean) => emit("update:modelValue", value),
});

const formRef = ref<FormInstance>();
const form = reactive<{ format: "csv" | "jsonl"; content: string }>({
  format: "csv",
  content: "",
});
const fileName = ref("");
const fileInputRef = ref<HTMLInputElement>();

const submitting = ref(false);
const errorMessage = ref("");
const result = ref<ImportResult | null>(null);

const rules: FormRules = {
  content: [
    {
      validator: (_rule, value: string, callback) => {
        if (value.trim() === "") {
          callback(new Error(t("page.projectDetail.queryImport.errorInvalidContent")));
        } else {
          callback();
        }
      },
      trigger: "blur",
    },
  ],
};

function reset(): void {
  form.format = "csv";
  form.content = "";
  fileName.value = "";
  errorMessage.value = "";
  result.value = null;
  submitting.value = false;
  if (fileInputRef.value) {
    fileInputRef.value.value = "";
  }
}

watch(visible, (open) => {
  if (open) reset();
});

async function onFileChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) {
    fileName.value = "";
    return;
  }
  // Read as plain text and submit verbatim; the backend does the parsing.
  form.content = await file.text();
  fileName.value = file.name;
  errorMessage.value = "";
}

function errorText(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "file_too_large") {
      return t("page.projectDetail.queryImport.errorFileTooLarge");
    }
    if (err.code === "invalid_content") {
      return t("page.projectDetail.queryImport.errorInvalidContent");
    }
  }
  return t("page.projectDetail.queryImport.errorGeneric");
}

async function onSubmit(): Promise<void> {
  errorMessage.value = "";
  await formRef.value?.validate();
  submitting.value = true;
  try {
    result.value = await api<ImportResult>(`/api/projects/${props.projectId}/queries/import`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ format: form.format, content: form.content }),
    });
  } catch (err) {
    errorMessage.value = errorText(err);
  } finally {
    submitting.value = false;
  }
}

function onClose(): void {
  if (result.value) {
    emit("imported");
  }
  visible.value = false;
}
</script>

<template>
  <el-dialog v-model="visible" :title="t('page.projectDetail.queryImport.title')" width="560px">
    <template v-if="result">
      <el-alert type="success" :title="t('page.projectDetail.queryImport.resultTitle')" />
      <el-descriptions :column="3" border class="result-desc">
        <el-descriptions-item :label="t('page.projectDetail.queryImport.imported')">
          {{ result.imported }}
        </el-descriptions-item>
        <el-descriptions-item :label="t('page.projectDetail.queryImport.duplicates')">
          {{ result.duplicates }}
        </el-descriptions-item>
        <el-descriptions-item :label="t('page.projectDetail.queryImport.skipped')">
          {{ result.skipped }}
        </el-descriptions-item>
      </el-descriptions>
    </template>
    <template v-else>
      <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="dialog-error" />
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="onSubmit"
      >
        <el-form-item :label="t('page.projectDetail.queryImport.formatLabel')" prop="format">
          <el-radio-group v-model="form.format">
            <el-radio-button value="csv">CSV</el-radio-button>
            <el-radio-button value="jsonl">JSONL</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item :label="t('page.projectDetail.queryImport.fileLabel')">
          <div class="file-row">
            <el-button @click="fileInputRef?.click()">
              {{ t("page.projectDetail.queryImport.fileButton") }}
            </el-button>
            <span class="file-name">{{ fileName || t("page.projectDetail.queryImport.noFile") }}</span>
            <input
              ref="fileInputRef"
              type="file"
              accept=".csv,.jsonl,.txt"
              class="file-input"
              @change="onFileChange"
            />
          </div>
        </el-form-item>
        <el-form-item
          :label="t('page.projectDetail.queryImport.contentLabel')"
          prop="content"
        >
          <el-input
            v-model="form.content"
            type="textarea"
            :rows="8"
            :placeholder="t('page.projectDetail.queryImport.contentPlaceholder')"
          />
        </el-form-item>
      </el-form>
    </template>
    <template #footer>
      <template v-if="result">
        <el-button type="primary" @click="onClose">{{ t("page.projectDetail.queryImport.done") }}</el-button>
      </template>
      <template v-else>
        <el-button @click="visible = false">{{ t("page.projectDetail.queryImport.cancel") }}</el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="submitting"
          :disabled="submitting"
          @click="onSubmit"
        >
          {{ submitting ? t("page.projectDetail.queryImport.submitting") : t("page.projectDetail.queryImport.submit") }}
        </el-button>
      </template>
    </template>
  </el-dialog>
</template>

<style scoped>
.dialog-error {
  margin-bottom: 16px;
}
.result-desc {
  margin-top: 16px;
}
.file-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.file-name {
  font-size: 12px;
  color: #909399;
  word-break: break-all;
}
.file-input {
  display: none;
}
</style>
