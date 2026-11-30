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
import { useRatingStore } from "./rating";

const apiMock = vi.mocked(api);

const TASK = {
  assignment_id: "a1",
  pair: { id: "pair1", rank: 1 },
  query: { text: "无线蓝牙耳机" },
  product: {
    title: "XX 降噪蓝牙耳机",
    category: "数码",
    image_url: "https://example.com/p.png",
    price: 199,
    attrs: { color: "黑色", brand: "XX" },
  },
  grading: { levels: 4 },
};

const TASK_2 = { ...TASK, assignment_id: "a2", pair: { id: "pair2", rank: 2 } };

/** Drives the store to a ready state holding TASK (tasks/next only). */
async function startWithTask(task: unknown = TASK) {
  apiMock.mockResolvedValueOnce({ task });
  const store = useRatingStore();
  await store.start("p1");
  return store;
}

beforeEach(() => {
  setActivePinia(createPinia());
  apiMock.mockReset();
});

describe("rating store", () => {
  it("start(projectId) claims the next task for the given project without listing projects", async () => {
    const store = await startWithTask();

    expect(apiMock).toHaveBeenCalledTimes(1);
    expect(apiMock).toHaveBeenNthCalledWith(1, "/api/projects/p1/tasks/next");
    expect(store.projectId).toBe("p1");
    expect(store.task).toEqual(TASK);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
  });

  it("start with a new project id resets the previous task and error state", async () => {
    const store = await startWithTask();
    store.error = "submit_error";

    apiMock.mockResolvedValueOnce({ task: TASK_2, qualification: "required" });
    await store.start("p2");

    expect(apiMock).toHaveBeenCalledWith("/api/projects/p2/tasks/next");
    expect(store.projectId).toBe("p2");
    expect(store.error).toBeNull();
    // task/qualification come from the new project's claim.
    expect(store.task).toEqual(TASK_2);
    expect(store.qualification).toBe("required");
  });

  it("start() with task: null exposes the empty state", async () => {
    const store = await startWithTask(null);

    expect(store.task).toBeNull();
    expect(store.error).toBeNull();
    expect(store.qualification).toBeNull();
  });

  it("start() surfaces the qualification gate when tasks/next withholds tasks", async () => {
    apiMock.mockResolvedValueOnce({ task: null, qualification: "required" });
    const store = useRatingStore();
    await store.start("p1");

    expect(store.task).toBeNull();
    expect(store.qualification).toBe("required");
    expect(store.error).toBeNull();
  });

  it("a submit that ends in a suspension gate replaces the task with the gate", async () => {
    const store = await startWithTask();
    apiMock.mockClear();
    apiMock
      .mockResolvedValueOnce({ result: "recorded" })
      .mockResolvedValueOnce({ task: null, qualification: "suspended" });

    await store.submit(3, "");

    expect(store.task).toBeNull();
    expect(store.qualification).toBe("suspended");
    expect(store.error).toBeNull();
  });

  it("start() surfaces a load failure", async () => {
    apiMock.mockRejectedValueOnce(new Error("network"));
    const store = useRatingStore();
    await store.start("p1");

    expect(store.task).toBeNull();
    expect(store.error).toBe("load_error");
    expect(store.loading).toBe(false);
  });

  it("blocks a low grade without a reason locally, without sending a request", async () => {
    const store = await startWithTask();
    apiMock.mockClear();

    await store.submit(1, "   ");

    expect(store.error).toBe("reason_required");
    expect(store.submitting).toBe(false);
    expect(apiMock).not.toHaveBeenCalled();
  });

  it("a provided reason clears the local block and submits", async () => {
    const store = await startWithTask();
    apiMock.mockClear();
    apiMock.mockResolvedValueOnce({ result: "recorded" }).mockResolvedValueOnce({ task: TASK_2 });

    await store.submit(0, "  与查询无关  ");

    expect(apiMock).toHaveBeenNthCalledWith(
      1,
      "/api/tasks/a1/submit",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ grade: 0, reason: "与查询无关" }),
      }),
    );
    expect(store.error).toBeNull();
  });

  it("a successful submit automatically claims the next task", async () => {
    const store = await startWithTask();
    apiMock.mockClear();
    apiMock.mockResolvedValueOnce({ result: "recorded" }).mockResolvedValueOnce({ task: TASK_2 });

    await store.submit(3, "");

    expect(apiMock).toHaveBeenNthCalledWith(2, "/api/projects/p1/tasks/next");
    expect(store.task).toEqual(TASK_2);
    expect(store.submitting).toBe(false);
  });

  it("ignores duplicate submit calls while one is in flight", async () => {
    const store = await startWithTask();
    apiMock.mockClear();

    let resolveSubmit!: (value: unknown) => void;
    apiMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSubmit = resolve;
          }),
      )
      .mockResolvedValueOnce({ task: TASK_2 }); // loadNext after success
    const first = store.submit(3, "");
    const second = store.submit(3, "");
    resolveSubmit({ result: "recorded" });
    await Promise.all([first, second]);

    // Only one submit request left the store; the in-flight duplicate was ignored.
    expect(apiMock.mock.calls.filter(([path]) => path === "/api/tasks/a1/submit")).toHaveLength(1);
    expect(store.submitting).toBe(false);
  });

  it("maps backend submit error codes onto the error state", async () => {
    const store = await startWithTask();
    apiMock.mockClear();
    apiMock.mockRejectedValueOnce(new ApiError(409, "already_submitted"));

    await store.submit(3, "");

    expect(store.error).toBe("already_submitted");
    expect(store.submitting).toBe(false);
  });

  it("falls back to a generic submit error for unknown failures", async () => {
    const store = await startWithTask();
    apiMock.mockClear();
    apiMock.mockRejectedValueOnce(new Error("network"));

    await store.submit(3, "");

    expect(store.error).toBe("submit_error");
  });
});
