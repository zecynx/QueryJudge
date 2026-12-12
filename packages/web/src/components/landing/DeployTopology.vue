<script setup lang="ts">
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";

const { t } = useI18n();
</script>

<template>
  <div class="deploy-topology">
    <div class="deploy-options">
      <section class="deploy-option deploy-option--self">
        <header class="deploy-option-head">
          <LandingIcon name="server" :size="18" />
          <span>{{ t("page.landing.deploySelfHost") }}</span>
        </header>
        <div class="deploy-flow">
          <span class="deploy-node">{{ t("page.landing.deployRuntimeNode") }}</span>
          <span class="deploy-arrow" aria-hidden="true">→</span>
          <span class="deploy-node">{{ t("page.landing.deploySameOrigin") }}</span>
          <span class="deploy-arrow" aria-hidden="true">→</span>
          <span class="deploy-node deploy-node--data">
            <LandingIcon name="database" :size="14" />
            {{ t("page.landing.deployData") }}
          </span>
        </div>
      </section>

      <section class="deploy-option deploy-option--cf">
        <header class="deploy-option-head">
          <LandingIcon name="cloud" :size="18" />
          <span>{{ t("page.landing.deployCloudflare") }}</span>
        </header>
        <div class="deploy-flow">
          <span class="deploy-node">{{ t("page.landing.deployRuntimeCf") }}</span>
          <span class="deploy-arrow" aria-hidden="true">→</span>
          <span class="deploy-node deploy-node--data">
            <LandingIcon name="database" :size="14" />
            {{ t("page.landing.deployCfData") }}
          </span>
        </div>
      </section>
    </div>

    <p class="deploy-stack-line">{{ t("page.landing.deployStackLine") }}</p>
  </div>
</template>

<style scoped>
.deploy-topology {
  min-width: 0;
  border: 1px solid var(--line);
  background: var(--bg);
  padding: 20px;
}

.deploy-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}

.deploy-option {
  min-width: 0;
}

.deploy-option-head {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  font-size: 14px;
  font-weight: 600;
}

.deploy-flow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.deploy-node {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  background: var(--surface);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.5;
}

.deploy-arrow {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.deploy-stack-line {
  margin: 16px 0 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.6;
}

@media (max-width: 640px) {
  .deploy-topology {
    padding: 16px;
  }

  .deploy-options {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }

  /* Stack nodes vertically so a wrapped row never strands an arrow at line end. */
  .deploy-flow {
    flex-direction: column;
    align-items: flex-start;
  }

  .deploy-arrow {
    transform: rotate(90deg);
    margin-left: 10px;
  }
}
</style>
