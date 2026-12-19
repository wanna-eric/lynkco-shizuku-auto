# -*- coding: utf-8 -*-
"""
纯 Pillow 高精度生成「轻云签 · CloudCheck」Windows 图标资源（零 Cairo/SVG 原生依赖）：
- 基于 server/static/favicon.svg 的精确贝塞尔路径与蓝青渐变（#2c8bf2 -> #5bb8ff）；
- 在 1024x1024 画布超采样绘制，再用 LANCZOS 下采样输出：
  - deploy/windows/cloudcheck.ico（16/24/32/48/64/128/256 多尺寸）
  - deploy/windows/cloudcheck_tray.png（256x256 托盘源图）
"""
from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image, ImageDraw

PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT_DIR = PROJECT_ROOT / "deploy" / "windows"
CANVAS_SIZE = 1024
VIEWBOX = 64.0
SCALE = CANVAS_SIZE / VIEWBOX
ICO_SIZES = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]


def _cubic_bezier(
    p0: tuple[float, float],
    p1: tuple[float, float],
    p2: tuple[float, float],
    p3: tuple[float, float],
    steps: int = 36,
) -> list[tuple[float, float]]:
    pts: list[tuple[float, float]] = []
    for i in range(steps + 1):
        t = i / steps
        mt = 1.0 - t
        x = mt**3 * p0[0] + 3 * mt**2 * t * p1[0] + 3 * mt * t**2 * p2[0] + t**3 * p3[0]
        y = mt**3 * p0[1] + 3 * mt**2 * t * p1[1] + 3 * mt * t**2 * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def _scale_pts(
    pts: list[tuple[float, float]],
    *,
    dx: float = 0.0,
    dy: float = 0.0,
) -> list[tuple[float, float]]:
    return [((x + dx) * SCALE, (y + dy) * SCALE) for x, y in pts]


def _build_halo_path() -> list[tuple[float, float]]:
    # 对应 favicon.svg 外层半透明细线路径（transform="translate(1.4 -1.4)"）
    dx, dy = 1.4, -1.4
    pts: list[tuple[float, float]] = [(19.5, 47.5), (45.7, 47.5)]
    pts.extend(_cubic_bezier((45.7, 47.5), (51.1, 47.5), (55.5, 43.3), (55.5, 38.0)))
    pts.extend(_cubic_bezier((55.5, 38.0), (55.5, 33.3), (52.1, 29.4), (47.6, 28.6)))
    pts.extend(_cubic_bezier((47.6, 28.6), (47.0, 21.5), (41.0, 15.9), (33.7, 15.9)))
    pts.extend(_cubic_bezier((33.7, 15.9), (27.8, 15.9), (22.7, 19.6), (20.7, 24.8)))
    pts.extend(_cubic_bezier((20.7, 24.8), (19.6, 24.4), (18.5, 24.2), (17.3, 24.2)))
    pts.extend(_cubic_bezier((17.3, 24.2), (12.1, 24.2), (7.8, 28.4), (7.8, 33.6)))
    pts.extend(_cubic_bezier((7.8, 33.6), (7.8, 34.2), (7.9, 34.8), (8.0, 35.4)))
    return _scale_pts(pts, dx=dx, dy=dy)


def _build_cloud_path() -> list[tuple[float, float]]:
    # 对应 favicon.svg 主云朵轮廓（在勾选处自然开口）
    pts: list[tuple[float, float]] = [(28.8, 49.0), (18.5, 49.0)]
    pts.extend(_cubic_bezier((18.5, 49.0), (12.7, 49.0), (8.0, 44.4), (8.0, 38.7)))
    pts.extend(_cubic_bezier((8.0, 38.7), (8.0, 33.7), (11.6, 29.6), (16.4, 28.7)))
    pts.extend(_cubic_bezier((16.4, 28.7), (17.2, 24.9), (20.6, 22.1), (24.6, 22.1)))
    pts.extend(_cubic_bezier((24.6, 22.1), (25.6, 22.1), (26.5, 22.3), (27.4, 22.6)))
    pts.extend(_cubic_bezier((27.4, 22.6), (29.8, 17.9), (34.7, 14.7), (40.3, 14.7)))
    pts.extend(_cubic_bezier((40.3, 14.7), (48.1, 14.7), (54.5, 20.9), (54.8, 28.6)))
    pts.extend(_cubic_bezier((54.8, 28.6), (58.4, 30.1), (61.0, 33.6), (61.0, 37.8)))
    pts.extend(_cubic_bezier((61.0, 37.8), (61.0, 43.3), (56.5, 47.8), (50.9, 47.8)))
    pts.append((36.6, 47.8))
    return _scale_pts(pts)


def _build_check_path() -> list[tuple[float, float]]:
    # 对应 favicon.svg 互锁勾选线条
    return _scale_pts([(24.5, 34.8), (30.7, 41.2), (44.2, 27.6)])


def _draw_rounded_polyline(
    mask: Image.Image,
    pts: list[tuple[float, float]],
    width_px: float,
) -> None:
    """沿折线按高密度采样绘制实心圆刷，彻底规避 Pillow `line(joint='curve')` 宽线锯齿裂纹。"""
    draw = ImageDraw.Draw(mask)
    r = width_px / 2.0
    step_px = max(1.0, min(3.0, r * 0.12))
    for i in range(len(pts) - 1):
        x0, y0 = pts[i]
        x1, y1 = pts[i + 1]
        dx = x1 - x0
        dy = y1 - y0
        dist = (dx * dx + dy * dy) ** 0.5
        steps = max(1, int(dist / step_px))
        for s in range(steps + 1):
            t = s / steps
            x = x0 + dx * t
            y = y0 + dy * t
            draw.ellipse((x - r, y - r, x + r, y + r), fill=255)


