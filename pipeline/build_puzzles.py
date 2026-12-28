"""Build and maintain the TAG'D item pool. Run with --help for the options."""
import argparse
import sys
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed

from PIL import Image

import rates
import store
from llm import USAGE, FatalError

RESULTS = defaultdict(list)


def log(msg: str) -> None:
    with store.LOCK:
        print(msg, flush=True)


def describe(it: dict) -> str:
    return f"{it['title']} (${it['price']:,.2f}) [{', '.join(it.get('tags', []))}]"


def list_items(items, only=None):
    by_cat = defaultdict(list)
    for item in items.values():
        by_cat[item.get("category", "unknown")].append(item)
    for cat, entries in by_cat.items():
        if only and cat != only:
            continue
        print(f"\n=== {cat.upper()} ({len(entries)} items) ===")
        for it in entries:
            flags = ("" if it.get("verified_at") else " [not audited]") + (" [cutout]" if it.get("cutout") else "")
            print(f"  {it['id']:<16} | ${it['price']:>13,.2f} | {it['title']}{flags}")


# ---------- Cutouts ----------

def cutout_missing(it: dict, retry_failed: bool) -> bool:
    from cutouts import CUTOUT_CATEGORIES
    if it["category"] not in CUTOUT_CATEGORIES or it.get("full_photo") or (it.get("cutout") is False and not retry_failed):
        return False
    return not (it.get("cutout") and (store.SITE / it["image"]).exists())


def fix_cutouts(items, only_id=None, retry_failed=False):
    """Rebuild missing cutouts, or redo a single one. Photos that already failed are only retried on request."""
    from cutouts import CUTOUT_CATEGORIES, make_cutout
    if only_id and items[only_id]["category"] not in CUTOUT_CATEGORIES:
        sys.exit(f"{only_id} is a {items[only_id]['category']} item, which keeps its full photo.")
    if only_id and items[only_id].get("full_photo"):
        sys.exit(f"{only_id} is a flat artwork, which keeps its full photo.")
    todo = [items[only_id]] if only_id else [it for it in items.values() if cutout_missing(it, retry_failed)]

    def work(it):
        raw = it.get("raw_image") or it["image"]
        photo = Image.open(store.SITE / raw)
        photo = photo.convert("RGBA" if "A" in photo.getbands() else "RGB")
        return raw, *make_cutout(photo, it["title"])

    def done(it, result):
        raw, cut, why = result
        with store.LOCK:
            if cut is not None:
                store.write_cutout(it, cut, raw)
                RESULTS["cutouts"].append(it["id"])
                log(f"cutout   {it['id']} · {it['title']}")
            else:
                if not only_id:
                    it.update(image=raw, cutout=False)  # show the plain photo rather than a broken link
                RESULTS["cutouts failed"].append(it["id"])
                log(f"no cutout {it['id']} · {it['title']}: {why}")
            store.save(items)

    run_parallel(todo, work, done)


# ---------- Gathering ----------

def run_parallel(todo, work, done, workers=3):
    """Run `work` on each entry; stop everything on a FatalError, report other errors and carry on."""
    with ThreadPoolExecutor(workers) as pool:
        futures = {pool.submit(work, x): x for x in todo}
        try:
            for f in as_completed(futures):
                try:
                    result = f.result()
                except FatalError:
                    raise
                except Exception as e:
                    RESULTS["errors"].append(f"{type(e).__name__}: {str(e)[:200]}")
                    log(f"error    {RESULTS['errors'][-1]}")
                    continue
                done(futures[f], result)
        except BaseException:
            pool.shutdown(wait=False, cancel_futures=True)
            raise


def gather(items, wanted: dict[str, int], dry_run=False, on_added=None, workers=3, rounds=3, extra=None):
    """Research until each category has its wanted number of new items, or all rounds have run. `extra` fields go on every new item."""
    from researcher import research, take_ideas
    need = dict(wanted)
    pool = dict(items) if dry_run else items

    def work(job):
        return research(*job, pool)

    def done(job, out):
        cat, idea = job
        if out.item is None:
            RESULTS["rejected"].append(f"{cat}: {idea.idea} - {out.reason}")
            log(f"rejected [{cat}] {idea.idea}: {out.reason}")
            return
        with store.LOCK:
            it = out.item
            if it["id"] in pool or need[cat] <= 0:
                log(f"skipped  [{cat}] {it['title']}: not needed or found twice")
                return
            it.update(extra or {})
            if not dry_run:
                store.write_images(it, out.photo, out.cutout)
            pool[it["id"]] = it
            need[cat] -= 1
            if not dry_run:
                store.save(items)
            RESULTS["added"].append(it["id"])
            log(f"{'found' if dry_run else 'added':<8} [{cat}] {it['id']} · {describe(it)}\n         {it['url']}")
            if on_added:
                on_added(it)

    for _ in range(rounds):
        left = {c: n for c, n in need.items() if n > 0}
        if not left:
            break
        run_parallel(take_ideas(left, pool), work, done, workers)
    for cat, n in need.items():
        if n > 0:
            RESULTS["short"].append(f"{cat}: {n} fewer than asked")


def counts(items) -> dict[str, int]:
    """Items per category, leaving out ones waiting for their daily set to be complete."""
    return {c: sum(it["category"] == c and it.get("set") != "waiting" for it in items.values()) for c in store.CATEGORIES}


def even_plan(items, extra: int) -> dict[str, int]:
    """New items per category so that all end up equal, `extra` above the fullest one today."""
    have = counts(items)
    return {c: max(have.values()) + extra - n for c, n in have.items()}


