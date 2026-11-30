import { ref, type Ref } from "vue";

import { api } from "../api/client";

/**
 * Demo-instance status, fetched once per tab and cached at module level.
 * Failures (network, self-hosted instance without the endpoint) resolve to
 * demo:false — every demo affordance simply stays hidden.
 */
const demo = ref(false);
const loaded = ref(false);
let pending: Promise<void> | null = null;

export function useDemoStatus(): { demo: Ref<boolean>; loaded: Ref<boolean> } {
  if (!loaded.value && !pending) {
    pending = api<{ demo: boolean }>("/api/demo/status")
      .then((res) => {
        demo.value = res.demo === true;
      })
      .catch(() => {
        demo.value = false;
      })
      .finally(() => {
        loaded.value = true;
      });
  }
  return { demo, loaded };
}
