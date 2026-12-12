<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRouter } from "vue-router";

import BrandLockup from "../components/BrandLockup.vue";
import LandingIcon from "../components/landing/LandingIcon.vue";
import V3HeroProof from "../components/landing/V3HeroProof.vue";
import V3ModeCards from "../components/landing/V3ModeCards.vue";
import V3Results from "../components/landing/V3Results.vue";
import V3RunConsole from "../components/landing/V3RunConsole.vue";
import ThemeToggle from "../components/ThemeToggle.vue";
import { useDemoStatus } from "../composables/useDemoStatus";
import { GITHUB_URL, demoCredentials, type DemoRole } from "../demo";
import { resolveLandingCta } from "../landing-cta";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { AppButton } from "../ui";
import { nl3 } from "./newLandingV3Content";

const GATE_ICONS = ["scale", "star-pulse", "blind-eye", "sample-grid"] as const;

const router = useRouter();
const auth = useAuthStore();
const { demo: isDemoInstance } = useDemoStatus();

const entering = ref(false);
const enterError = ref(false);
const needsSetup = ref(false);
const scrolled = ref(false);
const copyState = ref<"idle" | "copied" | "error">("idle");

const cta = computed(() =>
  resolveLandingCta({
    loggedIn: auth.user !== null,
    demo: isDemoInstance.value,
    needsSetup: needsSetup.value,
  }),
);
const isDemo = computed(() => cta.value.kind === "demo");
const primaryLabel = computed(() => {
  switch (cta.value.kind) {
    case "console":
      return nl3.hero.ctaConsole;
    case "setup":
      return nl3.hero.ctaSetup;
    case "login":
      return nl3.hero.ctaLogin;
    default:
      return nl3.hero.ctaAdmin;
  }
});

function onScroll(): void {
  scrolled.value = window.scrollY > 8;
}

onMounted(async () => {
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  const loggedIn = await auth.fetchMe();
  if (!loggedIn && !isDemoInstance.value) {
    needsSetup.value = await auth.needsSetup().catch(() => false);
  }
});

onBeforeUnmount(() => window.removeEventListener("scroll", onScroll));

async function enterAs(role: DemoRole): Promise<void> {
  entering.value = true;
  enterError.value = false;
  try {
    const { email, password } = demoCredentials(role);
    await auth.login(email, password);
    useCurrentProjectStore().reset();
    await router.push("/projects");
  } catch {
    enterError.value = true;
  } finally {
    entering.value = false;
  }
}

async function onPrimary(): Promise<void> {
  switch (cta.value.kind) {
    case "demo":
      await enterAs("admin");
      return;
    case "console":
      await router.push("/projects");
      return;
    case "setup":
      await router.push("/setup");
      return;
    default:
      await router.push("/login");
  }
}

async function copyCode(): Promise<void> {
  try {
    if (!navigator.clipboard) throw new Error("clipboard unavailable");
    await navigator.clipboard.writeText(nl3.dev.code);
    copyState.value = "copied";
  } catch {
    copyState.value = "error";
  }
  window.setTimeout(() => {
    copyState.value = "idle";
  }, 1800);
}
</script>

