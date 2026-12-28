"""Read-only web tools for the research agent, plus a record of everything it has seen.

The record (`Session`) is what lets the pipeline reject prices and photos the model made up.
"""
import ipaddress
import json
import os
import random
import re
import socket
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO
from urllib.parse import urljoin, urlsplit

import requests
from bs4 import BeautifulSoup
from PIL import Image, ImageOps

from llm import FatalError, count, image_part, text_part

UA = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
    "Accept-Language": "en-US,en;q=0.9",
}
BLOCKED_IMAGE_DOMAINS = (
    "shutterstock.com", "gettyimages.com", "istockphoto.com", "alamy.com", "123rf.com",
    "dreamstime.com", "depositphotos.com", "vecteezy.com", "fbsbx.com", "instagram.com", "maps.googleapis.com",
)
MIN_PHOTO_SIDE = 800
MAX_BYTES = 25_000_000
Image.MAX_IMAGE_PIXELS = 80_000_000

LISTING_CATEGORIES = {"property", "cars"}  # the photo must show this exact listing
HOME_SITES = "site:zillow.com/homedetails OR site:homes.com/property OR site:sothebysrealty.com/eng/sales/detail"
CAR_SITES = ("bring a trailer sold for", "cars and bids sold for", "for sale classic cars dealer")
# What a single-listing address looks like on sites that also have pages listing many. Other sites are not restricted.
_SINGLE_LISTING = {
    "oldhousedreams.com": r"/\d{4}/\d\d/", "coldwellbankerhomes.com": r"/pid_", "sothebysrealty.com": r"/sales/detail/",
    "homes.com": r"/property/", "zillow.com": r"/homedetails/", "redfin.com": r"/home/\d", "compass.com": r"/homedetails/",
    "realtor.com": r"/realestateandhomes-detail/", "trulia.com": r"/home/", "century21.com": r"/property/|/detail/",
    "bringatrailer.com": r"/listing/", "carsandbids.com": r"/auctions/\w", "classiccars.com": r"/listings/view/",
    "streetsideclassics.com": r"/vehicles/\d", "hemmings.com": r"/listing/", "mecum.com": r"/lots/",
    "cargurus.com": r"/details/", "autotrader.com": r"/vehicle", "cars.com": r"/vehicledetail/", "carmax.com": r"/car/\d",
    "carvana.com": r"/vehicle/", "edmunds.com": r"/vin/", "caranddriver.com": r"(?!)", "kbb.com": r"(?!)",
    "jdpower.com": r"(?!)", "facebook.com": r"/marketplace/item/",
}


def is_index_page(url: str) -> bool:
    """A shop's page of many products, such as /collections/cameras or /search."""
    path = urlsplit(url).path.lower().rstrip("/")
    return bool(re.search(r"/(?:collections?|categor(?:y|ies)|c|search|brands?)(?:/[^/]+)?$", path)) and not re.search(r"\d{4}", path)


def is_single_listing(url: str) -> bool:
    p = urlsplit(url)
    host = (p.hostname or "").removeprefix("www.")
    if host == "google.com":
        return False
    return host not in _SINGLE_LISTING or bool(re.search(_SINGLE_LISTING[host], p.path))


_NUM = r"(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)"
_DOLLAR_RE = re.compile(r"(?:\$|\bUSD\s*)\s*" + _NUM + r"(?!\d)(\s*[KkMm]\b)?")
_JSON_PRICE_RE = re.compile(r'"(?:price|lowPrice|highPrice|salePrice|listPrice|currentPrice|amount)"\s*:\s*"?\$?' + _NUM + r'"?')


_NOT_PRICE_BEFORE = re.compile(r"(?:bid to|(?:current|high|starting|opening) bid|reserve|estimated?|est\.|\brent|monthly|payment|mortgage)[^$|;]*$", re.I)
_MONTHLY_AFTER = re.compile(r"\s*(?:/\s*mo|per month|a month|monthly)", re.I)


