<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";
import { useRouter } from "vue-router";

import AiCapabilityStack from "../components/landing/AiCapabilityStack.vue";
import DeployTopology from "../components/landing/DeployTopology.vue";
import HeroBoard from "../components/landing/HeroBoard.vue";
import FlowConsole from "../components/landing/FlowConsole.vue";
import FooterCta from "../components/landing/FooterCta.vue";
import ModeGrid from "../components/landing/ModeGrid.vue";
import PainsTriptych from "../components/landing/PainsTriptych.vue";
import QualityGates from "../components/landing/QualityGates.vue";
import RelevanceField from "../components/landing/RelevanceField.vue";
import ResultsShowcase from "../components/landing/ResultsShowcase.vue";
import { useDemoStatus } from "../composables/useDemoStatus";
import { GITHUB_URL, demoCredentials, type DemoRole } from "../demo";
import { resolveLandingCta } from "../landing-cta";
import { useAuthStore } from "../stores/auth";
import { useCurrentProjectStore } from "../stores/currentProject";
import { AppButton } from "../ui";
import BrandLockup from "../components/BrandLockup.vue";
import ThemeToggle from "../components/ThemeToggle.vue";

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

const heroTitleLines = computed(() => tm("page.landing.heroTitleLines") as string[]);
const heroSubLines = computed(() => tm("page.landing.heroSubLines") as string[]);

// Past the hero the demo entries scroll out of view, so surface one in the nav.
const scrolled = ref(false);
function onScroll(): void {
  scrolled.value = window.scrollY > 520;
}
const showNavCta = computed(() => cta.value.kind !== "demo" || scrolled.value);
const navCtaLabel = computed(() =>
  cta.value.kind === "demo" ? t("page.landing.navDemoQuick") : ctaLabel.value,
);
function onNavCta(): void {
  if (cta.value.kind === "demo") void enterAs("admin");
  else void onCta();
}

onBeforeUnmount(() => window.removeEventListener("scroll", onScroll));

