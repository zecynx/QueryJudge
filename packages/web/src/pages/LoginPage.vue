<script setup lang="ts">
import type { FormInstance, FormRules } from "element-plus";
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

import { ApiError } from "../api/client";
import { useAuthStore } from "../stores/auth";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const auth = useAuthStore();

const formRef = ref<FormInstance>();
const form = reactive({ email: "", password: "" });
const submitting = ref(false);
const errorMessage = ref("");
const setupOpen = ref(false);

const rules: FormRules = {
  email: [
    { required: true, message: t("page.login.emailRequired"), trigger: "blur" },
    { type: "email", message: t("page.login.emailInvalid"), trigger: "blur" },
  ],
  password: [{ required: true, message: t("page.login.passwordRequired"), trigger: "blur" }],
};

function errorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "invalid_credentials") {
    return t("page.login.errorInvalidCredentials");
  }
  return t("page.login.errorGeneric");
}

/** Where to land after login: the path the guard bounced us from, else home. */
function homePath(): string {
  const redirect = route.query.redirect;
  return typeof redirect === "string" && redirect.startsWith("/") ? redirect : "/";
}

onMounted(async () => {
  // Already signed in: go back to where we came from.
  if (await auth.fetchMe()) {
    await router.replace(homePath());
    return;
  }
  setupOpen.value = await auth.needsSetup().catch(() => false);
});

async function onSubmit(): Promise<void> {
  errorMessage.value = "";
  await formRef.value?.validate();
  submitting.value = true;
  try {
    await auth.login(form.email.trim(), form.password);
    await router.replace(homePath());
  } catch (err) {
    errorMessage.value = errorText(err);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <el-card class="login-card">
      <h1>{{ t("page.login.title") }}</h1>
      <el-alert
        v-if="setupOpen"
        type="warning"
        :title="t('page.login.setupOpen')"
        class="setup-alert"
      >
        <router-link to="/setup">{{ t("page.login.goSetup") }}</router-link>
      </el-alert>
      <el-alert v-if="errorMessage" type="error" :title="errorMessage" class="error-alert" />
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        @submit.prevent="onSubmit"
      >
        <el-form-item :label="t('page.login.email')" prop="email">
          <el-input v-model="form.email" type="email" :placeholder="t('page.login.emailPlaceholder')" />
        </el-form-item>
        <el-form-item :label="t('page.login.password')" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            :placeholder="t('page.login.passwordPlaceholder')"
          />
        </el-form-item>
        <el-button
          type="primary"
          native-type="submit"
          class="submit-button"
          :loading="submitting"
          :disabled="submitting"
        >
          {{ submitting ? t("page.login.submitting") : t("page.login.submit") }}
        </el-button>
      </el-form>
    </el-card>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f5f7fa;
}
.login-card {
  width: 400px;
}
.login-card h1 {
  margin: 0 0 16px;
  font-size: 20px;
}
.setup-alert,
.error-alert {
  margin-bottom: 16px;
}
.submit-button {
  width: 100%;
}
</style>