<template>
  <div id="top" class="nl3">
    <header class="nl3-nav" :class="{ 'is-scrolled': scrolled }">
      <div class="nl3-nav-inner">
        <a class="nl3-brand" href="#top" aria-label="回到顶部">
          <BrandLockup :width="122" :height="20" />
        </a>
        <nav class="nl3-links" aria-label="页面导航">
          <a v-for="link in nl3.nav.links" :key="link.href" :href="link.href">{{ link.label }}</a>
        </nav>
        <div class="nl3-nav-actions">
          <a class="nl3-gh" :href="GITHUB_URL" target="_blank" rel="noopener">
            GitHub
            <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
              <path
                d="M3 9 9 3M4 3h5v5"
                fill="none"
                stroke="currentColor"
                stroke-width="1.2"
              />
            </svg>
          </a>
          <ThemeToggle />
          <AppButton variant="primary" size="sm" :loading="entering" @click="onPrimary">
            {{ primaryLabel }}
          </AppButton>
        </div>
      </div>
    </header>

    <main>
      <section class="nl3-hero">
        <div class="nl3-hero-copy">
          <p class="nl3-eyebrow">
            <span class="nl3-eyebrow-rule" aria-hidden="true" />
            {{ nl3.hero.eyebrow }}
          </p>
          <h1 class="nl3-h1">
            <span
              v-for="(line, index) in nl3.hero.titleLines"
              :key="line"
              class="nl3-h1-line"
              :class="{ 'nl3-h1-line--lead': index === 0 }"
            >{{ line }}</span>
          </h1>
          <p class="nl3-lead">{{ nl3.hero.sub }}</p>
          <div class="nl3-actions">
            <button
              class="nl3-btn nl3-btn--primary"
              type="button"
              :disabled="entering"
              @click="onPrimary"
            >
              {{ entering ? "进入中…" : primaryLabel }}
            </button>
            <button
              v-if="isDemo"
              class="nl3-link"
              type="button"
              :disabled="entering"
              @click="enterAs('rater')"
            >
              {{ nl3.hero.ctaRater }}
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path
                  d="M3 8h9M9 4.5 12.5 8 9 11.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </button>
            <a v-else class="nl3-link" href="#how">
              {{ nl3.hero.secondary }}
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path
                  d="M3 8h9M9 4.5 12.5 8 9 11.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </a>
          </div>
          <p v-if="isDemo" class="nl3-hint">{{ nl3.hero.hint }}</p>
          <p v-if="enterError" class="nl3-error" role="alert">演示登录失败，请稍后重试</p>
        </div>

        <V3HeroProof class="nl3-proof" />
      </section>

      <section class="nl3-facts" aria-label="产品要点">
        <dl class="nl3-facts-grid">
          <div v-for="fact in nl3.facts" :key="fact.label" class="nl3-fact">
            <dt class="nl3-fact-value">{{ fact.value }}</dt>
            <dd class="nl3-fact-label">{{ fact.label }}</dd>
            <dd class="nl3-fact-note">{{ fact.note }}</dd>
          </div>
        </dl>
        <p class="nl3-facts-note">{{ nl3.factsNote }}</p>
      </section>

      <section class="nl3-section nl3-problem">
        <span id="problem" class="nl3-anchor" aria-hidden="true" />
        <header class="nl3-head nl3-head--sticky">
          <span class="nl3-index">01 / 问题与解法</span>
          <h2 class="nl3-h2">
            <span v-for="line in nl3.problem.title" :key="line">{{ line }}</span>
          </h2>
          <p class="nl3-note">{{ nl3.problem.note }}</p>
        </header>

        <div class="nl3-problem-list">
          <article
            v-for="(row, index) in nl3.problem.rows"
            :key="row.pain"
            class="nl3-problem-row"
          >
            <span class="nl3-row-index" aria-hidden="true">0{{ index + 1 }}</span>
            <div class="nl3-pain">
              <span class="nl3-kicker nl3-kicker--danger">现状</span>
              <h3>{{ row.pain }}</h3>
              <p>{{ row.painDesc }}</p>
            </div>
            <div class="nl3-fix">
              <span class="nl3-kicker">用 QueryJudge</span>
              <h3>{{ row.fix }}</h3>
              <p>{{ row.fixDesc }}</p>
            </div>
          </article>
        </div>
      </section>

      <section class="nl3-section nl3-section--band">
        <header id="how" class="nl3-head">
          <span class="nl3-index">02 / 评测流程</span>
          <h2 class="nl3-h2">{{ nl3.how.title }}</h2>
          <p class="nl3-note">{{ nl3.how.note }}</p>
        </header>
        <V3RunConsole />
      </section>

      <section class="nl3-section">
        <header id="results" class="nl3-head nl3-head--left">
          <span class="nl3-index">03 / 量化结果</span>
          <h2 class="nl3-h2">
            <span v-for="line in nl3.results.title" :key="line">{{ line }}</span>
          </h2>
          <p class="nl3-note">{{ nl3.results.note }}</p>
        </header>
        <V3Results />
      </section>

      <section class="nl3-section">
        <header id="trust" class="nl3-head nl3-head--left">
          <span class="nl3-index">04 / 质量保障</span>
          <h2 class="nl3-h2">
            <span v-for="line in nl3.trust.title" :key="line">{{ line }}</span>
          </h2>
          <p class="nl3-note">{{ nl3.trust.note }}</p>
        </header>

        <ol class="nl3-gates">
          <li v-for="(gate, index) in nl3.trust.gates" :key="gate.name" class="nl3-gate">
            <div class="nl3-gate-top">
              <span class="nl3-gate-num">0{{ index + 1 }}</span>
              <span class="nl3-gate-icon">
                <LandingIcon :name="GATE_ICONS[index]" :size="20" />
              </span>
            </div>
            <h3>{{ gate.name }}</h3>
            <p class="nl3-gate-plain">{{ gate.plain }}</p>
            <p class="nl3-gate-desc">{{ gate.desc }}</p>
          </li>
        </ol>

        <p class="nl3-gate-summary">
          {{ nl3.trust.summary }}
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path
              d="M3 8h9M9 4.5 12.5 8 9 11.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
            />
          </svg>
        </p>
      </section>

      <section class="nl3-section">
        <header id="modes" class="nl3-head nl3-head--left">
          <span class="nl3-index">05 / 人机分工</span>
          <h2 class="nl3-h2">
            <span v-for="line in nl3.modes.title" :key="line">{{ line }}</span>
          </h2>
          <p class="nl3-note">{{ nl3.modes.note }}</p>
        </header>
        <V3ModeCards />
        <p class="nl3-caption">{{ nl3.modes.foot }}</p>
      </section>

      <section class="nl3-section nl3-section--band">
        <header id="compare" class="nl3-head nl3-head--left">
          <span class="nl3-index">06 / 方案对比</span>
          <h2 class="nl3-h2">{{ nl3.compare.title }}</h2>
          <p class="nl3-note">{{ nl3.compare.note }}</p>
        </header>

        <div class="nl3-compare-table-wrap">
          <table class="nl3-compare-table">
            <thead>
              <tr>
                <th scope="col"><span class="nl3-sr">维度</span></th>
                <th
                  v-for="(col, index) in nl3.compare.cols"
                  :key="col"
                  scope="col"
                  :class="{ 'is-us': index === 2 }"
                >
                  {{ col }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in nl3.compare.rows" :key="row.k">
                <th scope="row">{{ row.k }}</th>
                <td
                  v-for="(value, index) in row.v"
                  :key="index"
                  :class="{ 'is-us': index === 2 }"
                >
                  {{ value }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="nl3-compare-cards">
          <article
            v-for="(col, index) in nl3.compare.cols"
            :key="col"
            class="nl3-compare-card"
            :class="{ 'is-us': index === 2 }"
          >
            <h3>{{ col }}</h3>
            <dl>
              <div v-for="row in nl3.compare.rows" :key="row.k">
                <dt>{{ row.k }}</dt>
                <dd>{{ row.v[index] }}</dd>
              </div>
            </dl>
          </article>
        </div>

        <p class="nl3-compare-conclusion">{{ nl3.compare.conclusion }}</p>
      </section>

      <section class="nl3-section nl3-dev">
        <span id="dev" class="nl3-anchor" aria-hidden="true" />
        <header class="nl3-head nl3-head--sticky">
          <span class="nl3-index">07 / 接入与开源</span>
          <h2 class="nl3-h2">
            <span v-for="line in nl3.dev.title" :key="line">{{ line }}</span>
          </h2>
          <p class="nl3-note">{{ nl3.dev.note }}</p>
          <ul class="nl3-points">
            <li v-for="point in nl3.dev.points" :key="point">
              <LandingIcon name="gate-check" :size="17" />
              <span>{{ point }}</span>
            </li>
          </ul>
          <a class="nl3-btn nl3-btn--ghost" :href="GITHUB_URL" target="_blank" rel="noopener">
            {{ nl3.finalCta.github }}
            <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
              <path d="M3 9 9 3M4 3h5v5" fill="none" stroke="currentColor" stroke-width="1.2" />
            </svg>
          </a>
        </header>

        <div class="nl3-dev-visual">
          <div class="nl3-code">
            <div class="nl3-code-head">
              <span>{{ nl3.dev.codeLabel }}</span>
              <button class="nl3-copy" type="button" @click="copyCode">
                {{ copyState === "copied" ? "已复制" : copyState === "error" ? "复制失败" : "复制" }}
              </button>
              <span class="nl3-sr" aria-live="polite">
                {{ copyState === "copied" ? "已复制到剪贴板" : copyState === "error" ? "复制失败" : "" }}
              </span>
            </div>
            <pre><code>{{ nl3.dev.code }}</code></pre>
          </div>

          <ol class="nl3-chain">
            <li v-for="(item, index) in nl3.dev.chain" :key="item.label">
              <span class="nl3-chain-num">0{{ index + 1 }}</span>
              <span class="nl3-chain-label">{{ item.label }}</span>
              <strong>{{ item.value }}</strong>
            </li>
          </ol>
        </div>
      </section>

      <section class="nl3-section nl3-section--band">
        <span id="faq" class="nl3-anchor" aria-hidden="true" />
        <div class="nl3-faq-layout">
          <header class="nl3-head nl3-head--sticky">
            <span class="nl3-index">08 / 常见问题</span>
            <h2 class="nl3-h2">{{ nl3.faq.title }}</h2>
            <p class="nl3-note">{{ nl3.faq.note }}</p>
            <a class="nl3-faq-link" :href="GITHUB_URL" target="_blank" rel="noopener">
              在 GitHub 提问
              <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                <path d="M3 9 9 3M4 3h5v5" fill="none" stroke="currentColor" stroke-width="1.2" />
              </svg>
            </a>
          </header>

          <div class="nl3-faq">
            <details v-for="item in nl3.faq.items" :key="item.q">
              <summary>{{ item.q }}</summary>
              <p>{{ item.a }}</p>
            </details>
          </div>
        </div>
      </section>

      <section class="nl3-final">
        <div class="nl3-final-inner">
          <div>
            <h2>
              <span v-for="line in nl3.finalCta.title" :key="line">{{ line }}</span>
            </h2>
            <p>{{ isDemo ? nl3.finalCta.note : nl3.finalCta.noteSelfHosted }}</p>
          </div>
          <div class="nl3-final-actions">
            <template v-if="isDemo">
              <button
                class="nl3-btn nl3-btn--inverse"
                type="button"
                :disabled="entering"
                @click="enterAs('admin')"
              >
                {{ nl3.finalCta.admin }}
              </button>
              <button
                class="nl3-btn nl3-btn--inverse-outline"
                type="button"
                :disabled="entering"
                @click="enterAs('rater')"
              >
                {{ nl3.finalCta.rater }}
              </button>
            </template>
            <template v-else>
              <button class="nl3-btn nl3-btn--inverse" type="button" @click="onPrimary">
                {{ primaryLabel }}
              </button>
              <a
                class="nl3-btn nl3-btn--inverse-outline"
                :href="GITHUB_URL"
                target="_blank"
                rel="noopener"
              >
                {{ nl3.finalCta.github }}
              </a>
            </template>
            <p class="nl3-final-note">
              {{ isDemo ? nl3.footer.reset : "开源 · AGPL-3.0 · 可自托管" }}
            </p>
          </div>
        </div>
      </section>
    </main>

    <footer class="nl3-footer">
      <div class="nl3-footer-inner">
        <BrandLockup :width="76" :height="13" />
        <div class="nl3-footer-meta">
          <a :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
          <span aria-hidden="true">·</span>
          <span>{{ nl3.footer.license }}</span>
          <template v-if="isDemoInstance">
            <span aria-hidden="true">·</span>
            <span>{{ nl3.footer.reset }}</span>
          </template>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.nl3 {
  min-height: 100vh;
  overflow-x: clip;
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  scroll-behavior: smooth;
}

:global(body:has(.nl3)) {
  margin: 0;
}

.nl3 a {
  color: inherit;
}

.nl3 :focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 3px;
}

/* ---------- Nav ---------- */
.nl3-nav {
  position: sticky;
  top: 0;
  z-index: 30;
  border-bottom: 1px solid transparent;
  background: color-mix(in srgb, var(--bg) 86%, transparent);
  backdrop-filter: blur(14px);
  transition: border-color var(--motion);
}

.nl3-nav.is-scrolled {
  border-bottom-color: var(--line);
}

.nl3-nav-inner {
  display: flex;
  align-items: center;
  gap: 36px;
  max-width: 1200px;
  height: 64px;
  margin: 0 auto;
  padding: 0 32px;
}

.nl3-brand {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
}

.nl3-links {
  display: flex;
  align-items: center;
  gap: 24px;
  margin-right: auto;
}

.nl3-links a,
.nl3-gh {
  color: var(--text-muted);
  font-size: 13px;
  text-decoration: none;
  transition: color var(--motion);
}

.nl3-links a:hover,
.nl3-gh:hover {
  color: var(--text);
}

.nl3-nav-actions {
  display: flex;
  align-items: center;
  gap: 14px;
}

.nl3-gh {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* ---------- Shared type ---------- */
.nl3-hero,
.nl3-section,
.nl3-facts,
.nl3-footer-inner {
  max-width: 1200px;
  margin: 0 auto;
  padding-right: 32px;
  padding-left: 32px;
}

.nl3-section {
  padding-top: 96px;
  padding-bottom: 96px;
}

.nl3-section--band {
  position: relative;
  z-index: 0;
  isolation: isolate;
}

.nl3-section--band::before {
  position: absolute;
  z-index: -1;
  inset: 0 50% 0 auto;
  width: 100vw;
  transform: translateX(50%);
  border-block: 1px solid var(--line);
  background: var(--surface);
  content: "";
}

.nl3-index {
  display: inline-block;
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
}

.nl3-h2 {
  margin: 12px 0 0;
  color: var(--text);
  font-size: clamp(28px, 2.8vw, 38px);
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.18;
}

.nl3-h2 span {
  display: block;
}

.nl3-note {
  max-width: 620px;
  margin: 16px 0 0;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1.7;
  text-wrap: pretty;
}

.nl3-head {
  max-width: 720px;
  margin-bottom: 44px;
  scroll-margin-top: 88px;
}

.nl3-head--left {
  max-width: 760px;
}

.nl3-head--sticky {
  position: sticky;
  top: 88px;
  align-self: start;
}

.nl3-caption {
  margin: 18px 0 0;
  color: var(--text-faint);
  font-size: 12px;
  text-align: right;
}

.nl3-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

/* ---------- Hero ---------- */
.nl3-hero {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 1.06fr) minmax(0, 0.94fr);
  align-items: center;
  gap: 64px;
  padding-top: 76px;
  padding-bottom: 48px;
}

.nl3-eyebrow {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 0 0 22px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.04em;
}

.nl3-eyebrow-rule {
  width: 26px;
  height: 1px;
  background: var(--accent);
}

.nl3-h1 {
  margin: 0;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.14;
}

.nl3-h1-line {
  display: block;
  color: var(--text);
  font-size: clamp(32px, 3.5vw, 50px);
}

.nl3-h1-line--lead {
  margin-bottom: 5px;
  color: var(--text-muted);
  font-size: clamp(20px, 1.85vw, 27px);
  font-weight: 500;
  letter-spacing: 0;
  line-height: 1.35;
}

.nl3-lead {
  max-width: 560px;
  margin: 24px 0 0;
  color: var(--text-muted);
  font-size: 17px;
  line-height: 1.75;
  text-wrap: pretty;
}

.nl3-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 14px 24px;
  margin-top: 32px;
}

