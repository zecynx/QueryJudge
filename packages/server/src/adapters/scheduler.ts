// Cron helpers for the long-running Node server. Cloudflare dispatches the
// equivalent triggers through ScheduledController; here we own two timers.

/** Hourly self-healing sweep (matches wrangler.toml [triggers]). */
const HOURLY_RECOVERY_CRON = "7 * * * *";

/** Daily demo reseed (matches core's DEMO_RESET_CRON). */
const DEMO_RESET_CRON = "17 3 * * *";

function parseField(
  field: string,
  min: number,
  max: number,
  label: string,
  cron: string,
): number {
  if (!/^\d{1,2}$/.test(field)) {
    throw new Error(`invalid cron expression "${cron}": bad ${label} field`);
  }
  const value = Number(field);
  if (value < min || value > max) {
    throw new Error(`invalid cron expression "${cron}": ${label} out of range`);
  }
  return value;
}

/**
 * Returns the first time strictly after `now` that the cron fires.
 *
 * Supported forms (UTC): `"M * * * *"` (every hour at minute M) and
 * `"M H * * *"` (every day at H:M). Any other field must be `"*"`; unsupported
 * forms throw so a typo cannot silently schedule nothing.
 */
export function nextRun(cron: string, now: Date): Date {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`invalid cron expression "${cron}": expected 5 fields`);
  }
  const [minuteField, hourField, dayOfMonth, month, dayOfWeek] = fields;
  if (dayOfMonth !== "*" || month !== "*" || dayOfWeek !== "*") {
    throw new Error(`unsupported cron expression "${cron}"`);
  }

  const minute = parseField(minuteField, 0, 59, "minute", cron);
  const nowMs = now.getTime();

  if (hourField === "*") {
    let candidate = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate(),
      now.getUTCHours(),
      minute,
      0,
      0,
    );
    if (candidate <= nowMs) candidate += 60 * 60 * 1000;
    return new Date(candidate);
  }

  const hour = parseField(hourField, 0, 23, "hour", cron);
  let candidate = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    hour,
    minute,
    0,
    0,
  );
  if (candidate <= nowMs) candidate += 24 * 60 * 60 * 1000;
  return new Date(candidate);
}

/** Schedules `handler` on `cron`, rearming after each run. Returns the timer. */
function arm(
  cron: string,
  handler: () => Promise<void>,
  again: () => void,
  now: () => Date,
  isStopped: () => boolean,
): ReturnType<typeof setTimeout> {
  const current = now();
  const delay = Math.max(0, nextRun(cron, current).getTime() - current.getTime());
  return setTimeout(async () => {
    try {
      await handler();
    } catch (err) {
      console.error(`scheduled task failed (${cron})`, err);
    }
    if (!isStopped()) again();
  }, delay);
}

/**
 * Starts the server's cron loops. The hourly recovery loop always runs; the
 * demo reseed loop only exists when the deployment opted into demo mode.
 * `stop()` clears whichever timers are live and prevents a handler that was
 * already running from rearming.
 */
export function startScheduler(opts: {
  onHourlyRecovery: () => Promise<void>;
  onDemoReset: () => Promise<void>;
  demoMode: boolean;
  now?: () => Date;
}): { stop(): void } {
  const now = opts.now ?? (() => new Date());
  let stopped = false;
  let hourlyTimer: ReturnType<typeof setTimeout> | undefined;
  let demoTimer: ReturnType<typeof setTimeout> | undefined;

  const scheduleHourly = (): void => {
    hourlyTimer = arm(
      HOURLY_RECOVERY_CRON,
      opts.onHourlyRecovery,
      scheduleHourly,
      now,
      () => stopped,
    );
  };

  const scheduleDemo = (): void => {
    demoTimer = arm(
      DEMO_RESET_CRON,
      opts.onDemoReset,
      scheduleDemo,
      now,
      () => stopped,
    );
  };

  scheduleHourly();
  if (opts.demoMode) scheduleDemo();

  return {
    stop(): void {
      stopped = true;
      if (hourlyTimer !== undefined) clearTimeout(hourlyTimer);
      if (demoTimer !== undefined) clearTimeout(demoTimer);
      hourlyTimer = undefined;
      demoTimer = undefined;
    },
  };
}
