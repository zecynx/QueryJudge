<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";
import {
  AppAlert,
  AppButton,
  AppDialog,
  AppTag,
  AppTextarea,
  EmptyState,
  ErrorState,
  SectionHeader,
} from "../ui";

const { t, te } = useI18n();
const auth = useAuthStore();

const props = defineProps<{
  roundId: string;
}>();

const emit = defineEmits<{
  /** Emitted after a successful resolve (or a 409 refresh) so the parent
   * reloads the round progress / reuse stats. */
  resolved: [];
}>();

interface Snapshot {
  title: string;
  category: string | null;
  image_url: string | null;
  price: string | null;
  attrs: unknown;
}

interface InvalidationItem {
  pair_id: string;
  query_text: string;
  product_id: string;
  prev_grade: number | null;
  current_snapshot: Snapshot;
  previous_snapshot: Snapshot | null;
  changed_fields: string[];
}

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
const tableRef = ref<{ clearSelection: () => void }>();

const reasonDialogVisible = ref(false);
const reason = ref("");
const reasonError = ref("");

const COMPARE_FIELDS = ["title", "category", "price", "image_url"] as const;
type CompareField = (typeof COMPARE_FIELDS)[number];

const FIELD_LABEL_KEYS: Record<string, string> = {
  title: "fieldTitle",
  category: "fieldCategory",
  price: "fieldPrice",
  image_url: "fieldImage",
  attrs: "fieldAttrs",
  product_id: "fieldProductId",
};

function fieldLabel(field: string): string {
  const key = FIELD_LABEL_KEYS[field];
  return key ? t(`page.roundDetail.invalidations.${key}`) : field;
}

function isChanged(item: InvalidationItem, field: CompareField): boolean {
  return item.changed_fields.includes(field);
}

function snapshotValue(snapshot: Snapshot | null, field: CompareField): string {
  const value = snapshot?.[field];
  if (value === null || value === undefined || value === "") {
    return t("page.roundDetail.invalidations.noValue");
  }
  return field === "price" ? `¥${value}` : value;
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

    <el-table
      v-if="!loadError"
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
          <!-- Side-by-side field comparison; changed fields highlighted. -->
          <div v-if="row.previous_snapshot" class="compare-grid compare-grid-3">
            <span class="compare-corner" />
            <span class="compare-head">{{ t("page.roundDetail.invalidations.currentSnapshot") }}</span>
            <span class="compare-head">{{ t("page.roundDetail.invalidations.previousSnapshot") }}</span>
            <template v-for="field in COMPARE_FIELDS" :key="field">
              <span class="compare-label" :class="{ changed: isChanged(row, field) }">
                {{ fieldLabel(field) }}
              </span>
              <span class="compare-value" :class="{ changed: isChanged(row, field) }">
                <img
                  v-if="field === 'image_url' && row.current_snapshot.image_url"
                  class="compare-image"
                  :src="row.current_snapshot.image_url"
                  :alt="fieldLabel(field)"
                />
                <template v-else>{{ snapshotValue(row.current_snapshot, field) }}</template>
              </span>
              <span class="compare-value" :class="{ changed: isChanged(row, field) }">
                <img
                  v-if="field === 'image_url' && row.previous_snapshot?.image_url"
                  class="compare-image"
                  :src="row.previous_snapshot?.image_url ?? ''"
                  :alt="fieldLabel(field)"
                />
                <template v-else>{{ snapshotValue(row.previous_snapshot, field) }}</template>
              </span>
            </template>
          </div>
          <div v-else class="compare-grid compare-grid-2">
            <span class="compare-corner" />
            <span class="compare-head">{{ t("page.roundDetail.invalidations.currentSnapshot") }}</span>
            <template v-for="field in COMPARE_FIELDS" :key="field">
              <span class="compare-label" :class="{ changed: isChanged(row, field) }">
                {{ fieldLabel(field) }}
              </span>
              <span class="compare-value" :class="{ changed: isChanged(row, field) }">
                <img
                  v-if="field === 'image_url' && row.current_snapshot.image_url"
                  class="compare-image"
                  :src="row.current_snapshot.image_url"
                  :alt="fieldLabel(field)"
                />
                <template v-else>{{ snapshotValue(row.current_snapshot, field) }}</template>
              </span>
            </template>
            <span class="compare-label">{{ t("page.roundDetail.invalidations.previousSnapshot") }}</span>
            <span class="compare-value compare-nohistory">
              {{ t("page.roundDetail.invalidations.noHistory") }}
            </span>
          </div>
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
  --el-button-text-color: var(--warning);
  --el-button-border-color: var(--warning);
  --el-button-hover-text-color: var(--warning);
  --el-button-hover-border-color: var(--warning);
  --el-button-hover-bg-color: var(--surface-hover);
  --el-button-active-text-color: var(--warning);
  --el-button-active-border-color: var(--warning);
}
.compare-grid {
  display: grid;
  gap: 8px 16px;
  padding: 12px 16px;
  align-items: start;
}
.compare-grid-3 {
  grid-template-columns: 64px 1fr 1fr;
}
.compare-grid-2 {
  grid-template-columns: 64px 1fr;
}
.compare-head {
  color: var(--text-muted);
  font-size: 13px;
  font-weight: 600;
}
.compare-label {
  color: var(--text-faint);
  font-size: 13px;
}
.compare-value {
  font-size: 13px;
  word-break: break-all;
}
.compare-label.changed,
.compare-value.changed {
  padding: 2px 6px;
  margin: -2px -6px;
  background: var(--surface-raised);
  color: var(--warning);
}
.compare-image {
  width: 72px;
  height: 72px;
  border: 1px solid var(--line);
  background: var(--surface);
  object-fit: contain;
}
.compare-nohistory {
  color: var(--text-faint);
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
</style>
