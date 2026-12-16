import hashlib
import os
import random
import re
from pathlib import Path
import requests
from specs import pull_size, selfcare_tags, auction_tags
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

BLOCKED_IMAGE_DOMAINS = (
    "shutterstock.com",
    "gettyimages.com",
    "istockphoto.com",
    "alamy.com",
    "123rf.com",
    "dreamstime.com",
    "depositphotos.com",
    "vecteezy.com",
    "fbsbx.com",
    "instagram.com",
    "lookaside.fbsbx.com",
)


def _serper_key():
    key = os.getenv("SERPER_API_KEY", "").strip()
    if not key:
        raise RuntimeError("Missing SERPER_API_KEY in .env")
    return key


def _serper_post(endpoint, payload):
    r = requests.post(
        f"https://google.serper.dev/{endpoint}",
        headers={"X-API-KEY": _serper_key(), "Content-Type": "application/json"},
        json=payload,
        timeout=30,
    )
    if not r.ok:
        raise RuntimeError(f"Serper /{endpoint} error {r.status_code}: {r.text}")
    return r.json()


def _make_id(prefix, raw):
    digest = hashlib.md5(raw.strip().lower().encode("utf-8")).hexdigest()[:10]
    return f"{prefix}-{digest}"


def _parse_price_in_range(text, min_price, max_price):
    """Find the first dollar amount within [min_price, max_price], ignoring monthly/HOA rates."""
    if not text:
        return None
    s = str(text)
    for m in re.finditer(r"\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?", s):
        tail = s[m.end() : m.end() + 14].lower()
        if re.match(r"^\s*(?:/\s*mo|per\s+mo|/\s*month|monthly|down\b)", tail):
            continue
        whole = m.group(1).replace(",", "")
        cents = m.group(2) or "0"
        try:
            val = float(f"{whole}.{cents}")
        except ValueError:
            continue
        if min_price <= val <= max_price:
            return val
    return None


def _is_downloadable_image(url):
    if not url or not url.startswith("http"):
        return False
    lower = url.lower()
    if ".svg" in lower or any(d in lower for d in BLOCKED_IMAGE_DOMAINS):
        return False
    try:
        r = requests.get(url, headers=UA, timeout=10, stream=True)
        ct = r.headers.get("content-type", "").lower()
        r.close()
        return r.status_code == 200 and ct.startswith("image/") and "svg" not in ct
    except Exception:
        return False


def _find_photo(query, extra_queries=()):
    """Search Serper Images and return the first verified, downloadable photo URL."""
    for q in (query, *extra_queries):
        if not q:
            continue
        data = _serper_post("images", {"q": q, "num": 10, "gl": "us", "hl": "en"})
        images = data.get("images") or []
        random.shuffle(images)

        for strict_jpg in (True, False):
            for img in images:
                url = img.get("imageUrl") or ""
                w = img.get("imageWidth") or 0
                h = img.get("imageHeight") or 0
                lower = url.lower()

                if w < 420 or h < 280:
                    continue
                if strict_jpg and (".png" in lower or ".webp" in lower):
                    continue
                if _is_downloadable_image(url):
                    return url
    return None


def _pick(cands, seen):
    random.shuffle(cands)
    for c in cands:
        if c["id"] not in seen and c.get("image_url") and c.get("price", 0) > 0:
            return c
    raise LookupError("no fresh candidate found")


def _extract_product_tags(title):
    """Pull size/volume (anywhere in the title), SPF and grading specs out as tags."""
    clean_title, size = pull_size(title.strip())
    tags = [size] if size else []
    spf_m = re.search(r"\b(SPF\s*\d+)\b", clean_title, re.I)
    if spf_m:
        tags.append(spf_m.group(1).upper())
    grade_m = re.search(r"\b((?:PSA|CGC|BGS)\s*\d+(?:\.\d+)?)\b", clean_title, re.I)
    if grade_m:
        tags.append(grade_m.group(1).upper())
    return clean_title, tags


def _shopping_provider(prefix, queries, min_price, max_price, exclude_words=(), tagger=None):
    def fetch(seen):
        for _ in range(4):
            q = random.choice(queries)
            data = _serper_post("shopping", {"q": q, "num": 10, "gl": "us", "hl": "en"})
            items = data.get("shopping") or []
            random.shuffle(items)

            for it in items:
                raw_title = (it.get("title") or "").strip()
                img_url = it.get("imageUrl") or ""
                price = _parse_price_in_range(it.get("price"), min_price, max_price)

                if not raw_title or len(raw_title) < 6 or not price:
                    continue

                lower = raw_title.lower()
                if any(w in lower for w in exclude_words):
                    continue

                clean_title, tags = (tagger or _extract_product_tags)(raw_title)
                item_id = _make_id(prefix, clean_title)
                if item_id in seen:
                    continue

                if not _is_downloadable_image(img_url):
                    continue

                return {
                    "id": item_id,
                    "image_url": img_url,
                    "price": round(price, 2),
                    "currency": "USD",
                    "title": clean_title,
                    "tags": tags,
                    "url": it.get("link"),
                }

        raise LookupError(f"no fresh candidate found for {prefix}")

    return fetch


