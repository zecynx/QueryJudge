<script setup lang="ts">
import { onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { api } from "../api/client";
import { AppDialog, AppSelect, AppTag, ErrorState } from "../ui";

const { t, te } = useI18n();

const props = defineProps<{
  roundId: string;
  queryId: string;
  /** Shown in the dialog header for context — the drilldown payload itself
   * does not carry the round name. */
  roundName: string;
  /** Optional round switcher (queries-page results browsing). When given,
   * the header renders a select and switching emits switchRound; callers
   * that omit it get exactly the old single-round behavior. */
  rounds?: { id: string; name: string }[];
}>();

const emit = defineEmits<{
  close: [];
  switchRound: [roundId: string];
}>();

interface DrillQuery {
  id: string;
  text: string;
  category: string | null;
  query_type: string | null;
  frequency: number | null;
}

interface DrillJudgment {
  source: string;
  grade: number;
  reason: string | null;
  judge_name: string | null;
  created_at: string;
}

interface DrillPair {
  pair_id: string;
  rank: number;
  product: {
    product_id: string;
    title: string;
    category: string | null;
    image_url: string | null;
    price: string | null;
    attrs: Record<string, unknown> | null;
  };
  final_grade: number | null;
  final_source: "human_agreed" | "arbitration" | "reused" | null;
  judgments: DrillJudgment[];
  resample: {
    original_grade: number;
    regrade: number;
    overturned: boolean;
  } | null;
}

interface DrillResponse {
  query: DrillQuery;
  pairs: DrillPair[];
}

const visible = ref(true);
const data = ref<DrillResponse | null>(null);
const loading = ref(false);
const loadError = ref("");

/** Reuses the rating grade copy (page.rating.grade*) like the other panels. */
function gradeLabel(grade: number): string {
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

function finalSourceLabel(source: DrillPair["final_source"]): string {
  if (source === "human_agreed") return t("page.roundDetail.drill.finalSource.humanAgreed");
  if (source === "arbitration") return t("page.roundDetail.drill.finalSource.arbitration");
  return t("page.roundDetail.drill.finalSource.reused");
}

function finalSourceTone(source: DrillPair["final_source"]): "success" | "warning" | "neutral" {
  if (source === "human_agreed") return "success";
  if (source === "arbitration") return "warning";
  return "neutral";
}

function judgmentSourceLabel(source: string): string {
  const key = `page.roundDetail.drill.source.${source}`;
  return te(key) ? t(key) : source;
}

function orDash(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") {
    return t("page.roundDetail.drill.noValue");
  }
  return String(value);
}

function formatTime(value: string): string {
  return new Date(value).toLocaleString("zh-CN");
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    data.value = await api<DrillResponse>(
      `/api/rounds/${props.roundId}/queries/${props.queryId}/judgments`,
    );
  } catch {
    loadError.value = t("page.roundDetail.drill.loadError");
  } finally {
    loading.value = false;
  }
}

onMounted(load);
watch(
  () => props.roundId,
  () => {
    void load();
  },
);
</script>

