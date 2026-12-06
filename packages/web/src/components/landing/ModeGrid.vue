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
  humanRole: string;
  quality: string;
  qualityDetail: string;
  output: string;
  outputLevel: number;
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
  <div class="mode-board">
    <div class="mode-board-head">
      <span>{{ t("page.landing.modesBoardMode") }}</span>
      <span>{{ t("page.landing.modesBoardRoutine") }}</span>
      <span>{{ t("page.landing.modesBoardHuman") }}</span>
      <span>{{ t("page.landing.modesBoardQuality") }}</span>
      <span>{{ t("page.landing.modesBoardOutput") }}</span>
    </div>

    <ul class="mode-list">
      <li v-for="(mode, index) in cards" :key="mode.key" class="mode-row">
        <div class="mode-identity">
          <span class="mode-icon"><LandingIcon :name="mode.icon" :size="20" /></span>
          <div class="mode-identity-body">
            <div class="mode-name-line">
              <h3 class="mode-name">{{ mode.name }}</h3>
              <span v-if="index === 0" class="mode-default">
                {{ t("page.landing.modesDefault") }}
              </span>
            </div>
            <p class="mode-desc">
              {{ mode.desc }} <span class="mode-fit">· {{ mode.fit }}</span>
            </p>
          </div>
        </div>

        <div class="mode-routine">
          <span class="mode-label">{{ t("page.landing.modesBoardRoutine") }}</span>
          <div class="mode-split-track" aria-hidden="true">
            <span class="mode-split-ai" :style="{ width: `${mode.aiLoad}%` }" />
            <span class="mode-split-human" :style="{ width: `${mode.humanLoad}%` }" />
          </div>
          <span class="mode-routine-value">AI {{ mode.aiLoad }} / 人 {{ mode.humanLoad }}</span>
        </div>

        <div class="mode-human">
          <span class="mode-label">{{ t("page.landing.modesBoardHuman") }}</span>
          <span class="mode-human-value">{{ mode.humanRole }}</span>
        </div>

        <div class="mode-quality">
          <span class="mode-label">{{ t("page.landing.modesBoardQuality") }}</span>
          <span class="mode-quality-tag">{{ mode.quality }}</span>
          <span class="mode-quality-detail">{{ mode.qualityDetail }}</span>
        </div>

        <div class="mode-output">
          <span class="mode-label">{{ t("page.landing.modesBoardOutput") }}</span>
          <span class="mode-dots" aria-hidden="true">
            <span v-for="dot in 4" :key="dot" :class="{ 'is-on': dot <= mode.outputLevel }" />
          </span>
          <span class="mode-output-value">{{ mode.output }}</span>
        </div>
      </li>
    </ul>

    <p class="mode-board-foot">{{ t("page.landing.modesFootNote") }}</p>
  </div>
</template>

<style scoped>
.mode-board {
  --mode-columns: minmax(200px, 1.5fr) minmax(140px, 1fr) minmax(140px, 1fr)
    minmax(180px, 1.2fr) minmax(80px, 0.5fr);

  min-width: 0;
  border: 1px solid var(--line);
  background: var(--surface);
}

.mode-board-head {
  display: grid;
  grid-template-columns: var(--mode-columns);
  gap: 16px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
}

.mode-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.mode-row {
  display: grid;
  grid-template-columns: var(--mode-columns);
  align-items: center;
  gap: 16px;
  padding: 16px;
}

.mode-row + .mode-row {
  border-top: 1px solid var(--line);
}

.mode-identity {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.mode-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  flex-shrink: 0;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text-muted);
}

.mode-row:first-child .mode-icon {
  border-color: var(--accent);
  color: var(--accent);
}

.mode-identity-body {
  min-width: 0;
}

.mode-name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.mode-name {
  margin: 0;
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.3;
}

.mode-default {
  padding: 1px 5px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 1.5;
  white-space: nowrap;
}

.mode-desc {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.mode-fit {
  color: var(--text-faint);
}

.mode-routine {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.mode-split-track {
  display: flex;
  flex: 1;
  min-width: 48px;
  height: 6px;
  background: var(--surface-hover);
}

.mode-split-ai {
  background: var(--accent);
}

.mode-split-human {
  background: var(--line-strong);
}

.mode-routine-value {
  flex-shrink: 0;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.mode-human {
  min-width: 0;
  color: var(--text);
  font-size: 11px;
  line-height: 1.5;
}

.mode-quality {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.mode-quality-tag {
  padding: 1px 5px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 1.5;
  white-space: nowrap;
}

.mode-quality-detail {
  color: var(--text-faint);
}

.mode-output {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.mode-dots {
  display: flex;
  gap: 2px;
}

.mode-dots span {
  width: 8px;
  height: 8px;
  background: var(--surface-hover);
}

.mode-dots .is-on {
  background: var(--accent);
}

.mode-output-value {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  white-space: nowrap;
}

.mode-label {
  display: none;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
}

.mode-board-foot {
  margin: 0;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.7;
}

@media (max-width: 1100px) {
  .mode-routine {
    flex-wrap: wrap;
  }

  .mode-routine-value {
    flex-basis: 100%;
    text-align: right;
  }
}

@media (max-width: 960px) {
  .mode-board-head {
    display: none;
  }

  .mode-list {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 1px;
    background: var(--line);
  }

  .mode-row {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding: 16px;
    border-top: 0;
    background: var(--surface);
  }

  .mode-row + .mode-row {
    border-top: 0;
  }

  .mode-label {
    display: block;
  }

  .mode-routine {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px;
  }

  .mode-human {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: baseline;
    gap: 8px;
  }

  .mode-quality {
    display: grid;
    grid-template-columns: 64px auto minmax(0, 1fr);
    align-items: center;
    gap: 8px;
  }

  .mode-output {
    display: grid;
    grid-template-columns: 64px auto minmax(0, 1fr);
    align-items: center;
    gap: 8px;
  }

  .mode-split-track {
    min-width: 0;
  }
}

@media (max-width: 640px) {
  .mode-list {
    grid-template-columns: minmax(0, 1fr);
  }

  .mode-row {
    gap: 12px;
  }
}
</style>
