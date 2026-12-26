import { describe, expect, test } from "bun:test";
import { isFileInFolder, isFilePathWhitelisted } from "./path-whitelist.ts";

describe("history folder whitelist paths", () => {
  test("normalizes Windows drives, slashes, dot segments, trailing slashes, and case", () => {
    const matches = [
      ["c:/music/Artist/song.mp3", "C:\\Music"],
      ["C:\\MUSIC\\Artist\\..\\song.mp3", "C:/Music/"],
      ["c:/Jazz/song.mp3", "C:\\Music\\..\\Jazz"],
      ["c:\\music\\live\\set\\song.mp3", "C:/Music\\Live\\"],
      ["C:\\song.mp3", "c:/"],
    ] as const;
    for (const [filePath, folderPath] of matches) {
      expect(isFileInFolder(filePath, folderPath)).toBe(true);
    }

    expect(isFileInFolder("C:\\Music\\..\\Music2\\song.mp3", "C:\\Music")).toBe(false);
    expect(isFileInFolder("D:\\Music\\song.mp3", "C:\\")).toBe(false);
  });

  test("supports UNC and extended Windows paths without requiring them to exist", () => {
    expect(isFileInFolder(
      "\\\\SERVER\\SHARE\\music\\album\\song.mp3",
      "\\\\server\\share\\Music",
    )).toBe(true);
    expect(isFileInFolder(
      "\\\\server\\share\\MUSIC\\song.mp3",
      "//server/share/Music/",
    )).toBe(true);
    expect(isFileInFolder("c:/music/song.mp3", "\\\\?\\C:\\Music")).toBe(true);
    expect(isFileInFolder(
      "//SERVER/share/Music/album/song.mp3",
      "\\\\?\\UNC\\server\\share\\Music",
    )).toBe(true);
    expect(isFileInFolder(
      "\\\\server\\share\\song.mp3",
      "\\\\SERVER\\SHARE\\",
    )).toBe(true);
    expect(isFileInFolder(
      "\\\\server\\other\\Music\\song.mp3",
      "\\\\server\\share",
    )).toBe(false);
  });

  test("uses case-sensitive segment boundaries for POSIX paths and handles roots", () => {
    expect(isFileInFolder("/srv/Music/live/../song.mp3", "/srv/Music/")).toBe(true);
    expect(isFileInFolder("/srv/Music2/song.mp3", "/srv/Music")).toBe(false);
    expect(isFileInFolder("/srv/music/song.mp3", "/srv/Music")).toBe(false);
    expect(isFileInFolder("/anything/song.mp3", "/")).toBe(true);
    expect(isFileInFolder("/Music/song.mp3", "C:\\")).toBe(false);
  });

  test("rejects empty, relative, drive-relative, malformed, and missing paths", () => {
    const invalidFolders = [
      "",
      "   ",
      "Music",
      "./Music",
      "../Music",
      "C:Music",
      "\\Music",
      "\\\\?\\C:Music",
      "\\\\server",
      "\\\\?\\Volume{guid}\\Music",
    ];
    for (const folder of invalidFolders) {
      expect(isFilePathWhitelisted("C:\\Music\\song.mp3", [folder])).toBe(false);
    }
    expect(isFilePathWhitelisted("C:Music/song.mp3", ["C:\\"])).toBe(false);
    expect(isFilePathWhitelisted("Music/song.mp3", ["/"])).toBe(false);
    expect(isFilePathWhitelisted(undefined, ["/"])).toBe(false);
    expect(isFilePathWhitelisted(null, ["/"])).toBe(false);
  });

  test("does not confuse sibling folder names with descendants", () => {
    expect(isFileInFolder("C:\\Music2\\song.mp3", "C:\\Music")).toBe(false);
    expect(isFileInFolder("C:\\Music\\song.mp3", "C:\\Music")).toBe(true);
  });
});
