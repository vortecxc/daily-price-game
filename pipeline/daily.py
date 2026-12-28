"""The daily set: one new item per category for every date, prepared days ahead. Runs on GitHub (.github/workflows/daily.yml).

An item's `set` field is the date it is the daily puzzle. A set gets its date only once all five items are finished, in a
single file write, and only after each has passed a separate check of its photo, title, tags and price (verify.py), so an incomplete set can never reach the game. Until then its items are marked "waiting", which the
site ignores, and the next run only looks for what is missing.

  python pipeline/daily.py            prepare what is missing
  python pipeline/daily.py --check    only report (exit code 0: enough sets are ready, 3: a run is needed)
  python pipeline/daily.py --validate check every set and its images
"""
import argparse
import datetime
import re
import sys
import time

import store

WAITING = "waiting"
AHEAD = 5      # complete sets to keep ready after today
PER_RUN = 2    # new sets per run, so that catching up doesn't spend a whole day's free quota at once
CHECKS = 3     # times a run replaces items that the final check refused
ROUNDS = 6     # attempts per missing item in one run
ALARM = 2      # with fewer sets than this ready, the run counts as failed and GitHub sends an email

LOW_SEARCHES = 60  # with fewer left in total, every run also counts as failed


def utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def sets(items) -> dict[str, list[dict]]:
    out = {}
    for it in items.values():
        if it.get("set"):
            out.setdefault(it["set"], []).append(it)
    return out


def ready_ahead(items, now=None) -> int:
    """How many sets are ready for the days after today (UTC). New sets always fill the first free date, so they form a row."""
    today = (now or utc_now()).date().isoformat()
    return sum(d != WAITING and d > today for d in sets(items))


def next_date(items, now=None) -> str:
    """The first date without a set that has not begun anywhere yet (the earliest time zone is 14 hours ahead of UTC)."""
    day, have = ((now or utc_now()) + datetime.timedelta(hours=14)).date() + datetime.timedelta(1), sets(items)
    while day.isoformat() in have:
        day += datetime.timedelta(1)
    return day.isoformat()


def unchecked(items) -> list[dict]:
    """Items that still need the final check: the waiting ones, and those in sets that nobody can have started playing."""
    first = ((utc_now() + datetime.timedelta(hours=14)).date() + datetime.timedelta(1)).isoformat()
    return [it for it in items.values() if it.get("set") and it["set"] >= first and not it.get("checked")]


def check_dated(items, workers=3) -> None:
    """Check items that already have a date. A refused one is swapped for a new, checked item, so its set is never incomplete."""
    from build_puzzles import replace
    from verify import verify_items
    for _ in range(CHECKS):
        refused = verify_items(items, [it for it in unchecked(items) if it["set"] != WAITING], workers)
        if not refused:
            return
        for item_id in refused:
            replace(items, item_id, workers=workers)


def fill_waiting(items, workers=3) -> None:
    """Complete the waiting set, dropping whatever fails the final check and looking for another."""
    from build_puzzles import gather
    from verify import verify_items
    for _ in range(CHECKS):
        if missing(items):
            gather(items, missing(items), workers=workers, rounds=ROUNDS, extra={"set": WAITING})
        refused = verify_items(items, [it for it in unchecked(items) if it["set"] == WAITING], workers)
        for item_id in refused:
            store.delete(items, item_id)
        if not refused:
            return


def item_problems(it) -> list[str]:
    bad = []
    if not it.get("title") or not it.get("tags"):
        bad.append("title or tags missing")
    if not isinstance(it.get("price"), (int, float)) or it["price"] <= 0:
        bad.append("no valid price")
    for key in ("image", "raw_image"):
        if key == "raw_image" and not it.get(key):
            continue
        path = store.SITE / it.get(key, "?")
        try:
            from PIL import Image
            with Image.open(path) as img:
                img.load()
        except Exception as e:
            bad.append(f"{key} can't be opened ({type(e).__name__})")
    return [f"{it.get('id')}: {b}" for b in bad]


def problems(items) -> list[str]:
    """Everything wrong with the sets; an empty list means each one is complete and usable."""
    bad = []
    for date, group in sets(items).items():
        cats = sorted(it["category"] for it in group)
        if date == WAITING:
            if len(cats) != len(set(cats)):
                bad.append("two waiting items share a category")
        else:
            if not re.fullmatch(r"\d{4}-\d\d-\d\d", date):
                bad.append(f"'{date}' is not a date")
            if cats != sorted(store.CATEGORIES):
                bad.append(f"set {date} has {len(cats)} items ({', '.join(cats)}) instead of one per category")
        for it in group:
            bad += item_problems(it)
    return bad