# ==============================================================================
# 1. FOOD — Live grocery prices (Open Food Facts with Serper Shopping fallback)
# ==============================================================================
FOOD_TAGS = [
    "en:snacks",
    "en:beverages",
    "en:dairies",
    "en:breakfast-cereals",
    "en:chocolates",
    "en:biscuits-and-cakes",
    "en:condiments",
    "en:frozen-foods",
    "en:cheeses",
    "en:coffees",
    "en:teas",
    "en:juices-and-nectars",
    "en:pasta",
    "en:ice-creams-and-sorbets",
]

GENERIC_FOOD_NAMES = {
    "original",
    "classic",
    "unknown",
    "unknown product",
    "assorted",
    "regular",
    "natural",
    "organic",
}

FOOD_QUERIES = [
    "breakfast cereal box grocery",
    "roasted coffee beans bag 12 oz",
    "extra virgin olive oil bottle",
    "hot sauce bottle gourmet",
    "potato chips family size bag",
    "peanut butter jar 16 oz",
    "sparkling water 12 pack cans",
    "maple syrup pure bottle",
    "raw honey jar 16 oz",
    "marinara pasta sauce jar",
    "dark chocolate bar 3.5 oz",
    "protein bars box 12 pack",
    "matcha green tea tin",
    "ramen noodles pack",
    "oat milk carton",
]

FOOD_EXCLUDE = (
    "bulk", "pallet", "wholesale", "case of 12", "case of 24",
    "empty", "sticker", "shirt", "mug", "poster", "toy", "plush",
)

_food_shopping_fallback = _shopping_provider("food", FOOD_QUERIES, 1.5, 45.0, FOOD_EXCLUDE)


def _open_food_facts(seen):
    tag = random.choice(FOOD_TAGS)
    params = {
        "currency": os.getenv("FOOD_CURRENCY", "USD"),
        "order_by": "-date",
        "size": 40,
        "page": 1,
        "product__categories_tags__contains": tag,
    }

    r = requests.get("https://prices.openfoodfacts.org/api/v1/prices", headers=UA, params=params, timeout=12)
    r.raise_for_status()
    data = r.json()

    cands = []
    for it in data.get("items", []):
        p = it.get("product") or {}
        img_url = p.get("image_url")
        price = it.get("price") or 0
        raw_name = (p.get("product_name") or "").strip()
        brand = (p.get("brands") or "").split(",")[0].strip()

        if not img_url or not (1.0 <= price <= 35.0):
            continue
        if not raw_name or raw_name.lower() in GENERIC_FOOD_NAMES:
            continue

        base_title = f"{brand} {raw_name}" if brand and brand.lower() not in raw_name.lower() else raw_name
        clean_title, tags = _extract_product_tags(base_title)
        if len(clean_title) < 5:
            continue

        qty = p.get("product_quantity")
        unit = p.get("product_quantity_unit")
        if qty and unit and not tags:
            tags.append(f"{qty} {unit}")

        cands.append({
            "id": f"op-{it['id']}",
            "image_url": img_url,
            "price": round(float(price), 2),
            "currency": it.get("currency") or "USD",
            "title": clean_title,
            "tags": tags,
            "url": f"https://prices.openfoodfacts.org/prices/{it['id']}",
        })

    return _pick(cands, seen)


def food(seen):
    try:
        return _open_food_facts(seen)
    except Exception:
        return _food_shopping_fallback(seen)


# ==============================================================================
# 2. PROPERTY — Live US real estate listings + clean descriptor titles
# ==============================================================================
PROPERTY_CITIES = [
    "Austin, TX", "Denver, CO", "Seattle, WA", "Miami, FL", "Chicago, IL",
    "Phoenix, AZ", "Nashville, TN", "Charlotte, NC", "San Diego, CA", "Boston, MA",
    "Atlanta, GA", "Portland, OR", "Minneapolis, MN", "Tampa, FL", "Dallas, TX",
    "Salt Lake City, UT", "Raleigh, NC", "Columbus, OH", "San Francisco, CA",
    "Las Vegas, NV", "Orlando, FL", "Pittsburgh, PA", "Kansas City, MO",
    "Indianapolis, IN", "Boise, ID", "Charleston, SC", "Scottsdale, AZ",
    "Savannah, GA", "Madison, WI", "Honolulu, HI",
]

