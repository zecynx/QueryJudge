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
  return typeof redirect === "string" && redirect.startsWith("/") ? redirect : "/projects";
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
    <aside class="login-brand">
      <div class="brand-wordmark">QueryJudge</div>
      <p class="brand-tagline">{{ t("page.login.tagline") }}</p>
      <div class="brand-scale" aria-hidden="true">
        <span class="brand-scale-cell" style="background: var(--grade-0)">0</span>
        <span class="brand-scale-cell" style="background: var(--grade-1)">1</span>
        <span class="brand-scale-cell" style="background: var(--grade-2)">2</span>
        <span class="brand-scale-cell" style="background: var(--grade-3)">3</span>
      </div>
    </aside>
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
  gap: 64px;
  background: var(--paper);
  padding: 24px;
}
.login-brand {
  max-width: 320px;
}
.brand-wordmark {
  font-size: 32px;
  font-weight: 700;
  letter-spacing: -0.01em;
  color: var(--ink);
}
.brand-tagline {
  margin: 12px 0 24px;
  font-size: 15px;
  line-height: 1.7;
  color: var(--ink-soft);
}
.brand-scale {
  display: flex;
  gap: 6px;
}
.brand-scale-cell {
  width: 40px;
  height: 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 6px;
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.login-card {
  width: 400px;
}
@media (max-width: 860px) {
  .login-page {
    flex-direction: column;
    gap: 24px;
  }
  .login-brand {
    max-width: 400px;
    text-align: center;
  }
  .brand-scale {
    justify-content: center;
  }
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