onMounted(async () => {
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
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
  <div id="top" class="landing">
    <header class="landing-nav">
      <div class="nav-inner">
        <a class="wordmark-link" href="#top" :aria-label="t('page.landing.navHome')"
          ><span class="wordmark"><BrandLockup :width="108" :height="17" /></span
        ></a>
        <nav class="nav-links" :aria-label="t('page.landing.navAria')">
          <a class="nav-link" href="#modes">{{ t("page.landing.navModes") }}</a>
          <a class="nav-link" href="#results">{{ t("page.landing.navResults") }}</a>
          <a class="nav-link" href="#qc">{{ t("page.landing.navQc") }}</a>
          <a class="nav-link" href="#ai">{{ t("page.landing.navAi") }}</a>
          <a class="nav-link" :href="GITHUB_URL" target="_blank" rel="noopener">GitHub</a>
        </nav>
        <div class="nav-actions">
          <!-- Demo role entries live in the hero only, so the sticky nav and
               the hero don't show the same pair twice in one viewport. -->
          <AppButton
            v-if="showNavCta"
            variant="primary"
            size="sm"
            :loading="entering"
            @click="onNavCta"
          >
            {{ navCtaLabel }}
          </AppButton>
          <ThemeToggle />
        </div>
      </div>
    </header>

    <main>
      <section class="hero">
        <div class="hero-field">
          <RelevanceField />
        </div>
        <div class="hero-glass" aria-hidden="true">
          <span class="hg-edge hg-edge--top" />
          <span class="hg-edge hg-edge--right" />
          <span class="hg-edge hg-edge--bottom" />
          <span class="hg-edge hg-edge--left" />
        </div>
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
              <AppButton variant="primary" :loading="entering" @click="enterAs('admin')">
                {{ t("page.landing.navDemoAdmin") }}
              </AppButton>
              <AppButton :loading="entering" @click="enterAs('rater')">
                {{ t("page.landing.navDemoRater") }}
              </AppButton>
            </template>
            <AppButton v-else variant="primary" :loading="entering" @click="onCta">
              {{ ctaLabel }}
            </AppButton>
            <a class="button-link" :href="GITHUB_URL" target="_blank" rel="noopener">
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </div>
          <p v-if="cta.kind === 'demo'" class="hero-hint">{{ t("page.landing.heroHint") }}</p>
          <p v-if="enterError" class="hero-error" role="alert">
            {{ t("page.landing.heroDemoError") }}
          </p>
        </div>
        <HeroBoard class="hero-panel" />
      </section>

      <p class="case-strip">
        <span class="case-strip-label">{{ t("page.landing.caseLabel") }}</span>
        <span class="case-strip-title">{{ t("page.landing.caseTitle") }}</span>
        <span class="case-strip-note">{{ t("page.landing.caseNote") }}</span>
      </p>

      <section id="pains" class="section section--band">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">01</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.painsTitle") }}</h2>
          </div>
        </header>
        <PainsTriptych />
      </section>

      <section id="how" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">02</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.flowTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.flowNote") }}</p>
          </div>
        </header>
        <FlowConsole />
      </section>

      <section id="modes" class="section section--band">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">03</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.modesTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.modesNote") }}</p>
          </div>
        </header>
        <ModeGrid />
      </section>

      <section id="results" class="section">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">04</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.resultsTitle") }}</h2>
            <p class="section-note">{{ t("page.landing.resultsNote") }}</p>
          </div>
        </header>
        <ResultsShowcase />
        <p class="results-drill">{{ t("page.landing.resultsDrillNote") }}</p>
      </section>

      <section id="qc" class="section section--band">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">05</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.qcTitle") }}</h2>
          </div>
        </header>
        <QualityGates />
      </section>

      <section id="ai" class="section">
        <div class="split-layout">
          <header class="section-head section-head--side">
            <span class="section-index" aria-hidden="true">06</span>
            <div class="section-head-main">
              <h2 class="section-title">{{ t("page.landing.aiTitle") }}</h2>
              <p class="section-note">{{ t("page.landing.aiNote") }}</p>
            </div>
          </header>
          <AiCapabilityStack />
        </div>
      </section>

      <section id="deploy" class="section section--band">
        <header class="section-head">
          <span class="section-index" aria-hidden="true">07</span>
          <div class="section-head-main">
            <h2 class="section-title">{{ t("page.landing.deployTitle") }}</h2>
          </div>
        </header>

        <div class="deploy-intro">
          <div class="deploy-copy">
            <p class="deploy-note">{{ t("page.landing.deployNote") }}</p>
            <a class="deploy-link" :href="GITHUB_URL" target="_blank" rel="noopener">
              GitHub <span aria-hidden="true">↗</span>
            </a>
          </div>
          <div class="deploy-terminal">
            <span class="deploy-terminal-label">{{ t("page.landing.deployQuickStart") }}</span>
            <pre class="deploy-command"><code>docker build -t queryjudge .
docker run -d -p 3000:3000 \
  -v queryjudge-data:/data \
  -e CREDENTIAL_KEY=$(openssl rand -hex 32) \
  queryjudge</code></pre>
          </div>
        </div>

        <DeployTopology />

        <ul class="deploy-checklist">
          <li>{{ t("page.landing.deployCheckData") }}</li>
          <li>{{ t("page.landing.deployCheckMigrate") }}</li>
          <li>{{ t("page.landing.deployCheckProxy") }}</li>
        </ul>
      </section>
    </main>

    <footer class="landing-footer">
      <FooterCta
        :kind="cta.kind"
        :entering="entering"
        :error="enterError"
        @enter="enterAs"
        @cta="onCta"
      />
      <div class="footer-inner">
        <span class="footer-word"><BrandLockup :width="76" :height="12" /></span>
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
  overflow-x: clip;
  border-top: 2px solid var(--accent);
  background: var(--bg);
  color: var(--text);
  font-family: var(--font-sans);
}

/* Dark landing surfaces are darker than the app shell; lift faint text and
 * the grade-0 numeral to meet 4.5:1 contrast on --surface (#111113). */
