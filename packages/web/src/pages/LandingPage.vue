<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import HeroJudge from "../components/landing/HeroJudge.vue";
import { useDemoStatus } from "../composables/useDemoStatus";
import { GITHUB_URL, demoCredentials, type DemoRole } from "../demo";
import { resolveLandingCta } from "../landing-cta";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";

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
interface Feature {
  title: string;
  desc: string;
}

const flowSteps = computed(() => tm("page.landing.flow") as FlowStep[]);
const features = computed(() => tm("page.landing.features") as Feature[]);

/** Static sample, told as round 2 of the demo dataset. */
const ndcg = [
  { k: 5, value: "0.847" },
  { k: 10, value: "0.812" },
  { k: 20, value: "0.798" },
];
const coverage = [
  { key: "reused", pct: 38, color: "#1e7a4c" },
  { key: "human", pct: 30, color: "#4c9a6e" },
  { key: "humanLlm", pct: 16, color: "#7fb89a" },
  { key: "llm", pct: 6, color: "#b3d6c4" },
  { key: "arbitration", pct: 10, color: "#ddeae3" },
];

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
  <div class="landing">
    <header class="landing-nav">
      <span class="wordmark">QueryJudge</span>
      <nav class="nav-actions">
        <a class="nav-link" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
        <template v-if="cta.kind === 'demo'">
          <el-button type="primary" :loading="entering" @click="enterAs('rater')">
            {{ t("page.landing.navDemoRater") }}
          </el-button>
          <el-button :loading="entering" @click="enterAs('admin')">
            {{ t("page.landing.navDemoAdmin") }}
          </el-button>
        </template>
        <el-button v-else type="primary" :loading="entering" @click="onCta">{{ ctaLabel }}</el-button>
      </nav>
    </header>

    <main>
      <section class="hero">
        <div class="hero-copy">
          <h1 class="hero-title">{{ t("page.landing.heroTitle") }}</h1>
          <p class="hero-sub">{{ t("page.landing.heroSub") }}</p>
          <div class="hero-actions">
            <template v-if="cta.kind === 'demo'">
              <el-button type="primary" size="large" :loading="entering" @click="enterAs('rater')">
                {{ t("page.landing.navDemoRater") }}
              </el-button>
              <el-button size="large" :loading="entering" @click="enterAs('admin')">
                {{ t("page.landing.navDemoAdmin") }}
              </el-button>
            </template>
            <el-button v-else type="primary" size="large" :loading="entering" @click="onCta">
              {{ ctaLabel }}
            </el-button>
            <el-button size="large" tag="a" :href="GITHUB_URL" target="_blank">GitHub</el-button>
          </div>
          <p v-if="enterError" class="hero-error">{{ t("page.landing.heroDemoError") }}</p>
          <p v-if="isDemoInstance" class="hero-demo-note">
            {{ t("page.landing.heroDemoNote") }}
          </p>
        </div>
        <HeroJudge class="hero-card" />
      </section>

      <section class="section">
        <h2 class="section-title">{{ t("page.landing.flowTitle") }}</h2>
        <ol class="flow">
          <li v-for="(step, i) in flowSteps" :key="step.title" class="flow-step">
            <span class="flow-num">{{ i + 1 }}</span>
            <div>
              <div class="flow-title">{{ step.title }}</div>
              <div class="flow-desc">{{ step.desc }}</div>
            </div>
          </li>
        </ol>
      </section>

      <section class="section">
        <h2 class="section-title">{{ t("page.landing.featuresTitle") }}</h2>
        <div class="features">
          <div v-for="f in features" :key="f.title" class="feature">
            <div class="feature-title">{{ f.title }}</div>
            <div class="feature-desc">{{ f.desc }}</div>
          </div>
        </div>
      </section>

      <section class="section">
        <h2 class="section-title">{{ t("page.landing.metricsTitle") }}</h2>
        <p class="section-note">{{ t("page.landing.metricsNote") }}</p>
        <div class="metrics">
          <div v-for="m in ndcg" :key="m.k" class="metric">
            <div class="metric-value">{{ m.value }}</div>
            <div class="metric-label">NDCG@{{ m.k }}</div>
          </div>
          <div class="coverage">
            <div class="coverage-title">{{ t("page.landing.coverageTitle") }}</div>
            <div class="coverage-bar" role="img" aria-label="coverage">
              <span
                v-for="c in coverage"
                :key="c.key"
                class="coverage-seg"
                :style="{ width: `${c.pct}%`, background: c.color }"
              />
            </div>
            <div class="coverage-legend">
              <span v-for="c in coverage" :key="c.key" class="coverage-item">
                <span class="coverage-dot" :style="{ background: c.color }" />
                {{ t(`page.landing.coverage.${c.key}`) }} {{ c.pct }}%
              </span>
            </div>
          </div>
        </div>
      </section>

      <section class="section deploy">
        <h2 class="section-title">{{ t("page.landing.deployTitle") }}</h2>
        <p class="deploy-note">{{ t("page.landing.deployNote") }}</p>
      </section>
    </main>

    <footer class="landing-footer">
      <a class="nav-link" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
      <span class="footer-sep">·</span>
      <span>AGPL-3.0</span>
      <template v-if="isDemoInstance">
        <span class="footer-sep">·</span>
        <span>{{ t("page.landing.footerDemoNote") }}</span>
      </template>
    </footer>
  </div>