PROPERTY_STYLES = (
    "Modern Farmhouse",
    "Mid-Century Modern Home",
    "Craftsman Home",
    "Victorian Home",
    "Colonial Home",
    "Tudor Home",
    "Ranch Home",
    "Contemporary Home",
    "Mediterranean Villa",
    "Bungalow",
    "Townhouse",
    "Condo",
)


def _detect_property_descriptor(blob):
    low = blob.lower()
    for style in PROPERTY_STYLES:
        if style.lower() in low:
            return style
    if "condo" in low or "condominium" in low:
        return "Condo"
    if "townhome" in low or "townhouse" in low:
        return "Townhouse"
    if "modern" in low:
        return "Modern House"
    return "Single-Family Home"


def property_(seen):
    for _ in range(5):
        city = random.choice(PROPERTY_CITIES)
        query = random.choice([
            f'site:zillow.com/homedetails "{city}" beds baths',
            f'site:realtor.com/realestateandhomes-detail "{city}" beds baths',
            f'site:redfin.com "{city}" "beds" "baths" "sq ft"',
        ])
        data = _serper_post("search", {"q": query, "gl": "us", "hl": "en"})
        results = data.get("organic") or []
        random.shuffle(results)

        for res in results:
            raw_title = res.get("title") or ""
            snippet = res.get("snippet") or ""
            link = res.get("link") or ""
            blob = f"{raw_title} {snippet}"

            price = _parse_price_in_range(blob, 125_000, 15_000_000)
            if not price:
                continue

            beds_m = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:bd|beds?|bedrooms?)\b", blob, re.I)
            baths_m = re.search(r"\b(\d+(?:\.\d+)?)\s*(?:ba|baths?|bathrooms?)\b", blob, re.I)
            sqft_m = re.search(r"\b([1-9][0-9,]{2,5})\s*(?:sq\.?\s*ft|sqft)\b", blob, re.I)

            if not (beds_m and baths_m):
                continue

            beds = beds_m.group(1)
            baths = baths_m.group(1)
            sqft = sqft_m.group(1) if sqft_m else None

            addr_part = re.split(r"\s*[\|\-–—]\s*", raw_title)[0].strip()
            unique_key = link or addr_part
            if len(unique_key) < 8:
                continue

            item_id = _make_id("prop", unique_key)
            if item_id in seen:
                continue

            descriptor = _detect_property_descriptor(blob)
            clean_title = f"{descriptor} - {city}"
            tags = [f"{beds} Bed", f"{baths} Bath"]
            if sqft:
                tags.append(f"{sqft} sq ft")

            has_street = bool(re.match(r"^\d+\s+\S+", addr_part))
            photo = _find_photo(
                f'"{addr_part}"' if has_street else f"{beds} bed {baths} bath {descriptor.lower()} exterior {city}",
                extra_queries=(f"{beds} bed {baths} bath house exterior {city}",),
            )
            if not photo:
                continue

            return {
                "id": item_id,
                "image_url": photo,
                "price": round(price, 2),
                "currency": "USD",
                "title": clean_title,
                "tags": tags,
                "url": link or None,
            }

    raise LookupError("no fresh property listing found")


# ==============================================================================
# 3. SELF CARE — Live retail products via Serper Google Shopping
# ==============================================================================
SELFCARE_QUERIES = [
    "skincare serum bottle",
    "moisturizing face cream jar",
    "eau de parfum 100ml bottle",
    "electric toothbrush sonic",
    "hair dryer styling tool",
    "luxury body wash bottle",
    "facial sunscreen SPF 50",
    "retinol night cream",
    "electric beard trimmer",
    "shampoo and conditioner salon",
    "hydrating facial cleanser",
    "cologne eau de toilette 100ml",
    "anti aging eye cream",
    "hair straightener flat iron",
    "body butter moisturizer jar",
    "vitamin c brightening serum",
    "exfoliating body scrub",
    "luxury hand soap dispenser",
]

SELFCARE_EXCLUDE = (
    "sample", "decant", "vial", "empty", "replacement", "refill",
    "holder", "stand", "case only", "bag only", "travel size", "mini ",
)

selfcare = _shopping_provider("sc", SELFCARE_QUERIES, 5.0, 850.0, SELFCARE_EXCLUDE, tagger=selfcare_tags)


