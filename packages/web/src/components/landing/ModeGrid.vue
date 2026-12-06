<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface ModeStep {
  key: string;
  name: string;
  desc: string;
  humanLoad: number;
  fit: string;
}

const MODE_ICONS: Record<string, LandingIconName> = {
  cascade: "cascade",
  panel: "twin-model",
  humanLlm: "handoff",
  human: "two-users",
};

const { t, tm } = useI18n();
const cards = computed(() =>
  (tm("page.landing.modes") as ModeStep[]).map((mode) => ({
    ...mode,
    aiLoad: 100 - mode.humanLoad,
    icon: MODE_ICONS[mode.key] ?? "cascade",
  })),
);
</script>

<template>
  <ul class="mode-grid">
    <li
      v-for="(mode, index) in cards"
      :key="mode.key"
      class="mode-card"
      :class="{ 'mode-card--default': index === 0 }"
    >
      <div class="mode-card-head">
        <span class="mode-icon"><LandingIcon :name="mode.icon" /></span>
        <div class="mode-name-line">
          <span class="mode-name">{{ mode.name }}</span>
          <span v-if="index === 0" class="mode-default">
            {{ t("page.landing.modesDefault") }}
          </span>
        </div>
      </div>
      <p class="mode-desc">{{ mode.desc }}</p>
      <div class="mode-split">
        <div class="mode-split-labels">
          <span>{{ t("page.landing.modesAiShare") }} {{ mode.aiLoad }}%</span>
          <span>{{ t("page.landing.modesHumanShare") }} {{ mode.humanLoad }}%</span>
        </div>
        <div class="mode-split-track" aria-hidden="true">
          <span class="mode-split-ai" :style="{ width: `${mode.aiLoad}%` }" />
          <span class="mode-split-human" :style="{ width: `${mode.humanLoad}%` }" />
        </div>
      </div>
      <div class="mode-fit">
        <span class="mode-fit-label">{{ t("page.landing.modesFit") }}</span>
        <span>{{ mode.fit }}</span>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  padding: 1px;
  border: 1px solid var(--line);
  background: var(--line);
  list-style: none;
}

.mode-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 230px;
  padding: 24px;
  background: var(--surface);
}

.mode-card--default {
  background: var(--surface-raised);
  box-shadow: inset 0 2px 0 var(--accent);
}

.mode-card-head {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.mode-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  flex-shrink: 0;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text-muted);
}

.mode-card--default .mode-icon {
  border-color: var(--accent);
  color: var(--accent);
}

.mode-name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-height: 40px;
}

.mode-name {
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.mode-default {
  padding: 1px 6px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.5;
  white-space: nowrap;
}

.mode-desc {
  margin: 12px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.mode-split {
  margin-top: auto;
  padding-top: 16px;
}

.mode-split-labels {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.mode-split-track {
  display: flex;
  height: 6px;
  background: var(--surface-hover);
}

.mode-split-ai {
  background: var(--accent);
}

.mode-split-human {
  background: var(--line-strong);
}

.mode-fit {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-top: 14px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.mode-fit-label {
  color: var(--text-faint);
}

@media (max-width: 640px) {
  .mode-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .mode-card {
    min-height: 0;
    padding: 16px;
  }
}
</style>
