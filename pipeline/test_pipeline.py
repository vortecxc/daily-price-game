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

    def test_foreign_shop_page(self):
        url = "https://shop.com/en-ca/products/soup"
        ses = session()
        ses.prices[page_key(url)] = {4.98}
        self.assertIn("outside the US", " ".join(check("food", food(source_url=url), ses, {})))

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

    def test_same_car_model_in_another_set(self):
        url = "https://bringatrailer.com/listing/a/"
        s = Submission("Toyota Tacoma", ["2015", "9,000 mi"], 4.99, url)
        pool = {"car-1": {"category": "cars", "title": "Toyota Tacoma", "url": "https://bringatrailer.com/listing/b/"}}
        self.assertNotIn("another model", " ".join(check("cars", s, session(url), pool)))
        pool["car-1"]["set"] = "2026-12-31"
        self.assertIn("another model", " ".join(check("cars", s, session(url), pool)))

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
        self.assertEqual(check_photo("property", "big", food(), ses), "")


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


class Tavily(unittest.TestCase):
    ZILLOW = "https://www.zillow.com/homedetails/1-Elm-St-Troy-OH-45373/1_zpid/"

    def setUp(self):
        import tools
        self.tools = tools
        for p in (mock.patch.object(tools, "_tavily_out", False), mock.patch.dict("os.environ", {"TAVILY_API_KEY": "k", "SERPER_API_KEY": "s"})):
            p.start()
            self.addCleanup(p.stop)

    def reply(self, status=200, **data):
        return mock.Mock(status_code=status, text="limit", json=lambda: data, raise_for_status=lambda: None)

    def test_foreign_shops_are_skipped(self):
        for url in ("https://pricespy.co.nz/p", "https://www.kiehls.com.mx/", "https://www.shop.com/en-ca/p", "https://bringatrailer.com/es/listing/x", "https://www.shop.com/au/p/1"):
            self.assertTrue(self.tools.is_foreign(url), url)
        for url in (self.ZILLOW, "https://www.klarna.com/us/shopping/pl/1", "https://www.sothebys.com/en/buy/x"):
            self.assertFalse(self.tools.is_foreign(url), url)

    def test_full_size_photos(self):
        big = "https://photos.zillowstatic.com/fp/03c5-cc_ft_1536.jpg"
        for end in ("p_e.jpg", "p_d.webp", "cc_ft_768.webp", "cc_ft_1536.jpg", "uncropped_scaled_within_1536_1152.jpg"):
            self.assertEqual(self.tools.larger(f"https://photos.zillowstatic.com/fp/03c5-{end}"), big)
        self.assertEqual(self.tools.larger("https://m.media-amazon.com/images/I/71h._AC_UF894,1000_QL80_.jpg"), "https://m.media-amazon.com/images/I/71h.jpg")
        self.assertEqual(self.tools.larger("https://x.com/cdn/shop/a.jpg?v=1&width=200"), "https://x.com/cdn/shop/a.jpg?v=1")

    def test_estimate_of_an_off_market_home_is_no_price(self):
        s = Session()
        s._keep(self.ZILLOW, "Details: $210,400 | 3 beds Description: 1 Elm St Off market | Zestimate: $210,400", [])
        self.assertEqual(s.prices[page_key(self.ZILLOW)], set())
        s._keep(self.ZILLOW, "Details: $239,000 | 4 beds Description: 1 Elm St Active", ["https://photos.zillowstatic.com/fp/a-p_e.jpg"])
        self.assertEqual(s.prices[page_key(self.ZILLOW)], {239000.0})

    def test_serper_takes_over_when_credits_are_gone(self):
        with mock.patch.object(self.tools.requests, "post", return_value=self.reply(432)) as post, \
                mock.patch.object(self.tools, "serper", return_value={"organic": [{"title": "t", "link": "https://a.com/x", "snippet": "$5.00"}]}) as old, \
                contextlib.redirect_stdout(io.StringIO()):
            s = Session()
            self.assertIn("a.com", s.search_web("q")[0]["text"])
            s.search_web("q")
        self.assertEqual((post.call_count, old.call_count), (1, 2))  # Tavily isn't asked again

    def test_blocked_page_is_read_through_tavily(self):
        s = Session()
        result = self.reply(results=[{"url": URL, "raw_content": "Soup now $4.99 " * 40, "images": []}], usage={"credits": 1})
        with mock.patch.object(s, "_read_direct", side_effect=ValueError("site answered HTTP 403")), \
                mock.patch.object(self.tools.requests, "post", return_value=result):
            self.assertIn("$4.99", s._read_page(URL)["text"])
        self.assertEqual(s.prices[page_key(URL)], {4.99})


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

    def test_cars_need_a_real_background(self):
        import cutouts
        import numpy as np
        import researcher
        import verify
        studio = Image.new("RGB", (1200, 800), (238, 238, 240))
        studio.paste((20, 80, 200), (250, 250, 950, 600))
        noise = np.random.default_rng(1).integers(60, 200, (800, 1200, 3), dtype=np.uint8)
        street = Image.fromarray(np.repeat(np.repeat(noise[::8, ::8], 8, 0), 8, 1))
        street.paste((120, 170, 230), (0, 0, 1200, 300))  # a clear blue sky is not a backdrop
        self.assertTrue(cutouts.plain_backdrop(studio))
        self.assertFalse(cutouts.plain_backdrop(street))
        session = mock.Mock(photos={"u": studio}, image_pages={"u": {researcher.page_key("https://x.com/a")}})
        s = mock.Mock(source_url="https://x.com/a")
        self.assertIn("backdrop", researcher.check_photo("cars", "u", s, session))
        self.assertEqual(researcher.check_photo("property", "u", s, session), "")
        self.assertIn("backdrop", verify.photo_problem({"category": "cars"}, studio, studio))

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