# ==============================================================================
# 4. CARS — Live vehicle listings + matching exterior photos
# ==============================================================================
CAR_QUERIES = [
    "Honda Civic", "Ford F-150", "Toyota RAV4", "Tesla Model 3", "Porsche 911",
    "Jeep Wrangler", "Mazda MX-5 Miata", "BMW M3", "Subaru Outback", "Rivian R1T",
    "Chevrolet Corvette", "Toyota Tacoma", "Lexus RX 350", "Audi Q5",
    "Hyundai Ioniq 5", "Ford Mustang GT", "Mercedes-Benz C300", "Volkswagen Golf GTI",
    "Kia Telluride", "RAM 1500", "Honda CR-V", "Toyota Camry", "BMW X5",
    "Chevrolet Silverado 1500", "Land Rover Defender", "Volvo XC90",
    "Dodge Challenger", "Toyota 4Runner", "Audi RS6", "Porsche Cayman",
]


def cars(seen):
    for _ in range(5):
        model = random.choice(CAR_QUERIES)
        year = random.randint(2015, 2025)
        query = random.choice([
            f'site:bringatrailer.com/listing "{model}"',
            f'site:carmax.com/car "{model}"',
            f'"{year} {model}" for sale miles',
        ])
        data = _serper_post("search", {"q": query, "gl": "us", "hl": "en"})
        results = data.get("organic") or []
        random.shuffle(results)

        for res in results:
            raw_title = res.get("title") or ""
            snippet = res.get("snippet") or ""
            link = res.get("link") or ""
            blob = f"{raw_title} {snippet}"

            price = _parse_price_in_range(blob, 3_500, 350_000)
            if not price:
                continue

            veh_m = re.search(
                r"\b((?:19[6-9]\d|20[0-2]\d)\s+[A-Za-z0-9\-]+(?:\s+[A-Za-z0-9\-\.]+){1,4})\b",
                blob,
            )
            if not veh_m:
                continue

            vehicle_name = re.sub(
                r"\s+(?:for Sale|Used|New|Review|Specs|Price|on BaT|at CarMax).*$",
                "",
                veh_m.group(1),
                flags=re.I,
            ).strip()
            if len(vehicle_name) < 8:
                continue

            item_id = _make_id("car", link or f"{vehicle_name}-{int(price)}")
            if item_id in seen:
                continue

            tags = []
            miles = None
            m1 = re.search(r"\b([1-9][0-9,]{1,6})\s*(?:mi|miles)\b", blob, re.I)
            m2 = re.search(r"\b(\d{1,3}(?:\.\d)?)\s*k[\s-]*(?:mi|miles?)\b", blob, re.I)
            if m1:
                miles = int(m1.group(1).replace(",", ""))
            elif m2:
                miles = int(float(m2.group(1)) * 1000)
            if miles is not None:
                tags.append(f"{miles:,} mi")
            elif re.search(r"\bnew\b", blob, re.I) and not re.search(r"\bused\b", blob, re.I):
                tags.append("New")
            drive_m = re.search(r"\b(AWD|4WD|RWD|FWD)\b", blob)
            if drive_m:
                tags.append(drive_m.group(1))
            trans_m = re.search(r"\b(Manual|Automatic)\b", blob, re.I)
            if trans_m:
                tags.append(trans_m.group(1).capitalize())

            photo = _find_photo(
                f"{vehicle_name} exterior",
                extra_queries=(f"{vehicle_name} car",),
            )
            if not photo:
                continue

            return {
                "id": item_id,
                "image_url": photo,
                "price": round(price, 2),
                "currency": "USD",
                "title": vehicle_name,
                "tags": tags,
                "url": link or None,
            }

    raise LookupError("no fresh car listing found")


# ==============================================================================
# 5. AUCTION / COLLECTIBLES — Live collectibles & high-value gear via Shopping
# ==============================================================================
AUCTION_QUERIES = [
    "PSA 10 graded pokemon card",
    "omega speedmaster automatic watch",
    "rolex submariner watch",
    "graded comic book CGC",
    "air jordan 1 retro high OG",
    "leica M6 35mm film camera",
    "fender american stratocaster guitar",
    "1 oz american gold eagle coin",
    "LEGO star wars UCS set",
    "autographed sports jersey PSA",
    "graded rookie baseball card PSA 10",
    "gibson les paul standard electric guitar",
    "cartier tank watch",
    "sealed pokemon booster box",
    "tudor black bay watch",
    "tag heuer carrera watch",
    "macbook pro 16 inch M3 Max",
    "graded magic the gathering card",
    "vintage analog synthesizer",
    "signed basketball memorabilia COA",
]

AUCTION_EXCLUDE = (
    "poster", "print only", "replica", "homage", "case only",
    "display stand", "empty box", "box only", "sticker", "keychain", "wall art",
)

auction = _shopping_provider("auc", AUCTION_QUERIES, 120.0, 60_000.0, AUCTION_EXCLUDE, tagger=auction_tags)


PROVIDERS = {
    "property": property_,
    "food": food,
    "selfcare": selfcare,
    "cars": cars,
    "auction": auction,
}