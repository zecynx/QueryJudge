<script setup lang="ts">
import { computed, ref } from "vue";
import { useI18n } from "vue-i18n";

const { t } = useI18n();

/** The other blind vote, preset: the demo story is "two raters, one pair". */
const OTHER_VOTE = 3;

const selected = ref<number | null>(null);

const agreed = computed(() => selected.value === OTHER_VOTE);

function pick(grade: number): void {
  selected.value = grade;
}

function replay(): void {
  selected.value = null;
}
</script>

<template>
  <div class="hero-judge">
    <div class="hj-query">
      <span class="hj-label">{{ t("page.landing.hero.queryLabel") }}</span>
      <span class="hj-query-text">无线蓝牙耳机</span>
    </div>
    <div class="hj-product">
      <div class="hj-image" aria-hidden="true">🎧</div>
      <div class="hj-product-info">
        <div class="hj-title">音珀 A3 真无线蓝牙耳机 主动降噪 蓝牙5.4</div>
        <div class="hj-meta">数码 · ¥199.00</div>
      </div>
    </div>
    <div class="hj-grades" role="group" :aria-label="t('page.landing.hero.gradeGroupLabel')">
      <button
        v-for="g in [0, 1, 2, 3]"
        :key="g"
        type="button"
        class="hj-grade"
        :class="[`hj-grade--${g}`, { 'is-selected': selected === g }]"
        @click="pick(g)"
      >
        <span class="hj-grade-num">{{ g }}</span>
        <span class="hj-grade-label">{{ t(`page.rating.grade${g}`) }}</span>
      </button>
    </div>
    <transition name="hj-reveal">
      <div v-if="selected !== null" class="hj-result">
        <template v-if="agreed">
          <p class="hj-result-line">
            {{ t("page.landing.hero.agreed", { grade: selected }) }}
          </p>
          <p class="hj-result-sub">{{ t("page.landing.hero.agreedSub") }}</p>
        </template>
        <template v-else>
          <p class="hj-result-line">
            {{ t("page.landing.hero.disagreed", { yours: selected, other: OTHER_VOTE }) }}
          </p>
          <p class="hj-result-sub">{{ t("page.landing.hero.disagreedSub") }}</p>
        </template>
        <p class="hj-result-ndcg">{{ t("page.landing.hero.ndcgNote") }}</p>
        <button type="button" class="hj-replay" @click="replay">
          {{ t("page.landing.hero.replay") }}
        </button>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.hero-judge {
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 24px;
  max-width: 560px;
}
.hj-label {
  font-size: 12px;
  color: var(--ink-soft);
  margin-right: 8px;
}
.hj-query-text {
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
}
.hj-product {
  display: flex;
  gap: 16px;
  margin: 16px 0 20px;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--paper);
}
.hj-image {
  width: 64px;
  height: 64px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.hj-title {
  font-size: 15px;
  font-weight: 500;
  color: var(--ink);
  line-height: 1.5;
}
.hj-meta {
  margin-top: 6px;
  font-size: 13px;
  color: var(--ink-soft);
}
.hj-grades {
  display: flex;
  gap: 10px;
}
.hj-grade {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  padding: 10px 4px;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 8px;
  cursor: pointer;
  transition:
    transform 0.12s ease,
    box-shadow 0.12s ease;
}
.hj-grade:hover {
  transform: translateY(-1px);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.06);
}
.hj-grade:focus-visible {
  outline: 2px solid var(--ink);
  outline-offset: 2px;
}
.hj-grade-num {
  font-family: var(--font-mono);
  font-size: 20px;
  font-weight: 600;
}
.hj-grade-label {
  font-size: 12px;
  color: var(--ink-soft);
}
.hj-grade--0 .hj-grade-num {
  color: var(--grade-0);
}
.hj-grade--1 .hj-grade-num {
  color: var(--grade-1);
}
.hj-grade--2 .hj-grade-num {
  color: var(--grade-2);
}
.hj-grade--3 .hj-grade-num {
  color: var(--grade-3);
}
.hj-grade--0.is-selected {
  border-color: var(--grade-0);
  background: color-mix(in srgb, var(--grade-0) 10%, #fff);
}
.hj-grade--1.is-selected {
  border-color: var(--grade-1);
  background: color-mix(in srgb, var(--grade-1) 10%, #fff);
}
.hj-grade--2.is-selected {
  border-color: var(--grade-2);
  background: color-mix(in srgb, var(--grade-2) 10%, #fff);
}
.hj-grade--3.is-selected {
  border-color: var(--grade-3);
  background: color-mix(in srgb, var(--grade-3) 10%, #fff);
}
.hj-result {
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.hj-result-line {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  color: var(--ink);
}
.hj-result-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--ink-soft);
  line-height: 1.6;
}
.hj-result-ndcg {
  margin: 12px 0 0;
  font-size: 13px;
  color: var(--grade-3);
}
.hj-replay {
  margin-top: 12px;
  padding: 0;
  background: none;
  border: none;
  font-size: 13px;
  color: var(--ink-soft);
  text-decoration: underline;
  cursor: pointer;
}
.hj-reveal-enter-active {
  transition:
    opacity 0.25s ease,
    transform 0.25s ease;
}
.hj-reveal-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
@media (prefers-reduced-motion: reduce) {
  .hj-grade,
  .hj-reveal-enter-active {
    transition: none;
  }
}
</style>
