<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute } from "vue-router";

import { ApiError, api } from "../api/client";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppInput,
  AppPopconfirm,
  AppSelect,
  AppTag,
  AppTextarea,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  PageHeader,
  SectionHeader,
  toast,
  type FormInstance,
  type FormRules,
} from "../ui";

const { t } = useI18n();
const route = useRoute();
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
const search = ref("");
const loading = ref(true);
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

const typeOptions = computed(() =>
  SOURCE_TYPES.map((type) => ({ value: type, label: typeLabel(type) })),
);
const authOptions = computed(() =>
  AUTH_TYPES.map((type) => ({ value: type, label: authLabel(type) })),
);

const columns = computed(() => [
  {
    key: "name",
    label: t("page.searchSources.colName"),
    minWidth: 160,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  { key: "type", label: t("page.searchSources.colType"), width: 140, mobile: { order: 10 } },
  {
    key: "endpoint",
    label: t("page.searchSources.colEndpoint"),
    minWidth: 240,
    overflowTooltip: true,
    mono: true,
    mobile: { order: 20 },
  },
  { key: "auth", label: t("page.searchSources.colAuth"), width: 110, mobile: { order: 30 } },
  {
    key: "updated_at",
    label: t("page.searchSources.colUpdatedAt"),
    width: 180,
    mobile: { order: 40 },
  },
  {
    key: "actions",
    label: t("page.searchSources.colActions"),
    width: 150,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const filteredItems = computed(() => {
  const query = search.value.trim().toLowerCase();
  if (!query) return items.value;
  return items.value.filter((source) =>
    [source.name, source.type, source.endpoint].join(" ").toLowerCase().includes(query),
  );
});

const rows = computed<Record<string, unknown>[]>(() =>
  filteredItems.value.map((source) => ({
    ...source,
    auth: authLabel(source.auth_config.type),
  })),
);

function asSource(row: Record<string, unknown>): SearchSource {
  return row as unknown as SearchSource;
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
const hasStoredCredential = computed(
  () =>
    isEdit.value &&
    editingSource.value?.auth_config.value !== "" &&
    editingSource.value?.auth_config.type === form.authType,
);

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

function onTypeChange(value: string): void {
  if (SOURCE_TYPES.includes(value as SourceType)) {
    applyTemplate(value as SourceType);
  }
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

function onEditRow(row: Record<string, unknown>): void {
  openEdit(asSource(row));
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
      toast.error(t("page.searchSources.deleteInUse"));
    } else {
      toast.error(t("page.searchSources.deleteError"));
    }
  } finally {
    deletingId.value = null;
  }
}

function onDeleteRow(row: Record<string, unknown>): void {
  void remove(asSource(row));
}

// --- Connection test (edit mode only: the endpoint needs a saved source) ---

const testQuery = ref("");
const testing = ref(false);
const testResult = ref<TestResult | null>(null);

async function runTest(): Promise<void> {
  if (!editingSource.value) return;
  const query = testQuery.value.trim();
  if (query === "") {
    toast.warning(t("page.searchSources.dialog.testQueryRequired"));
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
  void load();
  void loadTemplates();
});
</script>

<template>
  <div class="search-sources-page qj-page">
    <PageHeader :title="t('page.searchSources.title')" :subtitle="t('page.searchSources.subtitle')">
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openCreate">
          {{ t("page.searchSources.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />

    <FilterBar>
      <AppInput
        v-model="search"
        :placeholder="t('page.searchSources.searchPlaceholder')"
        clearable
        class="search-input"
      />
      <span class="total-text">
        {{ t("page.searchSources.count", { count: filteredItems.length }) }}
      </span>
    </FilterBar>

    <DataTable
      v-if="loading || items.length > 0"
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :empty-text="t('page.searchSources.empty')"
    >
      <template #cell-type="{ row }">
        <AppTag tone="neutral">{{ typeLabel(row.type as SourceType) }}</AppTag>
      </template>
      <template #cell-auth="{ row }">{{ row.auth }}</template>
      <template #cell-updated_at="{ row }">
        {{ formatDate(String(row.updated_at)) }}
      </template>
      <template #cell-actions="{ row }">
        <div class="row-actions">
          <AppButton variant="ghost" size="sm" @click="onEditRow(row)">
            {{ t("page.searchSources.edit") }}
          </AppButton>
          <AppPopconfirm
            :title="t('page.searchSources.deleteConfirm', { name: String(row.name) })"
            @confirm="onDeleteRow(row)"
          >
            <AppButton
              variant="ghost"
              size="sm"
              class="row-action-danger"
              :loading="deletingId === row.id"
            >
              {{ t("page.searchSources.delete") }}
            </AppButton>
          </AppPopconfirm>
        </div>
      </template>
    </DataTable>
    <EmptyState
      v-else-if="!loadError"
      :title="t('page.searchSources.empty')"
      :description="t('page.searchSources.emptyHint')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openCreate">
          {{ t("page.searchSources.create") }}
        </AppButton>
      </template>
    </EmptyState>

    <AppDialog
      v-model="dialogVisible"
      :title="isEdit ? t('page.searchSources.dialog.editTitle') : t('page.searchSources.dialog.createTitle')"
      width="680px"
      :close-on-click-modal="false"
    >
      <AppAlert v-if="saveError" type="error" :title="saveError" :closable="false" />
      <AppForm ref="formRef" :model="form" :rules="formRules" label-position="top">
        <AppFormItem :label="t('page.searchSources.dialog.nameLabel')" prop="name">
          <AppInput
            v-model="form.name"
            :placeholder="t('page.searchSources.dialog.namePlaceholder')"
            :maxlength="200"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.searchSources.dialog.typeLabel')">
          <AppSelect
            v-model="form.type"
            :options="typeOptions"
            class="dialog-field"
            @update:model-value="onTypeChange"
          />
          <div class="field-hint">{{ t("page.searchSources.dialog.typeHint") }}</div>
        </AppFormItem>
        <AppFormItem :label="t('page.searchSources.dialog.endpointLabel')" prop="endpoint">
          <AppInput
            v-model="form.endpoint"
            :placeholder="t('page.searchSources.dialog.endpointPlaceholder')"
            :maxlength="2000"
          />
        </AppFormItem>

        <div class="auth-row">
          <AppFormItem
            :label="t('page.searchSources.dialog.authTypeLabel')"
            class="auth-type"
          >
            <AppSelect
              v-model="form.authType"
              :options="authOptions"
              class="dialog-field"
            />
          </AppFormItem>
          <template v-if="form.authType !== 'none'">
            <AppFormItem
              :label="t('page.searchSources.dialog.authNameLabel')"
              prop="authName"
              class="auth-name"
            >
              <AppInput
                v-model="form.authName"
                :placeholder="t('page.searchSources.dialog.authNamePlaceholder')"
                :maxlength="200"
              />
            </AppFormItem>
            <AppFormItem
              :label="t('page.searchSources.dialog.authValueLabel')"
              prop="authValue"
              class="auth-value"
            >
              <AppInput
                v-model="form.authValue"
                type="password"
                show-password
                :placeholder="
                  isEdit
                    ? t('page.searchSources.dialog.authValuePlaceholderEdit')
                    : t('page.searchSources.dialog.authValuePlaceholderCreate')
                "
                :maxlength="2000"
              />
              <div v-if="hasStoredCredential" class="field-hint credential-hint">
                {{ t("page.searchSources.dialog.authValueStored") }}
              </div>
            </AppFormItem>
          </template>
        </div>

        <AppFormItem :label="t('page.searchSources.dialog.requestTplLabel')" :error="tplError">
          <AppTextarea
            v-model="form.requestTplText"
            :rows="6"
            class="json-input"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.searchSources.dialog.responseMapLabel')" :error="mapError">
          <AppTextarea
            v-model="form.responseMapText"
            :rows="6"
            class="json-input"
          />
        </AppFormItem>
      </AppForm>

      <!-- Connection test: the endpoint tests a saved source, so this area
           only exists in edit mode. -->
      <section class="test-area">
        <SectionHeader :title="t('page.searchSources.dialog.testTitle')" />
        <template v-if="isEdit">
          <div class="test-row">
            <AppInput
              v-model="testQuery"
              :placeholder="t('page.searchSources.dialog.testQueryPlaceholder')"
              class="test-query"
              @keyup.enter="runTest"
            />
            <AppButton :loading="testing" :disabled="testing" @click="runTest">
              {{
                testing
                  ? t("page.searchSources.dialog.testing")
                  : t("page.searchSources.dialog.testButton")
              }}
            </AppButton>
          </div>
          <template v-if="testResult">
            <AppAlert
              v-if="testResult.ok"
              type="success"
              :title="t('page.searchSources.dialog.testSuccess', { count: testResult.count })"
              class="test-result"
              :closable="false"
            />
            <AppAlert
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
      </section>

      <template #footer>
        <AppButton variant="secondary" @click="dialogVisible = false">
          {{ t("page.searchSources.dialog.cancel") }}
        </AppButton>
        <AppButton variant="primary" :loading="saving" :disabled="saving" @click="submit">
          {{
            saving
              ? t("page.searchSources.dialog.submitting")
              : t("page.searchSources.dialog.submit")
          }}
        </AppButton>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.search-input {
  width: 280px;
}

.total-text {
  color: var(--text-muted);
  font-size: 12px;
}

.dialog-field {
  width: 100%;
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.field-hint {
  margin-top: var(--space-1);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.4;
}

.credential-hint {
  overflow-wrap: anywhere;
}

.auth-row {
  display: grid;
  grid-template-columns: 160px 220px minmax(0, 1fr);
  gap: var(--space-3);
  align-items: start;
}

.json-input :deep(textarea) {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
}

.test-area {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  margin-top: var(--space-2);
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.test-row {
  display: flex;
  gap: var(--space-2);
}

.test-query {
  flex: 1;
}

.test-samples {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
}

.test-sample code {
  display: block;
  padding: var(--space-1) var(--space-2);
  font-family: var(--font-mono);
  font-size: 12px;
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (max-width: 959px) {
  .auth-row {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 639px) {
  .search-input {
    width: 100%;
  }

  .test-row {
    flex-wrap: wrap;
  }

  .test-query {
    flex-basis: 100%;
  }

  .test-sample code {
    overflow-wrap: anywhere;
    overflow: visible;
    text-overflow: clip;
    white-space: normal;
  }
}
</style>
