<script setup lang="ts">
import { computed, getCurrentInstance, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { ElTable, ElTableColumn } from "element-plus";
import { useIsCompact, useIsPhone } from "../../composables/useMediaQuery";

interface DataColumnMobile {
  /** Card title column; defaults to the first visible column. */
  primary?: boolean;
  /** Card field order, lowest first; unset columns keep declaration order. */
  order?: number;
  /** Hide this column from phone cards (redundant information only). */
  hidden?: boolean;
  /** Render this column in the card action row; defaults to `fixed === "right"`. */
  action?: boolean;
}

interface DataColumn {
  key: string;
  label: string;
  width?: string | number;
  minWidth?: string | number;
  align?: "left" | "right" | "center";
  mono?: boolean;
  overflowTooltip?: boolean;
  fixed?: boolean | "left" | "right";
  mobile?: DataColumnMobile;
}

type RowClassName =
  | string
  | ((data: { row: Record<string, unknown>; rowIndex: number }) => string);

const props = withDefaults(
  defineProps<{
    columns: DataColumn[];
    rows: Record<string, unknown>[];
    loading?: boolean;
    emptyText?: string;
    rowClassName?: RowClassName;
    rowKey?: string;
  }>(),
  {
    loading: false,
    emptyText: "暂无数据",
    rowClassName: "",
    rowKey: "",
  },
);

const emit = defineEmits<{
  rowClick: [row: Record<string, unknown>];
}>();

const isPhone = useIsPhone();
const isCompact = useIsCompact();
const rootRef = ref<HTMLElement | null>(null);
let headerObserver: MutationObserver | null = null;

/** Element Plus renders <th> without `scope`, so add the column scope once
 *  the desktop table exists and keep it on later renders. Body cells live in
 *  a separate table, so cross-table `headers` references are invalid here;
 *  `scope` is the safe improvement for the header table itself. */
function markTableHeaders(): void {
  if (isPhone.value) return;
  rootRef.value?.querySelectorAll("th").forEach((th) => {
    if (!th.hasAttribute("scope")) th.setAttribute("scope", "col");
  });
}

onMounted(() => {
  void nextTick(markTableHeaders);
  if (rootRef.value && typeof MutationObserver !== "undefined") {
    headerObserver = new MutationObserver(markTableHeaders);
    headerObserver.observe(rootRef.value, { childList: true, subtree: true });
  }
});

onBeforeUnmount(() => {
  headerObserver?.disconnect();
  headerObserver = null;
});

watch(
  [() => props.rows, () => props.columns],
  () => {
    void nextTick(markTableHeaders);
  },
  { flush: "post" },
);

// Cards behave like buttons only when the consumer listens for row clicks.
const instance = getCurrentInstance();
const hasRowClick = computed(
  () => typeof instance?.vnode.props?.onRowClick === "function",
);

function formatCell(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function onRowClick(row: Record<string, unknown>): void {
  emit("rowClick", row);
}

function isActionColumn(column: DataColumn): boolean {
  return column.mobile?.action ?? column.fixed === "right";
}

const visibleColumns = computed(() =>
  props.columns.filter((column) => !column.mobile?.hidden),
);

const titleColumn = computed<DataColumn | undefined>(() => {
  // An action column may never double as the card title, even when it is
  // declared first and no column carries `mobile.primary`.
  const candidates = visibleColumns.value.filter(
    (column) => !isActionColumn(column),
  );
  return (
    candidates.find((column) => column.mobile?.primary) ?? candidates[0]
  );
});

const bodyColumns = computed<DataColumn[]>(() => {
  const title = titleColumn.value;
  return visibleColumns.value
    .filter((column) => column !== title && !isActionColumn(column))
    .map((column, index) => ({ column, index }))
    .sort((a, b) => {
      const orderA = a.column.mobile?.order ?? Number.POSITIVE_INFINITY;
      const orderB = b.column.mobile?.order ?? Number.POSITIVE_INFINITY;
      if (orderA !== orderB) return orderA < orderB ? -1 : 1;
      return a.index - b.index;
    })
    .map((entry) => entry.column);
});

const actionColumns = computed(() =>
  visibleColumns.value.filter((column) => isActionColumn(column)),
);

/** Mirror the table's `rowClassName` on phone cards and add the keyboard
 * affordance only when the card is actually clickable. */
function cardClass(row: Record<string, unknown>, index: number) {
  const custom =
    typeof props.rowClassName === "function"
      ? props.rowClassName({ row, rowIndex: index })
      : props.rowClassName;
  return [custom, { "data-table__card--clickable": hasRowClick.value }];
}
</script>

<template>
  <div
    ref="rootRef"
    class="data-table"
    :class="{ 'data-table--loading': loading, 'data-table--cards': isPhone }"
    :aria-busy="loading"
  >
    <div v-if="isPhone" class="data-table__cards">
      <article
        v-for="(row, index) in rows"
        :key="rowKey ? String(row[rowKey]) : index"
        :class="['data-table__card', cardClass(row, index)]"
        :role="hasRowClick ? 'button' : undefined"
        :tabindex="hasRowClick ? 0 : undefined"
        @click="onRowClick(row)"
        @keydown.enter.self.prevent="onRowClick(row)"
        @keydown.space.self.prevent="onRowClick(row)"
      >
        <div v-if="titleColumn" class="data-table__card-title">
          <span class="data-table__card-title-label">{{ titleColumn.label }}</span>
          <span class="data-table__card-title-value">
            <slot
              :name="`cell-${titleColumn.key}`"
              :row="row"
              :value="row[titleColumn.key]"
              :column="titleColumn"
              :index="index"
            >
              {{ formatCell(row[titleColumn.key]) }}
            </slot>
          </span>
        </div>

        <dl v-if="bodyColumns.length" class="data-table__card-fields">
          <div
            v-for="column in bodyColumns"
            :key="column.key"
            class="data-table__card-field"
          >
            <dt>{{ column.label }}</dt>
            <dd>
              <slot
                :name="`cell-${column.key}`"
                :row="row"
                :value="row[column.key]"
                :column="column"
                :index="index"
              >
                <span
                  class="data-table__cell"
                  :class="[
                    { 'data-table__cell--mono': column.mono },
                    column.mono ? 'font-mono' : null,
                  ]"
                >
                  {{ formatCell(row[column.key]) }}
                </span>
              </slot>
            </dd>
          </div>
        </dl>

        <div
          v-if="actionColumns.length"
          class="data-table__card-actions"
          @click.stop
        >
          <template v-for="column in actionColumns" :key="column.key">
            <slot
              :name="`cell-${column.key}`"
              :row="row"
              :value="row[column.key]"
              :column="column"
              :index="index"
            >
              <span
                class="data-table__cell"
                :class="[
                  { 'data-table__cell--mono': column.mono },
                  column.mono ? 'font-mono' : null,
                ]"
              >
                {{ formatCell(row[column.key]) }}
              </span>
            </slot>
          </template>
        </div>
      </article>

      <div v-if="rows.length === 0" class="data-table__empty">
        {{ emptyText }}
      </div>
    </div>

    <el-table
      v-else
      :data="rows"
      :empty-text="emptyText"
      :row-class-name="rowClassName"
      :row-key="rowKey || undefined"
      class="data-table__table"
      @row-click="onRowClick"
    >
      <el-table-column
        v-for="column in columns"
        :key="column.key"
        :prop="column.key"
        :label="column.label"
        :width="column.width"
        :min-width="column.minWidth"
        :align="column.align ?? 'left'"
        :header-align="column.align ?? 'left'"
        :show-overflow-tooltip="column.overflowTooltip ?? false"
        :fixed="isCompact ? false : column.fixed"
      >
        <template #default="{ row, $index }">
          <slot
            :name="`cell-${column.key}`"
            :row="row"
            :value="row[column.key]"
            :column="column"
            :index="$index"
          >
            <span
              class="data-table__cell"
              :class="[
                { 'data-table__cell--mono': column.mono },
                column.mono ? 'font-mono' : null,
              ]"
            >
              {{ formatCell(row[column.key]) }}
            </span>
          </slot>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="loading" class="data-table__loading" role="status">加载中…</div>
  </div>