.nl3-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  height: 46px;
  padding: 0 20px;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  font: inherit;
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
  text-decoration: none;
  cursor: pointer;
  transition:
    background var(--motion),
    border-color var(--motion),
    color var(--motion);
}

.nl3-btn:disabled {
  opacity: 0.7;
  cursor: wait;
}

.nl3-btn--primary {
  border-color: var(--accent-fill);
  background: var(--accent-fill);
  color: var(--on-accent);
}

.nl3-btn--primary:hover:not(:disabled) {
  border-color: var(--accent-fill-hover);
  background: var(--accent-fill-hover);
}

.nl3-btn--ghost {
  border-color: var(--line-strong);
  background: transparent;
  color: var(--text);
}

.nl3-btn--ghost:hover {
  background: var(--surface-hover);
}

.nl3-btn--inverse {
  border-color: var(--on-accent);
  background: var(--on-accent);
  color: var(--accent-fill);
}

.nl3-btn--inverse:hover:not(:disabled) {
  border-color: color-mix(in srgb, var(--on-accent) 82%, transparent);
  background: color-mix(in srgb, var(--on-accent) 82%, transparent);
}

.nl3-btn--inverse-outline {
  border-color: color-mix(in srgb, var(--on-accent) 38%, transparent);
  background: transparent;
  color: var(--on-accent);
}

