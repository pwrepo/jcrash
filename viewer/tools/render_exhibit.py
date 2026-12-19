#!/usr/bin/env python3
"""Render the demonstrative exhibit video: front camera + telemetry panel.

Reads only. Inputs: the original Main.mp4 and viewer/dist/data/telemetry.json
(produced by `node viewer/build.mjs` from the original CSV). Output:
viewer/exhibits/collision-exhibit-front-camera-telemetry.mp4

Part 1 plays the whole front-camera clip in real time with the telemetry
values at each frame. Part 2 replays the last 3 s before and 2 s after the
first detected impact at quarter speed.

Requires ffmpeg and Pillow:  python3 viewer/tools/render_exhibit.py
"""
import json
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
VIEWER = HERE.parent
REPO = VIEWER.parent
sync = json.loads((VIEWER / "sync.json").read_text())
tel = json.loads((VIEWER / "dist" / "data" / "telemetry.json").read_text())
cam = next(c for c in sync["cameras"] if c["id"] == "Main")
SRC = REPO / cam["file"]
OUT = VIEWER / "exhibits" / "collision-exhibit-front-camera-telemetry.mp4"
A = sync["anchor"]["videoTime"]
TITLE = sync["titleCardSeconds"]
FPS = 30
VW, VH = 1280, 832
PH = 300
W, H = VW, VH + PH


def font(size, bold=False):
    for p in [
        f"/usr/share/fonts/opentype/inter/Inter-{'Bold' if bold else 'Regular'}.otf",
        f"/usr/share/fonts/truetype/dejavu/DejaVuSans{'-Bold' if bold else ''}.ttf",
    ]:
        if Path(p).exists():
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


F_S, F_M, F_L, F_XL = font(15), font(19), font(24, True), font(44, True)
F_MB = font(19, True)

sig = {s["key"]: s for s in tel["signals"]}
series = {}
for t, col, v in tel["events"]:
    series.setdefault(col, []).append((t, v))


def value_at(key, t):
    s = sig.get(key)
    if not s:
        return None
    best = None
    for et, v in series.get(s["col"], []):
        if et <= t:
            best = (et, v)
        else:
            break
    return best


def state(v):
    return "—" if v is None else v[1].split(",")[0]


def clock(rel_ms, tz=0):
    ms = round(16 * 3600e3 + 33 * 60e3 + 22340 + rel_ms + tz * 3600e3)
    h, ms = divmod(ms, 3600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d}.{ms:03d}"


def rel_txt(rel_ms):
    s = abs(rel_ms) / 1000
    return f"{'−' if rel_ms < 0 else '+'}{s:.2f} s"


# timeline strip geometry
T0, T1 = -15000, 2300
SX0, SX1 = 580, W - 24


def sx(t):
    return SX0 + (t - T0) / (T1 - T0) * (SX1 - SX0)


def draw_strip(d, y0, rel):
    # speed line
    sp = [(t, float(v)) for t, v in series[sig["speed"]["col"]] if v.replace(".", "", 1).isdigit()]
    hi = 90.0  # km/h; the strip only shows shape, the label says mph
    pts = []
    prev = None
    for t, v in sp:
        if t < T0:
            prev = (t, v)
            continue
        if t > T1:
            break
        if not pts and prev:
            pts.append((sx(T0), y0 + 60 - prev[1] / hi * 60))
        if pts:
            pts.append((sx(t), pts[-1][1]))
        pts.append((sx(t), y0 + 60 - v / hi * 60))
    d.rectangle([SX0, y0, SX1, y0 + 60], fill=(246, 247, 249))
    if len(pts) > 1:
        d.line(pts, fill=(36, 86, 214), width=2)
    d.text((SX0 - 10, y0 + 22), "Speed (mph)", font=F_S, fill=(90, 98, 112), anchor="rm")
    # lanes
    lanes = [("fsd", "Self-driving"), ("accel", "Accelerator"), ("brakeManual", "Brake pedal")]
    colors = {"ACTIVE_FSD": (106, 63, 209), "AVAILABLE": (159, 201, 169), "UNAVAILABLE": (154, 163, 175),
              "Driver_applying_brakes": (179, 38, 30), "Not_Applied": (215, 220, 226)}
    y = y0 + 68
    for key, label in lanes:
        arr = series.get(sig[key]["col"], [])
        d.text((SX0 - 10, y + 8), label, font=F_S, fill=(90, 98, 112), anchor="rm")
        d.rectangle([SX0, y, SX1, y + 16], fill=(240, 242, 245))
        for i, (t, v) in enumerate(arr):
            t2 = arr[i + 1][0] if i + 1 < len(arr) else T1
            if t2 < T0 or t > T1:
                continue
            name = v.split(",")[0]
            if key == "accel":
                f = float(v)
                c = (199, 119, 0) if f > 0 else (215, 220, 226)
            else:
                c = colors.get(name, (125, 135, 150))
            d.rectangle([max(SX0, sx(t)), y, min(SX1, sx(t2)), y + 16], fill=c)
        y += 22
    # impact + playhead
    d.line([sx(0), y0 - 4, sx(0), y], fill=(209, 44, 44), width=2)
    px = sx(max(T0, min(T1, rel)))
    d.line([px, y0 - 6, px, y + 2], fill=(20, 24, 31), width=3)
    for t in range(-14000, 2001, 2000):
        d.text((sx(t), y + 4), f"{t // 1000:+d}s" if t else "impact", font=F_S, fill=(209, 44, 44) if t == 0 else (90, 98, 112), anchor="mt")


