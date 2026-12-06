#!/usr/bin/env node
import { EXIT_RUNTIME, main } from "./main.js";

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    process.stderr.write(
      `qj: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = EXIT_RUNTIME;
  });
