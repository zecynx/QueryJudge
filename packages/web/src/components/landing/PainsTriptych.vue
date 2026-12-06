<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface Pain {
  title: string;
  desc: string;
}

const { t, tm } = useI18n();
const pains = computed(() => tm("page.landing.pains") as Pain[]);
const icons: LandingIconName[] = ["chart-question", "clock-coin", "split-check"];
const visualTitles = [
  "painsVisualCompareTitle",
  "painsVisualQueueTitle",
  "painsVisualScriptsTitle",
] as const;
</script>

<template>
  <div class="pains-triptych">
    <article v-for="(pain, index) in pains" :key="pain.title" class="pain-panel">
      <div class="pain-visual" aria-hidden="true">
        <span class="pv-title">{{ t(`page.landing.${visualTitles[index]}`) }}</span>
        <div class="pv-canvas">
        <template v-if="index === 0">
          <div class="pv-compare">
            <div class="pv-result pv-result--before">
              <span class="pv-label">{{ t("page.landing.painsVisualBefore") }}</span>
              <span class="pv-product">头戴式 无线降噪耳机</span>
              <span class="pv-grade">?</span>
            </div>
            <div class="pv-result">
              <span class="pv-label">{{ t("page.landing.painsVisualAfter") }}</span>
              <span class="pv-product">头戴式 无线降噪耳机</span>
              <span class="pv-grade">?</span>
            </div>
            <span class="pv-delta">?</span>
          </div>
        </template>

        <template v-else-if="index === 1">
          <div class="pv-queue">
            <div v-for="row in 4" :key="row" class="pv-queue-row">
              <span class="pv-rank">{{ String(row).padStart(2, "0") }}</span>
              <span class="pv-queue-line" :style="{ width: `${82 - row * 9}%` }" />
            </div>
          </div>
          <div class="pv-queue-foot">
            <span class="pv-weeks">{{ t("page.landing.painsVisualWeeks") }}</span>
            <span class="pv-meter"><span class="pv-meter-fill" /></span>
          </div>
        </template>

        <template v-else>
          <div class="pv-scripts">
            <div class="pv-script">
              <span>{{ t("page.landing.painsScriptA") }}</span>
              <strong>2</strong>
            </div>
            <div class="pv-script">
              <span>{{ t("page.landing.painsScriptB") }}</span>
              <strong>1</strong>
            </div>
            <div class="pv-script">
              <span>{{ t("page.landing.painsScriptC") }}</span>
              <strong>3</strong>
            </div>
            <span class="pv-neq">≠</span>
          </div>
        </template>
        </div>
      </div>

      <span class="pain-icon">
        <LandingIcon :name="icons[index]" :size="20" />
      </span>
      <h3 class="pain-title">{{ pain.title }}</h3>
      <p class="pain-desc">{{ pain.desc }}</p>
    </article>
  </div>
</template>

<style scoped>
.pains-triptych {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
}

.pain-panel {
  min-width: 0;
}

.pain-visual {
  display: flex;
  flex-direction: column;
  gap: 18px;
  box-sizing: border-box;
  height: 300px;
  padding: 20px;
  overflow: hidden;
  background: var(--bg);
}

.pv-title {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.pv-canvas {
  display: flex;
  flex: 1;
  flex-direction: column;
  justify-content: center;
  min-height: 0;
}

.pain-icon {
  display: inline-flex;
  margin-bottom: 12px;
  margin-top: 16px;
  color: var(--text-muted);
}

.pain-title {
  margin: 0;
  color: var(--text);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.pain-desc {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.7;
}

.pv-compare {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.pv-result {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) 24px;
  align-items: center;
  gap: 10px;
  padding: 12px 10px;
  background: var(--surface);
}

.pv-result--before {
  background: var(--surface);
}

.pv-result--before .pv-product {
  color: var(--text-muted);
}

.pv-result--before .pv-grade {
  color: var(--text-faint);
}

.pv-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.pv-product {
  overflow: hidden;
  color: var(--text);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pv-grade {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--line-strong);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.pv-delta {
  position: absolute;
  top: 50%;
  right: 4px;
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 26px;
  line-height: 1;
  transform: translateY(-50%);
}

.pv-queue {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.pv-queue-row {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 30px;
  padding: 0 10px;
  background: var(--surface);
}

.pv-rank {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 9px;
}

.pv-queue-line {
  height: 4px;
  background: var(--line-strong);
}

.pv-queue-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.pv-weeks {
  padding: 2px 6px;
  border: 1px solid var(--line-strong);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}

.pv-meter {
  display: block;
  flex: 1;
  height: 4px;
  background: var(--surface-hover);
}

.pv-meter-fill {
  display: block;
  width: 22%;
  height: 100%;
  background: var(--accent);
}

.pv-scripts {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pv-script {
  display: flex;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 20px 6px;
  background: var(--surface);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}

.pv-script strong {
  color: var(--text);
  font-size: 28px;
  font-weight: 600;
  line-height: 1;
}

.pv-neq {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 20px;
  line-height: 1;
}

@media (max-width: 960px) {
  .pains-triptych {
    grid-template-columns: minmax(0, 1fr);
  }

  .pain-visual {
    height: 240px;
  }
}
</style>
