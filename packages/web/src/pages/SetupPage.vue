<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import { ApiError } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppForm,
  AppFormItem,
  AppInput,
  type FormInstance,
  type FormRules,
} from "../ui";
import BrandLockup from "../components/BrandLockup.vue";
import ThemeToggle from "../components/ThemeToggle.vue";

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
  if (submitting.value) return;
  errorMessage.value = "";
  try {
    await formRef.value?.validate();
  } catch {
    return;
  }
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
    <ThemeToggle class="auth-theme-toggle" />
    <div class="setup-shell">
      <div class="setup-brand">
        <span class="setup-brand-name"><BrandLockup :width="108" :height="17" /></span>
        <span class="setup-eyebrow">{{ t("page.setup.eyebrow") }}</span>
      </div>

      <section class="setup-card">
        <h1>{{ t("page.setup.title") }}</h1>
        <p class="description">{{ t("page.setup.description") }}</p>

        <AppAlert
          v-if="errorMessage"
          type="error"
          :title="errorMessage"
          :closable="false"
          class="panel-alert"
        />

        <AppForm
          ref="formRef"
          :model="form"
          :rules="rules"
          label-position="top"
          @submit.prevent="onSubmit"
        >
          <AppFormItem :label="t('page.setup.name')" prop="name">
            <AppInput
              v-model="form.name"
              autocomplete="name"
              :placeholder="t('page.setup.namePlaceholder')"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.setup.email')" prop="email">
            <AppInput
              v-model="form.email"
              type="email"
              autocomplete="email"
              :placeholder="t('page.setup.emailPlaceholder')"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.setup.password')" prop="password">
            <AppInput
              v-model="form.password"
              type="password"
              show-password
              autocomplete="new-password"
              :placeholder="t('page.setup.passwordPlaceholder')"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.setup.confirm')" prop="confirm">
            <AppInput
              v-model="form.confirm"
              type="password"
              show-password
              autocomplete="new-password"
              :placeholder="t('page.setup.confirmPlaceholder')"
            />
          </AppFormItem>
          <AppButton
            type="submit"
            variant="primary"
            class="submit-button"
            :loading="submitting"
            :disabled="submitting"
          >
            {{ submitting ? t("page.setup.submitting") : t("page.setup.submit") }}
          </AppButton>
        </AppForm>
      </section>
    </div>
  </div>
</template>

<style scoped>
.setup-page {
  position: fixed;
  inset: 0;
  display: flex;
  overflow-y: auto;
  min-height: 100vh;
  padding: var(--space-8) var(--space-6);
  padding-top: max(var(--space-8), 56px);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.setup-shell {
  width: 100%;
  max-width: 440px;
  margin: auto;
}

.setup-brand {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-4);
}

.setup-brand-name {
  display: inline-flex;
  align-items: center;
  gap: var(--space-3);
}

.setup-eyebrow {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.setup-card {
  box-sizing: border-box;
  padding: var(--space-8);
  border: 1px solid var(--line);
  background: var(--surface);
}

.setup-card h1 {
  margin: 0 0 var(--space-2);
  color: var(--text);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.description {
  margin: 0 0 var(--space-6);
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.panel-alert {
  margin-bottom: var(--space-4);
}

.submit-button {
  width: 100%;
  height: 40px;
}

@media (max-width: 639px) {
  .setup-card {
    padding: var(--space-6);
  }
}
</style>
