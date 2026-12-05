<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import HeroBoard from "../components/landing/HeroBoard.vue";
import ResultsShowcase from "../components/landing/ResultsShowcase.vue";
import { useDemoStatus } from "../composables/useDemoStatus";
import { GITHUB_URL, demoCredentials, type DemoRole } from "../demo";
import { resolveLandingCta } from "../landing-cta";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { AppButton } from "../ui";

const { t, tm } = useI18n();
const router = useRouter();
const auth = useAuthStore();
const { demo: isDemoInstance } = useDemoStatus();

const entering = ref(false);
const enterError = ref(false);
const needsSetup = ref(false);

const isLoggedIn = computed(() => auth.user !== null);
const cta = computed(() =>
  resolveLandingCta({
    loggedIn: isLoggedIn.value,
    demo: isDemoInstance.value,
    needsSetup: needsSetup.value,
  }),
);
const ctaLabel = computed(() => {
  switch (cta.value.kind) {
    case "console":
      return t("page.landing.navConsole");
    case "demo":
      return t("page.landing.navDemo");
    case "setup":
      return t("page.landing.navSetup");
    default:
      return t("page.landing.navLogin");
  }
});

interface FlowStep {
  title: string;
  desc: string;
}
interface ModeStep {
  key: string;
  name: string;
  desc: string;
  humanLoad: number;
  fit: string;
}
interface Pillar {
  title: string;
  desc: string;
  comingSoon?: boolean;
}

const heroTitleLines = computed(() => tm("page.landing.heroTitleLines") as string[]);
const heroSubLines = computed(() => tm("page.landing.heroSubLines") as string[]);
const pains = computed(() => tm("page.landing.pains") as Pillar[]);
const modes = computed(() => tm("page.landing.modes") as ModeStep[]);
const flowSteps = computed(() => tm("page.landing.flow") as FlowStep[]);
const qc = computed(() => tm("page.landing.qc") as Pillar[]);
const ai = computed(() => tm("page.landing.ai") as Pillar[]);

const deployStack = ["SQLite", "PostgreSQL", "Cloudflare", "Node.js", "AGPL-3.0"];

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

onMounted(async () => {
  const loggedIn = await auth.fetchMe();
  // Only a self-hosted instance with no users yet needs the setup probe.
  if (!loggedIn && !isDemoInstance.value) {
    needsSetup.value = await auth.needsSetup().catch(() => false);
  }
});

async function onCta(): Promise<void> {
  switch (cta.value.kind) {
    case "console":
      await router.push("/projects");
      return;
    case "setup":
      await router.push("/setup");
      return;
    case "login":
      await router.push("/login");
      return;
    default:
      break;
  }
}

/** Demo instance only: logs straight into the chosen demo role and lands on
 * /projects, whose guard routes each role to its home page. Logging in as a
 * different role replaces the current session — that IS the role switch. */
async function enterAs(role: DemoRole): Promise<void> {
  entering.value = true;
  enterError.value = false;
  try {
    const { email, password } = demoCredentials(role);
    await auth.login(email, password);
    // A role switch is an account switch: drop the previous account's
    // in-memory project context before the guard re-resolves it.
    useCurrentProjectStore().reset();
    await router.push("/projects");
  } catch {
    enterError.value = true;
  } finally {
    entering.value = false;
  }
}
</script>

