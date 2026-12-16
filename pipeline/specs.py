"""Spec-tag extraction shown under each item title (size, brand, mileage, grade...)."""
import re

UNIT_MAP = {"floz": "fl oz", "oz": "oz", "ml": "mL", "l": "L", "liter": "L", "liters": "L", "litre": "L",
            "litres": "L", "g": "g", "kg": "kg", "lb": "lb", "lbs": "lb", "ct": "ct", "count": "ct", "pack": "pack"}
SIZE_RE = re.compile(r"(?<![\w.])(\d+(?:\.\d+)?)[\s-]*(fl\.?\s*oz|oz|ml|liters?|litres?|kg|lbs?|ct|count|pack|g|l)\b", re.I)
ELECTRONIC_RE = re.compile(r"\b(electric|sonic|dryer|trimmer|straightener|flat iron|curling|clipper|shaver|razor|toothbrush|diffuser)\b", re.I)
MULTI_BRANDS = ("La Roche-Posay", "The Ordinary", "Estée Lauder", "Estee Lauder", "Paula's Choice", "Tom Ford",
                "Yves Saint Laurent", "Giorgio Armani", "Jo Malone", "Elizabeth Arden", "Philips Norelco", "Oral-B",
                "Bath & Body Works", "Maison Margiela", "Drunk Elephant", "Glow Recipe", "Sol de Janeiro", "Kiehl's",
                "Dr. Dennis Gross", "Charlotte Tilbury", "Dolce & Gabbana", "Jean Paul Gaultier", "Paco Rabanne")
GENERIC_FIRST = {"the", "new", "vintage", "mens", "men's", "womens", "women's", "original", "classic", "pro",
                 "premium", "luxury", "electric", "sealed", "graded", "psa", "cgc", "bgs", "signed", "autographed"}


def pull_size(title):
    """Return (title without the size, '12 oz'-style tag or None)."""
    m = SIZE_RE.search(title)
    if not m:
        return title, None
    unit = re.sub(r"[\s.]", "", m.group(2).lower())
    tag = f"{m.group(1)} {UNIT_MAP.get(unit, unit)}"
    clean = title[: m.start()] + title[m.end():]
    clean = re.sub(r"\(\s*\)|\[\s*\]", "", clean)
    clean = re.sub(r"\s{2,}", " ", clean).strip(" -–,|")
    return (clean, tag) if len(clean) >= 4 else (title, tag)


def leading_brand(title):
    low = title.lower()
    for b in MULTI_BRANDS:
        if low.startswith(b.lower()):
            return b, title[len(b):].lstrip(" -–:,")
    words = title.split()
    first = words[0].strip(",:-–") if words else ""
    if len(first) >= 2 and first.lower() not in GENERIC_FIRST and re.match(r"^[A-Za-z][\w'’&.+-]*$", first):
        if first.isupper() and len(first) > 4:
            first = first.capitalize()
        return first, title[len(words[0]):].lstrip(" -–:,")
    return None, title


def selfcare_tags(raw):
    """Brand + volume; electronics get brand only."""
    title, size = pull_size(raw.strip())
    tags = []
    brand, rest = leading_brand(title)
    if brand:
        tags.append(brand)
        if len(rest) >= 6:
            title = rest
    spf = re.search(r"\b(SPF\s*\d+)\b", raw, re.I)
    if spf:
        tags.append(spf.group(1).upper())
    if size and not ELECTRONIC_RE.search(raw):
        tags.append(size)
    return title, tags[:3]


AUCTION_KINDS = (
    ("Trading card", r"\b(card|pok[eé]mon|booster|magic the gathering)\b"),
    ("Watch", r"\b(watch|speedmaster|submariner|carrera|black bay)\b"),
    ("Guitar", r"\b(guitar|stratocaster|les paul)\b"),
    ("Coin", r"\b(coin|eagle)\b"),
    ("Sneakers", r"\b(jordan|sneaker|nike|yeezy)\b"),
    ("Camera", r"\b(camera|leica)\b"),
    ("LEGO set", r"\blego\b"),
    ("Comic book", r"\b(comic|cgc)\b"),
    ("Synthesizer", r"\bsynth"),
    ("Laptop", r"\bmacbook\b"),
    ("Memorabilia", r"\b(jersey|basketball|autograph|memorabilia)\b"),
)
AUCTION_CONDITION = (("sealed", "Sealed"), ("autographed", "Signed"), ("signed", "Signed"), ("vintage", "Vintage"),
                     ("limited edition", "Limited edition"), ("refurbished", "Refurbished"),
                     ("pre-owned", "Pre-owned"), ("used", "Used"))


def auction_tags(raw):
    """General info: kind of item, grade, year, size, condition."""
    title, tags = raw.strip(), []
    for label, rx in AUCTION_KINDS:
        if re.search(rx, title, re.I):
            tags.append(label)
            break
    g = re.search(r"\b((?:PSA|CGC|BGS|SGC)\s*\d+(?:\.\d+)?)\b", title, re.I)
    if g:
        tags.append(g.group(1).upper())
    mm = re.search(r"\b(\d{2})\s?mm\b", title, re.I)
    if mm:
        tags.append(f"{mm.group(1)} mm")
    oz = re.search(r"\b(\d+)\s*oz\b", title, re.I)
    if oz:
        tags.append(f"{oz.group(1)} oz")
    yr = re.search(r"\b(19\d\d|20[0-2]\d)\b", title)
    if yr:
        tags.append(yr.group(1))
    for word, label in AUCTION_CONDITION:
        if re.search(rf"\b{word}\b", title, re.I) and label not in tags:
            tags.append(label)
            break
    return title, tags[:4]