def release(items, date) -> bool:
    """Give the waiting items their date, if there is a good one in every category."""
    group = {it["category"]: it for it in items.values() if it.get("set") == WAITING}
    for it in list(group.values()):
        bad = item_problems(it)
        if bad:
            print(f"dropped  {'; '.join(bad)}", flush=True)
            del group[it["category"]]
            store.delete(items, it["id"])
    if set(group) != set(store.CATEGORIES) or not all(it.get("checked") for it in group.values()):
        return False
    for it in group.values():
        it["set"] = date
    store.save(items)
    print(f"READY    {date}: " + " | ".join(group[c]["title"] for c in store.CATEGORIES), flush=True)
    return True


def missing(items) -> dict[str, int]:
    have = {it["category"] for it in items.values() if it.get("set") == WAITING}
    return {c: 1 for c in store.CATEGORIES if c not in have}


def prepare(items, ahead=AHEAD, per_run=PER_RUN, start=None, workers=3):
    check_dated(items, workers)
    for _ in range(per_run):
        if ready_ahead(items) >= ahead:
            return
        fill_waiting(items, workers)
        date = next_date(items)
        if start and start < date and start not in sets(items):
            date = start
        if not release(items, date):
            print(f"WAITING  still missing: {', '.join(missing(items)) or 'the final check'}. The next run continues from here.", flush=True)
            return


def searches_left() -> dict[str, int | None]:
    """Searches that remain: Tavily's credits renew on the 1st of every month, Serper's are a one-time reserve."""
    import os
    import requests

    def ask(url, headers, read):
        try:
            return int(read(requests.get(url, headers=headers, timeout=20).json()))
        except (requests.RequestException, ValueError, KeyError, TypeError):
            return None

    return {
        "Tavily": ask("https://api.tavily.com/usage", {"Authorization": f"Bearer {os.getenv('TAVILY_API_KEY', '')}"},
                      lambda d: d["account"]["plan_limit"] - d["account"]["plan_usage"]),
        "Serper": ask("https://google.serper.dev/account", {"X-API-KEY": os.getenv("SERPER_API_KEY", "")}, lambda d: d["balance"]),
    }


def progress(items) -> set:
    """What this run may change: which items are in or waiting for a set."""
    return {(it["id"], it["set"], it.get("checked")) for it in items.values() if it.get("set")}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--validate", action="store_true")
    ap.add_argument("--ahead", type=int, default=AHEAD, help=f"sets to keep ready (default {AHEAD})")
    ap.add_argument("--sets", type=int, default=PER_RUN, help=f"most new sets in this run (default {PER_RUN})")
    ap.add_argument("--start", metavar="YYYY-MM-DD", help="allow a set from this date on, even if it has begun somewhere")
    a = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    items = store.load()
    if a.check:
        n = ready_ahead(items)
        left = sum(it["set"] != WAITING for it in unchecked(items))
        print(f"{n} of {a.ahead} coming days are ready; {left} of their items still need the final check")
        return 0 if n >= a.ahead and not left else 3
    if a.validate:
        bad = problems(items)
        print("\n".join(bad) or f"All {len([d for d in sets(items) if d != WAITING])} sets are complete")
        return 1 if bad else 0

    import rates
    from build_puzzles import summary
    from llm import FatalError
    started, before, stopped = time.time(), progress(items), ""
    print(rates.refresh(), flush=True)
    try:
        prepare(items, a.ahead, a.sets, a.start)
    except FatalError as e:
        stopped = str(e)
        print(f"Stopped: {e}\nFinished items are saved; the next run continues from here.", flush=True)
    summary(started)
    n = ready_ahead(items)
    print(f"{n} of {a.ahead} coming days are ready")
    stuck = n < a.ahead and progress(items) == before
    if stuck:  # "::error::" puts the reason on the run's page on GitHub
        print(f"::error::No new items this run, and only {n} of {a.ahead} days are ready. {stopped or 'Every item was rejected; see the log.'}")
    left = searches_left()
    print("Searches left: " + ", ".join(f"{k} {'unknown' if v is None else v}" for k, v in left.items()))
    low = any(v is not None for v in left.values()) and sum(v or 0 for v in left.values()) < LOW_SEARCHES
    if low:
        print("ALARM    Searches are nearly used up. Tavily renews on the 1st of the month; Serper doesn't renew.")
    if n < ALARM:
        print("ALARM    Few sets are left. Until this is fixed, days without a set use items already in the game.")
    return 1 if stuck or low or n < ALARM else 0


if __name__ == "__main__":
    sys.exit(main())
