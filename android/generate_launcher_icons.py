#!/usr/bin/env python3
"""Regenerate ALand Android launcher mipmaps from the minimal mark.

Draws the same geometry as res/drawable/ic_launcher_foreground.xml:
a single four-pointed star (✦) with tips at r=22 of the 108-unit canvas.

Usage:  python3 android/generate_launcher_icons.py
"""
from __future__ import annotations

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
RES = ROOT / "app" / "src" / "main" / "res"

# Flat field + light mark (matches drawable/ic_launcher_*.xml).
BG = (27, 58, 75)  # #1B3A4B
FG = (242, 250, 250)  # #F2FAFA

# Four-pointed star, centered at (54, 54) on the 108-unit canvas.
# Tips at r=22 (N/E/S/W); quadratic controls pinch the sides to r≈10.
STAR_TIPS = ((54.0, 32.0), (76.0, 54.0), (54.0, 76.0), (32.0, 54.0))
STAR_CONTROLS = ((61.0, 47.0), (61.0, 61.0), (47.0, 61.0), (47.0, 47.0))

DENSITIES = {
    "mdpi": 48,
    "hdpi": 72,
    "xhdpi": 96,
    "xxhdpi": 144,
    "xxxhdpi": 192,
}


def _scale(size: int) -> float:
    return size / 108.0


def _quad(p0, p1, p2, steps: int = 16):
    pts = []
    for i in range(steps + 1):
        t = i / steps
        u = 1.0 - t
        x = u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0]
        y = u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]
        pts.append((x, y))
    return pts


def _star_polygon(size: int) -> list[tuple[float, float]]:
    s = _scale(size)
    poly: list[tuple[float, float]] = []
    for i in range(4):
        p0 = STAR_TIPS[i]
        p1 = STAR_CONTROLS[i]
        p2 = STAR_TIPS[(i + 1) % 4]
        pts = _quad(p0, p1, p2)
        if poly:
            pts = pts[1:]
        poly.extend((x * s, y * s) for x, y in pts)
    return poly


def _circle_mask(size: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, size - 1, size - 1], fill=255)
    return mask


def build(size: int) -> tuple[Image.Image, Image.Image]:
    square = Image.new("RGBA", (size, size), (*BG, 255))
    ImageDraw.Draw(square).polygon(_star_polygon(size), fill=(*FG, 255))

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
