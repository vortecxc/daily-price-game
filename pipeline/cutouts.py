"""Background removal with quality checks. Property and cars keep their full photo."""
import threading

import numpy as np
from PIL import Image, ImageOps
from pydantic import BaseModel
from rembg import new_session, remove
from scipy import ndimage

from llm import ask_json, image_part, text_part

CUTOUT_CATEGORIES = {"food", "selfcare", "auction"}
# (model, margin added around the photo as a share of its longest side). Without a margin the models
# tear holes in products that fill the frame, which is how most packaging is photographed.
ATTEMPTS = (("birefnet-general", 0.25), ("birefnet-general", 0), ("isnet-general-use", 0.25))
MAX_SIDE = 1200

_SESSIONS = {}
_LOCK = threading.Lock()  # one background removal at a time; each uses most of the CPU


class Verdict(BaseModel):
    acceptable: bool
    problem: str


def _remove_background(img: Image.Image, name: str, margin: float = 0) -> Image.Image:
    pad = int(max(img.size) * margin)
    framed = Image.new("RGB", (img.width + pad * 2, img.height + pad * 2), (255, 255, 255))
    framed.paste(img, (pad, pad), img if img.mode == "RGBA" else None)
    with _LOCK:
        if name not in _SESSIONS:
            _SESSIONS[name] = new_session(name)
        cut = remove(framed, session=_SESSIONS[name]).convert("RGBA")
    return cut.crop((pad, pad, pad + img.width, pad + img.height))


def has_transparent_background(img: Image.Image) -> bool:
    if img.mode != "RGBA":
        return False
    a = np.asarray(img.getchannel("A"))
    edge = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    return (edge < 16).mean() > 0.5


def on_white_backdrop(img: Image.Image) -> bool:
    """True when nearly the whole border is pure white (or clear): a product shot, not an artwork filling its photo."""
    rgba = img.convert("RGBA")
    flat = Image.new("RGBA", rgba.size, "white")
    flat.alpha_composite(rgba)
    a = np.asarray(flat.convert("RGB")).min(axis=2)
    border = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    return bool((border >= 248).mean() >= 0.95)


def drop_specks(cut: Image.Image) -> Image.Image:
    """Clear faint dust and tiny islands that are not part of the product."""
    px = np.asarray(cut).copy()
    labels, n = ndimage.label(px[:, :, 3] > 16)
    if n:
        sizes = np.bincount(labels.ravel())
        sizes[0] = 0
        keep = sizes >= sizes.max() * 0.004
        px[~keep[labels], 3] = 0
    return Image.fromarray(px, "RGBA")


def measure(cut: Image.Image) -> tuple[str | None, list[str]]:
    """Return (hard failure or None, hints for the visual check)."""
    a = np.asarray(cut.getchannel("A"))
    solid, visible = (a > 240).mean(), (a > 16).mean()
    if solid < 0.02:
        return "almost everything was removed", []
    if visible - solid > 0.25 * visible:
        return "large areas came out see-through", []
    hints = []
    if visible > 0.97:
        hints.append("almost nothing was removed")
    edges = {"top": a[0], "bottom": a[-1], "left": a[:, 0], "right": a[:, -1]}
    touching = [k for k, v in edges.items() if (v > 128).mean() > 0.08]
    if touching:
        hints.append("the product touches the photo's " + ", ".join(touching) + " edge")
    return None, hints


def _on_magenta(cut: Image.Image) -> Image.Image:
    bg = Image.new("RGB", cut.size, (255, 0, 255))
    bg.paste(cut, mask=cut.getchannel("A"))
    return bg


def _side_by_side(a: Image.Image, b: Image.Image) -> Image.Image:
    a, b = a.convert("RGBA"), b.convert("RGBA").resize(a.size)
    sheet = Image.new("RGBA", (a.width * 2 + 20, a.height), (255, 255, 255, 255))
    sheet.alpha_composite(a, (0, 0))
    sheet.alpha_composite(b, (a.width + 20, 0))
    return sheet.convert("RGB")


