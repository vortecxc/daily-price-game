import argparse, json, pathlib, time
import datetime as dt
import requests
from providers import PROVIDERS

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "site" / "data"
IMG = DATA / "img"
PUZZLES = DATA / "puzzles.json"


def load():
    return json.loads(PUZZLES.read_text()) if PUZZLES.exists() else []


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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=1)
    ap.add_argument("--start", help="YYYY-MM-DD (default: day after latest puzzle, else today)")
    ap.add_argument("--only", help="run a single category, e.g. cars")
    ap.add_argument("--dry-run", action="store_true", help="print items, save nothing")
    a = ap.parse_args()

    puzzles = load()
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
        PUZZLES.write_text(json.dumps(puzzles, indent=2))  # saved per day: a later failure keeps earlier days
        print("built", date)


if __name__ == "__main__":
    main()