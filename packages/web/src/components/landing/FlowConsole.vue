<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface FlowStep {
  title: string;
  desc: string;
}

const { t, tm } = useI18n();
const steps = computed(() => tm("page.landing.flow") as FlowStep[]);
const chromeLabels = ["flowConsoleConnect", "flowConsoleBuild", "flowConsoleReview"] as const;
const chromeIcons: LandingIconName[] = ["plug", "layers", "scale"];
</script>

<template>
  <div class="flow-console">
    <p class="console-sample">{{ t("page.landing.flowConsoleSampleUi") }}</p>

    <ol class="console-row">
      <li v-for="(step, index) in steps" :key="step.title" class="console-step">
        <div class="console-panel" aria-hidden="true">
          <div class="console-chrome">
            <LandingIcon :name="chromeIcons[index]" :size="16" />
            <span>{{ t(`page.landing.${chromeLabels[index]}`) }}</span>
          </div>

          <template v-if="index === 0">
            <div class="console-connectors">
              <div class="console-connector">
                <span>REST</span>
                <span class="console-status console-status--on">
                  {{ t("page.landing.flowConsoleConnected") }}
                </span>
              </div>
              <div class="console-connector">
                <span>Elasticsearch</span>
                <span class="console-status">{{ t("page.landing.flowConsoleTemplate") }}</span>
              </div>
              <div class="console-connector">
                <span>Solr</span>
                <span class="console-status">{{ t("page.landing.flowConsoleTemplate") }}</span>
              </div>
            </div>

            <div class="console-queries">
              <span class="console-label">{{ t("page.landing.flowConsoleQuerySet") }}</span>
              <span class="console-set-name">{{ t("page.landing.caseQuerySetName") }}</span>
              <div class="console-chips">
                <span>{{ t("page.landing.caseQueryHead") }}</span>
                <span>{{ t("page.landing.caseQueryAttribute") }}</span>
                <span>{{ t("page.landing.caseQueryLongTail") }}</span>
              </div>
            </div>
          </template>

          <template v-else-if="index === 1">
            <div class="console-form">
              <div class="console-field">
                <span>{{ t("page.landing.flowConsoleQuerySet") }}</span>
                <strong>{{ t("page.landing.caseQuerySetName") }}</strong>
              </div>
              <div class="console-field">
                <span>HAI</span>
                <strong>AI 级联 · {{ t("page.landing.flowConsoleDefault") }}</strong>
              </div>
              <div class="console-field">
                <span>{{ t("page.landing.flowConsoleGate") }}</span>
                <strong>标准题校准</strong>
              </div>
            </div>
            <span class="console-start">{{ t("page.landing.flowConsoleStart") }}</span>
          </template>

          <template v-else>
            <div class="console-review">
              <div class="console-review-row">
                <span>{{ t("page.landing.flowConsoleLow") }}</span>
                <span class="console-status console-status--warn">→</span>
              </div>
              <div class="console-review-row">
                <span>{{ t("page.landing.flowConsoleCategory") }}</span>
                <span class="console-status console-status--warn">→</span>
              </div>
              <div class="console-review-row">
                <span>{{ t("page.landing.flowConsoleAudit") }}</span>
                <span class="console-status">→</span>
              </div>
            </div>
          </template>
        </div>

        <h3 class="console-title">{{ step.title }}</h3>
        <p class="console-desc">{{ step.desc }}</p>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.flow-console {
  min-width: 0;
}

.console-sample {
  margin: 0 0 12px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
  text-align: right;
}

.console-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.console-step {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.console-step:not(:last-child)::after {
  position: absolute;
  top: 20px;
  left: 100%;
  width: 24px;
  height: 1px;
  background: var(--line-strong);
  content: "";
}

.console-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  box-sizing: border-box;
  min-height: 360px;
  padding: 20px;
  border: 1px solid var(--line);
  background: var(--surface);
}

.console-chrome {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
}

.console-connectors {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.console-connector {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 11px;
}

.console-status {
  color: var(--text-faint);
  white-space: nowrap;
}

.console-status--on {
  color: var(--accent);
}

.console-status--warn {
  color: var(--accent);
  font-size: 14px;
}

.console-queries {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: auto;
}

.console-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.04em;
}

.console-set-name {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.5;
}

.console-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.console-chips span {
  padding: 2px 5px;
  background: var(--bg);
  color: var(--text-muted);
  font-size: 9px;
  line-height: 1.6;
}

.console-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.console-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  background: var(--bg);
  font-size: 11px;
}

.console-field span {
  flex-shrink: 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
}

.console-field strong {
  overflow: hidden;
  color: var(--text);
  font-weight: 500;
  text-align: right;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.console-start {
  display: block;
  margin-top: auto;
  padding: 11px;
  /* Illustration only (not a button): outlined so it doesn't read as a live CTA. */
  border: 1px dashed var(--line-strong);
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: center;
  cursor: default;
  user-select: none;
}

.console-review {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.console-review-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  background: var(--bg);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}

.console-title {
  margin: 18px 0 0;
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.console-desc {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.7;
}

@media (max-width: 960px) {
  .console-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }

  .console-step:not(:last-child)::after {
    top: calc(100% + 1px);
    left: 20px;
    width: 1px;
    height: 24px;
  }

  .console-panel {
    min-height: 0;
  }
}
</style>
