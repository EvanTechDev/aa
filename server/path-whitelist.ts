interface NormalizedAbsolutePath {
  kind: "drive" | "unc" | "posix";
  root: string;
  segments: string[];
}

function normalizeSegments(segments: string[], caseInsensitive: boolean): string[] {
  const normalized: string[] = [];
  for (const segment of segments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      normalized.pop();
      continue;
    }
    normalized.push(caseInsensitive ? segment.toLowerCase() : segment);
  }
  return normalized;
}

function parseDrivePath(input: string): NormalizedAbsolutePath | null {
  if (!/^[A-Za-z]:[\\/]/.test(input)) return null;
  return {
    kind: "drive",
    root: input.slice(0, 2).toLowerCase(),
    segments: normalizeSegments(input.slice(3).split(/[\\/]+/), true),
  };
}

function parseUncPath(input: string): NormalizedAbsolutePath | null {
  const parts = input.split(/[\\/]+/);
  if (
    parts.length < 2 ||
    parts[0] === "" ||
    parts[1] === "" ||
    parts[0] === "." ||
    parts[0] === ".." ||
    parts[1] === "." ||
    parts[1] === ".."
  ) {
    return null;
  }
  return {
    kind: "unc",
    root: `${parts[0].toLowerCase()}\0${parts[1].toLowerCase()}`,
    segments: normalizeSegments(parts.slice(2), true),
  };
}

function parseAbsolutePath(value: unknown): NormalizedAbsolutePath | null {
  if (typeof value !== "string") return null;
  const input = value.trim();
  if (input === "" || input.includes("\0")) return null;

  if (/^[\\/]{2}\?[\\/]/.test(input)) {
    const extended = input.slice(4);
    if (/^UNC[\\/]/i.test(extended)) return parseUncPath(extended.slice(4));
    return parseDrivePath(extended);
  }

  const drive = parseDrivePath(input);
  if (drive !== null) return drive;

  if (/^[\\/]{2}/.test(input)) return parseUncPath(input.slice(2));

  if (input.startsWith("/")) {
    return {
      kind: "posix",
      root: "",
      segments: normalizeSegments(input.split("/"), false),
    };
  }
  return null;
}

/** Lexical, filesystem-independent containment with Windows path semantics. */
export function isFileInFolder(filePath: string, folderPath: string): boolean {
  const file = parseAbsolutePath(filePath);
  const folder = parseAbsolutePath(folderPath);
  if (
    file === null ||
    folder === null ||
    file.kind !== folder.kind ||
    file.root !== folder.root ||
    file.segments.length < folder.segments.length
  ) {
    return false;
  }
  return folder.segments.every((segment, index) => file.segments[index] === segment);
}

export function isFilePathWhitelisted(
  filePath: unknown,
  whitelist: readonly unknown[],
): boolean {
  return typeof filePath === "string" && whitelist.some(
    (folder) => typeof folder === "string" && isFileInFolder(filePath, folder),
  );
}
