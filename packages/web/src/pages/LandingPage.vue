<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import HeroCascade from "../components/landing/HeroCascade.vue";
import { useDemoStatus } from "../composables/useDemoStatus";
import { GITHUB_URL, demoCredentials, type DemoRole } from "../demo";
import { resolveLandingCta } from "../landing-cta";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { AppButton, CascadeFunnel, CoverageBar } from "../ui";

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
interface Feature {
  title: string;
  desc: string;
}

const modes = computed(() => tm("page.landing.modes") as ModeStep[]);
const flowSteps = computed(() => tm("page.landing.flow") as FlowStep[]);
const features = computed(() => tm("page.landing.features") as Feature[]);

/** Static sample report: round 2 of the demo dataset. Counts are chosen so
 * the KPI strip, coverage bar and funnel all reconcile to 1,284 pairs. */
const kpis = computed(() => [
  {
    key: "aiOnly",
    label: t("page.landing.report.kpi.aiOnly"),
    value: "87%",
    hint: t("page.landing.report.kpi.aiOnlyHint"),
  },
  {
    key: "escalated",
    label: t("page.landing.report.kpi.escalated"),
    value: "13%",
    hint: t("page.landing.report.kpi.escalatedHint"),
  },
  {
    key: "arbitration",
    label: t("page.landing.report.kpi.arbitration"),
    value: "19",
    hint: t("page.landing.report.kpi.arbitrationHint"),
  },
  {
    key: "tokens",
    label: t("page.landing.report.kpi.tokens"),
    value: "64%",
    hint: t("page.landing.report.kpi.tokensHint"),
  },
]);

const coverageSegments = computed(() => [
  {
    key: "aiOnly",
    label: t("page.landing.report.coverage.aiOnly"),
    count: 1118,
    tone: "accent" as const,
  },
  {
    key: "fallback",
    label: t("page.landing.report.coverage.fallback"),
    count: 147,
    tone: "grade-3" as const,
  },
  {
    key: "arbitration",
    label: t("page.landing.report.coverage.arbitration"),
    count: 19,
    tone: "grade-1" as const,
  },
]);

const funnelStages = computed(() => [
  { key: "total", label: t("page.landing.report.funnel.total"), count: 1284 },
  { key: "single", label: t("page.landing.report.funnel.single"), count: 1118, detail: "87%" },
  {
    key: "escalated",
    label: t("page.landing.report.funnel.escalated"),
    count: 166,
    detail: t("page.landing.report.funnel.triggerDetail", {
      confidence: 102,
      slice: 41,
      audit: 23,
    }),
  },
  {
    key: "twoVote",
    label: t("page.landing.report.funnel.twoVote"),
    count: 147,
    detail: t("page.landing.report.funnel.twoVoteDetail"),
  },
  {
    key: "human",
    label: t("page.landing.report.funnel.human"),
    count: 19,
    detail: t("page.landing.report.funnel.humanDetail"),
  },
]);

const deployStack = ["单 Worker", "D1", "Queues", "AGPL-3.0"];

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
          <a class="nav-link" href="#run">{{ t("page.landing.navRuns") }}</a>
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
          <h1 class="hero-title">{{ t("page.landing.heroTitle") }}</h1>
          <p class="hero-sub">{{ t("page.landing.heroSub") }}</p>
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
        <HeroCascade class="hero-panel" />
      </section>

      <section id="modes" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">01</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.modesTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.modesNote") }}</p>
          </div>
        </header>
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

      <section class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">02</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.reportTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.reportNote") }}</p>
          </div>
        </header>
        <div class="report">
          <dl class="kpi-strip">
            <div v-for="kpi in kpis" :key="kpi.key" class="kpi">
              <dt class="kpi-label">{{ kpi.label }}</dt>
              <dd class="kpi-value">{{ kpi.value }}</dd>
              <dd class="kpi-hint">{{ kpi.hint }}</dd>
            </div>
          </dl>
          <div class="report-grid">
            <div class="report-block">
              <h3 class="block-title">{{ t("page.landing.report.coverageTitle") }}</h3>
              <CoverageBar :segments="coverageSegments" />
            </div>
            <div class="report-block">
              <h3 class="block-title">{{ t("page.landing.report.funnelTitle") }}</h3>
              <CascadeFunnel :stages="funnelStages" />
            </div>
          </div>
          <p class="report-drill">{{ t("page.landing.report.drillNote") }}</p>
        </div>
      </section>

      <section id="run" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">03</span>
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
      </section>

      <section class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">04</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.featuresTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.featuresNote") }}</p>
          </div>
        </header>
        <ul class="capabilities">
          <li v-for="(feature, index) in features" :key="feature.title" class="capability">
            <span class="capability-index" aria-hidden="true">{{ pad(index + 1) }}</span>
            <div>
              <h3 class="capability-title">{{ feature.title }}</h3>
              <p class="capability-desc">{{ feature.desc }}</p>
            </div>
          </li>
        </ul>
      </section>

      <section id="deploy" class="section section--deploy">
        <div class="deploy-grid">
          <div class="deploy-main">
            <span class="section-index" aria-hidden="true">05</span>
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

.hero-sub {
  max-width: 36em;
  margin: 24px 0 0;
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1.85;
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

.report {
  display: flex;
  flex-direction: column;
  gap: 32px;
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 1px;
  margin: 0;
  padding: 1px;
  border: 1px solid var(--line);
  background: var(--line);
}

.kpi {
  min-width: 0;
  padding: 16px;
  background: var(--surface);
}

.kpi-label {
  margin: 0;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.4;
}

.kpi-value {
  margin: 8px 0 0;
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 28px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1;
}

.kpi-hint {
  margin: 6px 0 0;
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.5;
}

.report-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr);
  border: 1px solid var(--line);
  background: var(--surface);
}

.report-block {
  min-width: 0;
  padding: 24px;
}

.report-block + .report-block {
  border-left: 1px solid var(--line);
}

.block-title {
  margin: 0 0 16px;
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.4;
  text-transform: uppercase;
}

.report-drill {
  margin: 0;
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

.flow-title,
.capability-title {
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

.capabilities {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  column-gap: 48px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.capability {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  min-width: 0;
  padding: 18px 0;
  border-top: 1px solid var(--line);
}

.capability-index {
  flex-shrink: 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.9;
}

.capability-desc {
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

  .mode-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
    padding: 22px 0 22px 14px;
  }

  .kpi-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .report-grid {
    grid-template-columns: minmax(0, 1fr);
  }

  .report-block + .report-block {
    border-top: 1px solid var(--line);
    border-left: none;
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

  .capabilities {
    grid-template-columns: minmax(0, 1fr);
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

  .kpi-strip {
    grid-template-columns: minmax(0, 1fr);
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

  .footer-inner {
    padding: 20px 16px;
  }
}
</style>
