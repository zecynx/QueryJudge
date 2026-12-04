<script setup lang="ts">
import { ElMessage, ElMessageBox } from "element-plus";
import { onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { api, ApiError } from "../api/client";

const { t } = useI18n();

interface ApiToken {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

const tokens = ref<ApiToken[]>([]);
const loading = ref(false);
const errorMessage = ref("");

const createVisible = ref(false);
const creating = ref(false);
const createError = ref("");
const tokenName = ref("");

const revealVisible = ref(false);
const revealedToken = ref("");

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
  tokenName.value = "";
  createError.value = "";
  createVisible.value = true;
}

/** The plaintext token is returned exactly once by the API; surface it in a
 * dedicated dialog and never persist it anywhere else. */
function showRevealedToken(token: string): void {
  revealedToken.value = token;
  revealVisible.value = true;
}

async function copyToken(): Promise<void> {
  try {
    await navigator.clipboard.writeText(revealedToken.value);
    ElMessage.success(t("apiTokens.copySuccess"));
  } catch {
    ElMessage.warning(t("apiTokens.copyFailed"));
  }
}

async function onCreate(): Promise<void> {
  if (creating.value) return;
  createError.value = "";
  const name = tokenName.value.trim();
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
  try {
    await ElMessageBox.confirm(
      t("apiTokens.revokeConfirm", { name: token.name }),
      t("apiTokens.revokeConfirmTitle"),
      {
        type: "warning",
        confirmButtonText: t("apiTokens.revoke"),
        cancelButtonText: t("apiTokens.cancel"),
      },
    );
  } catch {
    return;
  }
  try {
    await api<{ ok: true }>(`/api/tokens/${token.id}`, { method: "DELETE" });
    ElMessage.success(t("apiTokens.revokeSuccess"));
    await load();
  } catch {
    ElMessage.error(t("apiTokens.revokeError"));
  }
}

onMounted(load);
</script>

<template>
  <div class="api-tokens-page">
    <div class="page-header">
      <div>
        <h1 class="page-title">{{ t("apiTokens.title") }}</h1>
        <p class="page-subtitle">{{ t("apiTokens.subtitle") }}</p>
      </div>
      <el-button type="primary" @click="openCreate">{{ t("apiTokens.create") }}</el-button>
    </div>
    <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="page-error" />
    <el-card>
      <el-table v-loading="loading" :data="tokens">
        <el-table-column prop="name" :label="t('apiTokens.colName')" min-width="180" />
        <el-table-column :label="t('apiTokens.colPrefix')" min-width="140">
          <template #default="{ row }">
            <code class="token-prefix">{{ row.prefix }}</code>
          </template>
        </el-table-column>
        <el-table-column :label="t('apiTokens.colCreatedAt')" width="200">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column :label="t('apiTokens.colLastUsedAt')" width="200">
          <template #default="{ row }">{{ formatDate(row.lastUsedAt) }}</template>
        </el-table-column>
        <el-table-column :label="t('apiTokens.colStatus')" width="100">
          <template #default="{ row }">
            <el-tag :type="row.revokedAt ? 'danger' : 'success'" size="small">
              {{ row.revokedAt ? t("apiTokens.statusRevoked") : t("apiTokens.statusActive") }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('apiTokens.colActions')" width="100" fixed="right">
          <template #default="{ row }">
            <el-button
              link
              type="danger"
              :disabled="Boolean(row.revokedAt)"
              @click="onRevoke(row)"
            >
              {{ t("apiTokens.revoke") }}
            </el-button>
          </template>
        </el-table-column>
        <template #empty>{{ t("apiTokens.empty") }}</template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="createVisible"
      :title="t('apiTokens.createDialogTitle')"
      width="440px"
      @closed="tokenName = ''"
    >
      <el-alert v-if="createError" type="error" :title="createError" class="dialog-error" />
      <div class="form-field">
        <label class="form-label">{{ t("apiTokens.nameLabel") }}</label>
        <el-input
          v-model="tokenName"
          :placeholder="t('apiTokens.namePlaceholder')"
          maxlength="64"
          :disabled="creating"
          @keyup.enter="onCreate"
        />
      </div>
      <template #footer>
        <el-button @click="createVisible = false">{{ t("apiTokens.cancel") }}</el-button>
        <el-button type="primary" :loading="creating" :disabled="creating" @click="onCreate">
          {{ creating ? t("apiTokens.submitting") : t("apiTokens.submit") }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="revealVisible"
      :title="t('apiTokens.revealTitle')"
      width="520px"
      :close-on-click-modal="false"
      @closed="revealedToken = ''"
    >
      <el-alert
        type="warning"
        :title="t('apiTokens.revealWarning')"
        :closable="false"
        show-icon
        class="token-warning"
      />
      <div class="token-row">
        <code class="token-value">{{ revealedToken }}</code>
        <el-button size="small" @click="copyToken">{{ t("apiTokens.copy") }}</el-button>
      </div>
      <template #footer>
        <el-button type="primary" @click="revealVisible = false">
          {{ t("apiTokens.done") }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 16px;
}
.page-title {
  margin: 0;
  font-size: 20px;
}
.page-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  color: #909399;
}
.page-error {
  margin-bottom: 16px;
}
.dialog-error {
  margin-bottom: 16px;
}
.form-field {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.form-label {
  font-size: 13px;
  color: var(--ink);
}
.token-prefix {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.token-warning {
  margin-bottom: 16px;
}
.token-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.token-value {
  flex: 1;
  padding: 8px 12px;
  font-size: 14px;
  word-break: break-all;
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 4px;
  user-select: all;
}
</style>
