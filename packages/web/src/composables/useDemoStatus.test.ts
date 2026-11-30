import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
}));

import { api } from "../api/client";

const apiMock = vi.mocked(api);

beforeEach(() => {
  vi.resetModules();
  apiMock.mockReset();
});

describe("useDemoStatus", () => {
  it("fetches the status once and caches it", async () => {
    apiMock.mockResolvedValue({ demo: true, resetCron: "17 3 * * *" });
    const { useDemoStatus } = await import("./useDemoStatus");

    const first = useDemoStatus();
    await vi.waitFor(() => expect(first.loaded.value).toBe(true));
    expect(first.demo.value).toBe(true);

    const second = useDemoStatus();
    expect(second.demo.value).toBe(true);
    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenCalledWith("/api/demo/status");
  });

  it("defaults to demo:false when the request fails", async () => {
    apiMock.mockRejectedValue(new Error("network"));
    const { useDemoStatus } = await import("./useDemoStatus");

    const status = useDemoStatus();
    await vi.waitFor(() => expect(status.loaded.value).toBe(true));
    expect(status.demo.value).toBe(false);
  });
});