def _make_linear_gradient(
    size: int,
    start_rgb: tuple[int, int, int],
    end_rgb: tuple[int, int, int],
    p0: tuple[float, float],
    p1: tuple[float, float],
    opacity: float = 1.0,
) -> Image.Image:
    # 仅使用纯 Pillow 像素生成，无 numpy 额外依赖
    vx = p1[0] - p0[0]
    vy = p1[1] - p0[1]
    denom = vx * vx + vy * vy
    grad_line = Image.new("RGBA", (size, size))
    px = grad_line.load()
    sr, sg, sb = start_rgb
    er, eg, eb = end_rgb
    alpha = max(0, min(255, int(round(255 * opacity))))
    for y in range(size):
        dy = (y - p0[1]) * vy
        for x in range(size):
            t = ((x - p0[0]) * vx + dy) / denom
            if t < 0.0:
                t = 0.0
            elif t > 1.0:
                t = 1.0
            r = int(round(sr + (er - sr) * t))
            g = int(round(sg + (eg - sg) * t))
            b = int(round(sb + (eb - sb) * t))
            px[x, y] = (r, g, b, alpha)
    return grad_line


def _composite_stroke(
    canvas: Image.Image,
    pts: list[tuple[float, float]],
    stroke_width_svg: float,
    start_rgb: tuple[int, int, int],
    end_rgb: tuple[int, int, int],
    p0_svg: tuple[float, float],
    p1_svg: tuple[float, float],
    opacity: float = 1.0,
) -> None:
    mask = Image.new("L", (CANVAS_SIZE, CANVAS_SIZE), 0)
    _draw_rounded_polyline(mask, pts, stroke_width_svg * SCALE)
    grad = _make_linear_gradient(
        CANVAS_SIZE,
        start_rgb,
        end_rgb,
        (p0_svg[0] * SCALE, p0_svg[1] * SCALE),
        (p1_svg[0] * SCALE, p1_svg[1] * SCALE),
        opacity=opacity,
    )
    layer = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    layer.paste(grad, (0, 0), mask)
    canvas.alpha_composite(layer)


def generate_icons(out_dir: Path = DEFAULT_OUT_DIR) -> tuple[Path, Path]:
    """生成透明背景双线云签 .ico 与托盘 .png，返回 (ico_path, png_path)。"""
    out_dir.mkdir(parents=True, exist_ok=True)
    canvas = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))

    # 1. 外层柔光细线轮廓
    _composite_stroke(
        canvas,
        _build_halo_path(),
        stroke_width_svg=2.1,
        start_rgb=(0x76, 0xC5, 0xFF),
        end_rgb=(0x3A, 0x98, 0xF5),
        p0_svg=(12.0, 16.0),
        p1_svg=(52.0, 50.0),
        opacity=0.65,
    )
    # 2. 主云朵轮廓（稍加粗确保 16x16/24x24 托盘依然清晰锐利）
    _composite_stroke(
        canvas,
        _build_cloud_path(),
        stroke_width_svg=4.1,
        start_rgb=(0x2C, 0x8B, 0xF2),
        end_rgb=(0x5B, 0xB8, 0xFF),
        p0_svg=(8.0, 14.0),
        p1_svg=(56.0, 52.0),
        opacity=1.0,
    )
    # 3. 居中互锁勾选线条
    _composite_stroke(
        canvas,
        _build_check_path(),
        stroke_width_svg=4.3,
        start_rgb=(0x2C, 0x8B, 0xF2),
        end_rgb=(0x5B, 0xB8, 0xFF),
        p0_svg=(8.0, 14.0),
        p1_svg=(56.0, 52.0),
        opacity=1.0,
    )

    # 轻微居中留白裁切后等比放入 1024x1024，视觉更饱满
    bbox = canvas.getbbox()
    if bbox is not None:
        cropped = canvas.crop(bbox)
        target_box = int(CANVAS_SIZE * 0.88)
        scale_ratio = min(target_box / cropped.width, target_box / cropped.height)
        nw = max(1, int(round(cropped.width * scale_ratio)))
        nh = max(1, int(round(cropped.height * scale_ratio)))
        resized = cropped.resize((nw, nh), Image.Resampling.LANCZOS)
        framed = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
        framed.paste(resized, ((CANVAS_SIZE - nw) // 2, (CANVAS_SIZE - nh) // 2))
        canvas = framed

    tray_png = out_dir / "cloudcheck_tray.png"
    ico_path = out_dir / "cloudcheck.ico"

    img_256 = canvas.resize((256, 256), Image.Resampling.LANCZOS)
    img_256.save(tray_png, format="PNG")
    canvas.save(ico_path, format="ICO", sizes=ICO_SIZES)
    return ico_path, tray_png


def main() -> int:
    parser = argparse.ArgumentParser(description="生成轻云签 CloudCheck Windows 图标资源")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    args = parser.parse_args()
    ico_path, tray_png = generate_icons(args.out_dir)
    print(f"Generated ICO: {ico_path} ({ico_path.stat().st_size} bytes)")
    print(f"Generated PNG: {tray_png} ({tray_png.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
