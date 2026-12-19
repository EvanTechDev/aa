import { describe, expect, test } from "bun:test";
import { errorMessage } from "./error-message";

describe("界面错误信息", () => {
  test("保留原生错误和 Tauri 字符串错误", () => {
    expect(errorMessage(new Error("ENOENT: missing file"), "失败")).toBe("ENOENT: missing file");
    expect(errorMessage("plugin dialog is not available", "失败")).toBe("plugin dialog is not available");
  });

  test("支持带 message 的拒绝对象并安全回退", () => {
    expect(errorMessage({ message: "permission denied" }, "失败")).toBe("permission denied");
    expect(errorMessage(null, "读取本地文件失败")).toBe("读取本地文件失败");
    expect(errorMessage({ code: 1 }, "读取本地文件失败")).toBe("读取本地文件失败");
  });
});