def review(photo: Image.Image, cut: Image.Image, title: str, hints: list[str]) -> Verdict:
    note = f" Automatic notes: {'; '.join(hints)}." if hints else ""
    return ask_json([
        text_part(
            f"A background was removed from a product photo of: {title}. Left: original. Right: the result on magenta. It will float on a game page at about 400px, so ignore flaws nobody would notice there. "
            "Reject it if part of the product is missing or was cut off by the photo's frame, if leftover background, "
            "surface, props, hands or an obvious halo remains, or if holes were punched in the product. Also reject it if a watermark, badge, sticker or text was "
            "added over the photo; lettering printed on the product or its packaging is fine. "
            f"Give the problem in a few words, or an empty string.{note}"
        ),
        image_part(_side_by_side(photo, _on_magenta(cut)), 1024),
    ], Verdict)


def _edges(photo: Image.Image) -> list[dict]:
    """Close-ups of the top and bottom edges and the middle of both sides, where small watermarks usually sit."""
    w, h = photo.size
    cw, ch = w // 2, h // 5
    parts = []
    for y in (0, h - ch):  # top, then bottom: left half above right half
        sheet = Image.new("RGB", (cw, 2 * ch + 8), (255, 0, 255))
        sheet.paste(photo.crop((0, y, cw, y + ch)), (0, 0))
        sheet.paste(photo.crop((w - cw, y, w, y + ch)), (0, ch + 8))
        parts.append(image_part(sheet.resize((1000, max(1, sheet.height * 1000 // cw)), Image.LANCZOS), 1000))
    # Some listing services print a faint name halfway up a side: each side's middle, enlarged and with more contrast.
    for x in (0, w - w // 3):
        strip = ImageOps.autocontrast(photo.crop((x, h * 2 // 5, x + w // 3, h * 3 // 5)).convert("RGB"), cutoff=2)
        parts.append(image_part(strip.resize((1000, max(1, strip.height * 1000 // strip.width)), Image.LANCZOS), 1000))
    return parts


def review_photo(photo: Image.Image, title: str, tags: list[str], price: float, kind: str) -> Verdict:
    """Visual check for photos shown whole (homes, cars, flat artworks), which get no cutout check."""
    return ask_json([
        text_part(
            f"This photo will represent the following in a price-guessing game: {title} ({', '.join(tags)}), priced ${price:,.0f}. "
            f"{kind} Also reject it if anything was added on top of the photo, however small or faint: a watermark, copyright line, year, website, photographer's name, or listing-service or company logo (such as MLS, REALTORS, Hive), even part of one cut off "
            "at an edge. The other images are close-ups: the photo's top and bottom edges (left half above right half, split by a "
            "pink line), then the middle of its left and right sides, where faint see-through lettering such as 'Stellar MLS' can lie over "
            "plants, walls or roofs. Search each one for small or faint letters and digits. Reject it too if a dealer or agent added a frame, banner, "
            "logo or price, if it is blurry, blocky, enlarged from a small picture or heavily over-processed, if it is a collage or an obvious drawing or computer rendering, or if it clearly shows something else than described. Plain "
            "studio backdrops are fine, and so are plates, house numbers, signs and lettering that are physically in the scene. "
            "Give the problem in a few words, or an empty string."
        ),
        image_part(photo, 1024),
        *_edges(photo),
    ], Verdict)


def trim(cut: Image.Image) -> Image.Image:
    """Crop to the product and add clear padding so the page's drop shadow never clips."""
    box = cut.getchannel("A").point(lambda v: 255 if v > 16 else 0).getbbox()
    cut = cut.crop(box)
    pad = max(14, int(max(cut.size) * 0.06))
    out = Image.new("RGBA", (cut.width + pad * 2, cut.height + pad * 2), (0, 0, 0, 0))
    out.paste(cut, (pad, pad))
    return out


def make_cutout(photo: Image.Image, title: str) -> tuple[Image.Image | None, str]:
    """Return (finished cutout, "") or (None, why every attempt failed)."""
    src = photo.copy()
    src.thumbnail((MAX_SIDE, MAX_SIDE), Image.Resampling.LANCZOS)
    problems = []
    own_alpha = (("original transparency", 0),) if has_transparent_background(src) else ()
    for name, margin in own_alpha + ATTEMPTS:
        cut = drop_specks(src if name == "original transparency" else _remove_background(src, name, margin))
        failure, hints = measure(cut)
        if not failure:
            verdict = review(src, cut, title, hints)
            if verdict.acceptable:
                return trim(cut), ""
            failure = verdict.problem or "rejected on visual check"
        problems.append(f"{name}{' with margin' if margin else ''}: {failure}")
    return None, "; ".join(problems)