:global(html.dark .landing) {
  --text-faint: #8b8b94;
  --grade-0: #9aa3ae;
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

.hero-hint {
  margin: 12px 0 0;
  color: var(--text-faint);
  font-size: 12px;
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
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  align-items: center;
  gap: 64px;
  padding: 88px 0 96px;
}

.hero-field {
  position: absolute;
  z-index: 0;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 100vw;
  transform: translateX(-50%);
  mask-image:
    linear-gradient(
      to bottom,
      transparent 0,
      #000 120px,
      #000 calc(100% - 120px),
      transparent 100%
    ),
    linear-gradient(
      to right,
      transparent 0,
      #000 120px,
      #000 calc(100% - 120px),
      transparent 100%
    );
  mask-composite: intersect;
  pointer-events: none;
}

/* Full-bleed frosted rim: the matrix stays crisp in the middle and dissolves
 * into glass at the viewport edges. */
.hero-glass {
  position: absolute;
  z-index: 0;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 100vw;
  transform: translateX(-50%);
  pointer-events: none;
}

.hg-edge {
  position: absolute;
  display: block;
}

.hg-edge--top {
  top: 0;
  right: 0;
  left: 0;
  height: 120px;
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--bg) 38%, transparent),
    transparent
  );
  mask-image: linear-gradient(to bottom, #000 0%, transparent 100%);
}

