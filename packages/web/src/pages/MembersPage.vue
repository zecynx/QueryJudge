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
  AppSelect,
  AppTag,
  DataTable,
  EmptyState,
  ErrorState,
  PageHeader,
  toast,
  type FormInstance,
  type FormRules,
} from "../ui";

const { t, te } = useI18n();

interface Member {
  id: string;
  email: string;
  name: string;
  status: string;
  createdAt: string;
  roles: string[];
}

const loading = ref(true);
const loadError = ref("");
const resetError = ref("");
const members = ref<Member[]>([]);
const availableRoles = ref<string[]>([]);

const inviteVisible = ref(false);
const inviting = ref(false);
const inviteError = ref("");
const inviteFormRef = ref<FormInstance>();
const inviteForm = reactive({ email: "", name: "", role: "" });

const passwordDialog = reactive({ visible: false, password: "" });

const inviteRules: FormRules = {
  email: [
    { required: true, message: t("page.members.emailRequired"), trigger: "blur" },
    { type: "email", message: t("page.members.emailInvalid"), trigger: "blur" },
  ],
  name: [{ required: true, message: t("page.members.nameRequired"), trigger: "blur" }],
  role: [{ required: true, message: t("page.members.roleRequired"), trigger: "change" }],
};

const columns = computed(() => [
  {
    key: "email",
    label: t("page.members.email"),
    minWidth: 220,
    overflowTooltip: true,
    mobile: { order: 10 },
  },
  { key: "name", label: t("page.members.name"), minWidth: 120, mobile: { primary: true } },
  { key: "roles", label: t("page.members.roles"), minWidth: 180, mobile: { order: 20 } },
  { key: "status", label: t("page.members.status"), width: 100, mobile: { order: 30 } },
  { key: "createdAt", label: t("page.members.createdAt"), width: 200, mobile: { order: 40 } },
  {
    key: "actions",
    label: t("page.members.actions"),
    width: 130,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const rows = computed<Record<string, unknown>[]>(
  () => members.value as unknown as Record<string, unknown>[],
);

const roleOptions = computed(() =>
  availableRoles.value.map((role) => ({ value: role, label: roleLabel(role) })),
);

function asMember(row: Record<string, unknown>): Member {
  return row as unknown as Member;
}

function rolesOf(row: Record<string, unknown>): string[] {
  return Array.isArray(row.roles) ? (row.roles as string[]) : [];
}

function roleLabel(role: string): string {
  const key = `page.members.role.${role}`;
  return te(key) ? t(key) : role;
}

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function statusText(status: string): string {
  return status === "disabled" ? t("page.members.statusDisabled") : t("page.members.statusActive");
}

function statusTone(status: string): "success" | "danger" {
  return status === "disabled" ? "danger" : "success";
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  resetError.value = "";
  try {
    const res = await api<{ members: Member[] }>("/api/members");
    members.value = res.members;
  } catch {
    loadError.value = t("page.members.loadError");
  } finally {
    loading.value = false;
  }
}

function openInvite(): void {
  inviteForm.email = "";
  inviteForm.name = "";
  inviteForm.role = "";
  inviteError.value = "";
  inviteVisible.value = true;
}

/** The initial password is returned exactly once by the API; surface it in a
 * dedicated dialog and never persist it anywhere else. */
function showInitialPassword(password: string): void {
  passwordDialog.password = password;
  passwordDialog.visible = true;
}

async function copyPassword(): Promise<void> {
  try {
    await navigator.clipboard.writeText(passwordDialog.password);
    toast.success(t("page.members.copySuccess"));
  } catch {
    toast.warning(t("page.members.copyFailed"));
  }
}

async function onInvite(): Promise<void> {
  inviteError.value = "";
  try {
    await inviteFormRef.value?.validate();
  } catch {
    return;
  }
  inviting.value = true;
  try {
    const res = await api<{ initialPassword: string }>("/api/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: inviteForm.email.trim(),
        name: inviteForm.name.trim(),
        role: inviteForm.role,
      }),
    });
    inviteVisible.value = false;
    await load();
    showInitialPassword(res.initialPassword);
  } catch (err) {
    inviteError.value =
      err instanceof ApiError && err.code === "email_taken"
        ? t("page.members.inviteErrorEmailTaken")
        : t("page.members.inviteError");
  } finally {
    inviting.value = false;
  }
}

async function onResetPassword(member: Member): Promise<void> {
  resetError.value = "";
  try {
    const res = await api<{ initialPassword: string }>(
      `/api/members/${member.id}/reset-password`,
      { method: "POST" },
    );
    showInitialPassword(res.initialPassword);
  } catch {
    resetError.value = t("page.members.resetError");
  }
}

