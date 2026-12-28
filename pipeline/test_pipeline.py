"""Offline checks for the submission rules. Run: python -m unittest discover pipeline"""
import sys
import contextlib
import io
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from PIL import Image

import build_puzzles
import daily
import llm
import rates
import store

from cutouts import drop_specks, has_transparent_background, measure, trim
from researcher import Submission, check, check_photo, clean_tag, make_id
from tools import Session, find_prices, is_index_page, is_single_listing, page_key, safe_get, same_address

URL = "https://www.shop.com/p/1?utm_source=x"


def session(url=URL, text="Now $4.99"):
    s = Session()
    s._saw(url, text)
    return s


def food(**kw):
    return Submission(**{"title": "Acme Corn Flakes", "tags": ["340 g"], "price": 4.99, "source_url": URL, **kw})


class Checks(unittest.TestCase):
    def problems(self, cat, sub, ses=None, pool=None, own=None):
        return " | ".join(check(cat, sub, ses or session(), pool or {}, own))

    def test_valid(self):
        self.assertEqual(self.problems("food", food()), "")

    def test_invented_price(self):
        self.assertIn("was not found", self.problems("food", food(price=5.49)))

    def test_unseen_source(self):
        self.assertIn("not opened", self.problems("food", food(source_url="https://other.com/x")))

    def test_shop_index_pages(self):
        for u in ("https://a.com/collections/hasselblad", "https://a.com/search?q=x", "https://a.com/collections/hermes-birkin-30/"):
            self.assertTrue(is_index_page(u), u)
        for u in ("https://a.com/collections/cameras/products/500cm", "https://www.walmart.com/ip/x/682616476", URL, "https://a.com/c/item-12345"):
            self.assertFalse(is_index_page(u), u)
        self.assertIn("many products", self.problems("food", food(source_url="https://a.com/collections/cereal")))

    def test_missing_size(self):
        self.assertIn("size tag", self.problems("food", food(tags=["Organic"])))

    def test_duplicate(self):
        pool = {"op-1": {"title": "ACME Corn-Flakes", "category": "food"}}
        self.assertIn("already in the game", self.problems("food", food(), pool=pool))
        self.assertEqual(self.problems("food", food(), pool=pool, own="op-1"), "")

    def test_property(self):
        ses = session(text="$250,000")
        good = food(title="Ranch Home - Boise, ID", tags=["3 Bed", "2 Bath", "1,400 sq ft"], price=250000)
        self.assertEqual(self.problems("property", good, ses), "")
        good.tags = ["6 Bed", "3 Bath", "120 sq ft"]
        self.assertIn("not plausible", self.problems("property", good, ses))

    def test_cars(self):
        ses = session(text="$18,000")
        car = food(title="Honda Civic", tags=["2019", "42,500 mi"], price=18000)
        self.assertEqual(self.problems("cars", car, ses), "")
        car.title, car.tags = "2019 Honda Civic", ["LX"]
        out = self.problems("cars", car, ses)
        for part in ("model year", "mileage", "not the title"):
            self.assertIn(part, out)

    def test_pages_of_many_listings(self):
        many = "https://www.cargurus.com/Cars/l-Used-2015-Chevrolet-Corvette-c24340"
        car = food(title="Chevrolet Corvette", tags=["2014", "1,924 mi"], price=49702, source_url=many)
        self.assertIn("many listings", self.problems("cars", car, session(many, "$49,702")))
        self.assertTrue(is_single_listing("https://bringatrailer.com/listing/1995-honda-civic-8/"))
        self.assertTrue(is_single_listing("https://some-dealer.com/inventory/123"))

    def test_photos(self):
        ses = session()
        ses.photos = {"big": Image.new("RGB", (900, 700)), "small": Image.new("RGB", (300, 300))}
        self.assertIn("not viewed", check_photo("food", "nope", food(), ses))
        self.assertIn("only 300x300", check_photo("food", "small", food(), ses))
        self.assertEqual(check_photo("food", "big", food(), ses), "")
        self.assertIn("not from source_url", check_photo("cars", "big", food(), ses))
        ses.image_pages["big"] = {page_key(URL)}
        self.assertEqual(check_photo("cars", "big", food(), ses), "")


