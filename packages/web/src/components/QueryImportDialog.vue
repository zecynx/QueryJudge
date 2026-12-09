<script setup lang="ts">
import type { FormInstance, FormRules } from "../ui";
import { computed, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api, ApiError } from "../api/client";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppSelect,
  AppTextarea,
} from "../ui";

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

const formatOptions = [
  { value: "csv", label: "CSV" },
  { value: "jsonl", label: "JSONL" },
];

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

function onFormatChange(value: string | string[]): void {
  form.format = value === "jsonl" ? "jsonl" : "csv";
}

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
  <AppDialog v-model="visible" :title="t('page.projectDetail.queryImport.title')" width="560px">
    <template v-if="result">
      <AppAlert
        type="success"
        :title="t('page.projectDetail.queryImport.resultTitle')"
        :closable="false"
      />
      <dl class="result-desc">
        <div class="result-item">
          <dt>{{ t("page.projectDetail.queryImport.imported") }}</dt>
          <dd>{{ result.imported }}</dd>
        </div>
        <div class="result-item">
          <dt>{{ t("page.projectDetail.queryImport.duplicates") }}</dt>
          <dd>{{ result.duplicates }}</dd>
        </div>
        <div class="result-item">
          <dt>{{ t("page.projectDetail.queryImport.skipped") }}</dt>
          <dd>{{ result.skipped }}</dd>
        </div>
      </dl>
    </template>
    <template v-else>
      <AppAlert
        v-if="errorMessage"
        type="error"
        :title="errorMessage"
        class="dialog-error"
        :closable="false"
      />
      <AppForm ref="formRef" :model="form" :rules="rules" label-position="top">
        <AppFormItem :label="t('page.projectDetail.queryImport.formatLabel')" prop="format">
          <AppSelect
            class="format-select"
            :model-value="form.format"
            :options="formatOptions"
            @update:model-value="onFormatChange"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.projectDetail.queryImport.fileLabel')">
          <div class="file-row">
            <AppButton variant="secondary" size="sm" @click="fileInputRef?.click()">
              {{ t("page.projectDetail.queryImport.fileButton") }}
            </AppButton>
            <span class="file-name">
              {{ fileName || t("page.projectDetail.queryImport.noFile") }}
            </span>
            <input
              ref="fileInputRef"
              type="file"
              accept=".csv,.jsonl,.txt"
              class="file-input"
              @change="onFileChange"
            />
          </div>
        </AppFormItem>
        <AppFormItem
          :label="t('page.projectDetail.queryImport.contentLabel')"
          prop="content"
        >
          <AppTextarea
            v-model="form.content"
            :rows="8"
            :placeholder="t('page.projectDetail.queryImport.contentPlaceholder')"
          />
        </AppFormItem>
      </AppForm>
    </template>
    <template #footer>
      <template v-if="result">
        <AppButton variant="primary" @click="onClose">
          {{ t("page.projectDetail.queryImport.done") }}
        </AppButton>
      </template>
      <template v-else>
        <AppButton variant="secondary" @click="visible = false">
          {{ t("page.projectDetail.queryImport.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="submitting"
          :disabled="submitting"
          @click="onSubmit"
        >
          {{
            submitting
              ? t("page.projectDetail.queryImport.submitting")
              : t("page.projectDetail.queryImport.submit")
          }}
        </AppButton>
      </template>
    </template>
  </AppDialog>
</template>

<style scoped>
.dialog-error {
  margin-bottom: var(--space-4);
}

.format-select {
  width: 100%;
}

.result-desc {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 1px;
  margin: var(--space-4) 0 0;
  padding: 0;
  background: var(--line);
  border: 1px solid var(--line);
}

.result-item {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  padding: var(--space-3);
  background: var(--surface);
}

.result-item dt {
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.result-item dd {
  margin: 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 18px;
  font-variant-numeric: tabular-nums;
  line-height: 1.2;
}

.file-row {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  width: 100%;
}

.file-name {
  min-width: 0;
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-input {
  display: none;
}

@media (max-width: 639px) {
  .result-desc {
    grid-template-columns: minmax(0, 1fr);
  }

  .file-row {
    flex-wrap: wrap;
  }
}
</style>
