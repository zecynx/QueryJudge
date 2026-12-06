<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface Capability {
  title: string;
  desc: string;
  comingSoon?: boolean;
}

const { t, tm } = useI18n();
const ai = computed(() => tm("page.landing.ai") as Capability[]);
const icons: LandingIconName[] = ["cascade", "model-stack", "recycle", "api", "report"];
</script>

<template>
  <div class="ai-stack">
    <section class="ai-layer ai-layer--api">
      <span class="ai-layer-label">{{ t("page.landing.aiLayerApi") }}</span>
      <div class="ai-api-row">
        <article class="ai-module ai-module--api">
          <span class="ai-module-icon">
            <LandingIcon :name="icons[3]" :size="18" />
          </span>
          <div>
            <h3 class="ai-module-title">{{ ai[3].title }}</h3>
            <p class="ai-module-desc">{{ ai[3].desc }}</p>
          </div>
        </article>
        <span class="ai-arrow" aria-hidden="true">→</span>
        <span class="ai-api-target">{{ t("page.landing.aiApiTarget") }}</span>
      </div>
    </section>

    <section class="ai-layer ai-layer--orchestration">
      <span class="ai-layer-label">{{ t("page.landing.aiLayerOrchestration") }}</span>
      <div class="ai-modules">
        <article v-for="(item, index) in ai.slice(0, 3)" :key="item.title" class="ai-module">
          <span class="ai-module-icon">
            <LandingIcon :name="icons[index]" :size="18" />
          </span>
          <div>
            <h3 class="ai-module-title">{{ item.title }}</h3>
            <p class="ai-module-desc">{{ item.desc }}</p>
          </div>
        </article>
      </div>
    </section>

    <section class="ai-layer ai-layer--output">
      <span class="ai-layer-label">{{ t("page.landing.aiLayerOutput") }}</span>
      <article class="ai-module ai-module--wide">
        <span class="ai-module-icon">
          <LandingIcon :name="icons[4]" :size="18" />
        </span>
        <div>
          <div class="ai-module-head">
            <h3 class="ai-module-title">{{ ai[4].title }}</h3>
            <span class="ai-coming-soon">{{ t("page.landing.aiComingSoon") }}</span>
          </div>
          <p class="ai-module-desc">{{ ai[4].desc }}</p>
        </div>
      </article>
    </section>

    <div class="ai-stack-foot">
      <span class="ai-layer-label">{{ t("page.landing.aiCostLevers") }}</span>
      <div class="ai-levers">
        <span>{{ t("page.landing.aiLeverCalls") }}</span>
        <span>{{ t("page.landing.aiLeverHuman") }}</span>
        <span>{{ t("page.landing.aiLeverReuse") }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ai-stack {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  border: 1px solid var(--line);
  background: var(--line);
}

.ai-layer {
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-sizing: border-box;
  min-height: 140px;
  padding: 24px;
  background: var(--surface);
}

.ai-layer-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
}

.ai-api-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.ai-module {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.ai-module-icon {
  display: inline-flex;
  flex-shrink: 0;
  margin-top: 1px;
  color: var(--text-muted);
}

.ai-module-title {
  margin: 0;
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.4;
}

.ai-module-desc {
  margin: 5px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.ai-arrow {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 14px;
}

.ai-api-target {
  padding: 4px 8px;
  background: var(--bg);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}

.ai-modules {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
}

.ai-module--wide {
  align-items: flex-start;
}

.ai-module-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.ai-coming-soon {
  padding: 1px 6px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 1.5;
}

.ai-stack-foot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 24px;
  padding: 18px 24px;
  background: var(--surface);
}

.ai-levers {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ai-levers span {
  padding: 3px 7px;
  background: var(--bg);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
}

@media (max-width: 640px) {
  .ai-layer {
    padding: 16px;
  }

  .ai-modules {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }
}
</style>
