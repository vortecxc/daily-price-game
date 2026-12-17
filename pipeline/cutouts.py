from io import BytesIO
from pathlib import Path
from typing import Optional
import requests
from PIL import Image
from rembg import new_session, remove

# Categories that render as floating transparent cutouts in game.
# Keep "property" and "cars" excluded so they stay in rectangular frames.
CUTOUT_CATEGORIES = {"food", "selfcare", "auction"}

IGNORED_CATEGORIES = {
    "property",
    "properties",
    "real_estate",
    "real-estate",
    "car",
    "cars",
    "vehicle",
    "vehicles",
}

_SESSION = None


def get_session():
    global _SESSION
    if _SESSION is None:
        _SESSION = new_session("birefnet-general")
    return _SESSION


def _load_image(src: str, site_dir: Path) -> Optional[Image.Image]:
    try:
        if src.startswith(("http://", "https://")):
            resp = requests.get(
                src,
                timeout=20,
                headers={"User-Agent": "Mozilla/5.0 (compatible; TagdPipeline/1.0)"},
            )
            resp.raise_for_status()
            return Image.open(BytesIO(resp.content)).convert("RGBA")

        local_path = site_dir / src.lstrip("/")
        if local_path.exists():
            return Image.open(local_path).convert("RGBA")
        print(f"[cutouts] Local file not found: {local_path}")
    except Exception as e:
        print(f"[cutouts] Failed to load {src}: {e}")
    return None


def generate_cutout(
    src: str,
    out_rel_path: str,
    site_dir: Path,
    max_size: int = 1200,
    force: bool = False,
) -> Optional[str]:
    """
    Removes background from `src` using BiRefNet and writes a padded transparent PNG
    to `site_dir / out_rel_path`. Returns `out_rel_path` on success, or None on failure.
    """
    out_full = site_dir / out_rel_path
    if out_full.exists() and not force:
        return out_rel_path

    img = _load_image(src, site_dir)
    if img is None:
        print(f"[cutouts] Skip {out_rel_path}: could not load source '{src}'")
        return None

    img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)

    result = remove(img, session=get_session())
    cut = (
        result.convert("RGBA")
        if isinstance(result, Image.Image)
        else Image.open(BytesIO(result)).convert("RGBA")
    )

    # Threshold faint alpha dust (>16) solely to compute a tight bounding box,
    # preserving the full 8-bit anti-aliased alpha matte when compositing.
    alpha = cut.getchannel("A")
    clean_mask = alpha.point(lambda a: 255 if a > 16 else 0)
    bbox = clean_mask.getbbox()
    if not bbox:
        print(f"[cutouts] Skip {out_rel_path}: BiRefNet returned empty mask")
        return None

    cropped = cut.crop(bbox)

    kept_ratio = (cropped.width * cropped.height) / max(1, cut.width * cut.height)
    if kept_ratio < 0.02:
        print(f"[cutouts] Skip {out_rel_path}: kept_ratio={kept_ratio:.4f} < 0.02")
        return None

    # Add 6% transparent padding so CSS drop-shadow(7px 7px 0) never clips
    pad = max(14, int(max(cropped.width, cropped.height) * 0.06))
    padded = Image.new(
        "RGBA",
        (cropped.width + pad * 2, cropped.height + pad * 2),
        (0, 0, 0, 0),
    )
    padded.paste(cropped, (pad, pad))

    out_full.parent.mkdir(parents=True, exist_ok=True)
    padded.save(out_full, "PNG", optimize=True)
    return out_rel_path


def process_item_cutouts(item: dict, site_dir: Path, force: bool = False) -> dict:
    category = str(item.get("category", "")).strip().lower()
    if category in IGNORED_CATEGORIES:
        item.pop("cutout", None)
        item.pop("cutouts", None)
        print(f"[cutouts] Ignored category '{category}' for {item.get('id')}")
        return item

    item_id = str(item.get("id") or abs(hash(item.get("title", ""))))
    base_src = item.get("raw_image") or item.get("image")
    raw_imgs = item.get("images") or ([base_src] if base_src else [])
    if not raw_imgs:
        print(f"[cutouts] No image source found for {item_id}")
        item["cutout"] = False
        return item

    new_imgs = []
    any_cutout = False

    for idx, src in enumerate(raw_imgs):
        out_rel = f"images/cutouts/{item_id}_{idx}.png"
        saved = generate_cutout(src, out_rel, site_dir, force=force)
        if saved:
            new_imgs.append(saved)
            any_cutout = True
        else:
            new_imgs.append(src)

    if new_imgs:
        if any_cutout and base_src and not str(base_src).startswith("images/cutouts/"):
            item["raw_image"] = base_src
        item["image"] = new_imgs[0]
        if "images" in item:
            item["images"] = new_imgs
    item["cutout"] = any_cutout
    return item