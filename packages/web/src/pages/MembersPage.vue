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
  FilterBar,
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
const search = ref("");
const statusFilter = ref("");

const editVisible = ref(false);
const editing = ref(false);
const editError = ref("");
const editFormRef = ref<FormInstance>();
const editForm = reactive({ id: "", name: "", status: "active" });

const editRules: FormRules = {
  name: [{ required: true, message: t("page.members.nameRequired"), trigger: "blur" }],
};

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
    width: 200,
    align: "right" as const,
    fixed: "right" as const,
  },
]);

const filteredMembers = computed(() => {
  const query = search.value.trim().toLowerCase();
  return members.value.filter((member) => {
    const matchesSearch =
      query === "" || [member.name, member.email].join(" ").toLowerCase().includes(query);
    const matchesStatus = statusFilter.value === "" || member.status === statusFilter.value;
    return matchesSearch && matchesStatus;
  });
});

const rows = computed<Record<string, unknown>[]>(
  () => filteredMembers.value as unknown as Record<string, unknown>[],
);

const statusOptions = computed(() => [
  { value: "active", label: t("page.members.statusActive") },
  { value: "disabled", label: t("page.members.statusDisabled") },
]);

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

function openEdit(member: Member): void {
  editForm.id = member.id;
  editForm.name = member.name;
  editForm.status = member.status;
  editError.value = "";
  editVisible.value = true;
}

function openEditRow(row: Record<string, unknown>): void {
  openEdit(asMember(row));
}

async function onEdit(): Promise<void> {
  editError.value = "";
  try {
    await editFormRef.value?.validate();
  } catch {
    return;
  }
  editing.value = true;
  try {
    await api(`/api/members/${editForm.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: editForm.name.trim(),
        status: editForm.status,
      }),
    });
    editVisible.value = false;
    await load();
  } catch (err) {
    editError.value =
      err instanceof ApiError && err.code === "last_admin"
        ? t("page.members.editErrorLastAdmin")
        : t("page.members.editError");
  } finally {
    editing.value = false;
  }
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
watch(editVisible, (visible) => {
  if (!visible) editFormRef.value?.resetFields();
});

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

    <FilterBar>
      <AppInput
        v-model="search"
        :placeholder="t('page.members.searchPlaceholder')"
        clearable
        class="search-input"
      />
      <AppSelect
        v-model="statusFilter"
        :options="statusOptions"
        :placeholder="t('page.members.statusFilter')"
        clearable
        class="status-filter"
      />
      <span class="total-text">{{ t("page.members.count", { count: filteredMembers.length }) }}</span>
    </FilterBar>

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
          <AppButton variant="ghost" size="sm" @click="openEditRow(row)">
            {{ t("page.members.edit") }}
          </AppButton>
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
      v-model="editVisible"
      :title="t('page.members.editDialogTitle')"
      width="440px"
    >
      <AppAlert
        v-if="editError"
        type="error"
        :title="editError"
        :closable="false"
      />
      <AppForm
        ref="editFormRef"
        :model="editForm"
        :rules="editRules"
        label-position="top"
        @submit.prevent="onEdit"
      >
        <AppFormItem :label="t('page.members.nameLabel')" prop="name">
          <AppInput
            v-model="editForm.name"
            :placeholder="t('page.members.namePlaceholder')"
            :maxlength="100"
          />
        </AppFormItem>
        <AppFormItem :label="t('page.members.status')">
          <AppSelect
            v-model="editForm.status"
            :options="statusOptions"
            class="dialog-field"
          />
        </AppFormItem>
      </AppForm>
      <template #footer>
        <AppButton variant="secondary" @click="editVisible = false">
          {{ t("page.members.cancel") }}
        </AppButton>
        <AppButton
          variant="primary"
          :loading="editing"
          :disabled="editing"
          @click="onEdit"
        >
          {{ editing ? t("page.members.saving") : t("page.members.save") }}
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

.search-input {
  width: 260px;
}

.status-filter {
  width: 150px;
}

.total-text {
  color: var(--text-muted);
  font-size: 12px;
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
  border-radius: var(--radius-md);
  user-select: all;
}

@media (max-width: 639px) {
  .search-input,
  .status-filter {
    width: 100%;
  }

  .app-form :deep(.el-input),
  .app-form :deep(.el-select) {
    width: 100%;
  }
}
</style>