class Helpers(unittest.TestCase):
    def test_prices(self):
        self.assertEqual(find_prices('$1,299.00 or $4.5 "price":"12.99" USD 80'), {1299.0, 4.5, 12.99, 80.0})
        self.assertEqual(find_prices("$1.25M and $475K"), {1250000.0, 475000.0})
        self.assertEqual(find_prices("$250000"), {250000.0})

    def test_estimates_are_not_prices(self):
        self.assertEqual(find_prices("Zestimate: $273,587. Rent $1,900. Est. payment $1,700/mo"), set())
        self.assertEqual(find_prices("Listed for $280,000 | Zestimate $273,587"), {280000.0})
        self.assertEqual(find_prices("Civic DX Bid to USD $16,000 on 6/5/24. Current Bid: $900"), set())
        self.assertEqual(find_prices("Sold for USD $16,000 on 6/5/24"), {16000.0})

    def test_same_address(self):
        url = "https://www.zillow.com/homedetails/788-N-Mar-Vista-Ave-Pasadena-CA-91104/123_zpid/"
        self.assertTrue(same_address("788 N Mar Vista Ave, Pasadena, CA 91104", url))
        self.assertFalse(same_address("790 N Mar Vista Ave, Pasadena, CA 91104", url))
        self.assertFalse(same_address("Pasadena homes for sale", url))

    def test_tags(self):
        self.assertEqual(clean_tag("12 oz", True), "340 g")
        self.assertEqual(clean_tag("1.5 L", True), "1,500 mL")
        self.assertEqual(clean_tag("1 oz", False), "1 oz")

    def test_page_key_and_id(self):
        self.assertEqual(page_key(URL), page_key("http://shop.com/p/1/"))
        self.assertNotEqual(make_id("cars", "A", "https://a.com/1"), make_id("cars", "A", "https://a.com/2"))

    def test_private_addresses_blocked(self):
        for url in ("http://127.0.0.1/", "http://192.168.1.1/", "file:///c:/x", "http://localhost:8000/"):
            with self.assertRaises(ValueError):
                safe_get(url)

    def test_cutout_measures(self):
        cut = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
        self.assertIsNotNone(measure(cut)[0])
        cut.paste((200, 0, 0, 255), (50, 50, 150, 150))
        cut.paste((200, 0, 0, 255), (5, 5, 8, 8))
        self.assertTrue(has_transparent_background(cut))
        cut = drop_specks(cut)
        self.assertEqual(cut.getpixel((6, 6))[3], 0)
        self.assertEqual(measure(cut), (None, []))
        self.assertEqual(trim(cut).size, (128, 128))


