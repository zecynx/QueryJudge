<script setup lang="ts">
import { computed, ref } from "vue";

import { nl3 } from "../../pages/newLandingV3Content";

const active = ref(0);
const steps = nl3.how.steps;
const current = computed(() => steps[active.value]);
const status = computed(() => {
  if (active.value === 0) return "已接入 · 320 条查询";
  if (active.value === 1) return "待运行 · 320 条查询";
  return "6 条待复核";
});

function selectStep(index: number): void {
  active.value = index;
}
</script>

<template>
  <div class="run-console">
    <p class="run-sample">{{ nl3.how.sample }}</p>

    <div class="run-shell">
      <div class="run-rail" role="tablist" aria-label="一轮评测的三个步骤">
        <button
          v-for="(step, index) in steps"
          :id="`run-tab-${step.key}`"
          :key="step.key"
          class="run-tab"
          :class="{ 'is-active': active === index }"
          type="button"
          role="tab"
          :aria-selected="active === index"
          :aria-controls="`run-panel-${step.key}`"
          @click="selectStep(index)"
        >
          <span class="run-tab-num">0{{ index + 1 }}</span>
          <span class="run-tab-title">{{ step.title }}</span>
          <span class="run-tab-desc">{{ step.desc }}</span>
        </button>
      </div>

      <div class="run-main">
        <header class="run-main-head">
          <span class="run-main-step">步骤 0{{ active + 1 }} / 03</span>
          <span class="run-main-status">
            <span class="run-status-dot" aria-hidden="true" />
            {{ status }}
          </span>
        </header>

        <div
          v-show="active === 0"
          id="run-panel-connect"
          class="run-panel"
          role="tabpanel"
          aria-labelledby="run-tab-connect"
        >
          <div class="run-panel-heading">
            <h3>选择搜索源</h3>
            <p>连接器只读取查询和结果，不改动你的线上服务。</p>
          </div>

          <ul class="run-connectors">
            <li class="run-connector is-on">
              <span class="run-connector-name">REST</span>
              <span class="run-connector-meta">api.example.com/search</span>
              <span class="run-connector-status">已连接</span>
            </li>
            <li class="run-connector">
              <span class="run-connector-name">Elasticsearch</span>
              <span class="run-connector-meta">索引模板</span>
              <span class="run-connector-status">模板</span>
            </li>
            <li class="run-connector">
              <span class="run-connector-name">Solr</span>
              <span class="run-connector-meta">查询模板</span>
              <span class="run-connector-status">模板</span>
            </li>
          </ul>

          <div class="run-queryset">
            <span class="run-label">固定查询集</span>
            <strong>耳机类目 · 核心查询集</strong>
            <div class="run-chips">
              <span>无线降噪耳机</span>
              <span>入耳式降噪耳机</span>
              <span>适合小耳道的无线耳机</span>
            </div>
          </div>
        </div>

        <div
          v-show="active === 1"
          id="run-panel-run"
          class="run-panel"
          role="tabpanel"
          aria-labelledby="run-tab-run"
        >
          <div class="run-panel-heading">
            <h3>新建评测轮次</h3>
            <p>默认配置已经能跑；需要更高把握时，再叠加人工。</p>
          </div>

          <dl class="run-config">
            <div>
              <dt>查询集</dt>
              <dd>耳机类目 · 核心查询集</dd>
            </div>
            <div>
              <dt>人机分工</dt>
              <dd>AI 级联 · 默认</dd>
            </div>
            <div>
              <dt>质量闸门</dt>
              <dd>标准题校准 · 先行</dd>
            </div>
          </dl>

          <div class="run-next-row">
            <button class="run-next" type="button" @click="selectStep(2)">
              创建并运行
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                <path
                  d="M3 8h9M9 4.5 12.5 8 9 11.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </button>
            <span class="run-next-note">示例界面，不写入真实数据</span>
          </div>
        </div>

        <div
          v-show="active === 2"
          id="run-panel-review"
          class="run-panel"
          role="tabpanel"
          aria-labelledby="run-tab-review"
        >
          <div class="run-panel-heading">
            <h3>只处理需要人判断的样本</h3>
            <p>其余判分已由 AI 完成，报告会自动汇总。</p>
          </div>

          <div class="run-progress">
            <div class="run-progress-bar"><span /></div>
            <span>320 / 320 已判分</span>
          </div>

          <ul class="run-queue">
            <li>
              <span class="run-queue-kind">低置信</span>
              <span class="run-queue-desc">2 条 · 主力模型与复评模型分歧</span>
              <span class="run-queue-arrow" aria-hidden="true">→</span>
            </li>
            <li>
              <span class="run-queue-kind">类目重点</span>
              <span class="run-queue-desc">1 条 · 耳机类目本月新增重点词</span>
              <span class="run-queue-arrow" aria-hidden="true">→</span>
            </li>
            <li>
              <span class="run-queue-kind">审计抽样</span>
              <span class="run-queue-desc">3 条 · 按 5% 比例抽检 AI 判分</span>
              <span class="run-queue-arrow" aria-hidden="true">→</span>
            </li>
          </ul>

          <div class="run-summary">
            <div>
              <span class="run-label">NDCG@10</span>
              <strong>0.658</strong>
              <span class="run-summary-delta">+7.5%</span>
            </div>
            <div>
              <span class="run-label">人工复核</span>
              <strong>6</strong>
              <span class="run-summary-note">条待处理</span>
            </div>
            <a class="run-report" href="#results">
              查看完整报告
              <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                <path
                  d="M3 8h9M9 4.5 12.5 8 9 11.5"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                />
              </svg>
            </a>
          </div>
        </div>

        <p class="run-live" aria-live="polite">当前步骤：{{ current.title }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.run-console {
  min-width: 0;
}

.run-sample {
  margin: 0 0 10px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 12px;
  letter-spacing: 0.02em;
  text-align: right;
}

.run-shell {
  display: grid;
  grid-template-columns: 252px minmax(0, 1fr);
  min-height: 430px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
}

.run-rail {
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-raised) 55%, var(--surface));
}

