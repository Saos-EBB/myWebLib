# Herkunft: alte Website (privat), tools/inkify.py. Foto → Tuschezeichnung (Alternative zu stylize.sh), Maske aus cutout.mjs.
"""Photo → ink drawing, closer to a hand-drawn manga panel than tools/stylize.sh:
XDoG lines (soft, varied weight, like a brush) + hatching by brightness
(one direction for mid tones, cross-hatching for shadows, solid black below)
instead of halftone dots. Background is cut with a mask from tools/cutout.mjs.

usage: python3 tools/inkify.py <photo> <mask.png|-> <out.png> [--scale 2]
writes a grayscale picture: white paper, black ink. Needs numpy + Pillow.
"""
import sys
import numpy as np
from PIL import Image, ImageFilter

photo, mask_path, out = sys.argv[1:4]
scale = float(sys.argv[sys.argv.index("--scale") + 1]) if "--scale" in sys.argv else 1.0

img = Image.open(photo).convert("L")
if scale != 1:
    img = img.resize((int(img.width * scale), int(img.height * scale)), Image.LANCZOS)
W, H = img.size
g = np.asarray(img, dtype=np.float32) / 255.0
# spread the tones (cheap auto-levels on the 2nd/98th percentile)
lo, hi = np.percentile(g, [2, 98])
g = np.clip((g - lo) / max(hi - lo, 1e-3), 0, 1)

def blur(a, r):
    im = Image.fromarray((a * 255).astype(np.uint8))
    return np.asarray(im.filter(ImageFilter.GaussianBlur(r)), dtype=np.float32) / 255.0

# --- lines: XDoG (difference of gaussians, soft-thresholded) ---
s = max(W, H) / 1400  # radii scale with the picture
d = blur(g, 0.9 * s) - 0.98 * blur(g, 1.6 * 0.9 * s)
eps, phi = -0.004, 160.0
lines = np.where(d >= eps, 1.0, 1.0 + np.tanh(phi * (d - eps)))  # 1 = paper, <1 = ink
lines = np.clip(lines, 0, 1)

# --- hatching: diagonal strokes, slightly wavy, denser where darker ---
L = blur(g, 1.5 * s)
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
period = 4.0 * s + 2.5
rng = np.random.default_rng(7)
# the hand isn't steady: slow waves + per-stroke jitter, strokes break off now and then
wob = 1.5 * np.sin(yy / (31 * s)) + 1.5 * np.sin(xx / (47 * s))
noise = blur(rng.random((H, W)).astype(np.float32), 6 * s)
noise = (noise - noise.min()) / (noise.max() - noise.min() + 1e-6)
def strokes(u, width, dark):
    f = np.abs(((u + wob) / period) % 1.0 - 0.5) * 2  # 0 at stroke center
    # darker = thicker stroke; a little noise in how dark counts, so tone edges are ragged
    w = width * np.clip(dark + 0.25 * (noise - 0.5), 0, 1)
    return f < w
dark = 1 - L
h1 = strokes(xx + 0.6 * yy, 0.55, np.clip((dark - 0.22) / 0.4, 0, 1))
h2 = strokes(xx - 0.9 * yy, 0.55, np.clip((dark - 0.45) / 0.3, 0, 1))
h3 = strokes(yy, 0.5, np.clip((dark - 0.75) / 0.2, 0, 1))
solid = L < 0.08
hatch = np.where(h1 | h2 | h3 | solid, 0.0, 1.0)

ink = np.minimum(lines, hatch)

# --- background: paper outside the mask, with a bold outline ---
if mask_path != "-":
    m = Image.open(mask_path).convert("L").resize((W, H), Image.LANCZOS)
    m = np.asarray(m.filter(ImageFilter.GaussianBlur(1.5 * s)), dtype=np.float32) / 255.0 > 0.5
    # drop islands under 1/300 of the picture (false hits of the segmenter)
    from collections import deque
    seen = np.zeros_like(m); keep = np.zeros_like(m)
    for y0, x0 in zip(*np.nonzero(m[::4, ::4])):
        y0, x0 = y0 * 4, x0 * 4
        if seen[y0, x0]: continue
        q = deque([(y0, x0)]); seen[y0, x0] = True; comp = []
        while q:
            y, x = q.popleft(); comp.append((y, x))
            for ny, nx in ((y+1, x), (y-1, x), (y, x+1), (y, x-1)):
                if 0 <= ny < H and 0 <= nx < W and m[ny, nx] and not seen[ny, nx]:
                    seen[ny, nx] = True; q.append((ny, nx))
        if len(comp) > W * H / 300:
            ys, xs = zip(*comp); keep[ys, xs] = True
    m = keep
    ink = np.where(m, ink, 1.0)
    mi = Image.fromarray((m * 255).astype(np.uint8))
    grown = np.asarray(mi.filter(ImageFilter.MaxFilter(int(2 * s) * 2 + 1)), dtype=np.float32) > 127
    ink = np.where(grown & ~m, 0.0, ink)

Image.fromarray((ink * 255).astype(np.uint8)).save(out)
print(f"{photo} → {out} ({W}x{H})")
