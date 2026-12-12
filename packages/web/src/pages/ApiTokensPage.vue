<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppForm,
  AppFormItem,
  AppInput,
  AppTag,
  DataTable,
  EmptyState,
  ErrorState,
  PageHeader,
  SectionHeader,
  confirm,
  toast,
} from "../ui";

const { t, tm } = useI18n();

interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const tokens = ref<ApiToken[]>([]);
const loading = ref(true);
const errorMessage = ref("");

const createVisible = ref(false);
const creating = ref(false);
const createError = ref("");
const createForm = reactive({ name: "" });

const revealVisible = ref(false);
const revealedToken = ref("");

interface GuideSnippet {
  key: string;
  labelKey: string;
  code: string;
}

interface McpCapability {
  name: string;
  count: string;
  desc: string;
}

const capabilities = computed(
  () => tm("apiTokens.guide.capabilities") as McpCapability[],
);

const guideSnippets: GuideSnippet[] = [
  {
    key: "mcp",
    labelKey: "apiTokens.guide.snippetMcp",
    code: "QUERYJUDGE_BASE_URL=https://queryjudge.example.com QUERYJUDGE_API_TOKEN=qj_... npx -y @queryjudge/mcp",
  },
  {
    key: "claude",
    labelKey: "apiTokens.guide.snippetClaude",
    code: 'claude mcp add queryjudge -e QUERYJUDGE_BASE_URL=https://queryjudge.example.com -e "QUERYJUDGE_API_TOKEN=<your-token>" -- npx -y @queryjudge/mcp',
  },
  {
    key: "curl",
    labelKey: "apiTokens.guide.snippetCurl",
    code: 'curl -H "Authorization: Bearer $QUERYJUDGE_API_TOKEN" "$QUERYJUDGE_BASE_URL/api/projects"',
  },
];

const columns = computed(() => [
  {
    key: "name",
    label: t("apiTokens.colName"),
    minWidth: 180,
    overflowTooltip: true,
    mobile: { primary: true },
  },
  { key: "prefix", label: t("apiTokens.colPrefix"), minWidth: 140, mobile: { order: 10 } },
  { key: "createdAt", label: t("apiTokens.colCreatedAt"), width: 200, mobile: { order: 30 } },
  {
    key: "lastUsedAt",
    label: t("apiTokens.colLastUsedAt"),
    width: 200,
    mobile: { order: 40 },
  },
  { key: "status", label: t("apiTokens.colStatus"), width: 100, mobile: { order: 20 } },
  {
    key: "actions",
    label: t("apiTokens.colActions"),
    width: 100,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const rows = computed<Record<string, unknown>[]>(
  () => tokens.value as unknown as Record<string, unknown>[],
);

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString("zh-CN") : t("apiTokens.never");
}

async function load(): Promise<void> {
  loading.value = true;
  errorMessage.value = "";
  try {
    const res = await api<{ tokens: ApiToken[] }>("/api/tokens");
    tokens.value = res.tokens;
  } catch {
    errorMessage.value = t("apiTokens.loadError");
  } finally {
    loading.value = false;
  }
}

function openCreate(): void {
  createForm.name = "";
  createError.value = "";
  createVisible.value = true;
}

/** The plaintext token is returned exactly once by the API; surface it in a
 * dedicated dialog and never persist it anywhere else. */
function showRevealedToken(token: string): void {
  revealedToken.value = token;
  revealVisible.value = true;
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t("apiTokens.copySuccess"));
  } catch {
    toast.warning(t("apiTokens.copyFailed"));
  }
}

async function copyToken(): Promise<void> {
  await copyText(revealedToken.value);
}

function copySnippet(code: string): void {
  void copyText(code);
}