.run-tab {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr);
  gap: 4px 10px;
  width: 100%;
  padding: 18px 16px;
  border: 0;
  border-left: 2px solid transparent;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background var(--motion),
    color var(--motion),
    border-color var(--motion);
}

.run-tab + .run-tab {
  border-top: 1px solid var(--line);
}

.run-tab:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.run-tab.is-active {
  border-left-color: var(--accent);
  background: var(--surface);
  color: var(--text);
}

.run-tab:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: -2px;
}

.run-tab-num {
  grid-row: 1 / span 2;
  padding-top: 2px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-tab.is-active .run-tab-num {
  color: var(--accent);
}

.run-tab-title {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
}

.run-tab-desc {
  grid-column: 2;
  color: var(--text-faint);
  font-size: 12px;
  line-height: 1.55;
}

.run-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 22px 24px 18px;
}

.run-main-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}

.run-main-step {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.run-main-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-status-dot {
  width: 5px;
  height: 5px;
  background: var(--success);
}

.run-panel {
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding-top: 20px;
}

.run-panel-heading h3 {
  margin: 0;
  color: var(--text);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.015em;
}

.run-panel-heading p {
  margin: 6px 0 0;
  color: var(--text-muted);
  font-size: 13.5px;
  line-height: 1.6;
}

.run-connectors {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  border: 1px solid var(--line);
  list-style: none;
}

.run-connector {
  display: grid;
  grid-template-columns: 124px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 46px;
  padding: 0 14px;
  background: var(--bg);
  color: var(--text);
  font-size: 13px;
}

.run-connector + .run-connector {
  border-top: 1px solid var(--line);
}

.run-connector.is-on {
  background: color-mix(in srgb, var(--accent) 6%, var(--bg));
}

.run-connector-name {
  font-weight: 600;
}

.run-connector-meta {
  overflow: hidden;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-connector-status {
  color: var(--text-faint);
  font-size: 11px;
  white-space: nowrap;
}

.run-connector.is-on .run-connector-status {
  color: var(--accent);
}

.run-queryset {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px;
  border: 1px solid var(--line);
  background: var(--surface-raised);
}

.run-label {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.03em;
}

.run-queryset strong {
  font-size: 13.5px;
  font-weight: 600;
}

.run-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 2px;
}

.run-chips span {
  padding: 2px 7px;
  background: var(--bg);
  color: var(--text-muted);
  font-size: 11px;
}

.run-config {
  margin: 0;
  border: 1px solid var(--line);
}

.run-config > div {
  display: grid;
  grid-template-columns: 100px minmax(0, 1fr);
  gap: 12px;
  align-items: baseline;
  padding: 12px 14px;
  background: var(--bg);
  font-size: 13px;
}

.run-config > div + div {
  border-top: 1px solid var(--line);
}

.run-config dt {
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-config dd {
  margin: 0;
  color: var(--text);
  text-align: right;
}

.run-next-row {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-top: auto;
}

.run-next {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 38px;
  padding: 0 16px;
  border: 1px solid var(--accent-fill);
  border-radius: var(--radius-sm);
  background: var(--accent-fill);
  color: var(--on-accent);
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.run-next:hover {
  border-color: var(--accent-fill-hover);
  background: var(--accent-fill-hover);
}

.run-next:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 3px;
}

.run-next-note {
  color: var(--text-faint);
  font-size: 11px;
}

.run-progress {
  display: flex;
  align-items: center;
  gap: 12px;
  color: var(--text-faint);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-progress-bar {
  flex: 1;
  height: 5px;
  background: var(--surface-raised);
}

.run-progress-bar span {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--accent);
}

.run-queue {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 0;
  border: 1px solid var(--line);
  list-style: none;
}

.run-queue li {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  min-height: 46px;
  padding: 0 14px;
  background: var(--bg);
  font-size: 12.5px;
}

.run-queue li + li {
  border-top: 1px solid var(--line);
}

.run-queue-kind {
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-queue-desc {
  overflow: hidden;
  color: var(--text-muted);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.run-queue-arrow {
  color: var(--text-faint);
  font-family: var(--font-mono);
}

.run-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 28px;
  margin-top: auto;
  padding-top: 14px;
  border-top: 1px solid var(--line);
}

.run-summary > div {
  display: flex;
  align-items: baseline;
  gap: 7px;
}

.run-summary strong {
  color: var(--text);
  font-family: var(--font-mono);
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.run-summary-delta {
  color: var(--success);
  font-family: var(--font-mono);
  font-size: 11px;
}

.run-summary-note {
  color: var(--text-faint);
  font-size: 11px;
}

.run-report {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  color: var(--accent);
  font-size: 12px;
  font-weight: 500;
  text-decoration: none;
}

.run-report:hover {
  color: var(--accent-strong);
}

.run-report:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 3px;
}

.run-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

@media (max-width: 860px) {
  .run-shell {
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
  }

  .run-rail {
    flex-direction: row;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }

  .run-tab {
    grid-template-columns: 22px minmax(0, 1fr);
    flex: 1;
    padding: 14px 12px;
    border-left: 0;
    border-bottom: 2px solid transparent;
  }

  .run-tab + .run-tab {
    border-top: 0;
    border-left: 1px solid var(--line);
  }

  .run-tab.is-active {
    border-bottom-color: var(--accent);
  }

  .run-tab-desc {
    display: none;
  }

  .run-main {
    padding: 18px;
  }
}

@media (max-width: 560px) {
  .run-tab {
    grid-template-columns: 18px minmax(0, 1fr);
    gap: 4px 6px;
    padding: 12px 8px;
  }

  .run-tab-title {
    font-size: 12.5px;
  }

  .run-tab-desc,
  .run-tab-num {
    font-size: 10px;
  }

  .run-main {
    padding: 14px;
  }

  .run-main-head {
    gap: 8px;
    font-size: 10px;
  }

  .run-panel-heading h3 {
    font-size: 18px;
  }

  .run-connector {
    grid-template-columns: 96px minmax(0, 1fr);
    padding: 0 12px;
  }

  .run-connector-meta {
    display: none;
  }

  .run-queue li {
    grid-template-columns: 70px minmax(0, 1fr);
  }

  .run-queue-arrow {
    display: none;
  }

  .run-queue-desc {
    white-space: normal;
  }

  .run-next-row {
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }

  .run-summary {
    gap: 14px;
  }

  .run-report {
    margin-left: 0;
  }
}
</style>
