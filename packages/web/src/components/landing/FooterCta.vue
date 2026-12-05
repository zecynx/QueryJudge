<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import type { DemoRole } from "../../demo";
import type { LandingCta } from "../../landing-cta";
import { AppButton } from "../../ui";

const props = withDefaults(
  defineProps<{
    kind: LandingCta["kind"];
    entering?: boolean;
    error?: boolean;
  }>(),
  { entering: false, error: false },
);
const emit = defineEmits<{ enter: [role: DemoRole]; cta: [] }>();

const { t } = useI18n();

const isDemo = computed(() => props.kind === "demo");
const title = computed(() =>
  isDemo.value ? t("page.landing.footerCta") : t("page.landing.footerCtaSelfHost"),
);
const note = computed(() =>
  isDemo.value ? t("page.landing.footerNote") : t("page.landing.footerNoteSelfHost"),
);
const ctaLabel = computed(() => {
  switch (props.kind) {
    case "console":
      return t("page.landing.navConsole");
    case "setup":
      return t("page.landing.navSetup");
    default:
      return t("page.landing.navLogin");
  }
});
</script>

<template>
  <div class="footer-cta">
    <div class="footer-cta-copy">
      <p class="footer-cta-title">{{ title }}</p>
      <p class="footer-cta-note">{{ note }}</p>
      <p v-if="isDemo" class="footer-demo-note">
        {{ t("page.landing.heroDemoNote") }}
      </p>
      <p v-if="error" class="footer-cta-error" role="alert">
        {{ t("page.landing.heroDemoError") }}
      </p>
    </div>
    <div class="footer-cta-actions">
      <template v-if="isDemo">
        <AppButton
          variant="primary"
          :loading="entering"
          @click="emit('enter', 'rater')"
        >
          {{ t("page.landing.navDemoRater") }}
        </AppButton>
        <AppButton :loading="entering" @click="emit('enter', 'admin')">
          {{ t("page.landing.navDemoAdmin") }}
        </AppButton>
      </template>
      <AppButton v-else variant="primary" :loading="entering" @click="emit('cta')">
        {{ ctaLabel }}
      </AppButton>
    </div>
  </div>
</template>

<style scoped>
.footer-cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 24px;
  max-width: 1120px;
  margin: 0 auto;
  padding: 40px 24px;
}

.footer-cta-copy {
  min-width: 0;
}

.footer-cta-title {
  margin: 0;
  color: var(--text);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.3;
}

.footer-cta-note {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.footer-demo-note {
  max-width: 44em;
  margin: 10px 0 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.footer-cta-error {
  margin: 10px 0 0;
  color: var(--danger);
  font-size: 13px;
}

.footer-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 640px) {
  .footer-cta {
    align-items: flex-start;
    padding: 32px 16px;
  }

  .footer-cta-actions {
    width: 100%;
  }

  .footer-cta-actions :deep(.app-button) {
    flex: 1 1 auto;
    justify-content: center;
  }
}
</style>
