import { describe, expect, test } from "bun:test";

const capability = await Bun.file(new URL("./default.json", import.meta.url)).json() as {
  windows: string[];
  remote?: { urls: string[] };
  permissions: string[];
};

describe("桌面本机网页权限", () => {
  test("允许随机本机端口使用原生文件选择器，不扩大其他权限", () => {
    expect(capability.windows).toEqual(["main"]);
    expect(capability.remote?.urls).toEqual(["http://127.0.0.1:*"]);
    expect(capability.permissions).toEqual(["core:default", "dialog:allow-open"]);
  });
});