def find_prices(text: str) -> set[float]:
    """Dollar amounts in the text, except ones labelled as an estimate, unsold bid, rent or monthly payment."""
    text = text or ""
    out = set()
    for m in _DOLLAR_RE.finditer(text):
        if _NOT_PRICE_BEFORE.search(text[max(0, m.start() - 25):m.start()]) or _MONTHLY_AFTER.match(text, m.end()):
            continue
        scale = {"k": 1e3, "m": 1e6}.get((m.group(2) or "").strip().lower(), 1)
        out.add(round(float(m.group(1).replace(",", "")) * scale, 2))
    for m in _JSON_PRICE_RE.finditer(text):
        out.add(round(float(m.group(1).replace(",", "")), 2))
    return out


def same_address(title: str, url: str) -> bool:
    """Whether a result titled with a street address and a listing URL are for the same home."""
    words = re.findall(r"[a-z0-9]+", title.split(",")[0].lower())
    slug = re.findall(r"[a-z0-9]+", urlsplit(url).path.lower())
    return len(words) >= 3 and words[0].isdigit() and all(w in slug for w in words[:3])


def digest(text: str, start: int = 900, around: int = 160, limit: int = 2200) -> str:
    """The opening of a page plus the passages around its prices."""
    out, end = [text[:start]], start
    for m in _DOLLAR_RE.finditer(text, start):
        if m.start() < end:
            continue
        out.append(text[max(end, m.start() - around):m.end() + around])
        end = m.end() + around
        if sum(map(len, out)) > limit:
            break
    return " ... ".join(out)


def page_key(url: str) -> str:
    """Identity of a page, ignoring scheme, www, fragment and tracking parameters."""
    p = urlsplit(url or "")
    host = (p.hostname or "").removeprefix("www.")
    query = "&".join(sorted(q for q in p.query.split("&") if q and not re.match(r"(utm_|srsltid|gclid|fbclid|ref=)", q)))
    return f"{host}{p.path.rstrip('/')}" + (f"?{query}" if query else "")


def _check_public(url: str) -> None:
    p = urlsplit(url)
    if p.scheme not in ("http", "https") or not p.hostname:
        raise ValueError("only http(s) URLs are allowed")
    for info in socket.getaddrinfo(p.hostname, p.port or 443, proto=socket.IPPROTO_TCP):
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise ValueError("address is not public")


def safe_get(url: str) -> tuple[str, str, bytes]:
    """GET a public URL, checking every redirect. Returns (final url, content type, body)."""
    for _ in range(6):
        _check_public(url)
        with requests.get(url, headers=UA, timeout=20, stream=True, allow_redirects=False) as r:
            if r.is_redirect:
                url = urljoin(url, r.headers["location"])
                continue
            if r.status_code != 200:
                raise ValueError(f"site answered HTTP {r.status_code}")
            body = bytearray()
            for chunk in r.iter_content(65536):
                body += chunk
                if len(body) > MAX_BYTES:
                    raise ValueError("file too large")
            return url, r.headers.get("content-type", "").lower(), bytes(body)
    raise ValueError("too many redirects")


# ---------- Tavily: the main search. 1,000 free credits every month; one search costs one credit ----------

HOME_DOMAINS = (["zillow.com"], ["compass.com", "coldwellbankerhomes.com", "realtor.com", "homes.com", "sothebysrealty.com"])
CAR_DOMAINS = ["bringatrailer.com", "carsandbids.com", "classiccars.com", "streetsideclassics.com", "hemmings.com", "mecum.com"]
_NOT_A_PHOTO = re.compile(r"\.(?:svg|gif)\b|logo|sprite|icon|pixel|avatar|favicon|/header/|equal-housing", re.I)
_OFF_MARKET = re.compile(r"\boff.?market\b|not (?:listed )?for sale", re.I)
_tavily_out = False  # no key, or this month's credits are used up: Serper's leftover searches take over


