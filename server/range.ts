export interface ByteRange {
  start: number;
  end: number;
}

export type RangeResult =
  | { kind: "none" }
  | { kind: "range"; range: ByteRange }
  | { kind: "invalid" }
  | { kind: "unsatisfiable" };

export function parseByteRange(
  header: string | null,
  size: number,
): RangeResult {
  if (header === null) return { kind: "none" };
  if (!Number.isSafeInteger(size) || size < 0) return { kind: "invalid" };

  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    return { kind: "invalid" };
  }

  const startText = match[1];
  const endText = match[2];
  const first = startText === "" ? null : Number(startText);
  const last = endText === "" ? null : Number(endText);
  if (
    (first !== null && !Number.isSafeInteger(first)) ||
    (last !== null && !Number.isSafeInteger(last))
  ) {
    return { kind: "invalid" };
  }

  if (first === null) {
    const suffixLength = last ?? 0;
    if (suffixLength === 0 || size === 0) return { kind: "unsatisfiable" };
    const start = Math.max(0, size - suffixLength);
    return { kind: "range", range: { start, end: size - 1 } };
  }

  if (first >= size || (last !== null && first > last)) {
    return { kind: "unsatisfiable" };
  }

  return {
    kind: "range",
    range: { start: first, end: Math.min(last ?? size - 1, size - 1) },
  };
}
