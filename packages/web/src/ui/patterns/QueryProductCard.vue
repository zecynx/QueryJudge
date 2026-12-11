<script setup lang="ts">
import { computed, ref, watch } from "vue";

interface ProductSnapshot {
  title: string;
  category: string | null;
  image_url: string | null;
  price: number | null;
  attrs: Record<string, unknown> | null;
}

const props = defineProps<{
  queryText: string;
  product: ProductSnapshot | null;
}>();

const imageFailed = ref(false);
const attrs = computed(() => Object.entries(props.product?.attrs ?? {}));

watch(
  () => props.product,
  () => {
    imageFailed.value = false;
  },
);

function onImageError(): void {
  imageFailed.value = true;
}
</script>

<template>
  <div class="query-product-card">
    <section class="query-product-card__query">
      <span class="query-product-card__label">查询</span>
      <p class="query-product-card__text">{{ queryText }}</p>
    </section>

    <section v-if="product" class="query-product-card__product">
      <div class="query-product-card__image-wrap">
        <img
          v-if="product.image_url && !imageFailed"
          class="query-product-card__image"
          :src="product.image_url"
          :alt="product.title || '商品图片'"
          @error="onImageError"
        />
        <div v-else class="query-product-card__image-fallback">
          {{ imageFailed ? "图片加载失败" : "暂无图片" }}
        </div>
      </div>

      <div class="query-product-card__info">
        <h3 class="query-product-card__title">{{ product.title }}</h3>
        <div class="query-product-card__row">
          <span class="query-product-card__row-label">类目</span>
          <span>{{ product.category ?? "—" }}</span>
        </div>
        <div class="query-product-card__row">
          <span class="query-product-card__row-label">价格</span>
          <span class="query-product-card__price">
            <template v-if="product.price !== null">¥{{ product.price }}</template>
            <template v-else>未知</template>
          </span>
        </div>
        <div v-if="attrs.length > 0" class="query-product-card__attrs">
          <span class="query-product-card__label">属性</span>
          <div
            v-for="[key, value] in attrs"
            :key="key"
            class="query-product-card__row"
          >
            <span class="query-product-card__row-label">{{ key }}</span>
            <span>{{ String(value) }}</span>
          </div>
        </div>
      </div>
    </section>

    <section v-else class="query-product-card__missing">商品信息缺失</section>
  </div>
</template>

<style scoped>
.query-product-card {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
  min-width: 0;
  padding: var(--space-4);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface);
  box-shadow: var(--shadow-card);
}

.query-product-card__label,
.query-product-card__row-label {
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.4;
}

.query-product-card__text {
  margin: var(--space-1) 0 0;
  color: var(--text);
  font-size: 20px;
  font-weight: 600;
  line-height: 1.5;
  word-break: break-word;
}

.query-product-card__product {
  display: flex;
  gap: var(--space-4);
  min-width: 0;
  padding-top: var(--space-4);
  border-top: 1px solid var(--line);
}

.query-product-card__image-wrap {
  flex: 0 0 160px;
  width: 160px;
  height: 160px;
}

.query-product-card__image,
.query-product-card__image-fallback {
  width: 100%;
  height: 100%;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
}

.query-product-card__image {
  object-fit: contain;
}

.query-product-card__image-fallback {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-faint);
  font-size: 12px;
}

.query-product-card__info {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: var(--space-2);
  min-width: 0;
}

.query-product-card__title {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  font-weight: 600;
  line-height: 1.4;
  word-break: break-word;
}

.query-product-card__row {
  display: flex;
  gap: var(--space-2);
  color: var(--text);
  font-size: 13px;
  line-height: 1.5;
  word-break: break-word;
}

.query-product-card__row-label {
  flex: 0 0 auto;
  min-width: 40px;
}

.query-product-card__price {
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}

.query-product-card__attrs {
  display: flex;
  flex-direction: column;
  gap: var(--space-1);
  margin-top: var(--space-1);
  max-height: 220px;
  overflow-y: auto;
  padding-right: var(--space-1);
}

.query-product-card__missing {
  padding: var(--space-6) 0;
  border-top: 1px solid var(--line);
  color: var(--text-faint);
  font-size: 13px;
  text-align: center;
}

@media (max-width: 639px) {
  .query-product-card__product {
    flex-direction: column;
  }

  .query-product-card__image-wrap {
    flex: 0 0 auto;
    width: 100%;
    height: auto;
    max-height: 240px;
  }

  .query-product-card__image {
    width: 100%;
    height: auto;
    max-height: 240px;
    object-fit: contain;
  }

  .query-product-card__image-fallback {
    width: 100%;
    height: 180px;
  }
}
</style>