.nl3-btn--inverse-outline:hover {
  border-color: color-mix(in srgb, var(--on-accent) 65%, transparent);
  background: color-mix(in srgb, var(--on-accent) 10%, transparent);
}

.nl3-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 32px;
  padding: 6px 0;
  border: 0;
  background: none;
  color: var(--text);
  font: inherit;
  font-size: 14px;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
}

.nl3-link svg {
  color: var(--accent);
  transition: transform var(--motion);
}

.nl3-link:hover svg {
  transform: translateX(3px);
}

.nl3-hint {
  margin: 14px 0 0;
  color: var(--text-faint);
  font-size: 12px;
}

.nl3-error {
  margin: 10px 0 0;
  color: var(--danger);
  font-size: 13px;
}

.nl3-proof {
  align-self: center;
}

/* ---------- Facts ---------- */
.nl3-facts {
  padding-bottom: 36px;
}

.nl3-facts-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  margin: 0;
  border-top: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
}

.nl3-fact {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 20px 24px 18px;
  border-left: 1px solid var(--line);
}

.nl3-fact:first-child {
  border-left: 0;
  padding-left: 0;
}

.nl3-fact-value {
  order: 1;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 26px;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1.1;
  font-variant-numeric: tabular-nums;
}

.nl3-fact-label {
  order: 2;
  margin-top: 6px;
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.nl3-fact-note {
  order: 3;
  margin: 3px 0 0;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.5;
}

.nl3-facts-note {
  margin: 10px 0 0;
  color: var(--text-faint);
  font-size: 11px;
  text-align: right;
}

/* ---------- Problem ---------- */
.nl3-problem {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 0.82fr) minmax(0, 1.18fr);
  gap: 72px;
  align-items: start;
}

