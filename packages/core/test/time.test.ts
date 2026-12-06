import { afterEach, describe, expect, it, vi } from "vitest";
import { dbNow } from "../src/db/time";

describe("dbNow", () => {
  afterEach(() => vi.useRealTimers());

  it("truncates to whole seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-06T10:00:00.789Z"));
    expect(dbNow().toISOString()).toBe("2026-12-06T10:00:00.000Z");
  });
});