class FinalCheck(unittest.TestCase):
    ITEM = {"id": "x", "category": "food", "title": "Acme Organic Tomato Soup", "tags": ["300 g", "Organic"], "price": 4.0, "url": None}

    def run_verify(self, item=None, photo="", page=None, **facts):
        import verify
        f = dict(seen_in_photo="soup", photo_matches=True, title_accurate=True, wrong_tags=[], other_price_quote="",
                 short_title="", problem="") | facts
        with tempfile.TemporaryDirectory() as d, mock.patch.object(store, "SITE", Path(d)), \
                mock.patch.object(verify, "ask_facts", return_value=verify.Facts(**f)), \
                mock.patch.object(verify, "_page", return_value=page or ("Net weight 500 g. Regular price $9.00", "", set())), \
                mock.patch.object(verify, "photo_problem", return_value=photo):
            Image.new("RGB", (20, 20)).save(Path(d) / "a.jpg")
            return verify.verify({**self.ITEM, **(item or {}), "image": "a.jpg"})

    def test_good_item_passes(self):
        changes, why = self.run_verify()
        self.assertEqual((changes["title"], changes["tags"], why), ("Acme Organic Tomato Soup", ["300 g"], ""))

    def test_title_only_ever_loses_words(self):
        import verify
        self.assertEqual(self.run_verify(short_title="Acme Tomato Soup")[0]["title"], "Acme Tomato Soup")
        self.assertEqual(self.run_verify(short_title="Acme Best Soup")[0]["title"], "Acme Organic Tomato Soup")
        self.assertEqual(verify.shorter("Greek Revival Home - Natchez, MS", "Greek Revival - Natchez, MS"), "Greek Revival - Natchez, MS")

    def test_objections_need_proof(self):
        import verify
        def ok(tag, words, where="page", page="54k Miles Shown. Net wt 14.1 oz. 12,000 miles on the engine"):
            return verify.proven(verify.WrongTag(tag=tag, seen_on=where, exact_words=words, right_value=""), page)
        self.assertFalse(ok("54,000 mi", ""))
        self.assertFalse(ok("54,000 mi", "54k Miles Shown"))
        self.assertFalse(ok("54,000 mi", "61k Miles Shown"))  # not on the page
        self.assertTrue(ok("30,000 mi", "54k Miles Shown"))
        self.assertFalse(ok("3 Bath", "54"))  # too little to prove anything
        self.assertFalse(ok("400 g", "14.1 OZ", "photo"))
        self.assertTrue(ok("20 g", "NET WT 8 g", "photo"))
        self.assertFalse(ok("473 mL", "16 FL OZ", "photo"))
        self.assertTrue(ok("Automatic", "Four-speed manual", "photo"))

    def test_photo_needs_two_refusals(self):
        import verify
        from cutouts import Verdict
        no, yes = Verdict(acceptable=False, problem="logo"), Verdict(acceptable=True, problem="")
        self.assertEqual(verify._refused_twice(mock.Mock(side_effect=[no, yes])), "")
        self.assertEqual(verify._refused_twice(mock.Mock(side_effect=[no, no])), "logo")

    def test_mileage_comes_from_the_page(self):
        import verify
        def fix(tag, page):
            return verify.mileage_fix(["2022", tag, "Manual"], page)
        listing = "Mileage 35,100 Transmission Manual. January 2025 (30,612 miles): oil changed. 2017 GT-R 28k Miles"
        self.assertEqual(fix("31,000 mi", listing), (["2022", "35,100 mi", "Manual"], ""))
        self.assertEqual(fix("31,000 mi", "The odometer shows 35k miles")[0][1], "35,000 mi")
        self.assertEqual(fix("900 mi", '"mileageFromOdometer": {"@type": "QuantitativeValue", "value": "130", "unitCode": "SMI"}')[0][1], "130 mi")
        self.assertIn("doesn't say", fix("31,000 mi", "Mileage: 35,100 ... Odometer: 52,000")[1])
        self.assertIn("unknown", fix("7,000 mi", "The odometer indicates 7k miles. Total mileage is unknown.")[1])
        for tag, page in (("35,000 mi", listing),                                        # rounded
                          ("54,000 mi", "54k Miles Shown"),
                          ("7,000 mi", "odometer shows 12k kilometers (~7k miles)"),
                          ("32,000 mi", "odometer shows 10k miles and has rolled over; 22k miles have been added"),
                          ("31,000 mi", "Mileage: 56,000 km"),
                          ("31,000 mi", '"mileageFromOdometer": {"value": "56000", "unitCode": "KMT"}'),
                          ("31,000 mi", "Mileage: 0 - 180,000 miles. 12,000 miles since the engine rebuild"),
                          ("31,000 mi", ""), ("New", listing)):
            self.assertEqual(fix(tag, page), (["2022", tag, "Manual"], ""), page)

    def test_price_comes_from_the_page(self):
        import verify
        def fix(price, page):
            return verify.price_fix(price, page, find_prices(page), 1, 60)
        shop = "Current price is USD$4.96 41.3 c/oz. Similar: other chips, current price $11.68"
        self.assertEqual(fix(4.68, shop), (4.96, ""))
        self.assertEqual(fix(4.96, shop), (4.96, ""))
        self.assertEqual(fix(5.99, '"offers": {"price": "6.49"}'), (6.49, ""))
        self.assertIn("isn't on its page", fix(9.99, "Current price is $4.96")[1])            # too far off: another size
        self.assertIn("isn't on its page", fix(5.2, "Current price is $4.96, was $6.99")[1])  # a sale
        self.assertIn("isn't on its page", fix(5.2, '"price": 4.96 "price": 5.50')[1])        # two sizes
        self.assertEqual(fix(8.99, "Choose a store to see prices. $25 off your first order"), (8.99, ""))
        self.assertEqual(fix(8.99, ""), (8.99, ""))
        self.assertEqual(fix(5.99, '"priceCurrency": "CAD", "price": "6.49"'), (5.99, ""))
        self.assertEqual(fix(5.99, '"priceCurrency": "USD", "price": "6.49"'), (6.49, ""))

    def test_page_facts_are_applied(self):
        page = ("shown to the model", "Current price is $4.50", {4.5})
        self.assertEqual(self.run_verify(page=page)[0]["price"], 4.5)
        self.assertIn("isn't on", self.run_verify(page=("x", "Current price is $9.00", {9.0}))[1])
        car = {"category": "cars", "title": "Honda Civic Si", "tags": ["2022", "31,000 mi"], "price": 23800.0}
        changes, why = self.run_verify(item=car, page=("x", "Mileage 35,100", {23800.0}))
        self.assertEqual((changes["tags"], changes["price"], why), (["2022", "35,100 mi"], 23800.0, ""))

    def test_sold_homes_get_their_sale_price(self):
        import datetime
        import verify
        home = {"category": "property", "title": "Farmhouse - St. Paul, MN", "tags": ["3 Bed", "2 Bath"], "price": 320000.0, "url": "https://x.com/a"}
        self.assertEqual(verify.address_of(home, "from $547,900 210 Oak Ave N #A,St. Paul, MN 55101"), "210 Oak Ave N #A, St. Paul, MN")
        link = {"title": home["title"], "url": "https://z.com/homedetails/582-36-1-2-Ave-NE-St.-Paul-MN-55418/1_zpid"}
        self.assertEqual(verify.address_of(link, ""), "582 36 1/2 Ave NE, St. Paul, MN")
        self.assertEqual(verify.address_of({**link, "url": None}, "no address"), "")

        today, address = datetime.date(2026, 12, 30), "210 Oak Ave N, St. Paul, MN"
        pages = {"x.com/a": "210 Oak Ave N, St. Paul. Sold: July 20, 2026 for $305,800. Sold: May 1, 2019 for $250,000."}

        def price(**k):
            f = dict(price_words="for $305,800", date_words="July 20, 2026", link="https://www.x.com/a", sold=True, month=7, year=2026, price=305800) | k
            return verify.sale_price(verify.Sale(**f), pages, address, today)
        self.assertEqual(price(), 305800)
        self.assertEqual(price(price_words="Sold: July 20, 2026"), 305800)  # the price stands next to the date
        for wrong in (dict(sold=False), dict(price=315000), dict(date_words="August 2, 2026"), dict(year=2025),
                      dict(price_words="$250,000", date_words="May 1, 2019", month=5, year=2019, price=250000), dict(month=0)):
            self.assertIsNone(price(**wrong), wrong)
        pages["z.com/210-oak-ave-n"] = "Off market. Last price $299,000"
        self.assertEqual(price(price_words="Last price $299,000", price=299000), 299000)  # price and date on two pages about the home
        pages["z.com/210-oak-ave-n"] = ""
        pages["x.com/a"] = pages["x.com/a"].replace("210 Oak", "214 Oak")  # a neighbour
        self.assertIsNone(price())

        shown = ("x", "210 Oak Ave N, St. Paul, MN. Listed at $320,000", {320000.0})
        for sold, result in ((305800, 305800), (None, 320000), (40000, None)):
            with mock.patch.object(verify, "ask_sale"), mock.patch.object(verify, "sale_price", return_value=sold), \
                    mock.patch.object(verify.Session, "_tavily_search", return_value=None):
                changes, why = self.run_verify(item=home, page=shown, other_price_quote="Listed at $320,000")
            self.assertEqual((changes.get("price"), bool(why)), (result, result is None), why)

    def test_faults_are_refused(self):
        self.assertIn("match", self.run_verify(photo_matches=False)[1])
        self.assertIn("title", self.run_verify(title_accurate=False)[1])
        self.assertIn("price", self.run_verify(other_price_quote="Regular price $9.00")[1])
        self.assertEqual(self.run_verify(other_price_quote="Regular price $8.00")[1], "")  # not on the page
        wrong = {"tag": "300 g", "seen_on": "page", "exact_words": "Net weight 500 g", "right_value": "500 g"}
        self.assertIn("size", self.run_verify(wrong_tags=[wrong])[1])  # a required tag can't just be dropped
        self.assertIn("logo", self.run_verify(photo="logo in corner")[1])
        self.assertIn("title", self.run_verify(item={"title": "Word " * 12})[1])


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
        self.refuse = {}      # category: how many of its items fail the final check
        patches = [mock.patch.object(store, k, v) for k, v in {
            "SITE": site, "DATA": site / "data", "IMG": site / "data" / "img", "CUTOUTS": site / "images" / "cutouts",
            "ITEMS_PATH": site / "data" / "items.json"}.items()]
        patches += [mock.patch("researcher.research", self.research), mock.patch("researcher.take_ideas", lambda left, pool: [(c, mock.Mock(idea="x")) for c in left]),
                    mock.patch("verify.verify", self.verify), mock.patch.object(daily, "utc_now", lambda: self.NOW)]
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

    def verify(self, item):
        if self.refuse.get(item["category"], 0) > 0:
            self.refuse[item["category"]] -= 1
            return {}, "wrong photo"
        return {"checked": "2026-12-26"}, ""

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

    def test_refused_item_is_replaced_before_the_set_is_released(self):
        self.refuse = {"food": 2}
        items = self.prepare(per_run=1)
        self.assertEqual((self.dates(items), len(items), self.n), (["2026-12-27"], 5, 7))
        self.assertTrue(all(it["checked"] for it in items.values()))

    def test_unchecked_items_never_get_a_date(self):
        self.refuse = {"food": 99}
        self.assertEqual(self.dates(self.prepare(per_run=1)), [])
        items = {c: {"id": c, "category": c, "set": daily.WAITING} for c in store.CATEGORIES}
        with mock.patch.object(daily, "item_problems", return_value=[]):
            self.assertFalse(daily.release(items, "2026-12-27"))

    def test_refused_item_in_a_dated_set_is_swapped(self):
        items = self.prepare(per_run=1)
        food = next(i for i in items.values() if i["category"] == "food")
        food.pop("checked")
        for it in items.values():
            it["set"] = "2026-12-29"
        store.save(items)
        self.refuse = {"food": 1}
        items = self.prepare(ahead=1)
        self.assertNotIn(food["id"], items)
        self.assertEqual((self.dates(items), len(items)), (["2026-12-29"], 5))
        self.assertTrue(all(it["checked"] for it in items.values()))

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
                mock.patch.object(daily, "searches_left", return_value={"Tavily": 900, "Serper": None}), mock.patch.object(daily, "ALARM", 0), \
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
