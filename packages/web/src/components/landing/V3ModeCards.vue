<script setup lang="ts">
import { nl3 } from "../../pages/newLandingV3Content";

const rows = nl3.modes.rows.map((mode) => ({
  ...mode,
  tag: "tag" in mode ? mode.tag : null,
}));
</script>

<template>
  <div class="mode-grid">
    <article
      v-for="mode in rows"
      :key="mode.mode"
      class="mode-card"
      :class="{ 'is-default': mode.tag }"
    >
      <header class="mode-head">
        <h3>{{ mode.mode }}</h3>
        <span v-if="mode.tag" class="mode-badge">{{ mode.tag }}</span>
      </header>
      <p class="mode-need">{{ mode.need }}</p>

      <div
        class="mode-meter"
        role="img"
        :aria-label="`AI 判分 ${mode.aiShare}% · 人工 ${100 - mode.aiShare}%`"
      >
        <span class="mode-meter-ai" :style="{ width: `${mode.aiShare}%` }" />
        <span class="mode-meter-human" :style="{ width: `${100 - mode.aiShare}%` }" />
      </div>
      <div class="mode-legend">
        <span><i class="mode-dot mode-dot--ai" aria-hidden="true" />AI 判分 {{ mode.aiShare }}%</span>
        <span><i class="mode-dot mode-dot--human" aria-hidden="true" />人工 {{ 100 - mode.aiShare }}%</span>
      </div>

      <dl class="mode-facts">
        <div>
          <dt>人工介入</dt>
          <dd>{{ mode.human }}</dd>
        </div>
        <div>
          <dt>怎么跑</dt>
          <dd>{{ mode.desc }}</dd>
        </div>
      </dl>
    </article>
  </div>
</template>

<style scoped>
.mode-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

.mode-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 24px;
  border: 1px solid var(--line);
  background: var(--surface);
}

.mode-card.is-default {
  border-color: color-mix(in srgb, var(--accent) 34%, var(--line));
  background: color-mix(in srgb, var(--accent) 4%, var(--surface));
  box-shadow: inset 0 2px 0 var(--accent);
}

.mode-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.mode-head h3 {
  margin: 0;
  color: var(--text);
  font-size: 21px;
  font-weight: 650;
  letter-spacing: -0.02em;
}

.mode-badge {
  padding: 2px 7px;
  background: var(--accent-fill);
  color: var(--on-accent);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 500;
}

.mode-need {
  margin: 6px 0 20px;
  color: var(--text-faint);
  font-size: 13px;
  line-height: 1.5;
}

.mode-meter {
  display: flex;
  height: 7px;
  overflow: hidden;
  background: var(--surface-raised);
}

.mode-meter-ai {
  background: var(--accent);
}

.mode-meter-human {
  background: var(--text-faint);
}

.mode-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin-top: 8px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.mode-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.mode-dot {
  width: 6px;
  height: 6px;
}

.mode-dot--ai {
  background: var(--accent);
}

.mode-dot--human {
  background: var(--text-faint);
}

.mode-facts {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 18px 0 0;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.mode-facts > div {
  display: grid;
  grid-template-columns: 68px minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
}

.mode-facts dt {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.mode-facts dd {
  margin: 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.6;
}

.mode-facts > div:first-child dd {
  color: var(--text);
  font-weight: 500;
}

@media (max-width: 760px) {
  .mode-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .mode-card {
    padding: 20px;
  }

  .mode-head h3 {
    font-size: 20px;
  }
}

@media (max-width: 480px) {
  .mode-facts > div {
    grid-template-columns: minmax(0, 1fr);
    gap: 3px;
  }
}
</style>