<template>
  <AppDialog
    v-model="visible"
    width="84%"
    top="4vh"
    class="drill-dialog"
    @close="emit('close')"
  >
    <template #header="{ titleId }">
      <div class="drill-header">
        <span :id="titleId" class="drill-title">{{ t("page.roundDetail.drill.title") }}</span>
        <AppSelect
          v-if="rounds && rounds.length > 0"
          :model-value="roundId"
          :options="rounds.map((round) => ({ value: round.id, label: round.name }))"
          class="drill-round-switch"
          @update:model-value="(id) => emit('switchRound', String(id))"
        />
        <span v-else class="drill-round-name">{{ roundName }}</span>
      </div>
    </template>

    <div v-loading="loading" class="drill-body">
      <ErrorState
        v-if="loadError"
        :title="loadError"
        @retry="load"
      />

      <template v-if="!loadError && data">
        <div class="drill-query-head">
          <div class="drill-query-text">{{ data.query.text }}</div>
          <div class="drill-query-meta">
            <span>{{ t("page.roundDetail.drill.metaCategory") }}：{{ orDash(data.query.category) }}</span>
            <span>{{ t("page.roundDetail.drill.metaQueryType") }}：{{ orDash(data.query.query_type) }}</span>
            <span>{{ t("page.roundDetail.drill.metaFrequency") }}：{{ orDash(data.query.frequency) }}</span>
          </div>
        </div>

        <div class="qj-scroll-x">
          <el-table :data="data.pairs" row-key="pair_id" size="small" class="drill-pairs-table">
            <el-table-column type="expand">
              <template #default="{ row }">
                <div class="pair-detail">
                  <span class="pair-detail-title">
                    {{ t("page.roundDetail.drill.judgmentsTitle") }}
                  </span>
                  <div class="qj-scroll-x">
                    <el-table :data="row.judgments" size="small" class="judgments-table">
                      <el-table-column :label="t('page.roundDetail.drill.colJSource')" width="90">
                        <template #default="{ row: j }">{{ judgmentSourceLabel(j.source) }}</template>
                      </el-table-column>
                      <el-table-column :label="t('page.roundDetail.drill.colJGrade')" width="130">
                        <template #default="{ row: j }">{{ gradeLabel(j.grade) }}</template>
                      </el-table-column>
                      <el-table-column :label="t('page.roundDetail.drill.colJReason')" min-width="220">
                        <template #default="{ row: j }">
                          {{ j.reason || t("page.roundDetail.drill.noReason") }}
                        </template>
                      </el-table-column>
                      <el-table-column :label="t('page.roundDetail.drill.colJJudge')" width="120">
                        <template #default="{ row: j }">
                          {{ j.judge_name ?? t("page.roundDetail.drill.system") }}
                        </template>
                      </el-table-column>
                      <el-table-column :label="t('page.roundDetail.drill.colJTime')" width="170">
                        <template #default="{ row: j }">{{ formatTime(j.created_at) }}</template>
                      </el-table-column>
                    </el-table>
                  </div>

                  <div v-if="row.resample" class="resample-record">
                    <span class="pair-detail-title">
                      {{ t("page.roundDetail.drill.resampleTitle") }}
                    </span>
                    <span class="resample-line">
                      {{
                        t("page.roundDetail.drill.resampleLine", {
                          original: gradeLabel(row.resample.original_grade),
                          regrade: gradeLabel(row.resample.regrade),
                        })
                      }}
                    </span>
                    <AppTag
                      :tone="row.resample.overturned ? 'warning' : 'neutral'"
                      size="sm"
                    >
                      {{
                        row.resample.overturned
                          ? t("page.roundDetail.drill.overturned")
                          : t("page.roundDetail.drill.notOverturned")
                      }}
                    </AppTag>
                  </div>
                </div>
              </template>
            </el-table-column>
            <el-table-column :label="t('page.roundDetail.drill.colRank')" width="70">
              <template #default="{ row }">#{{ row.rank }}</template>
            </el-table-column>
            <el-table-column :label="t('page.roundDetail.drill.colProduct')" min-width="320">
              <template #default="{ row }">
                <div class="product-cell">
                  <span class="product-title">{{ row.product.title }}</span>
                  <span class="product-meta">
                    {{ row.product.product_id }} · {{ orDash(row.product.category) }} ·
                    {{ row.product.price ? `¥${row.product.price}` : orDash(null) }}
                  </span>
                </div>
              </template>
            </el-table-column>
            <el-table-column :label="t('page.roundDetail.drill.colFinal')" width="220">
              <template #default="{ row }">
                <template v-if="row.final_grade !== null">
                  <span class="final-grade">{{ gradeLabel(row.final_grade) }}</span>
                  <AppTag :tone="finalSourceTone(row.final_source)" size="sm" class="final-tag">
                    {{ finalSourceLabel(row.final_source) }}
                  </AppTag>
                </template>
                <AppTag v-else tone="neutral" size="sm">
                  {{ t("page.roundDetail.drill.notFinalized") }}
                </AppTag>
              </template>
            </el-table-column>
            <template #empty>{{ t("page.roundDetail.drill.empty") }}</template>
          </el-table>
        </div>
      </template>
    </div>
  </AppDialog>
</template>

<style scoped>
.drill-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  min-width: 0;
}
.drill-title {
  font-size: 16px;
  font-weight: 600;
}
.drill-round-name {
  font-size: 13px;
  color: var(--text-faint);
}
.drill-round-switch {
  width: 200px;
}
.drill-body {
  min-height: 160px;
}
.drill-query-head {
  margin-bottom: 16px;
}
.drill-query-text {
  font-size: 15px;
  font-weight: 600;
  margin-bottom: 6px;
}
.drill-query-meta {
  display: flex;
  gap: 16px;
  flex-wrap: wrap;
  font-size: 12px;
  color: var(--text-faint);
}
.pair-detail {
  padding: 8px 12px;
}
.pair-detail-title {
  display: block;
  font-size: 12px;
  color: var(--text-faint);
  margin-bottom: 8px;
}
.judgments-table {
  margin-bottom: 12px;
}
.resample-record {
  display: flex;
  align-items: center;
  gap: 12px;
}
.resample-record .pair-detail-title {
  margin-bottom: 0;
}
.resample-line {
  font-size: 13px;
}
.product-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.product-title {
  font-weight: 500;
}
.product-meta {
  font-size: 12px;
  color: var(--text-faint);
}
.final-grade {
  margin-right: 8px;
}

@media (max-width: 639px) {
  .drill-header {
    flex-direction: column;
    align-items: stretch;
  }
  .drill-round-switch {
    width: 100%;
  }
  .drill-body .qj-scroll-x {
    overflow-x: auto;
  }
  .drill-pairs-table {
    min-width: 720px;
  }
  .judgments-table {
    min-width: 700px;
  }
}
</style>
