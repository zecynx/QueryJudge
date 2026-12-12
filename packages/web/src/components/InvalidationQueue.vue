<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useIsPhone } from "../composables/useMediaQuery";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppCheckbox,
  AppDialog,
  AppTag,
  AppTextarea,
  EmptyState,
  ErrorState,
  SectionHeader,
} from "../ui";
import InvalidationCompare from "./InvalidationCompare.vue";
import { fieldLabelKey, type InvalidationItem } from "./invalidation";

const { t, te } = useI18n();
const auth = useAuthStore();
const isPhone = useIsPhone();

const props = defineProps<{
  roundId: string;
}>();

const emit = defineEmits<{
  /** Emitted after a successful resolve (or a 409 refresh) so the parent
   * reloads the round progress / reuse stats. */
  resolved: [];
}>();

// Queue visibility mirrors the API's requireRole gate; the backend still
// enforces 403 regardless. Raters/arbitrators never see this section.
const canManage = computed(() =>
  (auth.user?.roles ?? []).some((role) => ["tenant_admin", "project_manager"].includes(role)),
);

const items = ref<InvalidationItem[]>([]);
const loading = ref(false);
const loadError = ref("");
const resolving = ref(false);
const resolveError = ref("");
const selected = ref<InvalidationItem[]>([]);
const expanded = ref<string[]>([]);
const tableRef = ref<{ clearSelection: () => void }>();

const reasonDialogVisible = ref(false);
const reason = ref("");
const reasonError = ref("");

function fieldLabel(field: string): string {
  const key = fieldLabelKey(field);
  return key ? t(`page.roundDetail.invalidations.${key}`) : field;
}

function isSelected(item: InvalidationItem): boolean {
  return selected.value.some((row) => row.pair_id === item.pair_id);
}

function toggleItem(item: InvalidationItem, checked: boolean): void {
  selected.value = checked
    ? [...selected.value.filter((row) => row.pair_id !== item.pair_id), item]
    : selected.value.filter((row) => row.pair_id !== item.pair_id);
}

function toggleExpanded(pairId: string): void {
  expanded.value = expanded.value.includes(pairId)
    ? expanded.value.filter((id) => id !== pairId)
    : [...expanded.value, pairId];
}

/** Reuses the rating grade copy (page.rating.grade*) for the staged label. */
function gradeLabel(grade: number | null): string {
  if (grade === null) return t("page.roundDetail.invalidations.noValue");
  const key = `page.rating.grade${grade}`;
  return te(key) ? t(key) : t("page.rating.gradeFallback", { n: grade });
}

async function load(): Promise<void> {
  loading.value = true;
  loadError.value = "";
  try {
    const res = await api<{ items: InvalidationItem[] }>(
      `/api/rounds/${props.roundId}/invalidations`,
    );
    items.value = res.items;
    // The bulk actions post pair_ids. A selection or expansion that points
    // at a row removed by this refresh must never survive it.
    selected.value = [];
    expanded.value = [];
    tableRef.value?.clearSelection();
  } catch {
    loadError.value = t("page.roundDetail.invalidations.loadError");
  } finally {
    loading.value = false;
  }
}

function onSelectionChange(rows: InvalidationItem[]): void {
  selected.value = rows;
}

