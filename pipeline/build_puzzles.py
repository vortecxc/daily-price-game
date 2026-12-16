import argparse, json, pathlib, time
from collections import defaultdict
import datetime as dt
import requests
from providers import PROVIDERS

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "site" / "data"
IMG = DATA / "img"
PUZZLES = DATA / "puzzles.json"


def load():
    return json.loads(PUZZLES.read_text(encoding="utf-8")) if PUZZLES.exists() else []


def list_items(puzzles):
    by_cat = defaultdict(list)
    for p in puzzles:
        for it in p.get("items", []):
            by_cat[it["category"]].append((p["date"], it))

    if not by_cat:
        print("No items found in puzzles.json.")
        return

    for cat in list(PROVIDERS) + [c for c in by_cat if c not in PROVIDERS]:
        entries = by_cat.get(cat, [])
        print(f"\n=== {cat.upper()} ({len(entries)} items) ===")
        for date, it in entries:
            print(f"  [{date}] {it.get('id', '-'):<10} | ${it['price']:>10,.2f} | {it['title']} -> {it.get('image', '')}")


def save_image(url, name):
    r = requests.get(
        url,
        timeout=30,
        headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"},
    )
    r.raise_for_status()
    ext = ".png" if "png" in r.headers.get("content-type", "") else ".jpg"
    (IMG / (name + ext)).write_bytes(r.content)
    return f"data/img/{name}{ext}"


def fetch_item(cat, seen, img_name):
    last = None
    for _ in range(5):
        try:
            it = PROVIDERS[cat](seen)
            it["image"] = save_image(it.pop("image_url"), img_name)
            it["category"] = cat
            return it
        except Exception as e:
            last = e
            time.sleep(1.5)
    raise RuntimeError(f"{cat} failed: {last}")


def replace_item(puzzles, date, cat):
    if cat not in PROVIDERS:
        raise ValueError(f"Unknown category '{cat}'. Choose from: {', '.join(PROVIDERS)}")
    day = next((p for p in puzzles if p["date"] == date), None)
    if not day:
        raise LookupError(f"No puzzle found for date {date}")
    idx = next((i for i, it in enumerate(day["items"]) if it["category"] == cat), None)
    if idx is None:
        raise LookupError(f"No '{cat}' item found on {date}")

    seen = {i["id"] for p in puzzles for i in p["items"]}
    old = day["items"][idx]
    if old.get("image"):
        (ROOT / "site" / old["image"]).unlink(missing_ok=True)

    IMG.mkdir(parents=True, exist_ok=True)
    new_item = fetch_item(cat, seen, f"{date}-{cat}")
    day["items"][idx] = new_item
    PUZZLES.write_text(json.dumps(puzzles, indent=2), encoding="utf-8")
    print(f"Replaced [{date}] {cat}: {old.get('id')} ({old.get('title')}) -> {new_item['id']} ({new_item['title']}, ${new_item['price']:.2f})")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=1)
    ap.add_argument("--start", help="YYYY-MM-DD (default: day after latest puzzle, else today)")
    ap.add_argument("--only", help="run a single category, e.g. cars")
    ap.add_argument("--dry-run", action="store_true", help="print items, save nothing")
    ap.add_argument("--list", action="store_true", help="list all saved items grouped by category")
    ap.add_argument("--replace", nargs=2, metavar=("DATE", "CATEGORY"), help="purge and replace one item, e.g. --replace 2026-12-16 food")
    a = ap.parse_args()

    puzzles = load()
    if a.list:
        list_items(puzzles)
        return
    if a.replace:
        replace_item(puzzles, a.replace[0], a.replace[1])
        return

    seen = {i["id"] for p in puzzles for i in p["items"]}
    if a.start:
        start = dt.date.fromisoformat(a.start)
    elif puzzles:
        start = dt.date.fromisoformat(max(p["date"] for p in puzzles)) + dt.timedelta(days=1)
    else:
        start = dt.date.today()

    cats = [a.only] if a.only else list(PROVIDERS)
    IMG.mkdir(parents=True, exist_ok=True)

    for n in range(a.days):
        date = (start + dt.timedelta(days=n)).isoformat()
        if any(p["date"] == date for p in puzzles):
            continue
        items = []
        for cat in cats:
            if a.dry_run:
                it = PROVIDERS[cat](seen)
                seen.add(it["id"])
                print(cat, it)
                continue
            it = fetch_item(cat, seen, f"{date}-{cat}")
            seen.add(it["id"])
            items.append(it)
        if a.dry_run:
            continue
        puzzles.append({"date": date, "items": items})
        puzzles.sort(key=lambda p: p["date"])
        PUZZLES.write_text(json.dumps(puzzles, indent=2), encoding="utf-8")
        print("built", date)


if __name__ == "__main__":
    main()