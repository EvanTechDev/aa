import { describe, expect, test } from "bun:test";

const capability = await Bun.file(new URL("./default.json", import.meta.url)).json() as {
  windows: string[];
  remote?: { urls: string[] };
  permissions: string[];
};

describe("桌面本机网页权限", () => {
  test("覆盖已验证的回环地址和随机端口，明确允许原生文件选择器", () => {
    expect(capability.windows).toEqual(["main"]);
    expect(capability.remote?.urls).toEqual([
      "http://127.0.0.1",
      "http://127.0.0.1:*",
      "http://localhost",
      "http://localhost:*",
    ]);
    expect(capability.permissions).toEqual([
      "core:default",
      "dialog:default",
      "dialog:allow-open",
    ]);
  });
});