function onResetRow(row: Record<string, unknown>): void {
  void onResetPassword(asMember(row));
}

// Reset the transient invite form and the one-time secret when their dialogs
// close.
watch(inviteVisible, (visible) => {
  if (!visible) inviteFormRef.value?.resetFields();
});
watch(
  () => passwordDialog.visible,
  (visible) => {
    if (!visible) passwordDialog.password = "";
  },
);

onMounted(async () => {
  await load();
  availableRoles.value = await api<{ roles: string[] }>("/api/roles/available")
    .then((res) => res.roles)
    .catch(() => []);
});
</script>

<template>
  <div class="members-page qj-page">
    <PageHeader :title="t('page.members.title')" :subtitle="t('page.members.subtitle')">
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openInvite">
          {{ t("page.members.invite") }}
        </AppButton>
      </template>
    </PageHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />
    <AppAlert v-if="resetError" type="error" :title="resetError" :closable="false" />

    <DataTable
      v-if="loading || members.length > 0"
      :columns="columns"
      :rows="rows"
      :loading="loading"
      :empty-text="t('page.members.empty')"
    >
      <template #cell-roles="{ row }">
        <span class="role-tags">
          <AppTag v-for="role in rolesOf(row)" :key="role" tone="neutral">
            {{ roleLabel(role) }}
          </AppTag>
        </span>
      </template>
      <template #cell-status="{ row }">
        <AppTag :tone="statusTone(String(row.status))">
          {{ statusText(String(row.status)) }}
        </AppTag>
      </template>
      <template #cell-createdAt="{ row }">
        {{ formatDate(String(row.createdAt)) }}
      </template>
      <template #cell-actions="{ row }">
        <div class="row-actions">
          <AppButton variant="ghost" size="sm" @click="onResetRow(row)">
            {{ t("page.members.resetPassword") }}
          </AppButton>
        </div>
      </template>
    </DataTable>
    <EmptyState
      v-else-if="!loadError"
      :title="t('page.members.empty')"
      :description="t('page.members.emptyHint')"
    >
      <template #actions>
        <AppButton variant="primary" size="sm" @click="openInvite">
          {{ t("page.members.invite") }}
        </AppButton>
      </template>
    </EmptyState>

    <AppDialog
      v-model="inviteVisible"
      :title="t('page.members.inviteDialogTitle')"
      width="440px"
    >
      <AppAlert
        v-if="inviteError"
        type="error"
        :title="inviteError"
        :closable="false"
      />
      <AppForm
        ref="inviteFormRef"
        :model="inviteForm"
        :rules="inviteRules"
        label-position="top"
        @submit.prevent="onInvite"
      >
        <AppFormItem :label="t('page.members.emailLabel')" prop="email">
          <AppInput
            v-model="inviteForm.email"
            autocomplete="email"
            :placeholder="t('page.members.emailPlaceholder')"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.members.nameLabel')" prop="name">
          <AppInput
            v-model="inviteForm.name"
            :placeholder="t('page.members.namePlaceholder')"
            :maxlength="100"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.members.roleLabel')" prop="role">
          <AppSelect
            v-model="inviteForm.role"
            :options="roleOptions"
            :placeholder="t('page.members.rolePlaceholder')"
            class="dialog-field"
          />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="inviteVisible = false">
          {{ t("page.members.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="inviting"
          :disabled="inviting"
          @click="onInvite"
        >
          {{ inviting ? t("page.members.submitting") : t("page.members.submit") }}
        </AppButton>
      </template>
    </AppDialog>

    <AppDialog
      v-model="passwordDialog.visible"
      :title="t('page.members.initialPasswordTitle')"
      width="440px"
      :close-on-click-modal="false"
    >
      <AppAlert
        type="warning"
        :title="t('page.members.initialPasswordWarning')"
        :closable="false"
        class="password-warning"
      />
      <div class="secret-row">
        <code class="one-time-secret password-value">{{ passwordDialog.password }}</code>
        <AppButton variant="secondary" size="sm" @click="copyPassword">
          {{ t("page.members.copyPassword") }}
        </AppButton>
      </div>
      <template #footer>
        <AppButton variant="primary" @click="passwordDialog.visible = false">
          {{ t("page.members.confirm") }}
        </AppButton>
      </template>
    </AppDialog>
  </div>
</template>

<style scoped>
.role-tags {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--space-1);
}

.row-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

.dialog-field {
  width: 100%;
}

.password-warning {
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
  font-size: 16px;
  letter-spacing: 1px;
  word-break: break-all;
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 0;
  user-select: all;
}

@media (max-width: 639px) {
  .app-form :deep(.el-input),
  .app-form :deep(.el-select) {
    width: 100%;
  }
}
</style>
