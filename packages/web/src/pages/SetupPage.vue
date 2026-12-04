<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError } from "../api/client";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const router = useRouter();
const auth = useAuthStore();

const formRef = ref<FormInstance>();
const form = reactive({ name: "", email: "", password: "", confirm: "" });
const submitting = ref(false);
const errorMessage = ref("");

const rules: FormRules = {
  name: [{ required: true, message: t("page.setup.nameRequired"), trigger: "blur" }],
  email: [
    { required: true, message: t("page.setup.emailRequired"), trigger: "blur" },
    { type: "email", message: t("page.setup.emailInvalid"), trigger: "blur" },
  ],
  password: [
    { required: true, message: t("page.setup.passwordRequired"), trigger: "blur" },
    { min: 8, message: t("page.setup.passwordMin"), trigger: "blur" },
  ],
  confirm: [{ required: true, message: t("page.setup.confirmRequired"), trigger: "blur" }],
};

onMounted(async () => {
  // Registration is first-user-only; a populated system belongs on /login.
  const open = await auth.needsSetup().catch(() => true);
  if (!open) {
    await router.replace("/login");
  }
});

async function onSubmit(): Promise<void> {
  errorMessage.value = "";
  await formRef.value?.validate();
  if (form.password !== form.confirm) {
    errorMessage.value = t("page.setup.passwordMismatch");
    return;
  }
  submitting.value = true;
  try {
    await auth.register(form.email.trim(), form.name.trim(), form.password);
    await router.replace("/");
  } catch (err) {
    if (err instanceof ApiError && err.code === "registration_closed") {
      await router.replace("/login");
      return;
    }
    errorMessage.value = t("page.setup.errorGeneric");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="setup-page">
    <el-card class="setup-card">
      <h1>{{ t("page.setup.title") }}</h1>
      <p class="description">{{ t("page.setup.description") }}</p>
      <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="error-alert" />
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="onSubmit"
      >
        <el-form-item :label="t('page.setup.name')" prop="name">
          <el-input v-model="form.name" :placeholder="t('page.setup.namePlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('page.setup.email')" prop="email">
          <el-input v-model="form.email" type="email" :placeholder="t('page.setup.emailPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('page.setup.password')" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            :placeholder="t('page.setup.passwordPlaceholder')"
          />
        </el-form-item>
        <el-form-item :label="t('page.setup.confirm')" prop="confirm">
          <el-input
            v-model="form.confirm"
            type="password"
            show-password
            :placeholder="t('page.setup.confirmPlaceholder')"
          />
        </el-form-item>
        <el-button
          type="primary"
          native-type="submit"
          class="submit-button"
          :loading="submitting"
          :disabled="submitting"
        >
          {{ submitting ? t("page.setup.submitting") : t("page.setup.submit") }}
        </el-button>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.setup-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg);
}
.setup-card {
  width: 400px;
}
.setup-card h1 {
  margin: 0 0 8px;
  font-size: 20px;
}
.description {
  margin: 0 0 16px;
  color: var(--text-muted);
}
.error-alert {
  margin-bottom: 16px;
}
.submit-button {
  width: 100%;
}
</style>
