<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { ElMessage } from "element-plus";
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError, api } from "../api/client";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const projectId = route.params.id as string;

type SourceType = "generic" | "elasticsearch" | "solr";
type AuthType = "none" | "header" | "query";

interface SearchSource {
  id: string;
  name: string;
  type: SourceType;
  endpoint: string;
  auth_config: { type: AuthType; name: string; value: string };
  request_tpl: unknown;
  response_map: unknown;
  created_at: string;
  updated_at: string;
}

interface SourceTemplate {
  type: SourceType;
  name: string;
  request_tpl: unknown;
  response_map: unknown;
}

type TestResult =
  | { ok: true; count: number; sample: { product_id: string; title: string | null }[] }
  | { ok: false; error: { code: string; message: string } };

const SOURCE_TYPES: SourceType[] = ["generic", "elasticsearch", "solr"];
const AUTH_TYPES: AuthType[] = ["none", "header", "query"];

const items = ref<SearchSource[]>([]);
const loading = ref(false);
const loadError = ref("");
const deletingId = ref<string | null>(null);

const templates = ref<SourceTemplate[]>([]);

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function typeLabel(type: SourceType): string {
  if (type === "elasticsearch") return t("page.searchSources.typeElasticsearch");
  if (type === "solr") return t("page.searchSources.typeSolr");
  return t("page.searchSources.typeGeneric");
}

function authLabel(type: AuthType): string {
  if (type === "header") return t("page.searchSources.authHeader");
  if (type === "query") return t("page.searchSources.authQuery");
  return t("page.searchSources.authNone");
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ items: SearchSource[] }>(
      `/api/projects/${projectId}/search-sources`,
    );
    items.value = res.items;
  } catch {
    loadError.value = t("page.searchSources.loadError");
  } finally {
    loading.value = false;
  }
}

async function loadTemplates(): Promise<void> {
  try {
    const res = await api<{ templates: SourceTemplate[] }>("/api/search-source-templates");
    templates.value = res.templates;
  } catch {
    // Templates only power the one-click prefill; the form still works
    // (empty JSON areas) when this call fails, so stay silent.
  }
}

// --- Create / edit dialog ---

const dialogVisible = ref(false);
const editingSource = ref<SearchSource | null>(null);
const formRef = ref<FormInstance>();
const form = reactive({
  name: "",
  type: "generic" as SourceType,
  endpoint: "",
  authType: "none" as AuthType,
  authName: "",
  authValue: "",
  requestTplText: "",
  responseMapText: "",
});
const saving = ref(false);
const saveError = ref("");
const tplError = ref("");
const mapError = ref("");

const isEdit = computed(() => editingSource.value !== null);

const formRules = computed<FormRules>(() => ({
  name: [{ required: true, message: t("page.searchSources.dialog.nameRequired"), trigger: "blur" }],
  endpoint: [
    { required: true, message: t("page.searchSources.dialog.endpointRequired"), trigger: "blur" },
  ],
  authName:
    form.authType === "none"
      ? []
      : [
          {
            required: true,
            message: t("page.searchSources.dialog.authNameRequired"),
            trigger: "blur",
          },
        ],
  authValue:
    form.authType !== "none" && !isEdit.value
      ? [
          {
            required: true,
            message: t("page.searchSources.dialog.authValueRequired"),
            trigger: "blur",
          },
        ]
      : [],
}));

/** One-click prefill: picking a type copies the preset's request_tpl /
 *  response_map into the JSON edit areas; the user can adjust afterwards. */
function applyTemplate(type: SourceType): void {
  const tpl = templates.value.find((item) => item.type === type);
  if (!tpl) return;
  form.requestTplText = JSON.stringify(tpl.request_tpl, null, 2);
  form.responseMapText = JSON.stringify(tpl.response_map, null, 2);
  tplError.value = "";
  mapError.value = "";
}

function onTypeChange(type: SourceType): void {
  applyTemplate(type);
}

function resetTest(): void {
  testQuery.value = "";
  testing.value = false;
  testResult.value = null;
}

function openCreate(): void {
  editingSource.value = null;
  form.name = "";
  form.type = "generic";
  form.endpoint = "";
  form.authType = "none";
  form.authName = "";
  form.authValue = "";
  form.requestTplText = "";
  form.responseMapText = "";
  saveError.value = "";
  tplError.value = "";
  mapError.value = "";
  applyTemplate("generic");
  resetTest();
  dialogVisible.value = true;
}

