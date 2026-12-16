import os, random
from pathlib import Path
import requests
from dotenv import load_dotenv

load_dotenv(Path(__file__).resolve().parent.parent / ".env")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}

# Domains that frequently block hotlinking or serve watermarked previews
BLOCKED_DOMAINS = (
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
)


def get(url, headers=None, **kw):
    r = requests.get(url, headers={**UA, **(headers or {})}, timeout=30, **kw)
    r.raise_for_status()
    return r.json()


def pick(cands, seen):
    random.shuffle(cands)
    for c in cands:
        if c["id"] not in seen and c["image_url"] and c["price"] > 0:
            return c
    raise LookupError("no fresh candidate found")


def _serper_photo(query):
    """Fetch a real, non-transparent JPEG photo via Serper Google Images."""
    api_key = os.getenv("SERPER_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError("Missing SERPER_API_KEY in .env")

    r = requests.post(
        "https://google.serper.dev/images",
        headers={"X-API-KEY": api_key, "Content-Type": "application/json"},
        json={"q": query, "num": 15, "gl": "us", "hl": "en"},
        timeout=30,
    )
    r.raise_for_status()
    images = r.json().get("images") or []
    random.shuffle(images)

    for img in images:
        url = img.get("imageUrl") or ""
        w = img.get("imageWidth") or 0
        h = img.get("imageHeight") or 0
        lower = url.lower()

        # Skip transparent PNG cutouts, tiny thumbnails, and watermarked stock sites
        if not url.startswith("http"):
            continue
        if ".png" in lower or ".svg" in lower or ".webp" in lower:
            continue
        if any(d in lower for d in BLOCKED_DOMAINS):
            continue
        if w < 450 or h < 300:
            continue

        return url
    return None


def _catalog_provider(prefix, catalog):
    def fetch(seen):
        candidates = list(enumerate(catalog, start=1))
        random.shuffle(candidates)
        for idx, (title, price, query) in candidates:
            item_id = f"{prefix}-{idx}"
            if item_id in seen:
                continue
            img = _serper_photo(query)
            if img:
                return {
                    "id": item_id,
                    "image_url": img,
                    "price": float(price),
                    "currency": "USD",
                    "title": title,
                    "url": None,
                }
        raise LookupError(f"no fresh candidate found for {prefix}")
    return fetch


# ---------- Food (Open Prices - real grocery photos & receipt prices) ----------
def open_prices(tags, lo, hi):
    def fetch(seen):
        tag = random.choice(tags)
        base_params = {
            "currency": os.getenv("FOOD_CURRENCY", "USD"),
            "order_by": "-date",
            "size": 100,
            "product__categories_tags__contains": tag,
        }

        data = get("https://prices.openfoodfacts.org/api/v1/prices", params={**base_params, "page": 1})
        total_pages = data.get("pages") or 1

        if total_pages > 1:
            page = random.randint(1, min(5, total_pages))
            if page > 1:
                data = get("https://prices.openfoodfacts.org/api/v1/prices", params={**base_params, "page": page})

        c = []
        for it in data.get("items", []):
            p = it.get("product") or {}
            if p.get("image_url") and lo <= (it.get("price") or 0) <= hi:
                c.append({
                    "id": f"op-{it['id']}",
                    "image_url": p["image_url"],
                    "price": round(it["price"], 2),
                    "currency": it["currency"],
                    "title": p.get("product_name") or "Unknown product",
                    "url": f"https://prices.openfoodfacts.org/prices/{it['id']}",
                })
        return pick(c, seen)
    return fetch


food = open_prices(["en:snacks", "en:beverages", "en:dairies", "en:breakfast-cereals"], 1, 30)


# ---------- Property (Real US Homes + Serper Real Estate Photos) ----------
PROPERTY_CATALOG = [
    ("4 Bed, 3 Bath Craftsman House - Portland, OR", 685000, "craftsman house exterior front yard real estate"),
    ("3 Bed, 2 Bath Suburban Ranch - Austin, TX", 475000, "suburban ranch house exterior driveway real estate"),
    ("5 Bed, 4 Bath Victorian Home - San Francisco, CA", 2450000, "san francisco victorian house exterior street view"),
    ("4 Bed, 2.5 Bath Colonial House - Columbus, OH", 389000, "two story colonial house exterior front yard"),
    ("3 Bed, 2 Bath Brick Bungalow - Denver, CO", 540000, "denver brick bungalow house exterior"),
    ("4 Bed, 3.5 Bath Modern Farmhouse - Nashville, TN", 825000, "modern farmhouse exterior front porch real estate"),
    ("2 Bed, 2 Bath Mid-Century Modern Home - Palm Springs, CA", 910000, "palm springs mid century modern house exterior"),
    ("4 Bed, 3 Bath Tudor Revival Home - Seattle, WA", 1150000, "tudor revival house exterior front yard"),
    ("3 Bed, 2.5 Bath Spanish Mediterranean Villa - Tampa, FL", 760000, "spanish style stucco house exterior florida"),
    ("5 Bed, 4.5 Bath Contemporary Luxury Home - Scottsdale, AZ", 1690000, "luxury desert modern house exterior pool"),
]
property_ = _catalog_provider("prop", PROPERTY_CATALOG)


# ---------- Self Care (Real Retail Products + Serper Photos) ----------
SELFCARE_CATALOG = [
    ("Dyson Supersonic Hair Dryer", 429.99, "Dyson Supersonic hair dryer box retail photo"),
    ("La Mer Crème de la Mer Moisturizing Cream (2 oz)", 390.00, "La Mer Creme de la Mer jar skincare"),
    ("Le Labo Santal 33 Eau de Parfum (100 ml)", 322.00, "Le Labo Santal 33 perfume bottle"),
    ("CeraVe Hydrating Facial Cleanser (16 oz)", 17.99, "CeraVe Hydrating Facial Cleanser bottle"),
    ("Aesop Resurrection Aromatique Hand Wash (500 ml)", 43.00, "Aesop Resurrection hand wash bottle"),
    ("Olaplex No. 3 Hair Perfector (3.3 oz)", 30.00, "Olaplex No 3 Hair Perfector bottle"),
    ("Philips Sonicare DiamondClean 9000 Toothbrush", 249.99, "Philips Sonicare DiamondClean 9000 toothbrush"),
    ("The Ordinary Niacinamide 10% + Zinc 1% Serum", 6.00, "The Ordinary Niacinamide 10 Zinc 1 bottle"),
    ("Sol de Janeiro Brazilian Bum Bum Cream (240 ml)", 48.00, "Sol de Janeiro Brazilian Bum Bum Cream jar"),
    ("Baccarat Rouge 540 Eau de Parfum (70 ml)", 365.00, "Maison Francis Kurkdjian Baccarat Rouge 540 bottle"),
]
selfcare = _catalog_provider("sc", SELFCARE_CATALOG)


# ---------- Cars (Real Used/New Vehicles + Serper Photos) ----------
CARS_CATALOG = [
    ("2021 Honda Civic Sedan LX", 19800, "2021 Honda Civic sedan exterior parked"),
    ("2022 Ford F-150 XLT SuperCrew 4WD", 38500, "2022 Ford F-150 XLT exterior photo"),
    ("2020 Toyota RAV4 XLE AWD", 26400, "2020 Toyota RAV4 XLE exterior photo"),
    ("2023 Tesla Model 3 Long Range", 34900, "2023 Tesla Model 3 exterior street"),
    ("2019 Porsche 911 Carrera S", 108500, "2019 Porsche 911 Carrera S exterior"),
    ("2018 Jeep Wrangler Unlimited Sahara", 27900, "2018 Jeep Wrangler Unlimited Sahara exterior"),
    ("2022 Mazda MX-5 Miata Club", 28500, "2022 Mazda MX-5 Miata exterior"),
    ("2021 BMW M3 Competition", 67900, "2021 BMW M3 Competition exterior"),
    ("2017 Subaru Outback 2.5i Limited", 16500, "2017 Subaru Outback Limited exterior"),
    ("2023 Rivian R1T Adventure Quad-Motor", 64000, "Rivian R1T electric pickup truck exterior"),
]
cars = _catalog_provider("car", CARS_CATALOG)


# ---------- Auction / Collectibles (Real Items + Serper Photos) ----------
AUCTION_CATALOG = [
    ("Omega Speedmaster Professional Moonwatch", 5400, "Omega Speedmaster Professional Moonwatch wrist shot"),
    ("LEGO Star Wars Millennium Falcon UCS (75192)", 849, "LEGO 75192 Millennium Falcon built display"),
    ("1999 Pokémon Base Set Charizard Holo #4", 420, "1999 Pokemon Base Set Charizard Holo card"),
    ("Fender American Professional II Stratocaster", 1699, "Fender American Professional II Stratocaster guitar"),
    ("Leica M6 35mm Film Rangefinder Camera", 3150, "Leica M6 35mm film camera photo"),
    ("Sony PlayStation 5 Pro Console", 699, "Sony PlayStation 5 Pro console"),
    ("Air Jordan 1 Retro High OG Chicago (2015)", 1450, "Air Jordan 1 Retro High OG Chicago sneakers"),
    ("1 oz American Gold Eagle Bullion Coin", 2750, "1 oz American Gold Eagle coin photo"),
    ("Apple MacBook Pro 16-inch M3 Max", 3199, "Apple MacBook Pro 16 inch space black desk"),
    ("Rolex Submariner Date 126610LN", 13200, "Rolex Submariner Date 126610LN watch"),
]
auction = _catalog_provider("auc", AUCTION_CATALOG)


# Order here = round order in the game. Keys must match config.json.
PROVIDERS = {
    "property": property_,
    "food": food,
    "selfcare": selfcare,
    "cars": cars,
    "auction": auction,
}