/* Anchor targets must stay out of sticky headers. Scrolling to a sticky
 * header stops at its pinned position and leaves the adjacent column above
 * the viewport. These 1px boxes sit at the section's content top instead. */
.nl3-anchor {
  position: absolute;
  top: 96px;
  width: 1px;
  height: 1px;
  pointer-events: none;
  scroll-margin-top: 88px;
}

.nl3-problem-list {
  display: flex;
  flex-direction: column;
}

.nl3-problem-row {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) minmax(0, 1fr);
  gap: 28px;
  padding: 28px 0;
  border-top: 1px solid var(--line);
}

.nl3-problem-row:first-child {
  padding-top: 0;
  border-top: 0;
}

.nl3-row-index {
  padding-top: 4px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.nl3-kicker {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.05em;
}

.nl3-kicker--danger {
  color: var(--danger);
}

.nl3-pain h3,
.nl3-fix h3 {
  margin: 8px 0 7px;
  color: var(--text);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.015em;
  line-height: 1.35;
}

.nl3-pain p,
.nl3-fix p {
  margin: 0;
  color: var(--text-muted);
  font-size: 14.5px;
  line-height: 1.7;
  text-wrap: pretty;
}

.nl3-fix {
  padding-left: 28px;
  border-left: 1px solid var(--line);
}

/* ---------- Trust ---------- */
.nl3-gates {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 28px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.nl3-gate {
  min-width: 0;
  padding-top: 20px;
  border-top: 1px solid var(--line-strong);
}

.nl3-gate-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.nl3-gate-num {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.nl3-gate-icon {
  display: inline-flex;
  color: var(--accent);
}

.nl3-gate h3 {
  margin: 24px 0 4px;
  color: var(--text);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.nl3-gate-plain {
  margin: 0;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}

.nl3-gate-desc {
  margin: 12px 0 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.7;
  text-wrap: pretty;
}

.nl3-gate-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 40px 0 0;
  padding-top: 20px;
  border-top: 1px solid var(--line);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 13px;
}

.nl3-gate-summary svg {
  color: var(--accent);
}

/* ---------- Compare ---------- */
.nl3-compare-table-wrap {
  overflow-x: auto;
  border: 1px solid var(--line-strong);
  background: var(--bg);
}

.nl3-compare-table {
  width: 100%;
  min-width: 560px;
  border-collapse: collapse;
  font-size: 14px;
}

.nl3-compare-table th,
.nl3-compare-table td {
  padding: 14px 18px;
  border-top: 1px solid var(--line);
  text-align: left;
  vertical-align: top;
}

.nl3-compare-table thead th {
  border-top: 0;
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 600;
}

.nl3-compare-table tbody th {
  width: 130px;
  color: var(--text-muted);
  font-weight: 500;
}

.nl3-compare-table td {
  color: var(--text-muted);
}

.nl3-compare-table .is-us {
  background: color-mix(in srgb, var(--accent) 6%, transparent);
  color: var(--text);
  font-weight: 500;
}

.nl3-compare-table thead .is-us {
  color: var(--accent);
}

.nl3-compare-cards {
  display: none;
}

.nl3-compare-conclusion {
  margin: 18px 0 0;
  color: var(--text-muted);
  font-size: 14px;
}

/* ---------- Dev ---------- */
.nl3-dev {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.1fr);
  gap: 72px;
  align-items: start;
}

.nl3-dev .nl3-head {
  max-width: 100%;
  margin-bottom: 0;
}

.nl3-points {
  display: flex;
  flex-direction: column;
  gap: 9px;
  margin: 28px 0 24px;
  padding: 0;
  list-style: none;
}

.nl3-points li {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--text);
  font-size: 14.5px;
  line-height: 1.6;
}

.nl3-points svg {
  flex-shrink: 0;
  margin-top: 1px;
  color: var(--success);
}

.nl3-dev-visual {
  display: grid;
  gap: 16px;
}

.nl3-code {
  border: 1px solid var(--line-strong);
  background: var(--surface);
}

.nl3-code-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.nl3-copy {
  min-height: 24px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-family: var(--font-sans);
  font-size: 11px;
  cursor: pointer;
}

.nl3-copy:hover {
  border-color: var(--line-strong);
  color: var(--text);
}

.nl3-code pre {
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.8;
}

.nl3-chain {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  margin: 0;
  padding: 0;
  border: 1px solid var(--line);
  background: var(--bg);
  list-style: none;
}

.nl3-chain li {
  display: grid;
  gap: 4px;
  min-width: 0;
  padding: 14px;
  border-left: 1px solid var(--line);
}

.nl3-chain li:first-child {
  border-left: 0;
}

.nl3-chain-num {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
}

.nl3-chain-label {
  color: var(--text-faint);
  font-size: 11px;
}

.nl3-chain strong {
  overflow: hidden;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ---------- FAQ ---------- */
.nl3-faq-layout {
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.2fr);
  gap: 72px;
  align-items: start;
}

.nl3-faq-layout .nl3-head {
  max-width: 100%;
  margin-bottom: 0;
}

.nl3-faq-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 20px;
  color: var(--accent);
  font-size: 13px;
  text-decoration: none;
}

