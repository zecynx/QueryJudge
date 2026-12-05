import { afterEach } from "vitest";
import { drainQueues } from "./test/helpers";

// Safety net for queue-backed tests that do not reset a consumer seam: never
// let a default-queue dispatch outlive the test that enqueued it.
afterEach(async () => {
  await drainQueues();
});
