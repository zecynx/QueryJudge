import { beforeEach, describe, expect, it, vi } from "vitest";

const message = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock("element-plus", () => ({ ElMessage: message }));

import { toast } from "./feedback";

describe("toast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("forwards success messages to ElMessage.success", () => {
    toast.success("ok");
    expect(message.success).toHaveBeenCalledWith("ok");
  });

  it("forwards error messages to ElMessage.error", () => {
    toast.error("bad");
    expect(message.error).toHaveBeenCalledWith("bad");
  });

  it("forwards warning and info messages", () => {
    toast.warning("warn");
    toast.info("note");
    expect(message.warning).toHaveBeenCalledWith("warn");
    expect(message.info).toHaveBeenCalledWith("note");
  });
});