function openEdit(source: SearchSource): void {
  editingSource.value = source;
  form.name = source.name;
  form.type = source.type;
  form.endpoint = source.endpoint;
  form.authType = source.auth_config.type;
  form.authName = source.auth_config.name;
  // The API masks the value as "••••"; leaving the field empty on submit
  // keeps the stored credential (see authChanged below).
  form.authValue = "";
  form.requestTplText = JSON.stringify(source.request_tpl, null, 2);
  form.responseMapText = JSON.stringify(source.response_map, null, 2);
  saveError.value = "";
  tplError.value = "";
  mapError.value = "";
  resetTest();
  dialogVisible.value = true;
}

function parseJsonAreas(): { requestTpl: unknown; responseMap: unknown } | null {
  tplError.value = "";
  mapError.value = "";
  let requestTpl: unknown = null;
  let responseMap: unknown = null;
  let valid = true;
  try {
    requestTpl = JSON.parse(form.requestTplText);
  } catch {
    tplError.value = t("page.searchSources.dialog.requestTplInvalid");
    valid = false;
  }
  try {
    responseMap = JSON.parse(form.responseMapText);
  } catch {
    mapError.value = t("page.searchSources.dialog.responseMapInvalid");
    valid = false;
  }
  return valid ? { requestTpl, responseMap } : null;
}

/** Edit mode omits auth_config when nothing about it changed (empty value =
 *  keep the stored credential); a provided value is re-encrypted server-side. */
function buildAuthPayload(): { type: AuthType; name: string; value: string } | undefined {
  if (form.authType === "none") {
    return { type: "none", name: "", value: "" };
  }
  const name = form.authName.trim();
  const value = form.authValue;
  if (isEdit.value) {
    const original = editingSource.value!.auth_config;
    const unchanged =
      original.type === form.authType && original.name === name && value === "";
    if (unchanged) return undefined;
  }
  return { type: form.authType, name, value };
}