.hg-edge--right {
  top: 0;
  right: 0;
  bottom: 0;
  width: 120px;
  background: linear-gradient(
    to left,
    color-mix(in srgb, var(--bg) 38%, transparent),
    transparent
  );
  mask-image: linear-gradient(to left, #000 0%, transparent 100%);
}

.hg-edge--bottom {
  right: 0;
  bottom: 0;
  left: 0;
  height: 120px;
  background: linear-gradient(
    to top,
    color-mix(in srgb, var(--bg) 38%, transparent),
    transparent
  );
  mask-image: linear-gradient(to top, #000 0%, transparent 100%);
}

.hg-edge--left {
  top: 0;
  bottom: 0;
  left: 0;
  width: 120px;
  background: linear-gradient(
    to right,
    color-mix(in srgb, var(--bg) 38%, transparent),
    transparent
  );
  mask-image: linear-gradient(to right, #000 0%, transparent 100%);
}

.hero-copy {
  position: relative;
  z-index: 1;
  min-width: 0;
}

/* Keep the matrix from competing with the headline: soften it behind the
 * copy, then fade the veil out before it reaches the board. */
.hero-copy::before {
  position: absolute;
  z-index: -1;
  inset: -40px -56px;
  background: color-mix(in srgb, var(--bg) 22%, transparent);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  mask-image:
    linear-gradient(
      to right,
      transparent 0,
      rgba(0, 0, 0, 0.58) 48px,
      rgba(0, 0, 0, 0.82) 120px,
      rgba(0, 0, 0, 0.82) 72%,
      transparent 100%
    ),
    linear-gradient(
      to bottom,
      transparent 0,
      rgba(0, 0, 0, 0.6) 40px,
      rgba(0, 0, 0, 0.82) 80px,
      rgba(0, 0, 0, 0.82) calc(100% - 80px),
      transparent 100%
    );
  mask-composite: intersect;
  content: "";
  pointer-events: none;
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

/* The flex gap owns the spacing; Element Plus's adjacent-button margin would
 * push the second demo entry out of alignment when the actions stack. */
.hero-actions :deep(.app-button) {
  height: 40px;
  margin-left: 0;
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

.hero-panel {
  position: relative;
  z-index: 1;
  width: 100%;
  min-width: 0;
  align-self: center;
}

.section {
  display: flex;
  flex-direction: column;
  justify-content: center;
  box-sizing: border-box;
  min-height: 80vh;
  padding: 64px 0;
}

.section--band {
  background: var(--surface);
  box-shadow: 0 0 0 100vmax var(--surface);
  clip-path: inset(0 -100vmax);
}

.case-strip {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin: 0;
  padding: 20px 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.6;
}

.case-strip-label {
  color: var(--accent);
  letter-spacing: 0.08em;
}

.case-strip-title {
  color: var(--text);
}

.case-strip-note {
  color: var(--text-muted);
}

/* Keep an anchored section's kicker, title, and first row clear of the
 * sticky nav at every responsive nav height. */
section[id] {
  scroll-margin-top: 80px;
}

.section-head {
  display: flex;
  align-items: flex-start;
  gap: 20px;
  margin-bottom: 40px;
}

.section-index {
  display: inline-block;
  box-sizing: border-box;
  height: 20px;
  margin-top: 6px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  line-height: 20px;
}

.section-head-main {
  min-width: 0;
}

.section-title {
  margin: 0;
  color: var(--text);
  font-size: clamp(28px, 3vw, 36px);
  font-weight: 600;
  letter-spacing: -0.03em;
  line-height: 1.25;
}

.section-note {
  margin: 10px 0 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.7;
}

.results-drill {
  margin: 12px 0 0;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.split-layout {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.6fr);
  align-items: start;
  gap: 56px;
}

.section-head--side {
  margin-bottom: 0;
}

.deploy-intro {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(320px, 0.9fr);
  align-items: start;
  gap: 32px;
  margin-bottom: 32px;
}

.deploy-copy {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.deploy-note {
  max-width: 40em;
  margin: 0;
  color: var(--text-muted);
  font-size: 14px;
  line-height: 1.8;
}

.deploy-terminal {
  min-width: 0;
}

.deploy-terminal-label {
  display: block;
  margin-bottom: 8px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.04em;
}

.deploy-command {
  box-sizing: border-box;
  margin: 0;
  padding: 16px;
  overflow-x: auto;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.7;
}

.deploy-checklist {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px 32px;
  margin: 24px 0 0;
  padding: 0;
  list-style: none;
}

.deploy-checklist li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}

.deploy-checklist li::before {
  width: 4px;
  height: 4px;
  flex-shrink: 0;
  margin-top: 7px;
  background: var(--accent);
  content: "";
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
  border-top: 1px solid var(--line);
}

.footer-word {
  display: inline-flex;
  align-items: center;
  gap: 6px;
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

@media (max-width: 1024px) {
  .section {
    min-height: auto;
    padding: 72px 0;
  }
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
    padding: 56px 0 140px;
  }

  .hero-copy::before {
    inset: -28px -32px;
    mask-image:
      linear-gradient(
        to bottom,
        transparent 0,
        rgba(0, 0, 0, 0.6) 28px,
        rgba(0, 0, 0, 0.82) 64px,
        rgba(0, 0, 0, 0.82) calc(100% - 64px),
        transparent 100%
      ),
      linear-gradient(
        to right,
        transparent 0,
        rgba(0, 0, 0, 0.6) 32px,
        rgba(0, 0, 0, 0.82) 64px,
        rgba(0, 0, 0, 0.82) 90%,
        transparent 100%
      );
    mask-composite: intersect;
  }

  .hero-field {
    mask-image:
      linear-gradient(
        to bottom,
        transparent 0,
        #000 80px,
        #000 calc(100% - 80px),
        transparent 100%
      ),
      linear-gradient(
        to right,
        transparent 0,
        #000 80px,
        #000 calc(100% - 80px),
        transparent 100%
      );
  }

  .hg-edge--top,
  .hg-edge--bottom {
    height: 80px;
  }

  .hg-edge--left,
  .hg-edge--right {
    width: 80px;
  }

  .hero-title {
    font-size: clamp(38px, 6.5vw, 52px);
  }

  .hero-panel {
    max-width: 560px;
  }

  .section {
    min-height: auto;
    padding: 48px 0;
  }

  .split-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 32px;
  }

  .deploy-intro {
    grid-template-columns: minmax(0, 1fr);
    gap: 24px;
  }

  .deploy-checklist {
    grid-template-columns: minmax(0, 1fr);
    gap: 10px;
  }
}

@media (max-width: 640px) {
  .nav-inner {
    grid-template-columns: minmax(0, 1fr) auto;
    padding: 12px 16px;
  }

  .nav-links {
    grid-column: 1 / -1;
    gap: 14px 16px;
  }

  /* Only the theme toggle remains in the nav; keep it on the wordmark row
     instead of reserving a full-width third row for a single icon. */
  .nav-actions {
    grid-column: 2;
    grid-row: 1;
    justify-content: flex-end;
  }

  section[id] {
    scroll-margin-top: 160px;
  }

  main {
    padding: 0 16px;
  }

  .hero {
    padding: 40px 0 112px;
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

  .section-index {
    height: 18px;
    margin-top: 4px;
    line-height: 18px;
  }

  .footer-inner {
    padding: 20px 16px;
  }
}
</style>
