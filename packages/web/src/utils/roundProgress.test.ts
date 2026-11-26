import { describe, expect, it } from "vitest";
import { roundProgress } from "./roundProgress";

describe("roundProgress", () => {
  it("includes invalidated pairs in the list total and completion percentage", () => {
    expect(
      roundProgress({
        pairCounts: {
          pending: 1,
          rating: 2,
          arbitration: 3,
          invalidated: 4,
          finalized: 5,
        },
      }),
    ).toEqual({ total: 15, percent: 33 });
  });
});