.nl3-faq-link:hover {
  color: var(--accent-strong);
}

.nl3-faq {
  border-top: 1px solid var(--line);
}

.nl3-faq details {
  border-bottom: 1px solid var(--line);
}

.nl3-faq summary {
  display: flex;
  justify-content: space-between;
  gap: 20px;
  padding: 18px 2px;
  color: var(--text);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.45;
  list-style: none;
  cursor: pointer;
}

.nl3-faq summary::-webkit-details-marker {
  display: none;
}

.nl3-faq summary::after {
  flex-shrink: 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 16px;
  font-weight: 400;
  content: "+";
}

.nl3-faq details[open] summary::after {
  content: "−";
}

.nl3-faq details p {
  max-width: 660px;
  margin: 0;
  padding: 0 2px 20px;
  color: var(--text-muted);
  font-size: 14.5px;
  line-height: 1.75;
  text-wrap: pretty;
}

/* ---------- Final ---------- */
.nl3-final {
  background: var(--accent-fill);
  color: var(--on-accent);
}

.nl3-final-inner {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr);
  align-items: center;
  gap: 48px;
  max-width: 1200px;
  margin: 0 auto;
  padding: 64px 32px;
}

.nl3-final h2 {
  margin: 0;
  font-size: clamp(28px, 3vw, 38px);
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.18;
}