def tavily(endpoint: str, body: dict) -> dict | None:
    """Call Tavily. None means it can't be used any more in this run."""
    global _tavily_out
    key = os.getenv("TAVILY_API_KEY", "").strip()
    if not key or _tavily_out:
        return None
    for attempt in range(4):
        r = requests.post(f"https://api.tavily.com/{endpoint}", headers={"Authorization": f"Bearer {key}"},
                          json={**body, "include_usage": True}, timeout=60)
        if r.status_code in (401, 403, 432, 433):  # bad key, or the plan's limit
            if not _tavily_out:
                print(f"search   Tavily can't be used ({r.status_code}): {r.text[:160]}. Using Serper instead.", flush=True)
            _tavily_out = True
            return None
        if r.status_code == 429 or r.status_code >= 500:
            time.sleep(3 * 2 ** attempt)
            continue
        r.raise_for_status()
        data = r.json()
        count("tavily_credits", int((data.get("usage") or {}).get("credits") or 0))
        return data
    r.raise_for_status()


def is_foreign(url: str) -> bool:
    """Shops outside the US, whose '$' can be another currency, and pages in another language."""
    p = urlsplit(url)
    tld = (p.hostname or "").rsplit(".", 1)[-1]
    return (len(tld) == 2 and tld not in ("us", "co", "io", "me", "ai", "tv")) or bool(
        re.search(r"/(?:[a-z]{2}[-_])?(?:ca|au|nz|mx|sg|hk|uk|gb|ie|in|za|es|fr|de|it|pt|ja)(?:[-_][a-z]{2})?/", p.path.lower() + "/"))


def larger(url: str) -> str:
    """The address of the full-size version of a photo, on sites where it can be told from the thumbnail's."""
    if "zillowstatic.com/fp/" in url:
        return re.sub(r"-[a-z_]+(?:_?\d+)*\.(?:jpg|webp)$", "-cc_ft_1536.jpg", url)
    if "media-amazon.com" in url:
        return re.sub(r"\._[^/]+_\.", ".", url)
    if re.search(r"bringatrailer\.com|walmartimages\.com|cdn\.shopify\.com|/cdn/shop/", url):
        base, _, query = url.partition("?")
        keep = [q for q in query.split("&") if q and not re.match(r"(?:w|h|width|height|crop|fit|resize|odn\w+)=", q)]
        return base + ("?" + "&".join(keep) if keep else "")
    return url


def serper(endpoint: str, query: str) -> dict:
    key = os.getenv("SERPER_API_KEY", "").strip()
    if not key:
        raise FatalError("SERPER_API_KEY is missing from .env")
    r = requests.post(
        f"https://google.serper.dev/{endpoint}",
        headers={"X-API-KEY": key, "Content-Type": "application/json"},
        json={"q": query, "num": 10, "gl": "us", "hl": "en"},
        timeout=30,
    )
    if r.status_code in (401, 403) or "credits" in r.text[:300].lower() and not r.ok:
        raise FatalError(f"Serper refused the request ({r.status_code}): {r.text[:200]}")
    r.raise_for_status()
    count("serper_searches")
    return r.json()


def _fn(name, description, **props):
    return {
        "type": "function",
        "name": name,
        "description": description,
        "parameters": {"type": "object", "properties": props, "required": list(props)},
    }


_Q = {"type": "string", "description": "Search query"}
TOOL_DEFS = [
    _fn("search_web", "Web search (US). Returns links with the parts of each page that matter, such as prices. Use plain words, not site: filters.", query=_Q),
    _fn("search_images", "Image search. Returns image URLs and the page each is from.", query=_Q),
    _fn(
        "open_page",
        "Open a web page. Returns its text, structured product data and image URLs. Some sites block this; use another source then.",
        url={"type": "string"},
    ),
    _fn(
        "view_images",
        "Download up to 4 images and look at them, with their true pixel size.",
        urls={"type": "array", "items": {"type": "string"}},
    ),
]