</template>

<style scoped>
.data-table {
  position: relative;
  min-width: 0;
  border: 1px solid var(--line);
  border-radius: 0;
  background: var(--surface);
}

.data-table--cards {
  border: 0;
  background: transparent;
}

.data-table__cards {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.data-table__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  background: var(--surface);
}

.data-table__card--clickable {
  cursor: pointer;
}

.data-table__card--clickable:focus-visible {
  outline: 2px solid var(--focus);
  outline-offset: 2px;
}

.data-table__card-title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.data-table__card-title-label {
  color: var(--text-faint);
  font-size: 11px;
}

.data-table__card-title-value {
  font-size: 14px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.data-table__card-fields {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.data-table__card-field {
  display: flex;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}

.data-table__card-field dt {
  flex: 0 0 88px;
  color: var(--text-faint);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.data-table__card-field dd {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}

.data-table__card-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}

.data-table__empty {
  padding: 32px 16px;
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-muted);
  font-size: 13px;
  text-align: center;
}

.data-table__table {
  --el-table-border-color: var(--line);
  /* Element Plus sticky fixed cells use `background: inherit`; the row must
   * stay opaque or columns scrolling underneath show through the fixed
   * action column. */
  --el-table-bg-color: var(--surface);
  --el-table-tr-bg-color: var(--surface);
  --el-table-header-bg-color: var(--surface-raised);
  --el-table-header-text-color: var(--text-muted);
  --el-table-text-color: var(--text);
  --el-table-row-hover-bg-color: var(--surface-hover);
  width: 100%;
}

.data-table__cell {
  display: inline-block;
  min-width: 0;
}

.data-table__cell--mono,
.font-mono {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
}

.data-table__loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
  color: var(--text);
  font-size: 12px;
}
</style>