class Pool(unittest.TestCase):
    def test_categories_end_up_equal(self):
        items = {f"{c}{n}": {"category": c} for c in store.CATEGORIES for n in range(3 if c == "cars" else 4)}
        plan = build_puzzles.even_plan(items, 0)
        self.assertEqual(plan, {c: int(c == "cars") for c in store.CATEGORIES})
        self.assertEqual(build_puzzles.even_plan(items, 2)["cars"], 3)

    def test_object_on_white_is_not_a_flat_artwork(self):
        import cutouts
        book = Image.new("RGB", (100, 100), "white")
        book.paste("green", (30, 10, 70, 90))
        self.assertTrue(cutouts.on_white_backdrop(book))
        self.assertFalse(cutouts.on_white_backdrop(Image.new("RGB", (100, 100), (238, 230, 215))))

    def test_product_cropped_by_the_photo_is_refused(self):
        import cutouts
        cropped = Image.new("RGBA", (100, 100))
        cropped.paste((90, 60, 20, 255), (40, 0, 60, 90))
        self.assertIn("top", cutouts.measure(cropped)[0])
        tight = Image.new("RGBA", (100, 100))
        tight.paste((90, 60, 20, 255), (0, 0, 100, 100))
        self.assertIsNone(cutouts.measure(tight)[0])
        whole = Image.new("RGBA", (100, 100))
        whole.paste((90, 60, 20, 255), (20, 10, 80, 90))
        self.assertIsNone(cutouts.measure(whole)[0])

    def test_flat_artwork_keeps_its_photo(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.multiple(
                store, SITE=Path(d), IMG=Path(d) / "data/img", CUTOUTS=Path(d) / "images/cutouts"):
            it = {"id": "auc-x", "category": "auction", "full_photo": True}
            store.write_images(it, Image.new("RGB", (20, 20), "red"))
            self.assertEqual((it["image"], it["cutout"]), ("data/img/auc-x.jpg", False))
            self.assertFalse(build_puzzles.cutout_missing(it, True))
            before = store.image_version(it)
            store.write_images(it, Image.new("RGB", (20, 20), "blue"))
            self.assertNotEqual(before, store.image_version(it))


class Rates(unittest.TestCase):
    def test_failed_download_keeps_the_old_file(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "rates.json"
            with mock.patch.object(rates, "RATES_PATH", path), mock.patch.object(rates.requests, "get") as get:
                get.return_value.json.return_value = {"date": "2026-12-24", "rates": {c: 2 for c in rates.CURRENCIES}}
                self.assertIn("updated to 2026-12-24", rates.refresh())
                good = path.read_text()
                get.return_value.json.return_value = {"date": "2026-12-25", "rates": {"CAD": 1.4}}
                self.assertIn("not updated", rates.refresh())
                get.side_effect = rates.requests.ConnectionError("offline")
                self.assertIn("not updated", rates.refresh())
                self.assertEqual(path.read_text(), good)


class _ApiError(Exception):
    def __init__(self, code, text, wait=None):
        super().__init__(text)
        self.status_code, self.headers = code, {"retry-after": wait} if wait else {}


class Quota(unittest.TestCase):
    def run_with(self, *replies):
        create = mock.Mock(side_effect=replies)
        client = mock.Mock(interactions=mock.Mock(create=create))
        with mock.patch.object(llm, "_client", lambda: client), mock.patch.object(llm.time, "sleep") as sleep, \
                contextlib.redirect_stdout(io.StringIO()):
            try:
                return llm._create("m", input="x"), create.call_count, sleep.call_count
            except Exception as e:
                return e, create.call_count, sleep.call_count

    def test_daily_quota_stops_at_once(self):
        err, calls, sleeps = self.run_with(_ApiError(429, "limit: 20 requests per day", "498"))
        self.assertIsInstance(err, llm.QuotaSpent)
        self.assertEqual((calls, sleeps), (1, 0))

    def test_library_does_not_retry_by_itself(self):
        with mock.patch.object(llm, "_CLIENT", None), mock.patch.dict(llm.os.environ, {"GEMINI_API_KEY": "x"}):
            self.assertEqual(llm._client().interactions.sdk_configuration.retry_config.max_retries, 0)

    def test_busy_server_is_retried(self):
        ok = mock.Mock(usage=None)
        result, calls, sleeps = self.run_with(_ApiError(503, "busy", "30"), _ApiError(429, "per minute", "20"), ok)
        self.assertIs(result, ok)
        self.assertEqual((calls, sleeps), (3, 2))

    def test_next_free_model_takes_over(self):
        used = []

        def work(name):
            used.append(name)
            if len(used) == 1:
                raise llm.QuotaSpent("per day")
            return "ok"

        with mock.patch.object(llm, "_SPENT", set()), mock.patch.object(llm, "models", lambda: ["a", "b"]), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(llm._with_fallback(work), "ok")
            llm._SPENT.add("b")
            with self.assertRaises(llm.FatalError):
                llm._with_fallback(work)
        self.assertEqual(used, ["a", "b"])

    def test_bad_request_is_not_retried(self):
        err, calls, _ = self.run_with(_ApiError(400, "bad schema"))
        self.assertIsInstance(err, _ApiError)
        self.assertEqual(calls, 1)



class DailySets(unittest.TestCase):
    """Runs against a temporary site folder with a made-up researcher that can fail."""
    NOW = daily.datetime.datetime(2026, 12, 26, 9, tzinfo=daily.datetime.timezone.utc)

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        site = Path(tmp.name)
        self.n = 0
        self.broken = set()   # categories that fail
        self.fatal_after = None
        patches = [mock.patch.object(store, k, v) for k, v in {
            "SITE": site, "DATA": site / "data", "IMG": site / "data" / "img", "CUTOUTS": site / "images" / "cutouts",
            "ITEMS_PATH": site / "data" / "items.json"}.items()]
        patches += [mock.patch("researcher.research", self.research), mock.patch("researcher.take_ideas", lambda left, pool: [(c, mock.Mock(idea="x")) for c in left]),
                    mock.patch.object(daily, "utc_now", lambda: self.NOW)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def research(self, cat, idea, pool):
        from researcher import Outcome
        with store.LOCK:
            self.n += 1
            n = self.n
        if self.fatal_after is not None and n > self.fatal_after:
            raise llm.FatalError("quota")
        if cat in self.broken:
            return Outcome(reason="nothing found")
        return Outcome(item={"id": f"{cat}-{n}", "title": f"Thing {n}", "tags": ["a"], "price": 5.0, "category": cat, "url": None},
                       photo=Image.new("RGB", (20, 20)))

    def prepare(self, **kw):
        items = store.load()
        with contextlib.redirect_stdout(io.StringIO()):
            try:
                daily.prepare(items, workers=1, **kw)
            except llm.FatalError:
                pass
        saved = store.load()
        self.assertEqual(daily.problems(saved), [])
        return saved

    def dates(self, items):
        return sorted(d for d in daily.sets(items) if d != daily.WAITING)

    def test_complete_sets_on_consecutive_dates(self):
        items = self.prepare(ahead=5, per_run=9, start="2026-12-27")
        self.assertEqual(self.dates(items), [f"2026-12-{d}" for d in (27, 28, 29, 30, 31)])
        self.assertEqual(len(items), 25)
        before = self.n
        self.prepare(ahead=5)
        self.assertEqual(self.n, before)  # nothing to do

    def test_one_missing_item_holds_the_set_back(self):
        self.broken = {"cars"}
        items = self.prepare()
        self.assertEqual((self.dates(items), len(items)), ([], 4))
        self.broken, before = set(), self.n
        items = self.prepare(per_run=1)
        self.assertEqual((self.dates(items), len(items), self.n - before), (["2026-12-27"], 5, 1))  # only the car was looked for

    def test_quota_running_out_keeps_what_is_finished(self):
        self.fatal_after = 3
        items = self.prepare()
        self.assertEqual((self.dates(items), len(items)), ([], 3))
        self.fatal_after = None
        self.assertEqual(self.dates(self.prepare(per_run=1)), ["2026-12-27"])

    def test_damaged_waiting_item_is_replaced(self):
        self.broken = {"cars"}
        items = self.prepare()
        food = next(i for i in items.values() if i["category"] == "food")
        (store.SITE / food["image"]).write_bytes(b"broken")
        self.broken = set()
        with contextlib.redirect_stdout(io.StringIO()):
            daily.prepare(store.load(), workers=1, per_run=1)
        self.assertEqual(self.dates(store.load()), [])
        self.assertEqual(self.dates(self.prepare(per_run=1)), ["2026-12-27"])

    def test_dates_never_begin_in_the_past(self):
        late = daily.datetime.datetime(2026, 12, 26, 11, tzinfo=daily.datetime.timezone.utc)  # already the 27th in Kiribati
        self.assertEqual(daily.next_date({}, late), "2026-12-28")
        self.assertEqual(daily.next_date({"a": {"set": "2026-12-28"}}, late), "2026-12-29")

    def test_a_run_that_adds_nothing_counts_as_failed(self):
        import rates
        from llm import FatalError
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["daily.py"]), mock.patch.object(rates, "refresh", return_value=""), \
                mock.patch.object(daily, "searches_left", return_value=9999), mock.patch.object(daily, "ALARM", 0), \
                mock.patch.object(daily, "prepare", side_effect=FatalError("KEY is missing")), contextlib.redirect_stdout(out):
            self.assertEqual(daily.main(), 1)
        self.assertIn("::error::", out.getvalue())
        self.assertIn("KEY is missing", out.getvalue())

    def test_a_gap_does_not_cause_extra_sets(self):
        late = daily.datetime.datetime(2026, 12, 26, 11, tzinfo=daily.datetime.timezone.utc)
        with mock.patch.object(daily, "utc_now", lambda: late):  # the 27th can't be filled any more
            items = self.prepare(ahead=3, per_run=9)
            self.assertEqual(self.dates(items), ["2026-12-28", "2026-12-29", "2026-12-30"])
            before = self.n
            self.prepare(ahead=3, per_run=9)
            self.assertEqual(self.n, before)

    def test_incomplete_set_is_refused(self):
        items = self.prepare(per_run=1)
        items.pop(next(iter(items)))
        self.assertIn("4 items", " ".join(daily.problems(items)))

    def test_replacement_stays_in_its_set(self):
        items = self.prepare(per_run=1)
        with contextlib.redirect_stdout(io.StringIO()):
            build_puzzles.replace(items, next(iter(items)), workers=1)
        self.assertEqual(daily.problems(store.load()), [])
        self.assertEqual(self.dates(store.load()), ["2026-12-27"])


if __name__ == "__main__":
    unittest.main()