async function onCreate(): Promise<void> {
  if (creating.value) return;
  createError.value = "";
  const name = createForm.name.trim();
  if (!name) {
    createError.value = t("apiTokens.nameRequired");
    return;
  }
  creating.value = true;
  try {
    const res = await api<{ token: string }>("/api/tokens", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    createVisible.value = false;
    await load();
    showRevealedToken(res.token);
  } catch (err) {
    createError.value =
      err instanceof ApiError && err.code === "token_limit_reached"
        ? t("apiTokens.createErrorLimit")
        : t("apiTokens.createError");
  } finally {
    creating.value = false;
  }
}

async function onRevoke(token: ApiToken): Promise<void> {
  const confirmed = await confirm({
    title: t("apiTokens.revokeConfirmTitle"),
    message: t("apiTokens.revokeConfirm", { name: token.name }),
    confirmLabel: t("apiTokens.revoke"),
    cancelLabel: t("apiTokens.cancel"),
  });
  if (!confirmed) return;
  try {
    await api<{ ok: true }>(`/api/tokens/${token.id}`, { method: "DELETE" });
    toast.success(t("apiTokens.revokeSuccess"));
    await load();
  } catch {
    toast.error(t("apiTokens.revokeError"));
  }
}

function onRevokeRow(row: Record<string, unknown>): void {
  void onRevoke(row as unknown as ApiToken);
}

// Reset the transient create form and the one-time plaintext when their
// dialogs close.
watch(createVisible, (visible) => {
  if (!visible) createForm.name = "";
});
watch(revealVisible, (visible) => {
  if (!visible) revealedToken.value = "";
});

onMounted(load);
</script>

<template>
  <div class="api-tokens-page qj-page">
    <PageHeader :title="t('apiTokens.title')" :subtitle="t('apiTokens.subtitle')">
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openCreate">
          {{ t("apiTokens.create") }}
        </AppButton>
      </template>
    </PageHeader>

    <section class="token-list">
      <SectionHeader :title="t('apiTokens.listTitle')" />
      <ErrorState v-if="errorMessage" :title="errorMessage" @retry="load" />

      <DataTable
        v-if="loading || tokens.length > 0"
        :columns="columns"
        :rows="rows"
        :loading="loading"
        :empty-text="t('apiTokens.empty')"
      >
        <template #cell-prefix="{ row }">
          <code class="token-prefix">{{ row.prefix }}</code>
        </template>
        <template #cell-createdAt="{ row }">
          {{ formatDate(String(row.createdAt)) }}
        </template>
        <template #cell-lastUsedAt="{ row }">
          {{ formatDate(row.lastUsedAt ? String(row.lastUsedAt) : null) }}
        </template>
        <template #cell-status="{ row }">
          <AppTag :tone="row.revokedAt ? 'danger' : 'success'">
            {{ row.revokedAt ? t("apiTokens.statusRevoked") : t("apiTokens.statusActive") }}
          </AppTag>
        </template>
        <template #cell-actions="{ row }">
          <div class="row-actions">
            <AppButton
              variant="ghost"
              size="sm"
              class="row-action-danger"
              :disabled="Boolean(row.revokedAt)"
              @click="onRevokeRow(row)"
            >
              {{ t("apiTokens.revoke") }}
            </AppButton>
          </div>
        </template>
      </DataTable>
      <EmptyState
        v-else-if="!errorMessage"
        :title="t('apiTokens.empty')"
        :description="t('apiTokens.emptyHint')"
      >
        <template #actions>
          <AppButton variant="primary" size="sm" @click="openCreate">
            {{ t("apiTokens.create") }}
          </AppButton>
        </template>
      </EmptyState>
    </section>

    <section class="token-guide" :aria-label="t('apiTokens.guide.usageTitle')">
      <SectionHeader
        :title="t('apiTokens.guide.usageTitle')"
        :description="t('apiTokens.guide.usageSubtitle')"
      />
      <div class="guide-grid">
        <article class="guide-panel guide-panel--capabilities">
          <h3 class="guide-heading">{{ t("apiTokens.guide.mcpTitle") }}</h3>
          <p class="guide-body">{{ t("apiTokens.guide.mcpIntro") }}</p>
          <div class="capability-list">
            <div v-for="cap in capabilities" :key="cap.name" class="capability">
              <div class="capability-head">
                <strong>{{ cap.name }}</strong>
                <AppTag tone="neutral">{{ cap.count }}</AppTag>
              </div>
              <p class="capability-desc">{{ cap.desc }}</p>
            </div>
          </div>
        </article>

        <article class="guide-panel guide-panel--setup">
          <h3 class="guide-heading">{{ t("apiTokens.guide.setupTitle") }}</h3>
          <ol class="guide-steps">
            <li>{{ t("apiTokens.guide.stepCreate") }}</li>
            <li>{{ t("apiTokens.guide.stepEnv") }}</li>
            <li>{{ t("apiTokens.guide.stepAsk") }}</li>
          </ol>
          <div class="snippets">
            <div v-for="snippet in guideSnippets" :key="snippet.key" class="snippet">
              <div class="snippet-head">
                <span class="snippet-label">{{ t(snippet.labelKey) }}</span>
                <AppButton
                  variant="ghost"
                  size="sm"
                  :aria-label="`${t('apiTokens.guide.copy')} ${t(snippet.labelKey)}`"
                  @click="copySnippet(snippet.code)"
                >
                  {{ t("apiTokens.guide.copy") }}
                </AppButton>
              </div>
              <pre class="snippet-code"><code>{{ snippet.code }}</code></pre>
            </div>
          </div>
        </article>
      </div>
    </section>

    <section class="token-security" :aria-label="t('apiTokens.guide.securityTitle')">
      <SectionHeader
        :title="t('apiTokens.guide.securityTitle')"
        :description="t('apiTokens.guide.securitySubtitle')"
      />
      <ul class="guide-list">
        <li>{{ t("apiTokens.guide.security.dedicatedAccount") }}</li>
        <li>{{ t("apiTokens.guide.security.revoke") }}</li>
        <li>{{ t("apiTokens.guide.security.sessionOnly") }}</li>
        <li>{{ t("apiTokens.guide.security.limit") }}</li>
        <li>{{ t("apiTokens.guide.security.demo") }}</li>
      </ul>
    </section>

    <AppDialog
      v-model="createVisible"
      :title="t('apiTokens.createDialogTitle')"
      width="440px"
    >
      <AppAlert
        v-if="createError"
        type="error"
        :title="createError"
        :closable="false"
      />
      <AppForm
        :model="createForm"
        label-position="top"
        @submit.prevent="onCreate"
      >
        <AppFormItem :label="t('apiTokens.nameLabel')">
          <AppInput
            v-model="createForm.name"
            :placeholder="t('apiTokens.namePlaceholder')"
            :maxlength="64"
            :disabled="creating"
          />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="createVisible = false">
          {{ t("apiTokens.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="creating"
          :disabled="creating"
          @click="onCreate"
        >
          {{ creating ? t("apiTokens.submitting") : t("apiTokens.submit") }}
        </AppButton>
      </template>
    </AppDialog>

    <AppDialog
      v-model="revealVisible"
      :title="t('apiTokens.revealTitle')"
      width="520px"
      :close-on-click-modal="false"
    >
      <AppAlert
        type="warning"
        :title="t('apiTokens.revealWarning')"
        :closable="false"
        class="token-warning"
      />
      <div class="secret-row">
        <code class="one-time-secret token-value">{{ revealedToken }}</code>
        <AppButton variant="secondary" size="sm" @click="copyToken">
          {{ t("apiTokens.copy") }}
        </AppButton>
      </div>
      <template #footer>
        <AppButton variant="primary" @click="revealVisible = false">
          {{ t("apiTokens.done") }}
        </AppButton>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.token-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.token-guide {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  background: var(--surface);
  border: 1px solid var(--line);
}

.guide-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: var(--space-3);
}

.guide-panel {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  background: var(--surface-raised);
  border: 1px solid var(--line);
}

.guide-heading {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
}

.guide-body {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.65;
}

.capability-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.capability {
  padding-top: var(--space-3);
  border-top: 1px solid var(--line);
}

.capability:first-child {
  padding-top: 0;
  border-top: 0;
}

.capability-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
}

.capability-head strong {
  color: var(--text);
  font-size: 13px;
}

.capability-desc {
  margin: var(--space-1) 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.token-security {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  padding: var(--space-4);
  background: var(--surface);
  border: 1px solid var(--line);
}

.guide-steps,
.guide-list {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
}

.guide-steps {
  padding-left: 20px;
}

.guide-list {
  padding-left: 18px;
}

.guide-steps li::marker {
  color: var(--accent);
  font-family: var(--font-mono);
}

.guide-list li::marker {
  color: var(--warning);
}

.snippets {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
}

.snippet {
  background: var(--surface);
  border: 1px solid var(--line);
}

.snippet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  padding: var(--space-1) var(--space-2) var(--space-1) var(--space-3);
  border-bottom: 1px solid var(--line);
}

.snippet-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.snippet-code {
  margin: 0;
  padding: var(--space-3);
  overflow-wrap: anywhere;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
}

.snippet-code code {
  font-family: inherit;
}

.token-prefix {
  font-family: var(--font-mono);
  color: var(--text-muted);
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.token-warning {
  margin-bottom: var(--space-4);
}

.secret-row {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.one-time-secret {
  flex: 1;
  min-width: 0;
  padding: var(--space-2) var(--space-3);
  font-family: var(--font-mono);
  font-size: 14px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  word-break: break-all;
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  user-select: all;
}

@media (max-width: 959px) {
  .guide-grid {
    grid-template-columns: minmax(0, 1fr);
    grid-template-areas:
      "what"
      "how"
      "security";
  }
}

@media (max-width: 639px) {
  .app-form :deep(.el-input) {
    width: 100%;
  }

  .snippet-code {
    overflow-x: auto;
    overflow-wrap: anywhere;
  }
}
</style>
