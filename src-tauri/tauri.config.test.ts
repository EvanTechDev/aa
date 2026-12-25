import { describe, expect, test } from "bun:test";

const config = await Bun.file(new URL("./tauri.conf.json", import.meta.url)).json() as {
  bundle: {
    windows: {
      webviewInstallMode?: { type: string };
    };
  };
};

describe("Windows 桌面安装包", () => {
  test("内嵌 WebView2 离线安装器，缺少运行库时无需联网", () => {
    expect(config.bundle.windows.webviewInstallMode?.type).toBe("offlineInstaller");
  });
});
