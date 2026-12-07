<script setup lang="ts">
withDefaults(
  defineProps<{
    width: number;
    height: number;
    alt?: string;
  }>(),
  { alt: "QueryJudge" },
);
</script>

<template>
  <span class="brand-mark">
    <img
      class="brand-mark__dark"
      src="/logo-lockup.svg"
      :width="width"
      :height="height"
      :alt="alt"
    >
    <img
      class="brand-mark__light"
      src="/logo-lockup-light.svg"
      :width="width"
      :height="height"
      :alt="alt"
    >
  </span>
</template>

<style scoped>
.brand-mark {
  display: inline-flex;
  align-items: center;
}

.brand-mark img {
  display: block;
}

.brand-mark img.brand-mark__light {
  display: none;
}

:global(html:not(.dark) .brand-mark img.brand-mark__light) {
  display: block;
}

:global(html:not(.dark) .brand-mark img.brand-mark__dark) {
  display: none;
}
</style>