<template>
  <div class="landing dark-surface">
    <header class="landing-nav">
      <div class="nav-inner">
        <span class="wordmark">QueryJudge</span>
        <nav class="nav-links" :aria-label="t('page.landing.navAria')">
          <a class="nav-link" href="#modes">{{ t("page.landing.navModes") }}</a>
          <a class="nav-link" href="#results">{{ t("page.landing.navResults") }}</a>
          <a class="nav-link" href="#qc">{{ t("page.landing.navQc") }}</a>
          <a class="nav-link" href="#ai">{{ t("page.landing.navAi") }}</a>
          <a class="nav-link" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
        </nav>
        <div class="nav-actions">
          <template v-if="cta.kind === 'demo'">
            <AppButton
              variant="primary"
              size="sm"
              :loading="entering"
              @click="enterAs('rater')"
            >
              {{ t("page.landing.navDemoRater") }}
            </AppButton>
            <AppButton size="sm" :loading="entering" @click="enterAs('admin')">
              {{ t("page.landing.navDemoAdmin") }}
            </AppButton>
          </template>
          <AppButton v-else variant="primary" size="sm" :loading="entering" @click="onCta">
            {{ ctaLabel }}
          </AppButton>
        </div>
      </div>
    </header>

    <main>
      <section class="hero">
        <div class="hero-copy">
          <p class="hero-eyebrow">{{ t("page.landing.heroEyebrow") }}</p>
          <h1 class="hero-title">
            <span
              v-for="(line, index) in heroTitleLines"
              :key="index"
              class="hero-title-line"
            >{{ line }}</span>
          </h1>
          <p v-for="(line, index) in heroSubLines" :key="index" class="hero-sub">{{ line }}</p>
          <div class="hero-actions">
            <template v-if="cta.kind === 'demo'">
              <AppButton variant="primary" :loading="entering" @click="enterAs('rater')">
                {{ t("page.landing.navDemoRater") }}
              </AppButton>
              <AppButton :loading="entering" @click="enterAs('admin')">
                {{ t("page.landing.navDemoAdmin") }}
              </AppButton>
            </template>
            <AppButton v-else variant="primary" :loading="entering" @click="onCta">
              {{ ctaLabel }}
            </AppButton>
            <a class="button-link" :href="GITHUB_URL" target="_blank" rel="noopener">
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </div>
          <p v-if="enterError" class="hero-error" role="alert">
            {{ t("page.landing.heroDemoError") }}
          </p>
          <p v-if="isDemoInstance" class="hero-demo-note">
            {{ t("page.landing.heroDemoNote") }}
          </p>
        </div>
        <HeroBoard class="hero-panel" />
      </section>

      <section id="pains" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">01</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.painsTitle") }}</h2>
          </div>
        </header>
        <ul class="pillar-grid pillar-grid--pains">
          <li v-for="pain in pains" :key="pain.title" class="pillar">
            <h3 class="pillar-title">{{ pain.title }}</h3>
            <p class="pillar-desc">{{ pain.desc }}</p>
          </li>
        </ul>
      </section>

      <section id="how" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">02</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.flowTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.flowNote") }}</p>
          </div>
        </header>
        <ol class="flow">
          <li v-for="(step, index) in flowSteps" :key="step.title" class="flow-step">
            <span class="flow-num">{{ pad(index + 1) }}</span>
            <div>
              <h3 class="flow-title">{{ step.title }}</h3>
              <p class="flow-desc">{{ step.desc }}</p>
            </div>
          </li>
        </ol>

        <section id="modes" class="modes-block">
          <div class="subsection-head">
            <h3 class="subsection-title">{{ t("page.landing.modesTitle") }}</h3>
            <p class="section-note">{{ t("page.landing.modesNote") }}</p>
          </div>
          <ol class="mode-ladder">
            <li
              v-for="(mode, index) in modes"
              :key="mode.key"
              class="mode-row"
              :class="{ 'mode-row--default': index === 0 }"
            >
              <div class="mode-main">
                <span class="mode-index" aria-hidden="true">{{ pad(index + 1) }}</span>
                <div class="mode-copy">
                  <div class="mode-name-line">
                    <span class="mode-name">{{ mode.name }}</span>
                    <span v-if="index === 0" class="mode-default">
                      {{ t("page.landing.modesDefault") }}
                    </span>
                  </div>
                  <p class="mode-desc">{{ mode.desc }}</p>
                </div>
              </div>
              <div class="mode-load">
                <div class="mode-load-head">
                  <span>{{ t("page.landing.modesHumanLoad") }}</span>
                  <span class="mode-load-value">{{ mode.humanLoad }}%</span>
                </div>
                <div class="mode-load-track" aria-hidden="true">
                  <span class="mode-load-fill" :style="{ width: `${mode.humanLoad}%` }" />
                </div>
              </div>
              <div class="mode-fit">
                <span class="mode-fit-label">{{ t("page.landing.modesFit") }}</span>
                <span>{{ mode.fit }}</span>
              </div>
            </li>
          </ol>
        </section>
      </section>

      <section id="results" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">03</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.resultsTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.resultsNote") }}</p>
          </div>
        </header>
        <ResultsShowcase />
        <p class="results-drill">{{ t("page.landing.resultsDrillNote") }}</p>
      </section>

      <section id="qc" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">04</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.qcTitle") }}</h2>
          </div>
        </header>
        <ul class="pillar-grid">
          <li v-for="item in qc" :key="item.title" class="pillar">
            <h3 class="pillar-title">{{ item.title }}</h3>
            <p class="pillar-desc">{{ item.desc }}</p>
          </li>
        </ul>
      </section>

      <section id="ai" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">05</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.aiTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.aiNote") }}</p>
          </div>
        </header>
        <ul class="pillar-grid">
          <li v-for="item in ai" :key="item.title" class="pillar">
            <div class="pillar-title-line">
              <h3 class="pillar-title">{{ item.title }}</h3>
              <span v-if="item.comingSoon" class="pillar-badge">
                {{ t("page.landing.aiComingSoon") }}
              </span>
            </div>
            <p class="pillar-desc">{{ item.desc }}</p>
          </li>
        </ul>
      </section>

      <section id="deploy" class="section section--deploy">
        <div class="deploy-grid">
          <div class="deploy-main">
            <span class="section-index" aria-hidden="true">06</span>
            <div>
              <h2 class="section-title">{{ t("page.landing.deployTitle") }}</h2>
              <p class="deploy-note">{{ t("page.landing.deployNote") }}</p>
            </div>
          </div>
          <div class="deploy-side">
            <ul class="deploy-stack">
              <li v-for="item in deployStack" :key="item">{{ item }}</li>
            </ul>
            <a class="deploy-link" :href="GITHUB_URL" target="_blank" rel="noopener">
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </div>
        </div>
      </section>
    </main>

    <footer class="landing-footer">
      <div class="footer-cta">
        <div class="footer-cta-copy">
          <p class="footer-cta-title">{{ t("page.landing.footerCta") }}</p>
          <p class="footer-cta-note">{{ t("page.landing.footerNote") }}</p>
          <p v-if="isDemoInstance" class="footer-demo-note">
            {{ t("page.landing.heroDemoNote") }}
          </p>
        </div>
        <div class="footer-cta-actions">
          <template v-if="cta.kind === 'demo'">
            <AppButton variant="primary" :loading="entering" @click="enterAs('rater')">
              {{ t("page.landing.navDemoRater") }}
            </AppButton>
            <AppButton :loading="entering" @click="enterAs('admin')">
              {{ t("page.landing.navDemoAdmin") }}
            </AppButton>
          </template>
          <AppButton v-else variant="primary" :loading="entering" @click="onCta">
            {{ ctaLabel }}
          </AppButton>
        </div>
      </div>
      <div class="footer-inner">
        <span class="footer-word">QueryJudge</span>
        <div class="footer-meta">
          <a class="nav-link" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
          <span class="footer-sep">·</span>
          <span>AGPL-3.0</span>
          <template v-if="isDemoInstance">
            <span class="footer-sep">·</span>
            <span>{{ t("page.landing.footerDemoNote") }}</span>
          </template>
        </div>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  min-height: 100vh;
  border-top: 2px solid var(--accent);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
  /* Landing surfaces are darker than the app shell; lift faint text to meet
   * 4.5:1 contrast on --surface (#111113). */
  --text-faint: #8b8b94;
}

