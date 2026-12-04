import { beforeEach, describe, expect, it, vi } from "vitest";

const message = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const messageBox = vi.hoisted(() => ({
  confirm: vi.fn(),
}));

vi.mock("element-plus", () => ({
  ElMessage: message,
  ElMessageBox: messageBox,
}));

import { confirm, toast } from "./feedback";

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

describe("confirm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves true after the user confirms", async () => {
    messageBox.confirm.mockResolvedValue("confirm");

    await expect(
      confirm({
        title: "删除项目",
        message: "确定删除吗？",
        confirmLabel: "删除",
        cancelLabel: "取消",
      }),
    ).resolves.toBe(true);

    expect(messageBox.confirm).toHaveBeenCalledWith("确定删除吗？", "删除项目", {
      type: "warning",
      confirmButtonText: "删除",
      cancelButtonText: "取消",
    });
  });

  it("resolves false when the user cancels or the dialog closes", async () => {
    messageBox.confirm.mockRejectedValue("cancel");

    await expect(confirm({ title: "删除项目", message: "确定删除吗？" })).resolves.toBe(
      false,
    );
  });
});
