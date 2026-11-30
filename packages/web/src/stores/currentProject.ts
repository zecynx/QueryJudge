import { defineStore } from "pinia";

import { api } from "../api/client";
import { useAuthStore } from "./auth";

export interface ProjectSummary {
  id: string;
  name: string;
}

function storageKey(userId: string): string {
  return `qj:currentProject:${userId}`;
}

/** The persisted id is stored as a raw string; any storage failure reads as
 * "nothing persisted". */
function readPersisted(userId: string | undefined): string | null {
  if (!userId) return null;
  try {
    return localStorage.getItem(storageKey(userId));
  } catch {
    return null;
  }
}

/**
 * The app-wide "current project" context. URL is the final arbiter (the
 * router guard adopts a valid :id into this store); this store owns the
 * fallback chain for entry points that carry no id: persisted choice →
 * first project → null (empty state).
 */
export const useCurrentProjectStore = defineStore("currentProject", {
  state: () => ({
    projects: [] as ProjectSummary[],
    currentId: null as string | null,
    /** True once the project list has been fetched in this session. */
    loaded: false,
  }),
  actions: {
    /** Fetches the tenant's projects once and resolves currentId from the
     * persisted choice (per-user localStorage), falling back to the first
     * project. Subsequent calls are no-ops until reset(). */
    async ensureLoaded(): Promise<void> {
      if (this.loaded) return;
      const res = await api<{ projects: ProjectSummary[] }>("/api/projects");
      this.projects = res.projects;
      const persisted = readPersisted(useAuthStore().user?.id);
      this.currentId =
        persisted !== null && res.projects.some((p) => p.id === persisted)
          ? persisted
          : (res.projects[0]?.id ?? null);
      this.loaded = true;
    },

    /** Switches the current project and persists the choice for the
     * signed-in user. */
    setCurrent(id: string): void {
      this.currentId = id;
      const user = useAuthStore().user;
      if (user) {
        try {
          localStorage.setItem(storageKey(user.id), id);
        } catch {
          // Private-mode storage failures are non-fatal.
        }
      }
    },

    /** Clears in-memory state (called on logout). The per-user persisted
     * choice is deliberately kept so the next login restores it. */
    reset(): void {
      this.projects = [];
      this.currentId = null;
      this.loaded = false;
    },
  },
});
