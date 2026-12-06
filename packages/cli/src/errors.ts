/** Stable process exit codes for the `qj` CLI. */
export const EXIT_OK = 0;
export const EXIT_REGRESSION = 1;
export const EXIT_USAGE = 2;
export const EXIT_RUNTIME = 3;

/** A caller mistake: bad flags, missing configuration, or an unknown command. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

/**
 * A config-file read, parse, or write failure. This is a configuration error,
 * so it shares the usage exit code (2) rather than the runtime code (3).
 */
export class ConfigError extends UsageError {
  constructor(message: string, options?: ErrorOptions) {
    super(message);
    this.name = "ConfigError";
    this.cause = options?.cause;
  }
}

/** A failure while talking to the QueryJudge API or another runtime dependency. */
export class RuntimeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "RuntimeError";
  }
}
