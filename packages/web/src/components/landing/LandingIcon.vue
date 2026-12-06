<script setup lang="ts">
import type { LandingIconName } from "./landing-icons";

withDefaults(defineProps<{ name: LandingIconName; size?: number }>(), { size: 20 });
</script>

<template>
  <svg
    class="landing-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="square"
    stroke-linejoin="miter"
    aria-hidden="true"
    focusable="false"
  >
    <template v-if="name === 'chart-question'">
      <path d="M4 4v16h16" />
      <path d="M7 15l3-4 3 2 3-5" />
      <rect x="16" y="4" width="4" height="4" />
    </template>

    <template v-else-if="name === 'clock-coin'">
      <circle cx="10" cy="10" r="6" />
      <path d="M10 7v3l2 1" />
      <circle cx="17.5" cy="17.5" r="3.5" />
      <path d="M16 17.5h3" />
    </template>

    <template v-else-if="name === 'split-check'">
      <rect x="3" y="3" width="7" height="7" />
      <rect x="14" y="14" width="7" height="7" />
      <path d="M5.5 6.5l1.8 1.8 3-3.5" />
      <path d="M14.5 17.5h6" />
      <path d="M10 10l4 4" />
    </template>

    <template v-else-if="name === 'plug'">
      <rect x="7" y="8" width="8" height="6" />
      <path d="M9 8V4" />
      <path d="M13 8V4" />
      <path d="M15 11h3v4" />
      <path d="M18 15v3" />
    </template>

    <template v-else-if="name === 'layers'">
      <path d="M12 3l9 4-9 4-9-4 9-4z" />
      <path d="M3 12l9 4 9-4" />
      <path d="M3 17l9 4 9-4" />
    </template>

    <template v-else-if="name === 'scale'">
      <path d="M12 3v18" />
      <path d="M4 7h16" />
      <path d="M4 7l-3 6h6l-3-6z" />
      <path d="M20 7l-3 6h6l-3-6z" />
      <path d="M8 21h8" />
    </template>

    <template v-else-if="name === 'cascade'">
      <path d="M3 4h18l-7 8v5l-4 2v-7L3 4z" />
    </template>

    <template v-else-if="name === 'twin-model'">
      <rect x="3" y="5" width="10" height="10" />
      <rect x="11" y="9" width="10" height="10" />
      <path d="M5.5 10l2 2 3-3.5" />
      <path d="M13.5 14l2 2 3-3.5" />
    </template>

    <template v-else-if="name === 'handoff'">
      <path d="M3 9h14" />
      <path d="M14 6l3 3-3 3" />
      <path d="M21 15H7" />
      <path d="M10 12l-3 3 3 3" />
    </template>

    <template v-else-if="name === 'two-users'">
      <circle cx="8" cy="8" r="3" />
      <path d="M2.5 19c0-3 2.5-5.5 5.5-5.5s5.5 2.5 5.5 5.5" />
      <circle cx="17" cy="9" r="2.5" />
      <path d="M13 19c0-2.5 2-4.5 4-4.5s4 2 4 4.5" />
    </template>

    <template v-else-if="name === 'gate-check'">
      <path d="M4 20V9a8 8 0 0 1 16 0v11" />
      <path d="M4 20h16" />
      <path d="M8 13l3 3 5-6" />
    </template>

    <template v-else-if="name === 'star-pulse'">
      <path d="M12 3l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 8.2l5-.7L12 3z" />
      <path d="M3 20h5l2-3 3 5 2-2h6" />
    </template>

    <template v-else-if="name === 'blind-eye'">
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z" />
      <circle cx="12" cy="12" r="2.5" />
      <path d="M4 4l16 16" />
    </template>

    <template v-else-if="name === 'sample-grid'">
      <rect x="4" y="4" width="16" height="16" />
      <path d="M9.33 4v16" />
      <path d="M14.67 4v16" />
      <path d="M4 9.33h16" />
      <path d="M4 14.67h16" />
      <rect
        x="9.33"
        y="9.33"
        width="5.34"
        height="5.34"
        fill="currentColor"
        stroke="none"
      />
    </template>

    <template v-else-if="name === 'model-stack'">
      <rect x="3" y="9" width="8" height="8" />
      <rect x="8" y="5" width="8" height="8" />
      <rect x="13" y="11" width="8" height="8" />
    </template>

    <template v-else-if="name === 'recycle'">
      <path d="M20 12a8 8 0 0 0-13.7-5.7" />
      <path d="M4 12a8 8 0 0 0 13.7 5.7" />
      <path d="M6 2v5h5" />
      <path d="M18 22v-5h-5" />
    </template>

    <template v-else-if="name === 'api'">
      <path d="M8 6L2 12l6 6" />
      <path d="M16 6l6 6-6 6" />
      <circle cx="12" cy="12" r="2" />
    </template>

    <template v-else-if="name === 'report'">
      <path d="M5 3h9l5 5v13H5V3z" />
      <path d="M14 3v5h5" />
      <path d="M8 16l3-3 2 2 3-4" />
      <path d="M8 19h8" />
    </template>

    <template v-else-if="name === 'server'">
      <rect x="3" y="4" width="18" height="6" />
      <rect x="3" y="14" width="18" height="6" />
      <path d="M6 7h3" />
      <path d="M6 17h3" />
      <circle cx="17" cy="7" r="0.75" fill="currentColor" stroke="none" />
      <circle cx="17" cy="17" r="0.75" fill="currentColor" stroke="none" />
    </template>

    <template v-else-if="name === 'cloud'">
      <path d="M7 18h9a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6.2 9.4 3.8 3.8 0 0 0 7 18z" />
      <path d="M8 21h8" />
    </template>

    <template v-else-if="name === 'database'">
      <ellipse cx="12" cy="6" rx="7" ry="3" />
      <path d="M5 6v12c0 1.66 3.13 3 7 3s7-1.34 7-3V6" />
      <path d="M5 12c0 1.66 3.13 3 7 3s7-1.34 7-3" />
    </template>
  </svg>
</template>

<style scoped>
.landing-icon {
  display: block;
  flex-shrink: 0;
}
</style>