</template>

<style scoped>
.landing {
  min-height: 100vh;
  background: var(--paper);
  color: var(--ink);
}
.landing-nav {
  max-width: 1080px;
  margin: 0 auto;
  padding: 20px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.wordmark {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.nav-actions {
  display: flex;
  align-items: center;
  gap: 20px;
}
.nav-link {
  color: var(--ink-soft);
  text-decoration: none;
  font-size: 14px;
}
.nav-link:hover {
  color: var(--ink);
}
main {
  max-width: 1080px;
  margin: 0 auto;
  padding: 0 24px;
}
.hero {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 48px;
  align-items: center;
  padding: 64px 0 72px;
}
.hero-title {
  margin: 0;
  font-size: 40px;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.01em;
}
.hero-sub {
  margin: 20px 0 0;
  font-size: 16px;
  line-height: 1.8;
  color: var(--ink-soft);
  max-width: 34em;
}
.hero-actions {
  margin-top: 28px;
  display: flex;
  gap: 12px;
}
.hero-error {
  margin: 12px 0 0;
  font-size: 13px;
  color: #c45656;
}
.hero-demo-note {
  margin: 16px 0 0;
  font-size: 13px;
  color: var(--ink-soft);
}
.section {
  padding: 56px 0;
  border-top: 1px solid var(--line);
}
.section-title {
  margin: 0 0 28px;
  font-size: 24px;
  font-weight: 700;
  letter-spacing: -0.01em;
}
.section-note {
  margin: -20px 0 24px;
  font-size: 13px;
  color: var(--ink-soft);
}
.flow {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 24px;
}
.flow-step {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.flow-num {
  font-family: var(--font-mono);
  font-size: 22px;
  font-weight: 600;
  color: var(--grade-3);
}
.flow-title {
  font-size: 15px;
  font-weight: 600;
}
.flow-desc {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-soft);
}
.features {
  display: grid;
  grid-template-columns: 1fr 1fr;
  column-gap: 48px;
}
.feature {
  padding: 18px 0;
  border-top: 1px solid var(--line);
}
.feature:nth-child(-n + 2) {
  border-top: none;
}
.feature-title {
  font-size: 15px;
  font-weight: 600;
}
.feature-desc {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.7;
  color: var(--ink-soft);
}
.metrics {
  display: flex;
  gap: 48px;
  align-items: flex-start;
  flex-wrap: wrap;
}
.metric-value {
  font-family: var(--font-mono);
  font-size: 36px;
  font-weight: 600;
  color: var(--grade-3);
}
.metric-label {
  margin-top: 4px;
  font-size: 13px;
  color: var(--ink-soft);
}
.coverage {
  flex: 1;
  min-width: 320px;
}
.coverage-title {
  font-size: 13px;
  color: var(--ink-soft);
  margin-bottom: 10px;
}
.coverage-bar {
  display: flex;
  height: 14px;
  border-radius: 7px;
  overflow: hidden;
}
.coverage-seg {
  display: block;
  height: 100%;
}
.coverage-legend {
  margin-top: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}
.coverage-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--ink-soft);
}
.coverage-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}
.deploy {
  padding-bottom: 72px;
}
.deploy-note {
  margin: 0;
  font-size: 15px;
  line-height: 1.8;
  color: var(--ink-soft);
  max-width: 40em;
}
.landing-footer {
  max-width: 1080px;
  margin: 0 auto;
  padding: 24px;
  border-top: 1px solid var(--line);
  font-size: 13px;
  color: var(--ink-soft);
  display: flex;
  gap: 10px;
  align-items: center;
}
.footer-sep {
  color: var(--line);
}
@media (max-width: 900px) {
  .hero {
    grid-template-columns: 1fr;
    padding: 40px 0 56px;
  }
  .hero-title {
    font-size: 30px;
  }
  .flow {
    grid-template-columns: 1fr 1fr;
  }
  .features {
    grid-template-columns: 1fr;
  }
  .feature:nth-child(-n + 2) {
    border-top: 1px solid var(--line);
  }
  .feature:first-child {
    border-top: none;
  }
}
</style>
