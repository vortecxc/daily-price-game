import argparse
import json
import pathlib
import time
from collections import defaultdict
import requests
from providers import PROVIDERS

ROOT = pathlib.Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DATA = SITE / "data"
IMG = DATA / "img"
CUTOUTS = SITE / "images" / "cutouts"
ITEMS_PATH = DATA / "items.json"


def load() -> dict[str, dict]:
    if not ITEMS_PATH.exists():
        return {}
    raw = json.loads(ITEMS_PATH.read_text(encoding="utf-8"))
    if isinstance(raw, list):
        return {it["id"]: it for it in raw if it.get("id")}
    return raw


def save(items_map: dict[str, dict]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    ordered = dict(sorted(items_map.items()))
    ITEMS_PATH.write_text(json.dumps(ordered, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def list_items(items_map: dict[str, dict], only_cat: str | None = None) -> None:
    by_cat = defaultdict(list)
    for item_id, it in items_map.items():
        cat = it.get("category", "unknown")
        if only_cat and cat != only_cat:
            continue
        by_cat[cat].append((item_id, it))

    if not by_cat:
        print("No matching items found in items.json.")
        return

    ordered_cats = [c for c in PROVIDERS if c in by_cat] + [c for c in sorted(by_cat) if c not in PROVIDERS]
    for cat in ordered_cats:
        entries = sorted(by_cat[cat], key=lambda pair: pair[0])
        print(f"\n=== {cat.upper()} ({len(entries)} items) ===")
        for item_id, it in entries:
            cut_flag = " [cutout]" if it.get("cutout") else ""
            print(f"  {item_id:<16} | ${it['price']:>10,.2f} | {it['title']} -> {it.get('image', '')}{cut_flag}")


def save_image(url: str, item_id: str) -> str:
    r = requests.get(
        url,
        timeout=30,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"},
    )
    r.raise_for_status()
    ct = r.headers.get("content-type", "").lower()
    ext = ".png" if "png" in ct else ".webp" if "webp" in ct else ".jpg"
    rel_path = f"data/img/{item_id}{ext}"
    (SITE / rel_path).write_bytes(r.content)
    return rel_path


def purge_item_files(item_id: str, item: dict | None = None) -> None:
    if item:
        for key in ("image", "raw_image"):
            rel = item.get(key)
            if isinstance(rel, str) and rel:
                (SITE / rel.lstrip("/")).unlink(missing_ok=True)
    if IMG.exists():
        for p in IMG.glob(f"{item_id}.*"):
            p.unlink(missing_ok=True)
    if CUTOUTS.exists():
        for p in CUTOUTS.glob(f"{item_id}_*.png"):
            p.unlink(missing_ok=True)


def fetch_item(cat: str, seen: set[str]) -> dict:
    last = None
    for _ in range(5):
        try:
            it = PROVIDERS[cat](seen)
            item_id = it["id"]
            it["image"] = save_image(it.pop("image_url"), item_id)
            it["category"] = cat
            return it
        except Exception as e:
            last = e
            time.sleep(1.5)
    raise RuntimeError(f"{cat} failed: {last}")


def replace_item(items_map: dict[str, dict], item_id: str, with_cutout: bool = False) -> None:
    if item_id not in items_map:
        raise LookupError(f"No item found with id '{item_id}'")
    old = items_map[item_id]
    cat = old["category"]
    if cat not in PROVIDERS:
        raise ValueError(f"Unknown category '{cat}' on item '{item_id}'")

    seen = set(items_map.keys())
    purge_item_files(item_id, old)
    del items_map[item_id]

    IMG.mkdir(parents=True, exist_ok=True)
    new_item = fetch_item(cat, seen)
    if with_cutout:
        from cutouts import process_item_cutouts
        process_item_cutouts(new_item, SITE)

    items_map[new_item["id"]] = new_item
    save(items_map)
    print(f"Replaced [{cat}] {item_id} ({old.get('title')}) -> {new_item['id']} ({new_item['title']}, ${new_item['price']:.2f})")


def delete_item(items_map: dict[str, dict], item_id: str) -> None:
    if item_id not in items_map:
        raise LookupError(f"No item found with id '{item_id}'")
    old = items_map.pop(item_id)
    purge_item_files(item_id, old)
    save(items_map)
    print(f"Deleted [{old.get('category')}] {item_id} ({old.get('title')})")


def main():
    ap = argparse.ArgumentParser(description="Manage unique-key items in site/data/items.json")
    ap.add_argument("--add", "--count", dest="count", type=int, default=1, help="Number of new items to fetch per category (default: 1)")
    ap.add_argument("--only", help="Restrict --add or --list to a single category (e.g. cars)")
    ap.add_argument("--cutouts", action="store_true", help="Generate transparent cutouts for newly added items")
    ap.add_argument("--dry-run", action="store_true", help="Preview fetched items without saving")
    ap.add_argument("--list", action="store_true", help="List all saved items grouped by category")
    ap.add_argument("--replace", metavar="ITEM_ID", help="Purge and replace one item by its unique ID")
    ap.add_argument("--delete", metavar="ITEM_ID", help="Delete one item and its images by unique ID")
    a = ap.parse_args()

    items_map = load()
    if a.list:
        list_items(items_map, a.only)
        return
    if a.delete:
        delete_item(items_map, a.delete)
        return
    if a.replace:
        replace_item(items_map, a.replace, with_cutout=a.cutouts)
        return

    if a.only and a.only not in PROVIDERS:
        raise ValueError(f"Unknown category '{a.only}'. Choose from: {', '.join(PROVIDERS)}")

    cats = [a.only] if a.only else list(PROVIDERS)
    seen = set(items_map.keys())
    IMG.mkdir(parents=True, exist_ok=True)

    process_cutouts = None
    if a.cutouts and not a.dry_run:
        from cutouts import process_item_cutouts
        process_cutouts = process_item_cutouts

    added = 0
    for _ in range(a.count):
        for cat in cats:
            if a.dry_run:
                it = PROVIDERS[cat](seen)
                seen.add(it["id"])
                print(cat, it)
                continue
            it = fetch_item(cat, seen)
            if process_cutouts:
                process_cutouts(it, SITE)
            seen.add(it["id"])
            items_map[it["id"]] = it
            save(items_map)
            added += 1
            print(f"added [{cat}] {it['id']} · {it['title']} (${it['price']:.2f})")

    if not a.dry_run:
        print(f"Done. Added {added} item(s); total pool size: {len(items_map)}.")


if __name__ == "__main__":
    main()