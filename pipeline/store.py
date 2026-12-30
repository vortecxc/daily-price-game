"""Reading and writing site/data/items.json and the image files that belong to each item."""
import json
import os
import time
import threading
import zlib
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DATA = SITE / "data"
IMG = DATA / "img"
CUTOUTS = SITE / "images" / "cutouts"
ITEMS_PATH = DATA / "items.json"

CATEGORIES = ("property", "food", "selfcare", "cars", "auction")
LOCK = threading.RLock()


def load() -> dict[str, dict]:
    if not ITEMS_PATH.exists():
        return {}
    return json.loads(ITEMS_PATH.read_text(encoding="utf-8"))


def _write_atomic(path: Path, data: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    for attempt in range(20):
        try:
            os.replace(tmp, path)
            return
        except PermissionError:  # Windows: another program, such as an editor, is reading the file at this moment
            if attempt == 19:
                raise
            time.sleep(0.25)


def image_version(item: dict) -> str:
    """Checksum of an item's image files. The site adds it to the image address so browsers never show an old copy."""
    crc = 0
    for key in ("image", "raw_image"):
        path = SITE / item[key] if item.get(key) else None
        if path and path.exists():
            crc = zlib.crc32(path.read_bytes(), crc)
    return f"{crc:08x}"


def save(items: dict[str, dict]) -> None:
    for item in items.values():
        item["img_v"] = image_version(item)
    text = json.dumps(dict(sorted(items.items())), indent=2, ensure_ascii=False) + "\n"
    _write_atomic(ITEMS_PATH, text.encode("utf-8"))


def item_files(item_id: str) -> set[Path]:
    return set(IMG.glob(f"{item_id}.*")) | set(CUTOUTS.glob(f"{item_id}_*.png"))


def write_images(item: dict, photo, cutout=None) -> None:
    """Write an item's photo (and cutout), point the item at them, and drop its older files."""
    item_id = item["id"]
    old = item_files(item_id)

    ext, fmt = (".png", "PNG") if photo.mode == "RGBA" else (".jpg", "JPEG")
    raw_rel = f"data/img/{item_id}{ext}"
    buf = BytesIO()
    photo.save(buf, fmt, **({"quality": 90} if fmt == "JPEG" else {"optimize": True}))
    _write_atomic(SITE / raw_rel, buf.getvalue())
    written = {SITE / raw_rel}

    item["image"] = raw_rel
    item.pop("raw_image", None)
    item.pop("cutout", None)
    if item.get("full_photo"):
        item["cutout"] = False  # the photo itself is the item (a print, a painting), so it is shown whole
    elif cutout is not None:
        written.add(write_cutout(item, cutout, raw_rel))

    for path in old - written:
        path.unlink(missing_ok=True)


def write_cutout(item: dict, cutout, raw_rel: str) -> Path:
    rel = f"images/cutouts/{item['id']}_0.png"
    buf = BytesIO()
    cutout.save(buf, "PNG", optimize=True)
    _write_atomic(SITE / rel, buf.getvalue())
    item.update(image=rel, raw_image=raw_rel, cutout=True)
    return SITE / rel


def delete(items: dict[str, dict], item_id: str) -> dict:
    old = items.pop(item_id)
    save(items)
    for path in item_files(item_id):
        path.unlink(missing_ok=True)
    return old