.nl3-final h2 span {
  display: block;
}

.nl3-final p {
  max-width: 540px;
  margin: 14px 0 0;
  color: color-mix(in srgb, var(--on-accent) 92%, transparent);
  font-size: 15px;
  line-height: 1.7;
}

.nl3-final-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 10px;
}

.nl3-final-note {
  flex-basis: 100%;
  margin: 4px 0 0;
  color: color-mix(in srgb, var(--on-accent) 92%, transparent);
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: right;
}

/* ---------- Footer ---------- */
.nl3-footer {
  border-top: 1px solid var(--line);
}

.nl3-footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  min-height: 64px;
  color: var(--text-faint);
  font-size: 12px;
}

.nl3-footer-meta {
  display: flex;
  gap: 8px;
}

.nl3-footer-meta a {
  text-decoration: none;
}

.nl3-footer-meta a:hover {
  color: var(--text);
}

/* ---------- Responsive ---------- */
@media (max-width: 1279px) {
  .nl3-links {
    gap: 18px;
  }

  .nl3-hero {
    gap: 44px;
  }

  .nl3-problem,
  .nl3-dev,
  .nl3-faq-layout {
    gap: 48px;
  }

  .nl3-gates {
    gap: 20px;
  }
}

@media (max-width: 959px) {
  .nl3-links,
  .nl3-gh {
    display: none;
  }

  .nl3-nav-inner {
    justify-content: space-between;
  }

  .nl3-nav-actions {
    margin-left: auto;
  }

  .nl3-hero {
    grid-template-columns: minmax(0, 1fr);
    gap: 40px;
    padding-top: 56px;
    padding-bottom: 36px;
  }

  .nl3-proof {
    max-width: 620px;
  }

  .nl3-facts-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .nl3-fact:nth-child(3) {
    border-left: 0;
    padding-left: 0;
  }

  .nl3-fact:nth-child(n + 3) {
    border-top: 1px solid var(--line);
  }

  .nl3-problem,
  .nl3-dev,
  .nl3-faq-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
  }

  .nl3-head--sticky {
    position: static;
  }

  .nl3-gates {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 28px 20px;
  }

  .nl3-compare-table {
    min-width: 0;
    font-size: 13px;
  }

  .nl3-compare-table th,
  .nl3-compare-table td {
    padding: 12px;
  }

  .nl3-compare-table tbody th {
    width: 110px;
  }

  .nl3-dev .nl3-head,
  .nl3-faq-layout .nl3-head {
    max-width: 720px;
  }

  .nl3-final-inner {
    grid-template-columns: minmax(0, 1fr);
    gap: 28px;
    padding-top: 52px;
    padding-bottom: 52px;
  }

  .nl3-final-actions {
    justify-content: flex-start;
  }

  .nl3-final-note {
    text-align: left;
  }
}