class Session:
    """The tools for one item, remembering prices, pages and images seen along the way."""

    def __init__(self):
        self.prices: dict[str, set[float]] = {}
        self.image_pages: dict[str, set[str]] = {}
        self.photos: dict[str, Image.Image] = {}
        self.texts: dict[str, dict] = {}  # pages Tavily has already read for us

    def _keep(self, url, text, images) -> dict:
        """Remember a page as read by Tavily, in the same shape as one opened directly."""
        text = re.sub(r"\s+", " ", text or "").strip()
        found = []
        for i in images or []:
            i = larger(i if isinstance(i, str) else i.get("url", ""))
            if i.startswith("http") and i not in found and not _NOT_A_PHOTO.search(i) and not any(d in i for d in BLOCKED_IMAGE_DOMAINS):
                found.append(i)
        found = found[:12]  # further down a page come photos of other items
        for i in found:
            self.image_pages.setdefault(i, set()).add(page_key(url))
        self.prices.setdefault(page_key(url), set())
        if not _OFF_MARKET.search(text[:400]):  # an off-market home shows an estimate as if it were its price
            self._saw(url, text)
        page = {"url": url, "meta": {}, "structured_data": "", "text": text[:8000] + (" [cut]" if len(text) > 8000 else ""), "images": found}
        self.texts[page_key(url)] = page
        return page

    def _tavily_search(self, query, domains=None):
        """Return (pages, other image addresses), or None if Tavily is unavailable."""
        body = {"query": query[:390], "max_results": 20 if domains else 12, "include_raw_content": "text", "include_images": True}
        data = tavily("search", {**body, "include_domains": domains} if domains else {**body, "country": "united states"})
        if data is None:
            return None
        pages = []
        for r in data.get("results") or []:
            if r.get("url") and not is_foreign(r["url"]):
                pages.append({"title": r.get("title", ""), **self._keep(r["url"], r.get("raw_content") or r.get("content"), r.get("images"))})
        loose = [larger(i if isinstance(i, str) else i.get("url", "")) for i in data.get("images") or []]
        loose = [i for i in loose if i.startswith("http") and not any(d in i for d in BLOCKED_IMAGE_DOMAINS)]
        for i in loose:
            self.image_pages.setdefault(i, set())
        return pages, loose

    def _saw(self, url, text):
        self.prices.setdefault(page_key(url), set()).update(find_prices(text))

    def call(self, name: str, args: dict) -> list[dict]:
        if name not in {t["name"] for t in TOOL_DEFS}:
            raise ValueError(f"unknown tool {name}")
        return getattr(self, name)(**args)

    def search_web(self, query):
        found = self._tavily_search(query)
        if found is not None:
            return [text_part(json.dumps([{"title": p["title"], "link": p["url"], "text": digest(p["text"], 350, 100, 900)}
                                          for p in found[0][:8]], ensure_ascii=False))]
        rows = []
        for r in serper("search", query).get("organic") or []:
            row = {k: r[k] for k in ("title", "link", "snippet", "price", "attributes") if r.get(k)}
            if "google.com/goto" not in row.get("link", "google.com/goto"):  # wrapped links lead nowhere usable
                blob = json.dumps(row, ensure_ascii=False)
                self._saw(row["link"], blob + (f" ${row['price']}" if row.get("price") else ""))
                rows.append(row)
        return [text_part(json.dumps(rows, ensure_ascii=False))]

    def search_shopping(self, query):
        rows = []
        for r in (serper("shopping", query).get("shopping") or [])[:15]:
            row = {k: r[k] for k in ("title", "price", "source", "link") if r.get(k)}
            if row.get("link"):
                self._saw(row["link"], str(row.get("price", "")))
                rows.append(row)
        return [text_part(json.dumps(rows, ensure_ascii=False))]

    def search_images(self, query):
        found = self._tavily_search(query)
        if found is not None:
            rows = [{"image_url": i, "page": None} for i in found[1]]
            rows += [{"image_url": i, "title": p["title"], "page": p["url"]} for p in found[0][:8] for i in p["images"][:3]]
            return [text_part(json.dumps(rows, ensure_ascii=False))]
        return self._serper_images(query)

    def _serper_images(self, query):
        rows = []
        for r in serper("images", query).get("images") or []:
            url, page = r.get("imageUrl"), r.get("link")
            if not url or any(d in url.lower() for d in BLOCKED_IMAGE_DOMAINS):
                continue
            self.image_pages.setdefault(url, set()).add(page_key(page))
            rows.append({"image_url": url, "width": r.get("imageWidth"), "height": r.get("imageHeight"),
                         "title": r.get("title"), "page": page})
        return [text_part(json.dumps(rows, ensure_ascii=False))]

    def open_page(self, url):
        return [text_part(json.dumps(self._read_page(url), ensure_ascii=False))]

    def _read_page(self, url) -> dict:
        """Open a page directly or, where the site blocks that, through Tavily (a fifth of a credit)."""
        page = error = None
        try:
            page = self._read_direct(url)
            if len(page["text"]) >= 400 or page["structured_data"]:
                return page
        except Exception as e:
            error = e
        known = self.texts.get(page_key(url))
        if known is None and not re.search(r"are allowed|not public", str(error or "")):
            try:
                data = tavily("extract", {"urls": [url], "include_images": True, "format": "text"})
            except requests.RequestException:
                data = None
            for r in (data or {}).get("results") or []:
                known = self._keep(url, r.get("raw_content"), r.get("images"))
        if known and len(known["text"]) > len(page["text"] if page else ""):
            return known
        if page:
            return page
        raise error

    def _read_direct(self, url) -> dict:
        final, ctype, body = safe_get(url)
        if "html" not in ctype:
            raise ValueError(f"not a web page ({ctype})")
        soup = BeautifulSoup(body, "html.parser")
        data = [s.get_text() for s in soup.find_all("script", type="application/ld+json")]
        meta = {}
        for m in soup.find_all("meta"):
            key = m.get("property") or m.get("name") or m.get("itemprop") or ""
            if re.match(r"(og:|product:|twitter:image|price|description)", key) and m.get("content"):
                meta[key] = m["content"][:300]

        images = [v for k, v in meta.items() if k in ("og:image", "og:image:secure_url", "twitter:image")]
        for blob in data:
            images += re.findall(r'https?:[^"\s]+?\.(?:jpe?g|png|webp)[^"\s]*', blob.replace("\\/", "/"))
        for tag in soup.find_all(["img", "source"]):
            srcset = tag.get("srcset") or tag.get("data-srcset") or ""
            if srcset:
                images.append(re.split(r",\s+", srcset.strip())[-1].split(" ")[0])
            images += [tag[a] for a in ("data-zoom-image", "data-src", "src") if tag.get(a)]
        found = []
        for i in images:
            full = urljoin(final, i.strip())
            if full.startswith("http") and full not in found and not re.search(r"\.(svg|gif)\b|logo|sprite|icon|pixel", full, re.I):
                found.append(full)
        found = found[:30]

        for page in {page_key(url), page_key(final)}:
            for i in found:
                self.image_pages.setdefault(i, set()).add(page)

        for tag in soup(["script", "style", "noscript", "svg"]):
            tag.decompose()
        text = re.sub(r"\s+", " ", soup.get_text(" "))
        meta_prices = " ".join(f"${v}" for k, v in meta.items() if "price" in k and "currency" not in k)
        for page in (url, final):
            self._saw(page, " ".join([text, meta_prices, *data]))

        ld = " ".join(re.sub(r"\s+", " ", d) for d in data)
        return {
            "url": final, "meta": meta,
            "structured_data": ld[:5000] + (" [cut]" if len(ld) > 5000 else ""),
            "text": text[:8000] + (" [cut]" if len(text) > 8000 else ""),
            "images": found,
        }

    def prefetch(self, query: str, category: str, min_price: float) -> list[dict]:
        """Search, open the best pages and load their photos, so the model can often answer straight away."""
        packet = self._prefetch_tavily(query, category, min_price)
        if packet is not None:
            return packet
        if category == "property":
            return self._prefetch_homes(query, min_price)
        listing = category in LISTING_CATEGORIES
        if listing:
            searches = {"search_web": f"{query} {random.choice(CAR_SITES)}"}
        else:
            searches = dict.fromkeys(("search_web", "search_shopping", "search_images"), query)

        def priced(url):
            return any(p >= min_price for p in self.prices.get(page_key(url), ()))

        with ThreadPoolExecutor(8) as ex:
            found = dict(zip(searches, ex.map(lambda k: json.loads(getattr(self, k)(searches[k])[0]["text"]), searches)))
            if listing:
                found["search_web"] = [r for r in found["search_web"] if is_single_listing(r["link"])]

            def read(row):
                try:
                    return self._read_page(row["link"])
                except Exception:
                    return None  # blocked or broken; its search result is still listed

            pages = [p for p in ex.map(read, found["search_web"][:6]) if p]
            pages.sort(key=lambda p: not priced(p["url"]))
            pages = pages[:4]

            def load(url):
                try:
                    img = self.fetch_photo(url)
                    return url if max(img.size) >= MIN_PHOTO_SIDE and min(img.size) >= 350 else None
                except Exception:
                    return None

            groups = [p["images"][:6] for p in pages if priced(p["url"]) or not listing]
            image_rows = found.get("search_images", [])
            wide = [r["image_url"] for r in image_rows if max(r["width"] or 0, r["height"] or 0) >= MIN_PHOTO_SIDE]
            if listing:  # only photos from a page with a known price can be used
                wide = [u for u in wide if any(priced("https://" + p) for p in self.image_pages[u])]
            groups.append(wide[:8])
            groups = [[u for u in ex.map(load, g) if u] for g in groups]

        photos = self._distinct(groups)
        packet = {
            "search_results": found["search_web"],
            "shopping_results": found.get("search_shopping", [])[:8],
            "opened_pages": [{"url": p["url"], "text": digest(p["text"]), "structured_data": p["structured_data"][:1200]}
                             for p in pages],
        }
        return self._packet(searches["search_web"], packet, photos)

    def _prefetch_tavily(self, query, category, min_price):
        """One search gives the pages' text, prices and photo addresses together."""
        def priced(p):
            return any(x >= min_price for x in self.prices.get(page_key(p["url"]), ()))

        listing = category in LISTING_CATEGORIES
        if category == "property":
            tries = [(f"homedetails {query} for sale beds baths sqft", d) for d in HOME_DOMAINS]
        elif category == "cars":
            tries = [(f"{query} sold for miles", CAR_DOMAINS), (f"{query} for sale price miles", None)]
        else:
            tries = [(f"{query} USD", None)]
        pages, loose = [], []
        for q, domains in tries:
            found = self._tavily_search(q, domains)
            if found is None:
                return None
            pages, loose = found
            if listing:
                pages, loose = [p for p in pages if is_single_listing(p["url"]) and priced(p) and p["images"]], []
            if pages:
                break
        if category == "property":  # homes for sale now come before sold ones
            pages.sort(key=lambda p: not re.search(r"\b(?:active|pending|contingent|coming soon|for sale)\b", p["text"][:300], re.I))
        else:
            pages.sort(key=lambda p: not priced(p))
        pages = pages[:5 if listing else 8]

        def load(url):
            try:
                img = self.fetch_photo(url)
                return url if max(img.size) >= MIN_PHOTO_SIDE and min(img.size) >= 350 else None
            except Exception:
                return None

        groups = [p["images"][:5 if listing else 3] for p in pages] + [loose]
        with ThreadPoolExecutor(8) as ex:
            groups = [[u for u in ex.map(load, g) if u] for g in groups]
        if listing:  # a listing is only usable with its own photo
            pages = [p for p, g in zip(pages, groups) if g]
        packet = {"pages": [{"title": p["title"], "url": p["url"], "text": digest(p["text"], 700, 120, 1500)} for p in pages]}
        return self._packet(query, packet, self._distinct([g for g in groups if g], 8 if listing else 6))

    def _distinct(self, groups, limit=6):
        """Take photos from each group in turn, skipping ones that look the same."""
        photos, seen = [], set()
        for rank in range(3):
            for g in groups:
                if rank < len(g) and len(photos) < limit:
                    small = self.photos[g[rank]].convert("L").resize((8, 8)).tobytes()
                    if small not in seen:
                        seen.add(small)
                        photos.append(g[rank])
        return photos

    def _packet(self, query, packet, photos):
        out = [text_part(f"Search for '{query}' returned:\n" + json.dumps(packet, ensure_ascii=False)),
               text_part("Photos already viewed (large enough to use):" if photos else "No large photos found yet.")]
        for u in photos:
            pages_of = ", ".join(sorted(self.image_pages.get(u, ()))[:2])
            out += [text_part(f"{u} ({self.photos[u].width}x{self.photos[u].height}, from {pages_of})"),
                    image_part(self.photos[u], 512)]
        return out

    def _prefetch_homes(self, query, min_price):
        """Homes: search results carry address, price and size; an image search for the address adds photos and the real link."""
        rows = []
        for r in serper("search", f"{query} for sale ({HOME_SITES})").get("organic") or []:
            text = f"{r.get('title', '')} {r.get('snippet', '')}"
            off = re.search(r"not for sale|off.?market|last (?:sold|sale)|priced at|sold (?:on|for|in)|\brent", text, re.I)
            if not off and any(p >= min_price for p in find_prices(text)) and re.search(r"\d+\s*(?:bed|bd)", text, re.I):
                site = re.sub(r"^https?://(?:www\.)?", "", r.get("displayedLink", "")).split(" ")[0].split("/")[0]
                rows.append((r["title"], text, site))

        def look_up(row):
            title, text, site = row
            homes = {}
            for i in json.loads(self._serper_images(title)[0]["text"]):
                page = i["page"] or ""
                if max(i["width"] or 0, i["height"] or 0) >= MIN_PHOTO_SIDE and is_single_listing(page) and same_address(title, page):
                    homes.setdefault(page, []).append(i["image_url"])
            if not homes:
                return None
            page = max(homes, key=lambda p: (bool(site) and site in p, len(homes[p])))  # ideally the site that gave the price
            good = []
            for u in homes[page][:4]:
                try:
                    if max(self.fetch_photo(u).size) >= MIN_PHOTO_SIDE:
                        good.append(u)
                except Exception:
                    pass
            self._saw(page, text)
            return {"link": page, "result": text}, good

        with ThreadPoolExecutor(3) as ex:
            found = [x for x in ex.map(look_up, rows[:3]) if x and x[1]]
        return self._packet(f"{query} for sale", {"listings": [f[0] for f in found]}, self._distinct([f[1] for f in found]))

    def fetch_photo(self, url) -> Image.Image:
        if url not in self.photos:
            if any(d in url.lower() for d in BLOCKED_IMAGE_DOMAINS):
                raise ValueError("stock-photo and social sites are not allowed")
            _, _, body = safe_get(url)
            img = ImageOps.exif_transpose(Image.open(BytesIO(body)))
            has_alpha = "A" in img.getbands() or "transparency" in img.info
            img = img.convert("RGBA" if has_alpha else "RGB")
            if has_alpha and img.getchannel("A").getextrema()[0] == 255:
                img = img.convert("RGB")
            self.photos[url] = img
        return self.photos[url]

    def view_images(self, urls):
        out = []
        for url in urls[:4]:
            try:
                img = self.fetch_photo(url)
            except Exception as e:
                out.append(text_part(f"{url}: could not load ({str(e)[:150]})"))
                continue
            w, h = img.size
            note = "" if max(w, h) >= MIN_PHOTO_SIDE else f" - TOO SMALL, needs {MIN_PHOTO_SIDE}px on the longest side"
            out += [text_part(f"{url}: {w}x{h}{note}"), image_part(img)]
        return out or [text_part("No URLs given")]