async function submit(): Promise<void> {
  saveError.value = "";
  try {
    await formRef.value?.validate();
  } catch {
    return;
  }
  const parsed = parseJsonAreas();
  if (!parsed) return;

  const auth = buildAuthPayload();
  saving.value = true;
  try {
    if (isEdit.value) {
      const body: Record<string, unknown> = {
        name: form.name.trim(),
        type: form.type,
        endpoint: form.endpoint.trim(),
        request_tpl: parsed.requestTpl,
        response_map: parsed.responseMap,
      };
      if (auth !== undefined) body.auth_config = auth;
      await api(`/api/projects/${projectId}/search-sources/${editingSource.value!.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } else {
      await api(`/api/projects/${projectId}/search-sources`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: form.name.trim(),
          type: form.type,
          endpoint: form.endpoint.trim(),
          auth_config: auth ?? { type: "none", name: "", value: "" },
          request_tpl: parsed.requestTpl,
          response_map: parsed.responseMap,
        }),
      });
    }
    dialogVisible.value = false;
    await load();
  } catch (err) {
    if (err instanceof ApiError && err.code === "invalid_auth_config") {
      saveError.value = t("page.searchSources.dialog.saveErrorInvalidAuth");
    } else if (err instanceof ApiError && err.code === "encryption_not_configured") {
      saveError.value = t("page.searchSources.dialog.saveErrorEncryption");
    } else {
      saveError.value = t("page.searchSources.dialog.saveError");
    }
  } finally {
    saving.value = false;
  }
}

// --- Delete ---

async function remove(source: SearchSource): Promise<void> {
  deletingId.value = source.id;
  try {
    await api(`/api/projects/${projectId}/search-sources/${source.id}`, {
      method: "DELETE",
    });
    await load();
  } catch (err) {
    if (err instanceof ApiError && err.code === "source_in_use") {
      ElMessage.error(t("page.searchSources.deleteInUse"));
    } else {
      ElMessage.error(t("page.searchSources.deleteError"));
    }
  } finally {
    deletingId.value = null;
  }
}

// --- Connection test (edit mode only: the endpoint needs a saved source) ---

const testQuery = ref("");
const testing = ref(false);
const testResult = ref<TestResult | null>(null);

async function runTest(): Promise<void> {
  if (!editingSource.value) return;
  const query = testQuery.value.trim();
  if (query === "") {
    ElMessage.warning(t("page.searchSources.dialog.testQueryRequired"));
    return;
  }
  testing.value = true;
  testResult.value = null;
  try {
    testResult.value = await api<TestResult>(
      `/api/projects/${projectId}/search-sources/${editingSource.value.id}/test`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query_text: query }),
      },
    );
  } catch (err) {
    const code = err instanceof ApiError ? err.code : "unknown";
    testResult.value = {
      ok: false,
      error: { code, message: t("page.searchSources.dialog.testFailed") },
    };
  } finally {
    testing.value = false;
  }
}

onMounted(() => {
  load();
  loadTemplates();
});
</script>

<template>
  <div class="search-sources-page">
    <div class="page-header">
      <div class="page-header-left">
        <el-button text class="back-button" @click="router.push(`/projects/${projectId}`)">
          ← {{ t("page.searchSources.backToProject") }}
        </el-button>
        <h1 class="page-title">{{ t("page.searchSources.title") }}</h1>
      </div>
      <div class="page-header-actions">
        <el-button type="primary" @click="openCreate">
          {{ t("page.searchSources.create") }}
        </el-button>
      </div>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="page-error" />

    <el-card>
      <el-table v-loading="loading" :data="items">
        <el-table-column prop="name" :label="t('page.searchSources.colName')" min-width="160" show-overflow-tooltip />
        <el-table-column :label="t('page.searchSources.colType')" width="140">
          <template #default="{ row }">{{ typeLabel(row.type) }}</template>
        </el-table-column>
        <el-table-column prop="endpoint" :label="t('page.searchSources.colEndpoint')" min-width="240" show-overflow-tooltip />
        <el-table-column :label="t('page.searchSources.colAuth')" width="110">
          <template #default="{ row }">{{ authLabel(row.auth_config.type) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.searchSources.colUpdatedAt')" width="180">
          <template #default="{ row }">{{ formatDate(row.updated_at) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.searchSources.colActions')" width="140">
          <template #default="{ row }">
            <el-button size="small" text type="primary" @click="openEdit(row)">
              {{ t("page.searchSources.edit") }}
            </el-button>
            <el-popconfirm
              :title="t('page.searchSources.deleteConfirm', { name: row.name })"
              @confirm="remove(row)"
            >
              <template #reference>
                <el-button size="small" text type="danger" :loading="deletingId === row.id">
                  {{ t("page.searchSources.delete") }}
                </el-button>
              </template>
            </el-popconfirm>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.searchSources.empty") }}</template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="dialogVisible"
      :title="isEdit ? t('page.searchSources.dialog.editTitle') : t('page.searchSources.dialog.createTitle')"
      width="680px"
      :close-on-click-modal="false"
    >
      <el-form ref="formRef" :model="form" :rules="formRules" label-position="top">
        <el-form-item :label="t('page.searchSources.dialog.nameLabel')" prop="name">
          <el-input v-model="form.name" :placeholder="t('page.searchSources.dialog.namePlaceholder')" maxlength="200" />
        </el-form-item>
        <el-form-item :label="t('page.searchSources.dialog.typeLabel')">
          <el-select v-model="form.type" @change="onTypeChange">
            <el-option v-for="type in SOURCE_TYPES" :key="type" :value="type" :label="typeLabel(type)" />
          </el-select>
          <div class="field-hint">{{ t("page.searchSources.dialog.typeHint") }}</div>
        </el-form-item>
        <el-form-item :label="t('page.searchSources.dialog.endpointLabel')" prop="endpoint">
          <el-input v-model="form.endpoint" :placeholder="t('page.searchSources.dialog.endpointPlaceholder')" maxlength="2000" />
        </el-form-item>

        <div class="auth-row">
          <el-form-item :label="t('page.searchSources.dialog.authTypeLabel')" class="auth-type">
            <el-select v-model="form.authType">
              <el-option v-for="type in AUTH_TYPES" :key="type" :value="type" :label="authLabel(type)" />
            </el-select>
          </el-form-item>
          <template v-if="form.authType !== 'none'">
            <el-form-item :label="t('page.searchSources.dialog.authNameLabel')" prop="authName" class="auth-name">
              <el-input v-model="form.authName" :placeholder="t('page.searchSources.dialog.authNamePlaceholder')" maxlength="200" />
            </el-form-item>
            <el-form-item :label="t('page.searchSources.dialog.authValueLabel')" prop="authValue" class="auth-value">
              <el-input
                v-model="form.authValue"
                type="password"
                show-password
                :placeholder="isEdit ? t('page.searchSources.dialog.authValuePlaceholderEdit') : t('page.searchSources.dialog.authValuePlaceholderCreate')"
                maxlength="2000"
              />
            </el-form-item>
          </template>
        </div>

        <el-form-item :label="t('page.searchSources.dialog.requestTplLabel')" :error="tplError">
          <el-input v-model="form.requestTplText" type="textarea" :rows="6" spellcheck="false" class="json-input" />
        </el-form-item>
        <el-form-item :label="t('page.searchSources.dialog.responseMapLabel')" :error="mapError">
          <el-input v-model="form.responseMapText" type="textarea" :rows="6" spellcheck="false" class="json-input" />
        </el-form-item>
      </el-form>

      <!-- Connection test: the endpoint tests a saved source, so this area
           only exists in edit mode. -->
      <div class="test-area">
        <div class="test-title">{{ t("page.searchSources.dialog.testTitle") }}</div>
        <template v-if="isEdit">
          <div class="test-row">
            <el-input
              v-model="testQuery"
              :placeholder="t('page.searchSources.dialog.testQueryPlaceholder')"
              class="test-query"
              @keyup.enter="runTest"
            />
            <el-button :loading="testing" :disabled="testing" @click="runTest">
              {{ testing ? t("page.searchSources.dialog.testing") : t("page.searchSources.dialog.testButton") }}
            </el-button>
          </div>
          <template v-if="testResult">
            <el-alert
              v-if="testResult.ok"
              type="success"
              :title="t('page.searchSources.dialog.testSuccess', { count: testResult.count })"
              class="test-result"
              :closable="false"
            />
            <el-alert
              v-else
              type="error"
              :title="testResult.error.message"
              class="test-result"
              :closable="false"
            />
            <div v-if="testResult.ok" class="test-samples">
              <div v-for="sample in testResult.sample" :key="sample.product_id" class="test-sample">
                <code>{{ sample.title || t("page.searchSources.dialog.testNoTitle") }}</code>
              </div>
            </div>
          </template>
        </template>
        <div v-else class="field-hint">{{ t("page.searchSources.dialog.testCreateHint") }}</div>
      </div>

      <el-alert v-if="saveError" type="error" :title="saveError" class="save-error" :closable="false" />

      <template #footer>
        <el-button @click="dialogVisible = false">{{ t("page.searchSources.dialog.cancel") }}</el-button>
        <el-button type="primary" :loading="saving" :disabled="saving" @click="submit">
          {{ saving ? t("page.searchSources.dialog.submitting") : t("page.searchSources.dialog.submit") }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.search-sources-page {
  max-width: 1080px;
  margin: 0 auto;
}
.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-header-left {
  display: flex;
  align-items: center;
  gap: 8px;
}
.back-button {
  padding-left: 0;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-error {
  margin-bottom: 16px;
}
.field-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.4;
}
.auth-row {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.auth-type {
  width: 160px;
  flex-shrink: 0;
}
.auth-name {
  width: 220px;
  flex-shrink: 0;
}
.auth-value {
  flex: 1;
}
.json-input :deep(textarea) {
  font-family: monospace;
  font-size: 12px;
}
.test-area {
  margin-top: 8px;
  padding-top: 12px;
  border-top: 1px solid #ebeef5;
}
.test-title {
  font-size: 14px;
  font-weight: 500;
  margin-bottom: 8px;
}
.test-row {
  display: flex;
  gap: 8px;
}
.test-query {
  flex: 1;
}
.test-result {
  margin-top: 8px;
}
.test-samples {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.test-sample code {
  display: block;
  padding: 4px 8px;
  font-size: 12px;
  background: #f5f7fa;
  border-radius: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.save-error {
  margin-top: 12px;
}
</style>