:global(body:has(.landing)) {
  margin: 0;
}

.landing-nav {
  position: sticky;
  top: 0;
  z-index: 10;
  border-bottom: 1px solid var(--line);
  background: var(--bg);
}

.nav-inner {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 32px;
  max-width: 1120px;
  height: 64px;
  margin: 0 auto;
  padding: 0 24px;
}

.wordmark {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.wordmark::before {
  width: 8px;
  height: 8px;
  background: var(--accent);
  content: "";
}

.nav-links {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 24px;
}

.nav-link {
  color: var(--text-muted);
  font-size: 13px;
  text-decoration: none;
  transition: color var(--motion);
}

.nav-link:hover {
  color: var(--text);
}

.nav-link:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 4px;
}

.nav-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
}

main {
  max-width: 1120px;
  margin: 0 auto;
  padding: 0 24px;
}

.hero {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  align-items: center;
  gap: 64px;
  padding: 88px 0 96px;
}

.hero-copy {
  min-width: 0;
}

.hero-eyebrow {
  margin: 0 0 20px;
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.hero-title {
  margin: 0;
  color: var(--text);
  font-size: clamp(40px, 4.1vw, 52px);
  font-weight: 700;
  letter-spacing: -0.04em;
  line-height: 1.08;
}

.hero-title-line {
  display: block;
}

.hero-sub {
  max-width: 36em;
  margin: 24px 0 0;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1.85;
}

.hero-sub + .hero-sub {
  margin-top: 6px;
}

.hero-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 32px;
}

