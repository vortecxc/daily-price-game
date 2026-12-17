import argparse
import json
from pathlib import Path
from cutouts import process_item_cutouts

SITE_DIR = Path(__file__).resolve().parent.parent / "site"
ITEMS_PATH = SITE_DIR / "data" / "items.json"
CUTOUTS_DIR = SITE_DIR / "images" / "cutouts"


def has_cutout(item_id: str, item: dict) -> bool:
    if not item.get("cutout"):
        return False
    img = item.get("image")
    if isinstance(img, str) and img and (SITE_DIR / img.lstrip("/")).exists():
        return True
    return any(CUTOUTS_DIR.glob(f"{item_id}_*.png"))


def save_items(items_map: dict) -> None:
    ITEMS_PATH.write_text(
        json.dumps(dict(sorted(items_map.items())), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )


def main():
    ap = argparse.ArgumentParser(description="Generate missing product cutouts.")
    ap.add_argument(
        "--id",
        dest="item_id",
        help="Process only one item by its ID (forces re-run).",
    )
    args = ap.parse_args()

    items_map = json.loads(ITEMS_PATH.read_text(encoding="utf-8"))

    if args.item_id:
        if args.item_id not in items_map:
            raise LookupError(f"No item found with id '{args.item_id}'")
        item = items_map[args.item_id]
        item.setdefault("id", args.item_id)
        print(f"[1/1] {item.get('category')} · {args.item_id} · {item.get('title')}")
        process_item_cutouts(item, SITE_DIR, force=True)
        save_items(items_map)
        print(f"Done. Updated {args.item_id} in {ITEMS_PATH}")
        return

    total = len(items_map)
    skipped = 0
    processed = 0

    for done, (item_id, item) in enumerate(items_map.items(), start=1):
        item.setdefault("id", item_id)

        if has_cutout(item_id, item):
            skipped += 1
            print(f"[{done}/{total}] SKIP · {item.get('category')} · {item_id}")
            continue

        print(f"[{done}/{total}] {item.get('category')} · {item_id} · {item.get('title')}")
        process_item_cutouts(item, SITE_DIR, force=False)
        processed += 1

    if processed:
        save_items(items_map)
        print(f"Done. Processed {processed}, skipped {skipped}. Updated {ITEMS_PATH}")
    else:
        print(f"Done. Nothing to do ({skipped} already had cutouts).")


if __name__ == "__main__":
    main()