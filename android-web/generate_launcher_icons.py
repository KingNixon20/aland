#!/usr/bin/env python3
"""Regenerate Alands WebView launcher mipmaps from the globe mark.

Draws the same geometry as res/drawable/ic_launcher_foreground.xml:
an outer ring (r=20), a meridian ellipse (rx=9, ry=20), and an equator
line, centered at (54, 54) on the 108-unit canvas.

Usage:  python3 android-web/generate_launcher_icons.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
RES = ROOT / "app" / "src" / "main" / "res"

# Flat field + light mark (matches drawable/ic_launcher_*.xml).
BG = (36, 28, 58)  # #241C3A
FG = (245, 233, 215)  # #F5E9D7

STROKE = 3.5
SUPERSAMPLE = 4

DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}


def _scale(size: int) -> float:
    return size / 108.0


def _circle_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    return mask


def _draw_globe(size: int) -> Image.Image:
    big = size * SUPERSAMPLE
    s = _scale(big)
    image = Image.new("RGBA", (big, big), (*BG, 255))
    draw = ImageDraw.Draw(image)
    width = max(1, round(STROKE * s))

    cx, cy = 54.0 * s, 54.0 * s
    outer = 20.0 * s
    inner_x, inner_y = 9.0 * s, 20.0 * s

    draw.ellipse([cx - outer, cy - outer, cx + outer, cy + outer], outline=(*FG, 255), width=width)
    draw.ellipse([cx - inner_x, cy - inner_y, cx + inner_x, cy + inner_y], outline=(*FG, 255), width=width)
    draw.line([(cx - outer, cy), (cx + outer, cy)], fill=(*FG, 255), width=width)

    return image.resize((size, size), Image.LANCZOS)


def build(size: int) -> tuple[Image.Image, Image.Image]:
    square = _draw_globe(size)
    r, g, b, _ = square.split()
    circular = Image.merge("RGBA", (r, g, b, _circle_mask(size)))
    return square, circular


def main() -> None:
    for density, size in DENSITIES.items():
        folder = RES / f"mipmap-{density}"
        folder.mkdir(parents=True, exist_ok=True)
        square, round_img = build(size)
        square.save(folder / "ic_launcher.png", optimize=True)
        round_img.save(folder / "ic_launcher_round.png", optimize=True)
        print(
            f"  {density}: {size}px  ({(folder / 'ic_launcher.png').stat().st_size} B square, "
            f"{(folder / 'ic_launcher_round.png').stat().st_size} B round)"
        )
    print("done")


if __name__ == "__main__":
    main()
