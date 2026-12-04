<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { ApiError, api } from "../api/client";
import { useAuthStore } from "../stores/auth";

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
  <el-card v-if="canManage" class="invalidation-queue">
    <div class="queue-header">
      <h2 class="queue-title">{{ t("page.roundDetail.invalidations.title") }}</h2>
      <el-button size="small" text type="primary" :loading="loading" @click="load">
        {{ t("page.roundDetail.invalidations.refresh") }}
      </el-button>
    </div>

    <el-alert v-if="loadError" type="error" :title="loadError" class="queue-error" show-icon :closable="false">
      <template #extra>
        <el-button size="small" @click="load">{{ t("page.roundDetail.invalidations.retry") }}</el-button>
      </template>
    </el-alert>
    <el-alert v-if="resolveError" type="error" :title="resolveError" class="queue-error" show-icon :closable="false" />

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
            <el-tag
              v-for="field in row.changed_fields"
              :key="field"
              type="warning"
              size="small"
              class="changed-tag"
            >
              {{ fieldLabel(field) }}
            </el-tag>
          </template>
          <span v-else>{{ t("page.roundDetail.invalidations.noValue") }}</span>
        </template>
      </el-table-column>
      <template #empty>
        <el-empty :description="t('page.roundDetail.invalidations.empty')" />
      </template>
    </el-table>

    <div v-if="!loadError && items.length > 0" class="queue-actions">
      <span class="selected-count">
        {{ t("page.roundDetail.invalidations.selectedCount", { count: selected.length }) }}
      </span>
      <el-button
        type="primary"
        :disabled="selected.length === 0"
        :loading="resolving"
        @click="onRejudge"
      >
        {{ t("page.roundDetail.invalidations.rejudge") }}
      </el-button>
      <el-button
        type="warning"
        :disabled="selected.length === 0"
        :loading="resolving"
        @click="openReuseDialog"
      >
        {{ t("page.roundDetail.invalidations.reuse") }}
      </el-button>
    </div>

    <el-dialog
      v-model="reasonDialogVisible"
      :title="t('page.roundDetail.invalidations.reasonDialogTitle')"
      width="480px"
      :close-on-click-modal="false"
    >
      <p class="reason-hint">{{ t("page.roundDetail.invalidations.reasonDialogHint") }}</p>
      <div class="reason-label">{{ t("page.roundDetail.invalidations.reasonLabel") }}</div>
      <el-input
        v-model="reason"
        type="textarea"
        :rows="3"
        :placeholder="t('page.roundDetail.invalidations.reasonPlaceholder')"
      />
      <div v-if="reasonError" class="reason-error">{{ reasonError }}</div>
      <template #footer>
        <el-button @click="reasonDialogVisible = false">
          {{ t("page.roundDetail.invalidations.cancel") }}
        </el-button>
        <el-button type="primary" :loading="resolving" @click="confirmReuse">
          {{ t("page.roundDetail.invalidations.confirmReuse") }}
        </el-button>
      </template>
    </el-dialog>
  </el-card>
</template>

<style scoped>
.invalidation-queue {
  margin-top: 16px;
}
.queue-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}
.queue-title {
  margin: 0;
  font-size: 16px;
}
.queue-error {
  margin-bottom: 12px;
}
.query-text {
  word-break: break-all;
}
.product-id {
  font-size: 12px;
  color: var(--text-faint);
  word-break: break-all;
}
.changed-tag {
  margin-right: 4px;
  margin-bottom: 2px;
}
.queue-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}
.selected-count {
  font-size: 13px;
  color: var(--text-faint);
  margin-right: auto;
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
.compare-corner {
  /* empty top-left grid cell */
}
.compare-head {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
}
.compare-label {
  font-size: 13px;
  color: var(--text-faint);
}
.compare-value {
  font-size: 13px;
  word-break: break-all;
}
.compare-label.changed,
.compare-value.changed {
  background: var(--surface-raised);
  border-radius: 4px;
  padding: 2px 6px;
  margin: -2px -6px;
  color: var(--warning);
}
.compare-image {
  width: 72px;
  height: 72px;
  object-fit: contain;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface);
}
.compare-nohistory {
  color: var(--text-faint);
}
.reason-hint {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--text-muted);
}
.reason-label {
  font-size: 13px;
  color: var(--text-faint);
  margin-bottom: 6px;
}
.reason-error {
  margin-top: 4px;
  font-size: 12px;
  color: var(--danger);
}
</style>
