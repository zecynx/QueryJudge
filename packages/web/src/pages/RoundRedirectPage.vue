<script setup lang="ts">
import { onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";

import { resolveRoundPath } from "../router";

/** Legacy /rounds/:roundId URLs carry no project id; resolve the round via
 * the API and forward to the project-scoped URL (fallback: /projects). */
const route = useRoute();
const router = useRouter();

onMounted(async () => {
  router.replace(await resolveRoundPath(route.params.roundId as string));
});
</script>

<template>
  <div class="round-redirect" />
</template>
