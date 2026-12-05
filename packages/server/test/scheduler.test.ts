import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextRun, startScheduler } from "../src/adapters/scheduler";

describe("nextRun", () => {
  it("advances to the next hourly occurrence", () => {
    expect(nextRun("7 * * * *", new Date("2026-12-05T10:30:00Z")).toISOString()).toBe(
      "2026-12-05T11:07:00.000Z",
    );
  });

  it("is strictly greater than the current time", () => {
    expect(nextRun("7 * * * *", new Date("2026-12-05T11:07:00Z")).toISOString()).toBe(
      "2026-12-05T12:07:00.000Z",
    );
    expect(nextRun("17 3 * * *", new Date("2026-12-05T03:17:00Z")).toISOString()).toBe(
      "2026-12-06T03:17:00.000Z",
    );
  });

  it("advances to the next daily occurrence", () => {
    expect(nextRun("17 3 * * *", new Date("2026-12-05T04:00:00Z")).toISOString()).toBe(
      "2026-12-06T03:17:00.000Z",
    );
  });

  it("rejects unsupported or invalid cron forms", () => {
    const now = new Date("2026-12-05T10:30:00Z");
    expect(() => nextRun("* * * * *", now)).toThrow();
    expect(() => nextRun("60 * * * *", now)).toThrow();
    expect(() => nextRun("7 24 * * *", now)).toThrow();
    expect(() => nextRun("7 3 * * 1", now)).toThrow();
    expect(() => nextRun("7 3", now)).toThrow();
  });
});

describe("startScheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-05T00:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs both handlers over a day in demo mode", async () => {
    let hourly = 0;
    let demo = 0;
    const scheduler = startScheduler({
      onHourlyRecovery: async () => {
        hourly += 1;
      },
      onDemoReset: async () => {
        demo += 1;
      },
      demoMode: true,
    });

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    scheduler.stop();

    expect(hourly).toBe(24);
    expect(demo).toBe(1);
  });

  it("does not schedule the demo reset outside demo mode", async () => {
    let hourly = 0;
    let demo = 0;
    const scheduler = startScheduler({
      onHourlyRecovery: async () => {
        hourly += 1;
      },
      onDemoReset: async () => {
        demo += 1;
      },
      demoMode: false,
    });

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    scheduler.stop();

    expect(hourly).toBe(24);
    expect(demo).toBe(0);
  });

  it("stops firing after stop()", async () => {
    let hourly = 0;
    const scheduler = startScheduler({
      onHourlyRecovery: async () => {
        hourly += 1;
      },
      onDemoReset: async () => {},
      demoMode: false,
    });

    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(hourly).toBe(1);
    scheduler.stop();

    await vi.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
    expect(hourly).toBe(1);
  });

  it("keeps scheduling after a handler rejects", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let hourly = 0;
    const scheduler = startScheduler({
      onHourlyRecovery: async () => {
        hourly += 1;
        throw new Error("boom");
      },
      onDemoReset: async () => {},
      demoMode: false,
    });

    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    scheduler.stop();

    expect(hourly).toBe(2);
    expect(error).toHaveBeenCalled();
  });
});
