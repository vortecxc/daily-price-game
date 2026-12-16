import argparse
import json
import re
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DATA = SITE / "data"
IMG_DIR = DATA / "img"
LEGACY_PUZZLES = DATA / "puzzles.json"
ITEMS_PATH = DATA / "items.json"

DATE_PREFIX_RE = re.compile(r"^\d{4}-\d{2}-\d{2}-")


def find_original_file(item: dict, date_str: str) -> Path | None:
    cat = str(item.get("category", "")).strip()
    item_id = str(item.get("id", "")).strip()

    candidates = []
    for key in ("raw_image", "rawImage", "originalImage", "image"):
        val = item.get(key)
        if isinstance(val, str) and val and not val.startswith("images/cutouts/"):
            candidates.append(SITE / val.lstrip("/"))

    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        if item_id:
            candidates.append(IMG_DIR / f"{item_id}{ext}")
        if date_str and cat:
            candidates.append(IMG_DIR / f"{date_str}-{cat}{ext}")

    for path in candidates:
        if path.exists() and path.is_file():
            return path
    return None


def main():
    ap = argparse.ArgumentParser(description="Migrate date-grouped puzzles.json to flat unique-key items.json")
    ap.add_argument("--keep-legacy", action="store_true", help="Keep puzzles.json and old dated images after migrating")
    args = ap.parse_args()

    if not LEGACY_PUZZLES.exists():
        print(f"Nothing to migrate: {LEGACY_PUZZLES} not found.")
        return

    puzzles = json.loads(LEGACY_PUZZLES.read_text(encoding="utf-8"))
    items_map: dict[str, dict] = {}
    if ITEMS_PATH.exists():
        items_map = json.loads(ITEMS_PATH.read_text(encoding="utf-8"))

    legacy_files_to_remove: set[Path] = set()
    migrated = 0

    for entry in puzzles:
        date_str = str(entry.get("date", "")).strip()
        for raw_item in entry.get("items", []):
            item = dict(raw_item)
            item_id = str(item.get("id", "")).strip()
            if not item_id:
                continue

            item.pop("date", None)
            item.pop("sourceDate", None)

            src_file = find_original_file(item, date_str)
            if src_file is not None:
                ext = src_file.suffix.lower() or ".jpg"
                dest_rel = f"data/img/{item_id}{ext}"
                dest_file = SITE / dest_rel
                if src_file.resolve() != dest_file.resolve():
                    dest_file.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src_file, dest_file)
                    if DATE_PREFIX_RE.match(src_file.name):
                        legacy_files_to_remove.add(src_file)

                cur_img = str(item.get("image", ""))
                if cur_img.startswith("images/cutouts/") and (SITE / cur_img).exists():
                    item["raw_image"] = dest_rel
                else:
                    item["image"] = dest_rel
                    item.pop("cutout", None)

            items_map[item_id] = item
            migrated += 1

    sorted_items = dict(sorted(items_map.items()))
    ITEMS_PATH.write_text(json.dumps(sorted_items, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Migrated {migrated} items into {ITEMS_PATH} ({len(sorted_items)} unique keys).")

    if not args.keep_legacy:
        removed_imgs = 0
        for f in legacy_files_to_remove:
            if f.exists():
                f.unlink()
                removed_imgs += 1
        LEGACY_PUZZLES.unlink(missing_ok=True)
        print(f"Cleaned up {removed_imgs} dated image(s) and removed {LEGACY_PUZZLES.name}.")


if __name__ == "__main__":
    main()