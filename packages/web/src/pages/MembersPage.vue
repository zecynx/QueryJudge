<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { ElMessage } from "element-plus";
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";

import { api, ApiError } from "../api/client";

const { t } = useI18n();

interface Member {
  id: string;
  email: string;
  name: string;
  status: string;
  createdAt: string;
  roles: string[];
}

const loading = ref(false);
const errorMessage = ref("");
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

function formatDate(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

function statusText(status: string): string {
  return status === "disabled" ? t("page.members.statusDisabled") : t("page.members.statusActive");
}

async function load(): Promise<void> {
  loading.value = true;
  errorMessage.value = "";
  try {
    const res = await api<{ members: Member[] }>("/api/members");
    members.value = res.members;
  } catch {
    errorMessage.value = t("page.members.loadError");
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
    ElMessage.success(t("page.members.copySuccess"));
  } catch {
    ElMessage.warning(t("page.members.copyFailed"));
  }
}

async function onInvite(): Promise<void> {
  inviteError.value = "";
  await inviteFormRef.value?.validate();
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
  errorMessage.value = "";
  try {
    const res = await api<{ initialPassword: string }>(
      `/api/members/${member.id}/reset-password`,
      { method: "POST" },
    );
    showInitialPassword(res.initialPassword);
  } catch {
    errorMessage.value = t("page.members.resetError");
  }
}

onMounted(async () => {
  await load();
  availableRoles.value = await api<{ roles: string[] }>("/api/roles/available")
    .then((res) => res.roles)
    .catch(() => []);
});
</script>

<template>
  <div class="members-page">
    <div class="page-header">
      <h1 class="page-title">{{ t("page.members.title") }}</h1>
      <el-button type="primary" @click="openInvite">{{ t("page.members.invite") }}</el-button>
    </div>
    <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="page-error" />
    <el-card>
      <el-table v-loading="loading" :data="members">
        <el-table-column prop="email" :label="t('page.members.email')" min-width="220" />
        <el-table-column prop="name" :label="t('page.members.name')" min-width="120" />
        <el-table-column :label="t('page.members.roles')" min-width="160">
          <template #default="{ row }">
            <el-tag v-for="role in row.roles" :key="role" size="small" class="role-tag">
              {{ role }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.members.status')" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'disabled' ? 'danger' : 'success'" size="small">
              {{ statusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.members.createdAt')" width="200">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column :label="t('page.members.actions')" width="120" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="onResetPassword(row)">
              {{ t("page.members.resetPassword") }}
            </el-button>
          </template>
        </el-table-column>
        <template #empty>{{ t("page.members.empty") }}</template>
      </el-table>
    </el-card>

    <el-dialog
      v-model="inviteVisible"
      :title="t('page.members.inviteDialogTitle')"
      width="440px"
      @closed="inviteFormRef?.resetFields()"
    >
      <el-alert v-if="inviteError" type="error" :title="inviteError" class="dialog-error" />
      <el-form
        ref="inviteFormRef"
        :model="inviteForm"
        :rules="inviteRules"
        label-position="top"
        @submit.prevent="onInvite"
      >
        <el-form-item :label="t('page.members.emailLabel')" prop="email">
          <el-input
            v-model="inviteForm.email"
            type="email"
            :placeholder="t('page.members.emailPlaceholder')"
          />
        </el-form-item>
        <el-form-item :label="t('page.members.nameLabel')" prop="name">
          <el-input
            v-model="inviteForm.name"
            :placeholder="t('page.members.namePlaceholder')"
            maxlength="100"
          />
        </el-form-item>
        <el-form-item :label="t('page.members.roleLabel')" prop="role">
          <el-select v-model="inviteForm.role" :placeholder="t('page.members.rolePlaceholder')">
            <el-option v-for="role in availableRoles" :key="role" :label="role" :value="role" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="inviteVisible = false">{{ t("page.members.cancel") }}</el-button>
        <el-button
          type="primary"
          native-type="submit"
          :loading="inviting"
          :disabled="inviting"
          @click="onInvite"
        >
          {{ inviting ? t("page.members.submitting") : t("page.members.submit") }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="passwordDialog.visible"
      :title="t('page.members.initialPasswordTitle')"
      width="440px"
      :close-on-click-modal="false"
    >
      <el-alert
        type="warning"
        :title="t('page.members.initialPasswordWarning')"
        :closable="false"
        show-icon
        class="password-warning"
      />
      <div class="password-row">
        <code class="password-value">{{ passwordDialog.password }}</code>
        <el-button size="small" @click="copyPassword">{{ t("page.members.copyPassword") }}</el-button>
      </div>
      <template #footer>
        <el-button type="primary" @click="passwordDialog.visible = false">
          {{ t("page.members.confirm") }}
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
.role-tag {
  margin-right: 4px;
}
.password-warning {
  margin-bottom: 16px;
}
.password-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.password-value {
  flex: 1;
  padding: 8px 12px;
  font-size: 16px;
  letter-spacing: 1px;
  background: var(--surface-raised);
  color: var(--text);
  border: 1px solid var(--line);
  border-radius: 4px;
  user-select: all;
}
</style>
