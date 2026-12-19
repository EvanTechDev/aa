#!/usr/bin/env python3
"""Generate the desktop PNG and Windows ICO assets using only Python's stdlib."""

from pathlib import Path
import math
import struct
import zlib

ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "src-tauri" / "icons"
FOREGROUND = (9, 9, 11)
BACKGROUND = (250, 250, 250)


def rounded_square(x, y, size, radius=0.215):
    half = size / 2
    qx = abs(x - half) - (half - radius * size)
    qy = abs(y - half) - (half - radius * size)
    distance = math.hypot(max(qx, 0), max(qy, 0)) + min(max(qx, qy), 0) - radius * size
    return max(0.0, min(1.0, 0.5 - distance))


def render(size):
    pixels = bytearray()
    samples = (0.25, 0.75)
    for row in range(size):
        for column in range(size):
            rgb = [0.0, 0.0, 0.0]
            alpha = 0.0
            for sy in samples:
                for sx in samples:
                    x = (column + sx) / size
                    y = (row + sy) / size
                    dx = x - 0.5
                    dy = y - 0.5
                    layers = [(FOREGROUND, rounded_square(x, y, 1.0))]
                    distance = math.hypot(dx, dy)
                    for radius, opacity in ((0.225, 1.0), (0.35, 0.82)):
                        on_side = abs(dx) > 0.08 and abs(dy) < radius * 0.86
                        ring = 1.0 if on_side and abs(distance - radius) < 0.025 else 0.0
                        layers.append((BACKGROUND, ring * opacity))
                    layers.append((BACKGROUND, 1.0 if distance < 0.086 else 0.0))
                    layers.append((FOREGROUND, 1.0 if distance < 0.034 else 0.0))
                    sample_alpha = 0.0
                    sample_rgb = [0.0, 0.0, 0.0]
                    for color, coverage in layers:
                        coverage = max(0.0, min(1.0, coverage))
                        for index in range(3):
                            sample_rgb[index] = color[index] * coverage + sample_rgb[index] * (1 - coverage)
                        sample_alpha = coverage + sample_alpha * (1 - coverage)
                    for index in range(3):
                        rgb[index] += sample_rgb[index] / 4
                    alpha += sample_alpha / 4
            pixels.extend(round(channel) for channel in rgb)
            pixels.append(round(alpha * 255))
    return bytes(pixels)


def png(size):
    rgba = render(size)
    raw = b"".join(
        b"\x00" + rgba[row * size * 4:(row + 1) * size * 4]
        for row in range(size)
    )

    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    images = {size: png(size) for size in (32, 48, 64, 128, 256)}
    (OUTPUT / "32x32.png").write_bytes(images[32])
    (OUTPUT / "128x128.png").write_bytes(images[128])
    (OUTPUT / "128x128@2x.png").write_bytes(images[256])

    header = struct.pack("<HHH", 0, 1, len(images))
    offset = len(header) + 16 * len(images)
    entries = []
    payload = []
    for size, data in images.items():
        entries.append(struct.pack("<BBBBHHII", 0 if size == 256 else size, 0 if size == 256 else size, 0, 0, 1, 32, len(data), offset))
        payload.append(data)
        offset += len(data)
    (OUTPUT / "icon.ico").write_bytes(header + b"".join(entries) + b"".join(payload))
    print(f"Generated desktop icons in {OUTPUT}")


if __name__ == "__main__":
    main()
