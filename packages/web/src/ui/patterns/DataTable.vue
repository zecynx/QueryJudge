<script setup lang="ts">
import { ElTable, ElTableColumn } from "element-plus";

interface DataColumn {
  key: string;
  label: string;
  width?: string | number;
  minWidth?: string | number;
  align?: "left" | "right" | "center";
  mono?: boolean;
  overflowTooltip?: boolean;
  fixed?: boolean | "left" | "right";
}

type RowClassName =
  | string
  | ((data: { row: Record<string, unknown>; rowIndex: number }) => string);

withDefaults(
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

function formatCell(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function onRowClick(row: Record<string, unknown>): void {
  emit("rowClick", row);
}
</script>

<template>
  <div class="data-table" :class="{ 'data-table--loading': loading }" :aria-busy="loading">
    <el-table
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
        :fixed="column.fixed"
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
  color: var(--text-muted);
  font-size: 12px;
}
</style>
