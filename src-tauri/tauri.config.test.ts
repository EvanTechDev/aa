import { describe, expect, test } from "bun:test";

const SUPPORTED_EXTENSIONS = [
  "mp3",
  "wav",
  "ogg",
  "flac",
  "m4a",
  "aac",
  "opus",
  "mp4",
];

const config = await Bun.file(new URL("./tauri.conf.json", import.meta.url)).json() as {
  bundle: {
    fileAssociations?: Array<{
      ext: string[];
      name?: string;
      description?: string;
    }>;
    windows: {
      webviewInstallMode?: { type: string };
      nsis?: {
        installMode?: string;
        template?: string;
        installerHooks?: string;
      };
    };
  };
};

describe("Windows 桌面安装包", () => {
  test("内嵌 WebView2 离线安装器，缺少运行库时无需联网", () => {
    expect(config.bundle.windows.webviewInstallMode?.type).toBe("offlineInstaller");
  });

  test("通过官方 fileAssociations 注册八种打开方式，不注册 kgm", () => {
    const extensions = config.bundle.fileAssociations?.flatMap(
      (association) => association.ext,
    );

    expect(extensions).toEqual(SUPPORTED_EXTENSIONS);
    expect(new Set(extensions).size).toBe(SUPPORTED_EXTENSIONS.length);
    expect(extensions).not.toContain("kgm");
    expect(
      config.bundle.fileAssociations?.every(
        (association) => association.name && association.description,
      ),
    ).toBe(true);
  });

  test("不通过自定义 NSIS 脚本绕过 Windows 默认应用确认", () => {
    expect(config.bundle.windows.nsis?.installMode).toBe("currentUser");
    expect(config.bundle.windows.nsis?.template).toBeUndefined();
    expect(config.bundle.windows.nsis?.installerHooks).toBeUndefined();
    // 仅使用 Tauri 官方关联配置，不修改 Windows UserChoice，也不承诺静默设置默认应用；
    // Windows 可能要求用户在“默认应用”或“打开方式”中确认。
  });
});