.hero-actions :deep(.app-button) {
  height: 40px;
  padding: 0 18px;
  font-size: 14px;
}

.button-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: 40px;
  padding: 0 16px;
  border: 1px solid var(--line-strong);
  color: var(--text);
  font-size: 14px;
  text-decoration: none;
  transition:
    background-color var(--motion),
    border-color var(--motion);
}

.button-link:hover {
  border-color: var(--text-faint);
  background: var(--surface-hover);
}

.button-link:focus-visible,
.deploy-link:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 3px;
}

.hero-error {
  margin: 16px 0 0;
  color: var(--danger);
  font-size: 13px;
}

.hero-demo-note {
  max-width: 38em;
  margin: 20px 0 0;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.hero-panel {
  width: 100%;
  min-width: 0;
  align-self: center;
}

.section {
  padding: 56px 0;
  border-top: 1px solid var(--line);
}

/* Keep an anchored section's kicker, title, and first row clear of the
 * sticky nav at every responsive nav height. */
section[id] {
  scroll-margin-top: 80px;
}

.section-head {
  display: flex;
  align-items: flex-start;
  gap: 24px;
  margin-bottom: 32px;
}

.section-index {
  flex-shrink: 0;
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  line-height: 1.9;
}

.section-head-main {
  min-width: 0;
}

.section-title {
  margin: 0;
  color: var(--text);
  font-size: clamp(24px, 2.6vw, 32px);
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1.25;
}

.section-note {
  margin: 10px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.mode-ladder {
  margin: 0;
  padding: 0;
  border-top: 1px solid var(--line);
  list-style: none;
}

.mode-row {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(180px, 0.8fr) minmax(0, 0.9fr);
  align-items: center;
  gap: 32px;
  padding: 24px 0 24px 16px;
  border-bottom: 1px solid var(--line);
  border-left: 2px solid transparent;
}

.mode-row--default {
  border-left-color: var(--accent);
  background: var(--surface);
}

.mode-main {
  display: flex;
  align-items: flex-start;
  gap: 16px;
  min-width: 0;
}

.mode-index {
  flex-shrink: 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.9;
}

.mode-copy {
  min-width: 0;
}

.mode-name-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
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
}

.mode-desc {
  max-width: 38em;
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.mode-load {
  min-width: 0;
}

.mode-load-head {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
  color: var(--text-faint);
  font-size: 11px;
}

.mode-load-value {
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.mode-load-track {
  height: 6px;
  border: 1px solid var(--line);
  background: var(--surface-hover);
}

.mode-load-fill {
  display: block;
  height: 100%;
  background: var(--line-strong);
}

.mode-row--default .mode-load-fill {
  background: var(--accent);
}

.mode-fit {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
}

.mode-fit-label {
  color: var(--text-faint);
  font-size: 11px;
}

.modes-block {
  margin-top: 48px;
  padding-top: 40px;
  border-top: 1px solid var(--line);
}

.subsection-head {
  margin-bottom: 24px;
}

.subsection-title {
  margin: 0;
  color: var(--text);
  font-size: clamp(20px, 2.2vw, 26px);
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.3;
}

.results-drill {
  margin: 12px 0 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.flow {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 32px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.flow-step {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding-top: 18px;
  border-top: 1px solid var(--line-strong);
}

.flow-num {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.flow-title {
  margin: 0;
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.flow-desc {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.75;
}

.pillar-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 48px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.pillar-grid--pains {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.pillar {
  min-width: 0;
  padding: 18px 0;
  border-top: 1px solid var(--line-strong);
}

.pillar-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.pillar-title {
  margin: 0;
  color: var(--text);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.01em;
}

.pillar-badge {
  padding: 1px 6px;
  border: 1px solid var(--accent);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.5;
}

.pillar-desc {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.section--deploy {
  padding-bottom: 72px;
}

.deploy-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  align-items: start;
  gap: 48px;
}

.deploy-main {
  display: flex;
  align-items: flex-start;
  gap: 24px;
  min-width: 0;
}

.deploy-note {
  max-width: 40em;
  margin: 14px 0 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.8;
}

.deploy-side {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.deploy-stack {
  display: flex;
  flex-wrap: wrap;
  margin: 0;
  padding: 0;
  border: 1px solid var(--line);
  list-style: none;
}

.deploy-stack li {
  flex: 1 1 auto;
  padding: 10px 14px;
  border-left: 1px solid var(--line);
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: center;
}

.deploy-stack li:first-child {
  border-left: none;
}

.deploy-link {
  align-self: flex-start;
  padding-bottom: 2px;
  border-bottom: 1px solid var(--line-strong);
  color: var(--text);
  font-size: 13px;
  text-decoration: none;
}

.deploy-link:hover {
  border-bottom-color: var(--accent);
  color: var(--accent);
}

.footer-cta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 24px;
  max-width: 1120px;
  margin: 0 auto;
  padding: 40px 24px;
}

.footer-cta-copy {
  min-width: 0;
}

.footer-cta-title {
  margin: 0;
  color: var(--text);
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.02em;
  line-height: 1.3;
}

.footer-cta-note {
  margin: 8px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.footer-demo-note {
  max-width: 44em;
  margin: 10px 0 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.footer-cta-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.landing-footer {
  border-top: 1px solid var(--line);
}

.footer-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 16px;
  max-width: 1120px;
  margin: 0 auto;
  padding: 24px;
  border-top: 1px solid var(--line);
}

.footer-word {
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
}

.footer-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.footer-sep {
  color: var(--line-strong);
}

@media (max-width: 960px) {
  .nav-inner {
    grid-template-columns: minmax(0, 1fr) auto;
    height: auto;
    padding: 14px 24px;
    gap: 12px 16px;
  }

  .nav-links {
    grid-column: 1 / -1;
    grid-row: 2;
    justify-content: flex-start;
    gap: 20px;
    width: 100%;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }

  section[id] {
    scroll-margin-top: 112px;
  }

  .hero {
    grid-template-columns: minmax(0, 1fr);
    gap: 40px;
    padding: 56px 0 64px;
  }

  .hero-title {
    font-size: clamp(38px, 6.5vw, 52px);
  }

  .hero-panel {
    max-width: 560px;
  }

  .mode-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
    padding: 22px 0 22px 14px;
  }

  .flow {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }

  .flow-step {
    padding: 20px 0;
    border-top: 1px solid var(--line);
  }

  .flow-step:first-child {
    border-top-color: var(--line-strong);
  }

  .pillar-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .modes-block {
    margin-top: 40px;
    padding-top: 32px;
  }

  .deploy-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 28px;
  }
}

@media (max-width: 640px) {
  .nav-inner {
    grid-template-columns: minmax(0, 1fr);
    padding: 12px 16px;
  }

  .nav-links {
    grid-column: 1;
    gap: 14px 16px;
  }

  .nav-actions {
    grid-column: 1;
    grid-row: 3;
    justify-content: flex-start;
    padding-top: 12px;
    border-top: 1px solid var(--line);
  }

  section[id] {
    scroll-margin-top: 160px;
  }

  main {
    padding: 0 16px;
  }

  .hero {
    padding: 40px 0 48px;
  }

  .hero-title {
    font-size: clamp(32px, 10vw, 44px);
  }

  .hero-actions {
    flex-direction: column;
    align-items: stretch;
  }

  .hero-actions :deep(.app-button),
  .button-link {
    justify-content: center;
    width: 100%;
  }

  .section {
    padding: 40px 0;
  }

  .section-head {
    gap: 16px;
  }

  .deploy-main {
    gap: 16px;
  }

  .deploy-stack li {
    flex: 1 1 100%;
    border-top: 1px solid var(--line);
    border-left: none;
  }

  .deploy-stack li:first-child {
    border-top: none;
  }

  .footer-cta {
    align-items: flex-start;
    padding: 32px 16px;
  }

  .footer-cta-actions {
    width: 100%;
  }

  .footer-cta-actions :deep(.app-button) {
    flex: 1 1 auto;
    justify-content: center;
  }

  .footer-inner {
    padding: 20px 16px;
  }
}
</style>
