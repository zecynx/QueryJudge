<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRoute, useRouter } from "vue-router";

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
  if (submitting.value) return;
  errorMessage.value = "";
  try {
    await formRef.value?.validate();
  } catch {
    return;
  }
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
  <div class="login-page dark-surface">
    <div class="login-shell">
      <aside class="login-brand">
        <div class="brand-lockup">
          <span class="brand-mark" aria-hidden="true">QJ</span>
          <div>
            <div class="brand-wordmark">QueryJudge</div>
            <div class="brand-caption">{{ t("page.login.brandCaption") }}</div>
          </div>
        </div>
        <p class="brand-tagline">{{ t("page.login.tagline") }}</p>
        <div class="brand-scale" aria-hidden="true">
          <span class="brand-scale-cell brand-scale-cell--0">0</span>
          <span class="brand-scale-cell brand-scale-cell--1">1</span>
          <span class="brand-scale-cell brand-scale-cell--2">2</span>
          <span class="brand-scale-cell brand-scale-cell--3">3</span>
        </div>
      </aside>

      <section class="login-panel">
        <header class="login-panel-header">
          <h1>{{ t("page.login.title") }}</h1>
          <p class="login-panel-hint">{{ t("page.login.formHint") }}</p>
        </header>

        <AppAlert
          v-if="setupOpen"
          type="warning"
          :title="t('page.login.setupOpen')"
          :closable="false"
          class="panel-alert"
        >
          <router-link class="setup-link" to="/setup">{{ t("page.login.goSetup") }}</router-link>
        </AppAlert>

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
          <AppFormItem :label="t('page.login.email')" prop="email">
            <AppInput
              v-model="form.email"
              type="email"
              autocomplete="email"
              :placeholder="t('page.login.emailPlaceholder')"
            />
          </AppFormItem>
          <AppFormItem :label="t('page.login.password')" prop="password">
            <AppInput
              v-model="form.password"
              type="password"
              show-password
              autocomplete="current-password"
              :placeholder="t('page.login.passwordPlaceholder')"
            />
          </AppFormItem>
          <AppButton
            type="submit"
            variant="primary"
            class="submit-button"
            :loading="submitting"
            :disabled="submitting"
          >
            {{ submitting ? t("page.login.submitting") : t("page.login.submit") }}
          </AppButton>
        </AppForm>
      </section>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  position: fixed;
  inset: 0;
  display: flex;
  overflow-y: auto;
  min-height: 100vh;
  padding: var(--space-8) var(--space-6);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

.login-shell {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 400px;
  align-items: center;
  gap: clamp(var(--space-8), 9vw, 112px);
  width: 100%;
  max-width: 1040px;
  margin: auto;
}

.login-brand {
  max-width: 440px;
}

.brand-lockup {
  display: flex;
  align-items: center;
  gap: var(--space-3);
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.brand-wordmark {
  font-size: 32px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.1;
  color: var(--text);
}

.brand-caption {
  margin-top: var(--space-1);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.brand-tagline {
  margin: var(--space-6) 0;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1.8;
}

.brand-scale {
  display: flex;
  gap: var(--space-2);
}

.brand-scale-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  color: var(--bg);
  font-family: var(--font-mono);
  font-size: 15px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.brand-scale-cell--0 {
  background: var(--grade-0);
}

.brand-scale-cell--1 {
  background: var(--grade-1);
}

.brand-scale-cell--2 {
  background: var(--grade-2);
}

.brand-scale-cell--3 {
  background: var(--grade-3);
}

.login-panel {
  width: 100%;
  padding: var(--space-8);
  border: 1px solid var(--line);
  background: var(--surface);
}

.login-panel-header h1 {
  margin: 0;
  color: var(--text);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.login-panel-hint {
  margin: var(--space-1) 0 var(--space-6);
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
}

.panel-alert {
  margin-bottom: var(--space-4);
}

.setup-link {
  color: var(--accent);
  font-weight: 500;
}

.submit-button {
  width: 100%;
  height: 40px;
}

@media (max-width: 860px) {
  .login-shell {
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-6);
    max-width: 440px;
  }

  .login-brand {
    max-width: none;
    text-align: center;
  }

  .brand-lockup {
    justify-content: center;
  }

  .brand-tagline {
    margin: var(--space-4) 0;
  }

  .brand-scale {
    justify-content: center;
  }

  .login-panel {
    padding: var(--space-6);
  }
}
</style>
