<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import LandingIcon from "./LandingIcon.vue";
import type { LandingIconName } from "./landing-icons";

interface QualityGate {
  title: string;
  desc: string;
}

const { t, tm } = useI18n();
const qc = computed(() => tm("page.landing.qc") as QualityGate[]);
const icons: LandingIconName[] = ["gate-check", "star-pulse", "blind-eye", "sample-grid"];
const branchKeys = ["qcGateFail", "qcDrift", "qcDisagree", "qcAuditBranch"] as const;
const stationKeys = ["calibration", "monitor", "blind", "audit"] as const;
</script>

<template>
  <div class="quality-gates">
    <div class="gate-map" aria-hidden="true">
      <span class="gate-map-label">{{ t("page.landing.qcMapLabel") }}</span>
      <div class="gate-rail">
        <div v-for="(_, index) in qc" :key="index" class="gate-station">
          <div class="gate-node" :class="`gate-node--${stationKeys[index]}`">
            <template v-if="index === 0">
              <span class="gate-post gate-post--left" />
              <span class="gate-post gate-post--right" />
              <span class="gate-top" />
              <span class="gate-gold gate-gold--one">G</span>
              <span class="gate-gold gate-gold--two">G</span>
            </template>

            <template v-else-if="index === 1">
              <svg class="gate-pulse" viewBox="0 0 88 44" fill="none">
                <path d="M0 32h14l7-20 10 30 10-18h12l7-12h18" stroke="currentColor" />
                <path class="gate-threshold" d="M0 20h88" />
              </svg>
            </template>

            <template v-else-if="index === 2">
              <span class="gate-card">A</span>
              <span class="gate-card">B</span>
              <span class="gate-merge">→</span>
              <span class="gate-arbiter">仲裁</span>
            </template>

            <template v-else>
              <span class="gate-dots">
                <span v-for="dot in 9" :key="dot" :class="{ 'is-on': dot === 3 || dot === 7 }" />
              </span>
            </template>
          </div>
          <span class="gate-branch">{{ t(`page.landing.${branchKeys[index]}`) }}</span>
        </div>
      </div>
    </div>

    <ul class="gate-notes">
      <li v-for="(item, index) in qc" :key="item.title" class="gate-note">
        <span class="gate-icon">
          <LandingIcon :name="icons[index]" :size="20" />
        </span>
        <h3 class="gate-title">{{ item.title }}</h3>
        <p class="gate-desc">{{ item.desc }}</p>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.quality-gates {
  display: flex;
  flex-direction: column;
  gap: 32px;
}

.gate-map {
  padding: 24px;
  overflow-x: auto;
  border: 1px solid var(--line);
  background: var(--bg);
}

.gate-map-label {
  display: block;
  margin-bottom: 16px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.gate-rail {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  min-width: 640px;
}

.gate-station {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
}

.gate-station:not(:last-child)::after {
  position: absolute;
  top: 95px;
  left: 50%;
  width: 100%;
  height: 1px;
  background: var(--line-strong);
  content: "";
}

.gate-node {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  box-sizing: border-box;
  width: 100%;
  height: 190px;
  background: var(--surface);
  color: var(--text-muted);
}

.gate-branch {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}

.gate-post {
  width: 2px;
  height: 120px;
  background: var(--line-strong);
}

.gate-top {
  position: absolute;
  top: 59px;
  width: 76px;
  height: 2px;
  background: var(--line-strong);
}

.gate-gold {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 44px;
  background: var(--surface-raised);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 9px;
}

.gate-gold--one {
  left: calc(50% - 54px);
  transform: rotate(-8deg);
}

.gate-gold--two {
  right: calc(50% - 54px);
  transform: rotate(8deg);
}

.gate-pulse {
  width: 150px;
  height: 76px;
  color: var(--accent);
  stroke-width: 1.5;
}

.gate-threshold {
  color: var(--line-strong);
  stroke-dasharray: 3 3;
}

.gate-card {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 38px;
  height: 50px;
  background: var(--surface-raised);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
}

.gate-merge {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 12px;
}

.gate-arbiter {
  padding: 4px 6px;
  background: var(--surface-raised);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 9px;
}

.gate-dots {
  display: grid;
  grid-template-columns: repeat(3, 16px);
  gap: 6px;
}

.gate-dots span {
  width: 16px;
  height: 16px;
  background: var(--surface-hover);
}

.gate-dots .is-on {
  background: var(--accent);
}

.gate-notes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 24px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.gate-note {
  min-width: 0;
}

.gate-icon {
  display: inline-flex;
  margin-bottom: 10px;
  color: var(--text-muted);
}

.gate-title {
  margin: 0;
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.gate-desc {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.75;
}

@media (max-width: 960px) {
  .gate-notes {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 640px) {
  .gate-map {
    padding: 16px;
  }

  .gate-rail {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
    min-width: 0;
  }

  .gate-station:not(:last-child)::after {
    top: calc(100% + 1px);
    left: 50%;
    width: 1px;
    height: 24px;
  }

  .gate-notes {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
