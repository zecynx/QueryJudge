import ElementPlus from "element-plus";
import { createApp, nextTick, type App as VueApp } from "vue";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { routerPush } = vi.hoisted(() => ({ routerPush: vi.fn() }));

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

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "p1" }, query: {} }),
  useRouter: () => ({ push: routerPush, replace: vi.fn() }),
}));

import { ApiError, api } from "../api/client";
import { i18n } from "../i18n";
import ExamPage from "./ExamPage.vue";

const apiMock = vi.mocked(api);
const mounted: VueApp[] = [];

interface ExamQuestion {
  assignment_id: string;
  query: { text: string };
  product: null;
}

interface NextResponse {
  question: ExamQuestion | null;
  result: { score: number; passed: boolean; total: number; correct: number } | null;
}

const PROJECT = {
  id: "p1",
  gradingConfig: { levels: 4 },
  qcConfig: { examSize: 10, examPassScore: 0.8 },
};

const QUESTION: ExamQuestion = {
  assignment_id: "a1",
  query: { text: "无线降噪耳机" },
  product: null,
};

let nextResponses: NextResponse[] = [];

function mockExamApi(overrides?: {
  project?: () => Promise<unknown>;
  start?: () => Promise<unknown>;
  submit?: () => Promise<unknown>;
}): void {
  apiMock.mockImplementation((path: string) => {
    if (path === "/api/projects/p1") {
      return overrides?.project ? overrides.project() : Promise.resolve(PROJECT);
    }
    if (path === "/api/projects/p1/exam/next") {
      const next = nextResponses.shift() ?? { question: null, result: null };
      return Promise.resolve(next);
    }
    if (path === "/api/projects/p1/exam/start") {
      return overrides?.start ? overrides.start() : Promise.resolve({ exam: { total: 10 } });
    }
    if (path === "/api/exam/a1/submit") {
      return overrides?.submit ? overrides.submit() : Promise.resolve({});
    }
    return Promise.reject(new Error(`unexpected api call: ${path}`));
  });
}

function mountExam(): HTMLElement {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const app = createApp(ExamPage);
  app.use(i18n);
  app.use(ElementPlus);
  app.mount(el);
  mounted.push(app);
  return el;
}

function findButton(el: HTMLElement, text: string): HTMLButtonElement | undefined {
  return [...el.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent?.trim() === text,
  );
}

beforeEach(() => {
  apiMock.mockReset();
  routerPush.mockReset();
  nextResponses = [];
  document.body.innerHTML = "";
});

afterEach(() => {
  for (const app of mounted.splice(0)) app.unmount();
  document.body.innerHTML = "";
});

describe("Exam page", () => {
  it("shows the intro, then starts an exam and renders the first question", async () => {
    nextResponses = [
      { question: null, result: null },
      { question: QUESTION, result: null },
    ];
    mockExamApi();

    const el = mountExam();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.intro.title"));
    });
    expect(el.textContent).toContain("共 10 题");
    expect(el.textContent).toContain("80%");

    findButton(el, i18n.global.t("page.exam.intro.start"))!.click();

    await vi.waitFor(() => {
      expect(el.querySelector(".grading-panel")).not.toBeNull();
    });
    expect(el.textContent).toContain("无线降噪耳机");
    expect(el.textContent).toContain(i18n.global.t("page.exam.progress", { current: 1, total: 10 }));
    expect(apiMock).toHaveBeenCalledWith("/api/projects/p1/exam/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
  });

  it("renders a passed result and routes to the rating desk", async () => {
    nextResponses = [
      {
        question: null,
        result: { score: 0.9, passed: true, total: 10, correct: 9 },
      },
    ];
    mockExamApi();

    const el = mountExam();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.result.passedTitle"));
    });
    expect(el.textContent).toContain("90%");
    expect(el.textContent).toContain("答对 9 / 10 题");
    expect(el.textContent).toContain(i18n.global.t("page.exam.result.passedHint"));

    findButton(el, i18n.global.t("page.exam.result.goRating"))!.click();
    expect(routerPush).toHaveBeenCalledWith("/projects/p1/tasks");
  });

  it("recovers from a load error via retry", async () => {
    let failProject = true;
    nextResponses = [{ question: null, result: null }];
    mockExamApi({
      project: () =>
        failProject
          ? Promise.reject(new Error("500"))
          : Promise.resolve(PROJECT),
    });

    const el = mountExam();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.error.load"));
    });

    failProject = false;
    findButton(el, i18n.global.t("page.exam.retry"))!.click();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.intro.title"));
    });
  });

  it("shows the empty pool state when starting finds no golden tasks", async () => {
    nextResponses = [{ question: null, result: null }];
    mockExamApi({
      start: () => Promise.reject(new ApiError(409, "golden_pool_empty")),
    });

    const el = mountExam();
    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.intro.title"));
    });

    findButton(el, i18n.global.t("page.exam.intro.start"))!.click();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.poolEmptyTitle"));
    });
    expect(el.textContent).toContain(i18n.global.t("page.exam.poolEmptyHint"));
    expect(el.querySelector(".grading-panel")).toBeNull();
  });

  it("advances when the assignment was already submitted", async () => {
    nextResponses = [
      { question: QUESTION, result: null },
      {
        question: null,
        result: { score: 0, passed: false, total: 1, correct: 0 },
      },
    ];
    mockExamApi({
      start: () => Promise.resolve({ exam: { total: 1 } }),
      submit: () => Promise.reject(new ApiError(409, "already_submitted")),
    });

    const el = mountExam();
    await vi.waitFor(() => expect(el.querySelector(".grading-panel")).not.toBeNull());

    el.querySelectorAll<HTMLButtonElement>(".grade-scale__button")[3]!.click();
    await nextTick();
    const submit = el.querySelector<HTMLButtonElement>(".submit-button");
    expect(submit?.disabled).toBe(false);
    submit!.click();

    await vi.waitFor(() => {
      expect(el.textContent).toContain(i18n.global.t("page.exam.result.failedTitle"));
    });
    expect(apiMock).toHaveBeenCalledWith("/api/exam/a1/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grade: 3 }),
    });
  });
});
