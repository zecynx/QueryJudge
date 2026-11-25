import { defineStore } from "pinia";

import { api } from "../api/client";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  roles: string[];
}

function post(path: string, body: unknown): Promise<unknown> {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export const useAuthStore = defineStore("auth", {
  state: () => ({
    user: null as AuthUser | null,
    /** Whether /me has been resolved at least once in this tab. */
    checked: false,
  }),
  actions: {
    /** Resolves /me once and caches the result. Subsequent calls replay
     * the cache, so a failed (401) lookup must be re-resolved via
     * refreshUser after a successful login/register. */
    async fetchMe(): Promise<boolean> {
      if (this.checked) {
        return this.user !== null;
      }
      await this.refreshUser();
      return this.user !== null;
    },

    /** Re-fetches /me and replaces the cache. /me is the single source of
     * truth for the user and their roles after any auth change (the login
     * response does not include roles). */
    async refreshUser(): Promise<void> {
      try {
        const res = await api<{ user: AuthUser }>("/api/auth/me");
        this.user = res.user;
      } catch {
        this.user = null;
      }
      this.checked = true;
    },

    async login(email: string, password: string): Promise<void> {
      await post("/api/auth/login", { email, password });
      await this.refreshUser();
    },

    async register(email: string, name: string, password: string): Promise<void> {
      await post("/api/auth/register", { email, name, password });
      await this.refreshUser();
    },

    async logout(): Promise<void> {
      await api("/api/auth/logout", { method: "POST" });
      this.user = null;
      this.checked = true;
    },

    async needsSetup(): Promise<boolean> {
      const res = await api<{ needsSetup: boolean }>("/api/setup/status");
      return res.needsSetup;
    },
  },
});