def panel(rel, slow):
    img = Image.new("RGB", (W, PH), (255, 255, 255))
    d = ImageDraw.Draw(img)
    d.text((24, 16), f"{clock(rel)} UTC", font=F_L, fill=(20, 24, 31))
    d.text((24, 48), f"{clock(rel, -4)} EDT", font=F_M, fill=(90, 98, 112))
    d.text((24, 76), f"{rel_txt(rel)} {'before' if rel < 0 else 'after'} first detected impact", font=F_MB,
           fill=(209, 44, 44) if rel >= 0 else (20, 24, 31))
    sp = value_at("speed", rel)
    try:
        kph = float(sp[1])
        mph = f"{kph / 1.609344:.0f}"
        d.text((24, 110), mph, font=F_XL, fill=(20, 24, 31))
        d.text((24 + d.textlength(mph, font=F_XL) + 8, 130), f"mph  ({kph:.0f} km/h)", font=F_M, fill=(90, 98, 112))
    except (TypeError, ValueError):
        d.text((24, 110), state(sp), font=F_XL, fill=(20, 24, 31))
    fsd = state(value_at("fsd", rel))
    rows = [
        ("Self-driving", fsd),
        ("Cruise / TACC", state(value_at("cruise", rel))),
        ("Accelerator", f"{float(value_at('accel', rel)[1]):.1f} %" if value_at("accel", rel) else "—"),
        ("Brake (manual)", state(value_at("brakeManual", rel))),
    ]
    y = 170
    for k, v in rows:
        d.text((24, y), k, font=F_S, fill=(90, 98, 112))
        col = (106, 63, 209) if v.startswith("ACTIVE") else (20, 24, 31)
        d.text((150, y), v, font=F_MB if k == "Self-driving" else F_S, fill=col)
        y += 26 if k == "Self-driving" else 22
    draw_strip(d, 26, rel)
    foot = ("QUARTER-SPEED REPLAY · " if slow else "") + \
        "Demonstrative exhibit derived from Main.mp4 and Vehicle Data/2026-08-05.csv. Values as recorded; alignment ±0.1 s."
    d.text((24, PH - 24), foot, font=F_S, fill=(90, 98, 112))
    return img


def frames(start, dur, fps):
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{start:.4f}", "-i", str(SRC), "-t", f"{dur:.4f}",
           "-vf", f"fps={fps},scale={VW}:{VH}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    n = 0
    while True:
        buf = p.stdout.read(VW * VH * 3)
        if len(buf) < VW * VH * 3:
            break
        yield start + n / fps, Image.frombytes("RGB", (VW, VH), buf)
        n += 1
    p.wait()


def main():
    OUT.parent.mkdir(exist_ok=True)
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
         "-c:v", "libx264", "-preset", "slow", "-crf", "22", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
         "-metadata", "title=Demonstrative exhibit: front camera with vehicle telemetry (derived)", str(OUT)],
        stdin=subprocess.PIPE)
    dur = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(SRC)]))
    segments = [(TITLE, dur - TITLE, FPS, False), (A - 3.0, 5.0, FPS * 4, True)]
    count = 0
    for start, length, fps, slow in segments:
        if slow:  # one-second card between parts
            card = Image.new("RGB", (W, H), (16, 20, 27))
            cd = ImageDraw.Draw(card)
            cd.text((W / 2, H / 2 - 20), "Replay at quarter speed", font=F_XL, fill=(255, 255, 255), anchor="mm")
            cd.text((W / 2, H / 2 + 30), "3 s before to 2 s after the first detected impact", font=F_M, fill=(184, 192, 204), anchor="mm")
            for _ in range(FPS * 2):
                enc.stdin.write(card.tobytes())
        for tv, img in frames(start, length, fps):
            rel = (tv - cam["offset"] - A) * 1000
            canvas = Image.new("RGB", (W, H))
            canvas.paste(img, (0, 0))
            canvas.paste(panel(rel, slow), (0, VH))
            enc.stdin.write(canvas.tobytes())
            count += 1
    enc.stdin.close()
    enc.wait()
    print(f"Wrote {OUT.relative_to(REPO)} ({count} frames)")


if __name__ == "__main__":
    sys.exit(main())