@media (max-width: 639px) {
  .nl3-compare-table-wrap {
    display: none;
  }

  .nl3-compare-cards {
    display: grid;
    gap: 12px;
  }

  .nl3-compare-card {
    padding: 18px;
    border: 1px solid var(--line);
    background: var(--surface);
  }

  .nl3-compare-card.is-us {
    border-color: color-mix(in srgb, var(--accent) 34%, var(--line));
    background: color-mix(in srgb, var(--accent) 4%, var(--surface));
    box-shadow: inset 0 2px 0 var(--accent);
  }

  .nl3-compare-card h3 {
    margin: 0 0 12px;
    color: var(--text);
    font-size: 17px;
    font-weight: 600;
  }

  .nl3-compare-card.is-us h3 {
    color: var(--accent);
  }

  .nl3-compare-card dl {
    display: flex;
    flex-direction: column;
    gap: 8px;
    margin: 0;
  }

  .nl3-compare-card dl > div {
    display: grid;
    grid-template-columns: 82px minmax(0, 1fr);
    gap: 12px;
    align-items: baseline;
  }

  .nl3-compare-card dt {
    color: var(--text-faint);
    font-family: var(--font-mono);
    font-size: 10px;
  }

  .nl3-compare-card dd {
    margin: 0;
    color: var(--text-muted);
    font-size: 13px;
    line-height: 1.6;
  }
}

@media (max-width: 639px) {
  .nl3-nav-inner {
    height: 56px;
    padding: 0 16px;
  }

  .nl3-hero,
  .nl3-section,
  .nl3-facts,
  .nl3-footer-inner {
    padding-right: 16px;
    padding-left: 16px;
  }

  .nl3-hero {
    padding-top: 44px;
  }

  .nl3-h1-line {
    font-size: clamp(30px, 7.5vw, 40px);
  }

  .nl3-h1-line--lead {
    font-size: 20px;
  }

  .nl3-lead {
    font-size: 16px;
  }

  .nl3-actions {
    flex-direction: column;
    align-items: stretch;
    gap: 16px;
  }

  .nl3-btn {
    width: 100%;
  }

  .nl3-link {
    justify-content: center;
  }

  .nl3-facts {
    padding-bottom: 20px;
  }

  .nl3-fact {
    padding: 16px;
  }

  .nl3-fact:first-child,
  .nl3-fact:nth-child(3) {
    padding-left: 16px;
  }

  .nl3-fact-value {
    font-size: 22px;
  }

  .nl3-facts-note {
    text-align: left;
  }

  .nl3-section {
    padding-top: 64px;
    padding-bottom: 64px;
  }

  .nl3-anchor {
    top: 64px;
  }

  .nl3-head {
    margin-bottom: 32px;
  }

  .nl3-h2 {
    font-size: 28px;
  }

  .nl3-note {
    font-size: 15px;
  }

  .nl3-problem-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
    padding: 22px 0;
  }

  .nl3-row-index {
    display: none;
  }

  .nl3-fix {
    padding-top: 18px;
    padding-left: 0;
    border-top: 1px dashed var(--line-strong);
    border-left: 0;
  }

  .nl3-pain h3,
  .nl3-fix h3 {
    font-size: 18px;
  }

  .nl3-gates {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }

  .nl3-gate {
    padding: 20px 0;
    border-top: 1px solid var(--line);
  }

  .nl3-gate:first-child {
    border-top: 1px solid var(--line-strong);
  }

  .nl3-gate h3 {
    margin-top: 14px;
  }

  .nl3-gate-summary {
    margin-top: 20px;
    font-size: 12px;
  }

  .nl3-chain {
    grid-template-columns: minmax(0, 1fr);
  }

  .nl3-chain li {
    border-top: 1px solid var(--line);
    border-left: 0;
  }

  .nl3-chain li:first-child {
    border-top: 0;
  }

  .nl3-chain strong {
    white-space: normal;
  }

  .nl3-faq summary {
    font-size: 15px;
  }

  .nl3-final-inner {
    padding: 44px 16px;
  }

  .nl3-final-actions {
    flex-direction: column;
    align-items: stretch;
  }

  .nl3-final-actions .nl3-btn {
    width: 100%;
  }

  .nl3-final-note {
    text-align: center;
  }

  .nl3-footer-inner {
    padding-top: 16px;
    padding-bottom: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .nl3 {
    scroll-behavior: auto;
  }

  .nl3-link svg,
  .nl3-nav {
    transition: none;
  }
}
</style>
