import json
from pathlib import Path
from cutouts import process_item_cutouts

SITE_DIR = Path(__file__).resolve().parent.parent / "site"
ITEMS_PATH = SITE_DIR / "data" / "items.json"


def main():
    items_map = json.loads(ITEMS_PATH.read_text(encoding="utf-8"))
    total = len(items_map)

    for done, (item_id, item) in enumerate(items_map.items(), start=1):
        item.setdefault("id", item_id)
        print(f"[{done}/{total}] {item.get('category')} · {item_id} · {item.get('title')}")
        process_item_cutouts(item, SITE_DIR)

    ITEMS_PATH.write_text(
        json.dumps(dict(sorted(items_map.items())), indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print("Done. Updated", ITEMS_PATH)


if __name__ == "__main__":
    main()