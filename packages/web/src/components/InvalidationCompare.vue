<script setup lang="ts">
import { useI18n } from "vue-i18n";

import type { InvalidationItem, Snapshot } from "./invalidation";

const props = defineProps<{
  item: InvalidationItem;
}>();

const { t } = useI18n();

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

function isChanged(field: CompareField): boolean {
  return props.item.changed_fields.includes(field);
}

function snapshotValue(snapshot: Snapshot | null, field: CompareField): string {
  const value = snapshot?.[field];
  if (value === null || value === undefined || value === "") {
    return t("page.roundDetail.invalidations.noValue");
  }
  return field === "price" ? `¥${value}` : value;
}
</script>

<template>
  <!-- Side-by-side field comparison; changed fields highlighted. -->
  <div v-if="item.previous_snapshot" class="compare-grid compare-grid-3">
    <span class="compare-corner" />
    <span class="compare-head">{{ t("page.roundDetail.invalidations.currentSnapshot") }}</span>
    <span class="compare-head">{{ t("page.roundDetail.invalidations.previousSnapshot") }}</span>
    <template v-for="field in COMPARE_FIELDS" :key="field">
      <span class="compare-label" :class="{ changed: isChanged(field) }">
        {{ fieldLabel(field) }}
      </span>
      <span class="compare-value" :class="{ changed: isChanged(field) }">
        <img
          v-if="field === 'image_url' && item.current_snapshot.image_url"
          class="compare-image"
          :src="item.current_snapshot.image_url"
          :alt="fieldLabel(field)"
        />
        <template v-else>{{ snapshotValue(item.current_snapshot, field) }}</template>
      </span>
      <span class="compare-value" :class="{ changed: isChanged(field) }">
        <img
          v-if="field === 'image_url' && item.previous_snapshot.image_url"
          class="compare-image"
          :src="item.previous_snapshot.image_url"
          :alt="fieldLabel(field)"
        />
        <template v-else>{{ snapshotValue(item.previous_snapshot, field) }}</template>
      </span>
    </template>
  </div>
  <div v-else class="compare-grid compare-grid-2">
    <span class="compare-corner" />
    <span class="compare-head">{{ t("page.roundDetail.invalidations.currentSnapshot") }}</span>
    <template v-for="field in COMPARE_FIELDS" :key="field">
      <span class="compare-label" :class="{ changed: isChanged(field) }">
        {{ fieldLabel(field) }}
      </span>
      <span class="compare-value" :class="{ changed: isChanged(field) }">
        <img
          v-if="field === 'image_url' && item.current_snapshot.image_url"
          class="compare-image"
          :src="item.current_snapshot.image_url"
          :alt="fieldLabel(field)"
        />
        <template v-else>{{ snapshotValue(item.current_snapshot, field) }}</template>
      </span>
    </template>
    <span class="compare-label">{{ t("page.roundDetail.invalidations.previousSnapshot") }}</span>
    <span class="compare-value compare-nohistory">
      {{ t("page.roundDetail.invalidations.noHistory") }}
    </span>
  </div>
</template>

<style scoped>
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
</style>
