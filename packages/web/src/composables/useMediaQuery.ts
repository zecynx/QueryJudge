import { onScopeDispose, ref, type Ref } from "vue";
import { MEDIA_QUERY } from "../ui/breakpoints";

export function useMediaQuery(query: string): Ref<boolean> {
  const matches = ref(false);
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return matches;
  const mql = window.matchMedia(query);
  matches.value = mql.matches;
  const onChange = (event: MediaQueryListEvent) => { matches.value = event.matches; };
  mql.addEventListener("change", onChange);
  onScopeDispose(() => mql.removeEventListener("change", onChange));
  return matches;
}

export function useIsPhone(): Ref<boolean> {
  return useMediaQuery(MEDIA_QUERY.phone);
}

export function useIsCompact(): Ref<boolean> {
  return useMediaQuery(MEDIA_QUERY.compact);
}

export function useIsLaptop(): Ref<boolean> {
  return useMediaQuery(MEDIA_QUERY.laptop);
}
