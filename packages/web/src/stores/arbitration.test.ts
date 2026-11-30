import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../api/client", () => ({
  api: vi.fn(),
  ApiError: class ApiError extends Error {
    constructor(
      public readonly status: number,
      public readonly code: string,
    ) {
      super(code);
      this.name = "ApiError";
    }
  },
}));

import { ApiError, api } from "../api/client";
import { useArbitrationStore } from "./arbitration";

const apiMock = vi.mocked(api);

const CASE = {
  pair_id: "pair1",
  query: { text: "无线蓝牙耳机" },
  product: {
    title: "XX 降噪蓝牙耳机",
    category: "数码",
    image_url: null,
    price: 199,
    attrs: {},
  },
  judgments: [
    { label: "A", grade: 3, reason: null },
    { label: "B", grade: 1, reason: "与查询不符" },
  ],
  grading: { levels: 4 },
};

const CASE_2 = { ...CASE, pair_id: "pair2" };

/** Drives the store to a ready state holding CASE (arbitration/next only). */
async function startWithCase(c: unknown = CASE) {
  apiMock.mockResolvedValueOnce({ case: c });
  const store = useArbitrationStore();
  await store.start("p1");
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  apiMock.mockReset();
});

describe("arbitration store", () => {
  it("start(projectId) claims the next case for the given project without listing projects", async () => {
    const store = await startWithCase();

    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenNthCalledWith(1, "/api/projects/p1/arbitration/next");
    expect(store.projectId).toBe("p1");
    expect(store.case).toEqual(CASE);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
  });

  it("start with a new project id resets the previous case and error state", async () => {
    const store = await startWithCase();
    store.error = "submit_error";

    apiMock.mockResolvedValueOnce({ case: CASE_2 });
    await store.start("p2");

    expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/arbitration/next");
    expect(store.projectId).toBe("p2");
    expect(store.error).toBeNull();
    expect(store.case).toEqual(CASE_2);
  });

  it("start() with case: null exposes the empty state", async () => {
    const store = await startWithCase(null);

    expect(store.case).toBeNull();
    expect(store.error).toBeNull();
  });

  it("start() surfaces a load failure", async () => {
    apiMock.mockRejectedValueOnce(new Error("network"));
    const store = useArbitrationStore();
    await store.start("p1");

    expect(store.case).toBeNull();
    expect(store.error).toBe("load_error");
    expect(store.loading).toBe(false);
  });

  it("blocks ANY grade without a reason locally — arbitration overrides are always auditable", async () => {
    const store = await startWithCase();
    apiMock.mockClear();

    await store.submit(3, "   ");

    expect(store.error).toBe("reason_required");
    expect(store.submitting).toBe(false);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("a provided reason clears the local block and submits", async () => {
    const store = await startWithCase();
    apiMock.mockClear();
    apiMock.mockResolvedValueOnce({ result: "arbitrated" }).mockResolvedValueOnce({ case: CASE_2 });

    await store.submit(2, "  双方各有一定道理  ");

    expect(apiMock).toHaveBeenNthCalledWith(
      1,
      "/api/arbitration/pair1/submit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ grade: 2, reason: "双方各有一定道理" }),
      }),
    );
    expect(store.error).toBeNull();
  });

  it("a successful submit automatically claims the next case", async () => {
    const store = await startWithCase();
    apiMock.mockClear();
    apiMock.mockResolvedValueOnce({ result: "arbitrated" }).mockResolvedValueOnce({ case: CASE_2 });

    await store.submit(3, "商品完全满足查询意图");

    expect(apiMock).toHaveBeenNthCalledWith(2, "/api/projects/p1/arbitration/next");
    expect(store.case).toEqual(CASE_2);
    expect(store.submitting).toBe(false);
  });

  it("ignores duplicate submit calls while one is in flight", async () => {
    const store = await startWithCase();
    apiMock.mockClear();

    let resolveSubmit!: (value: unknown) => void;
    apiMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSubmit = resolve;
          }),
      )
      .mockResolvedValueOnce({ case: CASE_2 }); // loadNext after success
    const first = store.submit(3, "理由");
    const second = store.submit(3, "理由");
    resolveSubmit({ result: "arbitrated" });
    await Promise.all([first, second]);

    expect(apiMock.mock.calls.filter(([path]) => path === "/api/arbitration/pair1/submit")).toHaveLength(1);
    expect(store.submitting).toBe(false);
  });

  it("maps backend submit error codes onto the error state", async () => {
    const store = await startWithCase();
    apiMock.mockClear();
    apiMock.mockRejectedValueOnce(new ApiError(400, "invalid_grade"));

    await store.submit(9, "理由");

    expect(store.error).toBe("invalid_grade");
    expect(store.submitting).toBe(false);
  });

  it("advances past a case that is no longer arbitratable", async () => {
    const store = await startWithCase();
    apiMock.mockClear();
    apiMock.mockRejectedValueOnce(new ApiError(409, "not_arbitration"));
    apiMock.mockResolvedValueOnce({ case: CASE_2 });

    await store.submit(2, "理由");

    expect(store.error).toBe("not_arbitration");
    expect(store.case).toEqual(CASE_2);
  });

  it("falls back to a generic submit error for unknown failures", async () => {
    const store = await startWithCase();
    apiMock.mockClear();
    apiMock.mockRejectedValueOnce(new Error("network"));

    await store.submit(2, "理由");

    expect(store.error).toBe("submit_error");
  });
});
