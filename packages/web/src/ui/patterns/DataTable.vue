<script setup lang="ts">
import { ElTable, ElTableColumn } from "element-plus";

interface DataColumn {
  key: string;
  label: string;
  width?: string | number;
  align?: "left" | "right" | "center";
  mono?: boolean;
}

const props = withDefaults(
  defineProps<{
    columns: DataColumn[];
    rows: Record<string, unknown>[];
    loading?: boolean;
    emptyText?: string;
  }>(),
  {
    loading: false,
    emptyText: "暂无数据",
  },
);

function formatCell(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}
</script>

<template>
  <div class="data-table" :class="{ 'data-table--loading': loading }" :aria-busy="loading">
    <el-table :data="rows" :empty-text="emptyText" class="data-table__table">
      <el-table-column
        v-for="column in columns"
        :key="column.key"
        :prop="column.key"
        :label="column.label"
        :width="column.width"
        :align="column.align ?? 'left'"
        :header-align="column.align ?? 'left'"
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
  --el-table-bg-color: transparent;
  --el-table-tr-bg-color: transparent;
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