async function resolve(action: "rejudge" | "reuse", reasonText?: string): Promise<boolean> {
  resolving.value = true;
  resolveError.value = "";
  try {
    await api(`/api/rounds/${props.roundId}/invalidations/resolve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pair_ids: selected.value.map((item) => item.pair_id),
        action,
        ...(reasonText !== undefined ? { reason: reasonText } : {}),
      }),
    });
    tableRef.value?.clearSelection();
    selected.value = [];
    await load();
    emit("resolved");
    return true;
  } catch (err) {
    if (err instanceof ApiError && err.code === "reason_required") {
      // Server-side re-check of the required exemption reason.
      reasonError.value = t("page.roundDetail.invalidations.reasonRequired");
    } else if (err instanceof ApiError && err.code === "round_not_draft") {
      // The round left draft while the queue was open; refresh everything.
      resolveError.value = t("page.roundDetail.invalidations.roundNotDraft");
      await load();
      emit("resolved");
    } else {
      resolveError.value = t("page.roundDetail.invalidations.resolveError");
    }
    return false;
  } finally {
    resolving.value = false;
  }
}

/** "重新评审" is a direct confirmation — no dialog, no reason. */
async function onRejudge(): Promise<void> {
  if (selected.value.length === 0 || resolving.value) return;
  await resolve("rejudge");
}

function openReuseDialog(): void {
  if (selected.value.length === 0 || resolving.value) return;
  reason.value = "";
  reasonError.value = "";
  reasonDialogVisible.value = true;
}

async function confirmReuse(): Promise<void> {
  reasonError.value = "";
  if (reason.value.trim() === "") {
    reasonError.value = t("page.roundDetail.invalidations.reasonRequired");
    return;
  }
  if (await resolve("reuse", reason.value.trim())) {
    reasonDialogVisible.value = false;
  }
}

// The desktop table and the phone cards are separate selection surfaces; a
// breakpoint flip unmounts one of them, so start the new surface clean.
watch(isPhone, () => {
  selected.value = [];
  expanded.value = [];
  tableRef.value?.clearSelection();
});

onMounted(() => {
  if (canManage.value) void load();
});
</script>

<template>
  <section v-if="canManage" class="invalidation-queue">
    <SectionHeader :title="t('page.roundDetail.invalidations.title')">
      <template #actions>
        <AppButton variant="ghost" size="sm" :loading="loading" @click="load">
          {{ t("page.roundDetail.invalidations.refresh") }}
        </AppButton>
      </template>
    </SectionHeader>

    <ErrorState v-if="loadError" :title="loadError" @retry="load" />
    <AppAlert
      v-if="resolveError"
      type="error"
      :title="resolveError"
      class="queue-error"
      :closable="false"
    />

    <template v-if="!loadError">
      <div v-if="isPhone" v-loading="loading" class="queue-cards">
        <article v-for="item in items" :key="item.pair_id" class="queue-card">
          <div class="queue-card-head">
            <AppCheckbox
              :model-value="isSelected(item)"
              :aria-label="item.query_text"
              @update:model-value="(checked: boolean) => toggleItem(item, checked)"
            />
            <div class="queue-card-heading">
              <span class="query-text">{{ item.query_text }}</span>
              <span class="product-id">{{ item.product_id }}</span>
            </div>
          </div>

          <div class="queue-card-field">
            <span class="queue-card-label">
              {{ t("page.roundDetail.invalidations.colPrevGrade") }}
            </span>
            <span>{{ gradeLabel(item.prev_grade) }}</span>
          </div>

          <div class="queue-card-field">
            <span class="queue-card-label">
              {{ t("page.roundDetail.invalidations.colChangedFields") }}
            </span>
            <div class="queue-card-tags">
              <template v-if="item.changed_fields.length > 0">
                <AppTag
                  v-for="field in item.changed_fields"
                  :key="field"
                  tone="warning"
                  size="sm"
                  class="changed-tag"
                >
                  {{ fieldLabel(field) }}
                </AppTag>
              </template>
              <span v-else>{{ t("page.roundDetail.invalidations.noValue") }}</span>
            </div>
          </div>

          <AppButton
            variant="ghost"
            size="sm"
            class="queue-card-expand"
            :aria-expanded="expanded.includes(item.pair_id)"
            @click="toggleExpanded(item.pair_id)"
          >
            {{
              expanded.includes(item.pair_id)
                ? t("page.roundDetail.invalidations.collapseCompare")
                : t("page.roundDetail.invalidations.expandCompare")
            }}
          </AppButton>
          <InvalidationCompare
            v-if="expanded.includes(item.pair_id)"
            :item="item"
          />
        </article>
        <EmptyState v-if="items.length === 0" :title="t('page.roundDetail.invalidations.empty')" />
      </div>

      <el-table
        v-else
        ref="tableRef"
        v-loading="loading"
        :data="items"
        row-key="pair_id"
        class="queue-table"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="45" />
        <el-table-column type="expand">
          <template #default="{ row }: { row: InvalidationItem }">
            <InvalidationCompare :item="row" />
          </template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.invalidations.colQuery')" min-width="220">
          <template #default="{ row }: { row: InvalidationItem }">
            <span class="query-text">{{ row.query_text }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.invalidations.colProductId')" min-width="140">
          <template #default="{ row }: { row: InvalidationItem }">
            <span class="product-id">{{ row.product_id }}</span>
          </template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.invalidations.colPrevGrade')" width="120">
          <template #default="{ row }: { row: InvalidationItem }">
            {{ gradeLabel(row.prev_grade) }}
          </template>
        </el-table-column>
        <el-table-column :label="t('page.roundDetail.invalidations.colChangedFields')" min-width="160">
          <template #default="{ row }: { row: InvalidationItem }">
            <template v-if="row.changed_fields.length > 0">
              <AppTag
                v-for="field in row.changed_fields"
                :key="field"
                tone="warning"
                size="sm"
                class="changed-tag"
              >
                {{ fieldLabel(field) }}
              </AppTag>
            </template>
            <span v-else>{{ t("page.roundDetail.invalidations.noValue") }}</span>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState :title="t('page.roundDetail.invalidations.empty')" />
        </template>
      </el-table>
    </template>

    <div v-if="!loadError && items.length > 0" class="queue-actions">
      <span class="selected-count">
        {{ t("page.roundDetail.invalidations.selectedCount", { count: selected.length }) }}
      </span>
      <AppButton
        variant="primary"
        :disabled="selected.length === 0"
        :loading="resolving"
        @click="onRejudge"
      >
        {{ t("page.roundDetail.invalidations.rejudge") }}
      </AppButton>
      <AppButton
        variant="secondary"
        class="reuse-button"
        :disabled="selected.length === 0"
        :loading="resolving"
        @click="openReuseDialog"
      >
        {{ t("page.roundDetail.invalidations.reuse") }}
      </AppButton>
    </div>

    <AppDialog
      v-model="reasonDialogVisible"
      :title="t('page.roundDetail.invalidations.reasonDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <p class="reason-hint">{{ t("page.roundDetail.invalidations.reasonDialogHint") }}</p>
      <div class="reason-label">{{ t("page.roundDetail.invalidations.reasonLabel") }}</div>
      <AppTextarea
        v-model="reason"
        :rows="3"
        :placeholder="t('page.roundDetail.invalidations.reasonPlaceholder')"
      />
      <p v-if="reasonError" class="reason-error">{{ reasonError }}</p>
      <template #footer>
        <AppButton variant="secondary" @click="reasonDialogVisible = false">
          {{ t("page.roundDetail.invalidations.cancel") }}
        </AppButton>
        <AppButton variant="primary" :loading="resolving" @click="confirmReuse">
          {{ t("page.roundDetail.invalidations.confirmReuse") }}
        </AppButton>
      </template>
    </AppDialog>
  </section>
</template>

<style scoped>
.invalidation-queue {
  display: flex;
  flex-direction: column;
  gap: var(--space-3);
  min-width: 0;
  margin-top: var(--space-4);
}
.queue-error {
  margin-bottom: 0;
}
.query-text {
  word-break: break-all;
}
.product-id {
  color: var(--text-faint);
  font-size: 12px;
  word-break: break-all;
}
.changed-tag {
  margin-right: 4px;
  margin-bottom: 2px;
}
.queue-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--space-3);
}
.selected-count {
  margin-right: auto;
  color: var(--text-faint);
  font-size: 13px;
}
.reuse-button.reuse-button {
  --el-button-text-color: var(--warning-on-tint);
  --el-button-border-color: var(--warning);
  --el-button-hover-text-color: var(--warning-on-tint);
  --el-button-hover-border-color: var(--warning);
  --el-button-hover-bg-color: var(--surface-hover);
  --el-button-active-text-color: var(--warning-on-tint);
  --el-button-active-border-color: var(--warning);
}
.queue-cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.queue-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  background: var(--surface);
}
.queue-card-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.queue-card-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.queue-card-heading .query-text {
  font-size: 14px;
  font-weight: 600;
}
.queue-card-field {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
  font-size: 13px;
}
.queue-card-label {
  flex: 0 0 64px;
  color: var(--text-faint);
  font-size: 12px;
}
.queue-card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}
.queue-card-tags .changed-tag {
  margin: 0;
}
.queue-card-expand {
  align-self: flex-start;
}
.queue-card .compare-grid {
  padding: 8px 0 0;
  border-top: 1px solid var(--line);
}
.reason-hint {
  margin: 0 0 var(--space-3);
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
}
.reason-label {
  margin-bottom: 6px;
  color: var(--text-faint);
  font-size: 13px;
}
.reason-error {
  margin: var(--space-1) 0 0;
  color: var(--danger);
  font-size: 12px;
}

@media (max-width: 639px) {
  .queue-actions {
    align-items: stretch;
  }
  .selected-count {
    flex: 1 0 100%;
    margin-right: 0;
  }
  .queue-actions .app-button {
    width: 100%;
  }
}
</style>