def warn_if_uneven(items):
    have = counts(items)
    if len(set(have.values())) > 1:
        log(f"UNEVEN   {', '.join(f'{c} {n}' for c, n in have.items())}. Run with --count 0 to even them out.")


def keep_set(old, new):
    """A new version of an item, or its replacement, stays in the same daily set."""
    if old.get("set"):
        new["set"] = old["set"]


def replace(items, item_id, workers=3):
    """Gather a new item in the same category, then delete the old one."""
    def swap(new):
        keep_set(items[item_id], new)
        old = store.delete(items, item_id)
        RESULTS["replaced"].append(f"{item_id} -> {new['id']}")
        log(f"replaced {item_id} ({old['title']}) with {new['id']}")
    gather(items, {items[item_id]["category"]: 1}, on_added=swap, workers=workers)


def audit(items, limit=None, only=None, workers=3):
    from researcher import audit as audit_item
    todo = [it for it in items.values() if not it.get("verified_at") and (not only or it["category"] == only)]
    if limit and not only:  # spread a small sample across categories
        rank = defaultdict(int)
        order = {}
        for it in todo:
            order[it["id"]] = rank[it["category"]]
            rank[it["category"]] += 1
        todo.sort(key=lambda it: order[it["id"]])
    todo = todo[:limit]
    log(f"Auditing {len(todo)} item(s)")
    doomed = []

    def done(old, out):
        if out.item is None:
            doomed.append(old["id"])
            log(f"replace  {old['id']} · {old['title']}: {out.reason}")
            return
        changed = [k for k in ("title", "tags", "price", "url") if out.item[k] != old.get(k)]
        with store.LOCK:
            new = out.item
            keep_set(old, new)
            store.write_images(new, out.photo, out.cutout)
            items[new["id"]] = new
            store.save(items)
            RESULTS["verified"].append(new["id"])
            log(f"verified {new['id']} · {describe(old)}\n      -> {describe(new)}; changed: {', '.join(changed) or 'nothing'}")

    run_parallel(todo, lambda it: audit_item(it, items), done, workers)

    waiting = defaultdict(list)
    for item_id in doomed:
        waiting[items[item_id]["category"]].append(item_id)

    def swap(new):
        old_id = waiting[new["category"]].pop()
        keep_set(items[old_id], new)
        old = store.delete(items, old_id)
        RESULTS["replaced"].append(f"{old_id} -> {new['id']}")
        log(f"replaced {old_id} ({old['title']})")

    if doomed:
        gather(items, {c: len(v) for c, v in waiting.items()}, on_added=swap, workers=workers)


def summary(started):
    print(f"\n--- Finished in {(time.time() - started) / 60:.1f} min ---")
    for key, rows in RESULTS.items():
        print(f"{key}: {len(rows)}")
        if key in ("rejected", "errors", "short", "cutouts failed"):
            for row in rows:
                print(f"  - {row}")
    if USAGE:
        print(f"Gemini: {USAGE['gemini_calls']} requests, {USAGE['input_tokens']:,} input + {USAGE['output_tokens']:,} "
              f"output tokens; Tavily: {USAGE['tavily_credits']} credits; Serper: {USAGE['serper_searches']} searches")


def main():
    ap = argparse.ArgumentParser(description="Gather and maintain TAG'D items. With no options, adds one finished item per category.")
    ap.add_argument("--add", "--count", dest="count", type=int, default=1, 
                    help="new items per category (default 1); categories that are behind also catch up, so 0 only evens them out")
    ap.add_argument("--only", choices=store.CATEGORIES, help="limit adding, --audit or --list to one category")
    ap.add_argument("--dry-run", action="store_true", help="research items without saving anything")
    ap.add_argument("--workers", type=int, default=3, help="items researched at the same time (default 3)")
    ap.add_argument("--limit", type=int, help="with --audit, how many items to check")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--audit", action="store_true", help="verify and repair existing items; resumes where it stopped")
    mode.add_argument("--fix-cutouts", nargs="?", const="", metavar="ITEM_ID", help="rebuild missing cutouts, or redo one")
    mode.add_argument("--replace", metavar="ITEM_ID", help="find a new item, then remove this one")
    mode.add_argument("--delete", metavar="ITEM_ID", help="delete one item and its images")
    mode.add_argument("--list", action="store_true", help="list saved items")
    a = ap.parse_args()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")

    items = store.load()
    for item_id in (a.fix_cutouts, a.replace, a.delete):
        if item_id and item_id not in items:
            sys.exit(f"No item with id '{item_id}'")

    if a.list:
        return list_items(items, a.only)
    if a.delete:
        if items[a.delete].get("set"):
            sys.exit(f"{a.delete} belongs to the daily set of {items[a.delete]['set']}, which must stay complete. Use --replace {a.delete} instead.")
        print(f"Deleted {a.delete} ({store.delete(items, a.delete)['title']})")
        return warn_if_uneven(items)

    started, code = time.time(), 0
    try:
        if a.fix_cutouts is not None:
            fix_cutouts(items, a.fix_cutouts or None, retry_failed=True)
        elif a.audit:
            audit(items, a.limit, a.only, a.workers)
        else:
            if not a.dry_run:
                log(rates.refresh())
                fix_cutouts(items)
            if a.replace:
                replace(items, a.replace, a.workers)
            else:
                gather(items, {a.only: a.count} if a.only else even_plan(items, a.count), a.dry_run, workers=a.workers)
    except FatalError as e:
        print(f"\nStopped: {e}\nEverything finished so far is saved.", file=sys.stderr)
        code = 1
    finally:
        summary(started)
        warn_if_uneven(items)
    return code


if __name__ == "__main__":
    sys.exit(main())
