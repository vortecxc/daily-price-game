const $ = (s) => document.querySelector(s);
const sfx = (n, a) => { try { window.SFX && window.SFX[n] && window.SFX[n](a); } catch {} };
const ana = (n, ...a) => { try { return window.Analytics && window.Analytics[n] && window.Analytics[n](...a); } catch {} };
const DEG = 360;
const START_VAL = 5;
const MIN_POS = 0.00001;
const MIN_TURNS = 6;
const MIN_CUM = -MIN_TURNS * DEG;
const MAX_TURNS = 10;
const MAX_CUM = MAX_TURNS * DEG;
const MAX_GUESS = START_VAL * 10 ** MAX_TURNS;
const TRACK_R = 96;
const NUM_DOTS = 24;
const DOT_STEP = 360 / NUM_DOTS;
const DIST = [1, 2, 4, 7, 10, 13, 15, 14, 11, 8, 5, 3, 2, 1];
const UNL_CAT_ORDER = ["property", "food", "selfcare", "cars", "auction"];
const NO_CUTOUT_CATS = new Set(["property", "cars"]);
const AI_CUTOUT_CATS = new Set(["food", "selfcare", "auction"]);
const SAVE_KEY = "tagd-saves-v3";
const DIAL_HINT_SESSION_KEY = "tagd-dial-hint-seen";
const LOCK_BUFFER_MS = 650;
const VERDICT_ERROR_PCT = { perfect: 2, tagged: 20, solid: 50, ballpark: 90, wayOff: 1500 };
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

let cfg, itemsById = new Map(), allItems = [], items = [], rnd = 0, res = [], mode = "daily", cur = "USD";
let cum = 0, typing = false, busy = false, shownScore = 0;
let lockReadyAt = 0, lockBufferTimer = null;
let lastDot = 0, dotEls = [];
let catPools = {}, catDecks = {}, currentView = "guess", breakdownTimer = null;
let activeDailyDate = "", isReplayRun = false, devFilterCat = "all", devPrevItem = null, devPrevImgIdx = 0, devPrevMode = "intended";
let dialHintShownThisSession = false;

const decs = (n) => (n === 0 || n >= 100 ? 0 : n >= 1 ? 2 : n >= 0.01 ? 3 : n >= 0.0001 ? 4 : 5);
const money = (n, c) => new Intl.NumberFormat(cfg.locale, { style: "currency", currency: c, maximumFractionDigits: decs(n) }).format(n);
const compactMoney = (n, c) => {
  const abs = Math.abs(n);
  if (abs < 1_000_000) return money(n, c);
  const options = abs >= 1e15
    ? { style: "currency", currency: c, notation: "scientific", maximumSignificantDigits: 3 }
    : { style: "currency", currency: c, notation: "compact", compactDisplay: "short", maximumFractionDigits: 2 };
  return new Intl.NumberFormat(cfg.locale, options).format(n);
};
const sym = (c) => (new Intl.NumberFormat(cfg.locale, { style: "currency", currency: c }).formatToParts(1).find((p) => p.type === "currency") || { value: c }).value;
const fmt = (v) => new Intl.NumberFormat("en-US", { maximumFractionDigits: decs(v) }).format(v);
const total = () => res.reduce((s, r) => s + r.pts, 0);
const score = (g, a) => Math.round(cfg.pointsPerRound * Math.max(0, 1 - Math.abs(Math.log(g / a)) / Math.log(cfg.tolerance)));
const pulse = (el) => { el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter"); };
const show = (id) => {
  ["menu", "game", "results"].forEach((x) => ($("#" + x).hidden = x !== id));
  document.body.classList.toggle("on-results", id === "results");
  if (id === "results") window.scrollTo(0, 0);
  pulse($("#" + id));
};

function go(fn) {
  if (busy) return;
  if (reduce) return fn();
  busy = true; sfx("whoosh");
  const w = $("#wipe");
  w.style.transition = "transform .3s cubic-bezier(.7,0,.3,1)"; w.style.transform = "translateX(0)";
  setTimeout(() => {
    fn(); w.style.transform = "translateX(101%)";
    setTimeout(() => { w.style.transition = "none"; w.style.transform = "translateX(-101%)"; busy = false; }, 320);
  }, 320);
}

/* ---------- Cutout & Original Image Fallback Resolution ---------- */
const brokenImages = new Set();
const resolvedFallbacks = new Map();

function isCutoutPath(url, it = null) {
  if (!url) return false;
  if (it && typeof it.cutout === "string" && it.cutout.trim() === url) return true;
  return /(?:^|\/)cutouts\//i.test(url);
}

function deriveFallbackUrls(url, it, explicitNonCutouts = []) {
  const out = [];
  const add = (u) => {
    const clean = String(u || "").trim();
    if (clean && clean !== url && !out.includes(clean)) out.push(clean);
  };

  const exts = [".jpg", ".png", ".webp", ".jpeg"];
  const cat = String(it.category || "").trim();
  const id = String(it.id || "").trim();

  [
    it.raw_image,
    it.rawImage,
    it.originalImage,
    it.origImage,
    it.original_image,
    it.sourceImage,
    it.srcImage
  ].forEach(add);

  explicitNonCutouts.forEach(add);

  if (id) {
    for (const ext of exts) {
      add(`data/img/${id}${ext}`);
    }
  }

  const m = String(url || "").match(/^(.*?)(?:^|\/)cutouts\/(.+)$/i);
  const rawFile = m ? m[2] : String(url || "").replace(/^.*?(?:data\/img|images)\//i, "");
  const slashIdx = rawFile.lastIndexOf("/");
  const subDir = slashIdx >= 0 ? rawFile.slice(0, slashIdx + 1) : "";
  const file = slashIdx >= 0 ? rawFile.slice(slashIdx + 1) : rawFile;
  const stem = file.replace(/\.[^.]+$/, "");
  const noIndex = stem.replace(/[_-]\d+$/, "");
  const noSuffix = noIndex.replace(/[_-](?:cutout|nobg|no-bg|bg|transparent)$/i, "");

  const stems = [];
  [id, stem, noIndex, noSuffix].forEach((s) => {
    if (s && !stems.includes(s)) stems.push(s);
  });

  const dirs = ["data/img/", "images/"];
  if (subDir) {
    dirs.unshift(`data/img/${subDir}`);
    dirs.push(`images/${subDir}`);
  }
  if (cat) {
    dirs.push(`data/img/${cat}/`, `images/${cat}/`);
  }

  for (const dir of dirs) {
    for (const s of stems) {
      for (const ext of exts) {
        add(`${dir}${s}${ext}`);
      }
    }
  }

  [it.imageUrl, it.image_url, it.remoteImage, it.thumb].forEach(add);

  return out;
}

function probeFirstValidUrl(urls) {
  return new Promise((resolve) => {
    let i = 0;
    const next = () => {
      if (i >= urls.length) { resolve(""); return; }
      const candidate = urls[i++];
      const probe = new Image();
      probe.onload = () => (probe.naturalWidth > 0 ? resolve(candidate) : next());
      probe.onerror = () => next();
      probe.src = candidate;
    };
    next();
  });
}

function resolveItemMedia(it) {
  const allowCutout = !NO_CUTOUT_CATS.has(it.category) && it.cutout !== false;
  const rawList = [];
  const pushUnique = (u) => {
    const clean = String(u || "").trim();
    if (clean && !rawList.includes(clean)) rawList.push(clean);
  };

  if (allowCutout && typeof it.cutout === "string") pushUnique(it.cutout);
  if (Array.isArray(it.images)) it.images.forEach(pushUnique);
  pushUnique(it.image);

  const nonCutouts = rawList.filter((u) => !isCutoutPath(u, it));
  const out = [];
  const seen = new Set();

  const pushEntry = (url, fallbackUrls, forceCut, isFallback) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ url, fallbackUrls, forceCut, isFallback });
  };

  for (const u of rawList) {
    const cutPath = isCutoutPath(u, it);

    if (!allowCutout && cutPath) {
      if (resolvedFallbacks.has(u)) {
        pushEntry(resolvedFallbacks.get(u), [], false, true);
      } else if (nonCutouts.length) {
        pushEntry(nonCutouts[0], [], false, true);
      } else {
        const derived = deriveFallbackUrls(u, it, nonCutouts);
        if (derived.length) pushEntry(derived[0], derived.slice(1), false, true);
      }
      continue;
    }

    if (brokenImages.has(u)) {
      if (resolvedFallbacks.has(u)) {
        pushEntry(resolvedFallbacks.get(u), [], false, true);
        continue;
      }
      if (nonCutouts.length) {
        pushEntry(nonCutouts[0], [], false, true);
        continue;
      }
    }

    const fallbackUrls = deriveFallbackUrls(u, it, nonCutouts);
    const forceCut = !allowCutout ? false : cutPath ? true : (typeof it.cutout === "boolean" ? it.cutout : null);
    pushEntry(u, fallbackUrls, forceCut, false);
  }

  return out;
}

/* ---------- Title & Spec Tag Normalization ---------- */
const BLOCKED_SOURCE_TAGS = new Set([
  "grocery", "amazon", "walmart", "target", "kohl's", "kohls", "sephora", "ulta",
  "ulta beauty", "best buy", "ebay", "stockx", "goat", "poshmark", "mercari",
  "chrono24", "tcgplayer", "zillow", "redfin", "realtor", "realtor.com",
  "carmax", "cars.com", "autotrader", "bring a trailer", "nordstrom", "macy's",
  "macys", "cvs", "walgreens", "costco", "sam's club", "instacart", "wayfair",
  "home depot", "lowe's", "lowes", "google", "google shopping", "open food facts",
  "modern jewels & watches", "sports collectibles", "steel city collectibles",
  "sweetwater", "zzounds", "topper fine jewelers", "silver state foundry",
  "autographia", "onebioshop", "jones", "goop", "sprouts", "gusta",
  "blue ridge honey company", "oral-b"
]);

function isBlockedSourceTag(tag) {
  const low = String(tag || "").trim().toLowerCase();
  if (!low || BLOCKED_SOURCE_TAGS.has(low)) return true;
  if (/^(?:ebay|walmart|amazon|target)\s*-\s*/i.test(low)) return true;
  if (/\.(com|org|net|io|co)\b/.test(low)) return true;
  return false;
}

function toMetricUnitTag(rawTag) {
  const s = String(rawTag || "").trim();
  const m = s.match(/^(?:(\d+)\s*[x×]\s*)?(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|ml|l|g|kg|oz|lbs?)$/i);
  if (!m) return null;
  const mult = m[1] ? Math.max(1, parseInt(m[1], 10)) : 1;
  const num = parseFloat(m[2]) * mult;
  const unit = m[3].toLowerCase().replace(/[\s.]+/g, "");
  if (unit === "ml") return `${Math.round(num).toLocaleString("en-US")} mL`;
  if (unit === "l") return `${Math.round(num * 1000).toLocaleString("en-US")} mL`;
  if (unit === "floz") return `${Math.round(num * 29.5735).toLocaleString("en-US")} mL`;
  if (unit === "g") return `${Math.round(num).toLocaleString("en-US")} g`;
  if (unit === "kg") return `${Math.round(num * 1000).toLocaleString("en-US")} g`;
  if (unit === "oz") return `${Math.round(num * 28.3495).toLocaleString("en-US")} g`;
  if (unit === "lb" || unit === "lbs") return `${Math.round(num * 453.592).toLocaleString("en-US")} g`;
  return null;
}

function isAllowedAuctionTag(tag) {
  const s = String(tag || "").trim();
  return (
    /^(?:PSA|CGC|BGS|SGC)\s*\d+(?:\.\d+)?$/i.test(s) ||
    /^(?:PSA\/DNA|JSA\s*COA|Beckett\s*COA|Signed)$/i.test(s) ||
    /^\d{2}mm$/i.test(s) ||
    /^Automatic$/i.test(s) ||
    /^\d{2}(?:\.\d+)?-inch$/i.test(s) ||
    /^(?:M[1-9](?:\s+(?:Pro|Max|Ultra))?|Intel\s+Core\s+i[3579])$/i.test(s) ||
    /^\d+\s*GB\s*RAM$/i.test(s) ||
    /^(?:1\/\d+|\d+(?:\.\d+)?)\s*oz$/i.test(s) ||
    /^(?:19|20)\d{2}$/.test(s) ||
    /^#\d+$/.test(s) ||
    /^(?:UCS|Holo|Analog|Chicago|Moonshine Gold|6th Pick Inscription|Nike|G7)$/i.test(s) ||
    /^(?:\d{4,8}|[A-Z0-9]{5,12})$/i.test(s)
  );
}

function normalizeItem(raw, keyId = "") {
  const id = String(raw.id || keyId || "").trim();
  const cat = raw.category || "auction";
  const origTitle = String(raw.title || "").trim();
  let title = origTitle;
  const extractedTags = [];
  const forcedTags = new Set();

  const canonicalTag = (t) =>
    String(t || "")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\b(\d+(?:\.\d+)?)\s*Beds\b/i, "$1 Bed")
      .replace(/\b(\d+(?:\.\d+)?)\s*Baths\b/i, "$1 Bath");

  const pushTag = (t, forceKeep = false) => {
    const clean = canonicalTag(t);
    if (!clean || isBlockedSourceTag(clean)) return;
    if (cat === "auction" && !isAllowedAuctionTag(clean)) return;
    const key = clean.toLowerCase().replace(/s$/, "");
    if (!extractedTags.some((x) => x.toLowerCase().replace(/s$/, "") === key)) {
      extractedTags.push(clean);
    }
    if (forceKeep) forcedTags.add(clean.toLowerCase());
  };

  if (cat === "property") {
    const bedM = title.match(/\b(\d+(?:\.\d+)?)\s*(?:beds?|bd|bedrooms?)\b/i);
    const bathM = title.match(/\b(\d+(?:\.\d+)?)\s*(?:baths?|ba|bathrooms?)\b/i);
    const sqftM = title.match(/\b([1-9][0-9,]{2,5})\s*(?:sq\.?\s*ft|sqft)\b/i);

    if (bedM) pushTag(`${bedM[1]} Bed`);
    if (bathM) pushTag(`${bathM[1]} Bath`);
    if (sqftM) pushTag(`${sqftM[1]} sq ft`);

    const parts = title.split(/\s+-\s+/);
    const loc = parts.length > 1 ? parts.slice(1).join(" - ").trim() : "";
    let desc = parts[0]
      .replace(/\(?\b\d+(?:\.\d+)?\s*(?:beds?|bd|bedrooms?)\b,?\s*/gi, "")
      .replace(/\(?\b\d+(?:\.\d+)?\s*(?:baths?|ba|bathrooms?)\b,?\s*/gi, "")
      .replace(/\(\s*[1-9][0-9,]{2,5}\s*(?:sq\.?\s*ft|sqft)\s*\)/gi, "")
      .replace(/\b[1-9][0-9,]{2,5}\s*(?:sq\.?\s*ft|sqft)\b/gi, "")
      .replace(/^[\s,|\-–—()]+|[\s,|\-–—()]+$/g, "")
      .trim();

    if (!desc || /^home$/i.test(desc)) desc = "Single-Family Home";
    title = loc ? `${desc} - ${loc}` : desc;
  } else if (cat === "food" || cat === "selfcare") {
    const sizeRe = /\s*(?:\(|-\s*)((?:\d+\s*[x×]\s*)?\d+(?:\.\d+)?\s*(?:fl\.?\s*oz|oz|ml|l|g|kg|lb|lbs|pack|ct|count))\s*\)?$/i;
    const sm = title.match(sizeRe);
    if (sm) {
      const metric = toMetricUnitTag(sm[1]);
      pushTag(metric || sm[1], true);
      title = title.slice(0, sm.index).trim();
    }
  } else if (cat === "cars") {
    const driveM = title.match(/\b(AWD|4WD|RWD|FWD)\b/);
    if (driveM) {
      pushTag(driveM[1], true);
      title = title.replace(new RegExp(`\\s*\\b${driveM[1]}\\b\\s*`, "g"), " ").trim();
    }
  }

  for (const t of (raw.tags || [])) {
    if (cat === "food" || cat === "selfcare") {
      const metric = toMetricUnitTag(t);
      pushTag(metric || t, true);
    } else {
      pushTag(t, true);
    }
  }

  if (cat === "cars") {
    const hasMileage = extractedTags.some((t) => /\b(?:mi|miles|km)\b/i.test(t));
    if (!hasMileage) {
      pushTag("New", true);
    }
  }

  const titleLower = title.toLowerCase();
  const finalTags = extractedTags.filter((t) => {
    const tl = t.toLowerCase();
    if (forcedTags.has(tl)) return true;
    if (titleLower.includes(tl)) return false;
    const stem = tl.replace(/s$/, "");
    return !(stem.length >= 4 && titleLower.includes(stem));
  });

  const clean = {
    ...raw,
    id,
    rawTitle: origTitle,
    title: title || origTitle,
    tags: finalTags
  };
  delete clean.date;
  delete clean.sourceDate;
  return clean;
}

/* ---------- Deterministic Daily Seeded Refresh System ---------- */
function getLocalDateStr(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function getDayIndex(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  return Math.floor(Date.UTC(y, (m || 1) - 1, d || 1) / 86400000);
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(arr, seedStr) {
  const a = arr.slice();
  const rand = mulberry32(hashSeed(seedStr));
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function getDailyItemsForDate(dateStr) {
  const dayIdx = getDayIndex(dateStr);
  const roundItems = [];
  const fallbackPool = allItems;

  for (const cat of UNL_CAT_ORDER) {
    const pool = catPools[cat] || [];
    if (!pool.length) {
      if (fallbackPool.length) {
        const rand = mulberry32(hashSeed(`tagd-daily-fb:${dateStr}:${cat}`));
        roundItems.push(fallbackPool[Math.floor(rand() * fallbackPool.length)]);
      }
      continue;
    }
    const len = pool.length;
    const cycle = Math.floor(dayIdx / len);
    const offset = ((dayIdx % len) + len) % len;
    const cycleDeck = seededShuffle(pool, `tagd-daily-v1:${cat}:cycle-${cycle}`);
    roundItems.push(cycleDeck[offset]);
  }

  return roundItems;
}

/* ---------- Human-readable guess offset formatter ---------- */
function fmtMultiplier(m) {
  if (m >= 999) return "999";
  if (m >= 10)  return `${Math.round(m)}`;
  return m.toFixed(1).replace(/\.0$/, "");
}

function formatOffset(guess, actual) {
  const diff = guess - actual;
  const pct = (Math.abs(diff) / Math.max(1e-5, actual)) * 100;
  const tone = pct <= 10 ? "close" : pct <= 35 ? "near" : "far";

  if (pct <= 1.5) {
    return { short: "SPOT ON", detail: "SPOT ON", tone: "close" };
  }

  if (diff > 0) {
    const mult = guess / Math.max(1e-5, actual);
    if (mult < 2) {
      const p = Math.round(pct);
      return { short: `+${p}% OVER`, detail: `+${p}% TOO HIGH`, tone };
    }
    const mStr = fmtMultiplier(mult);
    return { short: `${mStr}× OVER`, detail: `${mStr}× TOO HIGH`, tone: "far" };
  } else {
    const mult = actual / Math.max(1e-5, guess);
    if (mult < 2) {
      const p = Math.round(pct);
      return { short: `-${p}% UNDER`, detail: `-${p}% TOO LOW`, tone };
    }
    const mStr = fmtMultiplier(mult);
    return { short: `${mStr}× UNDER`, detail: `${mStr}× TOO LOW`, tone: "far" };
  }
}

/* ---------- Persistent run progress & category-ordered unlimited pool ---------- */
function shuffleArray(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function buildCategoryPools(rawData) {
  itemsById = new Map();
  catPools = {};
  allItems = [];
  for (const cat of UNL_CAT_ORDER) catPools[cat] = [];

  const entries = Array.isArray(rawData)
    ? rawData.map((it, idx) => [String(it.id || `item-${idx}`), it])
    : Object.entries(rawData || {});

  for (const [keyId, rawIt] of entries) {
    const it = normalizeItem(rawIt, keyId);
    if (!it.id || itemsById.has(it.id)) continue;
    itemsById.set(it.id, it);
    if (!catPools[it.category]) catPools[it.category] = [];
    catPools[it.category].push(it);
    allItems.push(it);
  }

  allItems.sort((a, b) => a.id.localeCompare(b.id));
  catDecks = {};
  for (const cat of Object.keys(catPools)) {
    catPools[cat].sort((a, b) => a.id.localeCompare(b.id));
    catDecks[cat] = shuffleArray(catPools[cat]);
  }
}

function drawUnlimitedRound() {
  const roundItems = [];
  const fallbackPool = allItems;

  for (const cat of UNL_CAT_ORDER) {
    const pool = catPools[cat] || [];
    if (!pool.length) {
      if (fallbackPool.length) {
        roundItems.push(fallbackPool[Math.floor(Math.random() * fallbackPool.length)]);
      }
      continue;
    }
    if (!catDecks[cat] || !catDecks[cat].length) {
      catDecks[cat] = shuffleArray(pool);
    }
    roundItems.push(catDecks[cat].pop());
  }

  return roundItems;
}

function loadSaves() {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVE_KEY) || "{}");
    return { daily: raw.daily || null, unlimited: raw.unlimited || null };
  } catch {
    return { daily: null, unlimited: null };
  }
}

function writeSaves(saves) {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(saves)); } catch {}
}

function getValidSave(m) {
  const saves = loadSaves();
  const s = saves[m];
  if (!s) return null;
  if (m === "daily") {
    const todayKey = getLocalDateStr();
    if (s.puzzleKey !== todayKey) return null;
    return s;
  }
  return Array.isArray(s.items) && s.items.length ? s : null;
}

function saveProgress(completed = false) {
  if (!items.length || mode === "preview") return;
  const saves = loadSaves();

  if (mode === "unlimited" && completed) {
    saves.unlimited = null;
    writeSaves(saves);
    return;
  }

  const todayKey = getLocalDateStr();
  saves[mode] = {
    puzzleKey: mode === "daily" ? todayKey : "unlimited",
    items: mode === "unlimited" ? items.map((it) => normalizeItem(it, it.id)) : undefined,
    rnd,
    res: res.slice(),
    cum,
    typing,
    typedText: $("#typed") ? $("#typed").value : "",
    view: currentView,
    activeSec: ana("getRunActiveSec") || 0,
    completed
  };
  writeSaves(saves);
}

/* ---------- Rolling mechanical odometer for live score ---------- */
function setOdometerStatic(el, value) {
  el.textContent = String(Math.max(0, Math.round(value)));
}

function rollOdometer(el, fromVal, toVal, duration = 1250, withTicks = false) {
  const from = Math.max(0, Math.round(fromVal));
  const to = Math.max(0, Math.round(toVal));

  if (reduce || from === to) {
    setOdometerStatic(el, to);
    return;
  }

  const endStr = String(to);
  const len = endStr.length;
  const wrap = document.createElement("span");
  wrap.className = "odo";

  const animations = [];
  for (let col = 0; col < len; col++) {
    const pow = 10 ** (len - 1 - col);
    const startTicks = Math.floor(from / pow);
    const endTicks = Math.floor(to / pow);
    const rawDiff = Math.max(1, endTicks - startTicks);
    const steps = Math.min(20, rawDiff);
    const baseTick = endTicks - steps;

    const colEl = document.createElement("span");
    colEl.className = "odo-col";
    const strip = document.createElement("span");
    strip.className = "odo-strip";

    for (let s = 0; s <= steps; s++) {
      const digit = ((baseTick + s) % 10 + 10) % 10;
      const cell = document.createElement("span");
      cell.textContent = String(digit);
      strip.appendChild(cell);
    }

    colEl.appendChild(strip);
    wrap.appendChild(colEl);

    const endPct = (steps / (steps + 1)) * 100;
    const anim = strip.animate(
      [
        { transform: "translateY(0%)" },
        { transform: `translateY(-${endPct}%)` }
      ],
      {
        duration: duration - (len - 1 - col) * 70,
        delay: col * 55,
        easing: "cubic-bezier(0.16, 1, 0.3, 1)",
        fill: "forwards"
      }
    );
    animations.push(anim);
  }

  el.replaceChildren(wrap);

  if (withTicks) {
    let tickCount = 0;
    const maxTicks = Math.min(11, Math.max(4, Math.round((to - from) / 8)));
    const iv = setInterval(() => {
      sfx("odoTick");
      if (++tickCount >= maxTicks) clearInterval(iv);
    }, Math.max(78, Math.floor((duration * 0.75) / maxTicks)));
  }

  Promise.all(animations.map((a) => a.finished)).then(() => {
    setOdometerStatic(el, to);
  }).catch(() => {
    setOdometerStatic(el, to);
  });
}

/* ---------- Flying points animation into the live score tracker ---------- */
function flyPointsToScore(pts, fromScore, toScore) {
  const srcEl = $("#pts");
  const dstEl = $("#liveScore");
  const tracker = $("#scoreTracker");

  if (reduce || !srcEl || !dstEl || pts <= 0) {
    shownScore = toScore;
    if (dstEl) setOdometerStatic(dstEl, toScore);
    return;
  }

  setTimeout(() => {
    const sRect = srcEl.getBoundingClientRect();
    const dRect = dstEl.getBoundingClientRect();
    if (!sRect.width || !dRect.width) {
      shownScore = toScore;
      setOdometerStatic(dstEl, toScore);
      return;
    }

    const flyer = document.createElement("div");
    flyer.className = "fly-pts";
    flyer.textContent = `+${pts}`;
    flyer.style.left = `${sRect.left + sRect.width / 2}px`;
    flyer.style.top = `${sRect.top + sRect.height / 2}px`;
    document.body.appendChild(flyer);

    const dx = (dRect.left + dRect.width / 2) - (sRect.left + sRect.width / 2);
    const dy = (dRect.top + dRect.height / 2) - (sRect.top + sRect.height / 2);

    const anim = flyer.animate(
      [
        { transform: "translate(-50%, -50%) scale(1.15)", opacity: 1 },
        { transform: `translate(calc(-50% + ${dx * 0.45}px), calc(-50% + ${dy * 0.45 - 32}px)) scale(0.95)`, opacity: 1, offset: 0.48 },
        { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(0.6)`, opacity: 0.15 }
      ],
      { duration: 680, easing: "cubic-bezier(.22, 1, .36, 1)", fill: "forwards" }
    );

    anim.onfinish = () => {
      flyer.remove();
      sfx("scoreAdd");
      tracker.classList.remove("score-pop");
      void tracker.offsetWidth;
      tracker.classList.add("score-pop");
      rollOdometer(dstEl, shownScore, toScore, 1300, true);
      shownScore = toScore;
    };
  }, 420);
}

/* ---------- Image fitting + missing-cutout fallback ---------- */
let photoFitter, devFitter;
const alphaCache = new Map();
const aiCutoutCache = new Map();
let aiModulePromise = null;
let aiQueue = Promise.resolve();

function hasTransparentBorder(img) {
  try {
    const w = 64, h = 64;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, w, h);
    const d = g.getImageData(0, 0, w, h).data;

    let edge = 0, clear = 0;
    const check = (x, y) => {
      edge++;
      if (d[(y * w + x) * 4 + 3] < 240) clear++;
    };
    for (let x = 0; x < w; x++) { check(x, 0); check(x, h - 1); }
    for (let y = 0; y < h; y++) { check(0, y); check(w - 1, y); }
    return clear / edge > 0.35;
  } catch {
    return false;
  }
}

function getAiCutout(src, itemMeta = null) {
  if (!src) return Promise.resolve(null);
  if (aiCutoutCache.has(src)) return aiCutoutCache.get(src);

  const job = (aiQueue = aiQueue.then(async () => {
    const t0 = performance.now();
    try {
      if (!aiModulePromise) {
        aiModulePromise = import("https://esm.sh/@imgly/background-removal@1.7.0");
      }
      const { removeBackground } = await aiModulePromise;
      const blob = await removeBackground(src, {
        model: "isnet_quint8",
        output: { format: "image/png" }
      });

      const blobUrl = URL.createObjectURL(blob);
      const cutImg = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = blobUrl;
      });

      const w = cutImg.naturalWidth, h = cutImg.naturalHeight;
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(cutImg, 0, 0);
      URL.revokeObjectURL(blobUrl);

      const d = g.getImageData(0, 0, w, h).data;
      let x0 = w, y0 = h, x1 = 0, y1 = 0, kept = 0;
      for (let p = 0; p < w * h; p++) {
        if (d[p * 4 + 3] > 16) {
          kept++;
          const x = p % w, y = (p / w) | 0;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
      if (kept < w * h * 0.08) {
        ana("aiCutout", { item: itemMeta, success: false, durationMs: performance.now() - t0 });
        return null;
      }

      const pad = Math.max(14, Math.round(Math.max(x1 - x0, y1 - y0) * 0.06));
      const cx = Math.max(0, x0 - pad), cy = Math.max(0, y0 - pad);
      const cw = Math.min(w, x1 + pad + 1) - cx, ch = Math.min(h, y1 + pad + 1) - cy;
      const out = document.createElement("canvas");
      out.width = cw;
      out.height = ch;
      out.getContext("2d").drawImage(c, cx, cy, cw, ch, 0, 0, cw, ch);
      ana("aiCutout", { item: itemMeta, success: true, durationMs: performance.now() - t0 });
      return out.toDataURL("image/png");
    } catch {
      ana("aiCutout", { item: itemMeta, success: false, durationMs: performance.now() - t0 });
      return null;
    }
  }));

  aiCutoutCache.set(src, job);
  return job;
}

function makeFitter(img, frame, stage) {
  let reqId = 0;
  let lastResolved = { url: "", isCutout: false, nw: 0, nh: 0, fw: 0, fh: 0 };

  const fit = () => {
    const sw = stage.clientWidth, sh = stage.clientHeight;
    const iw = img.naturalWidth, ih = img.naturalHeight;
    if (!sw || !sh || !iw || !ih) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxW = Math.min(sw, iw / dpr);
    const maxH = Math.min(sh, ih / dpr);
    const ar = iw / ih;

    let w = maxW;
    let h = w / ar;
    if (h > maxH) {
      h = maxH;
      w = h * ar;
    }

    frame.style.width = Math.max(1, Math.floor(w)) + "px";
    frame.style.height = Math.max(1, Math.floor(h)) + "px";
    frame.classList.add("ready");
  };

  new ResizeObserver(fit).observe(stage);

  const loadImgElement = (url) =>
    new Promise((resolve) => {
      if (!url) {
        img.removeAttribute("src");
        resolve(false);
        return;
      }
      let targetHref = url;
      try { targetHref = new URL(url, location.href).href; } catch {}
      if (img.src === targetHref && img.complete) {
        resolve(img.naturalWidth > 0);
        return;
      }
      img.onload = () => resolve(img.naturalWidth > 0);
      img.onerror = () => resolve(false);
      img.src = url;
    });

  return {
    async load(src, category = "", forceCutout = null, fallbackSrcs = [], onFallback = null, alreadyFallback = false, itemMeta = null, onResolved = null) {
      const id = ++reqId;
      frame.classList.remove("ready", "cutout");

      let resolvedUrl = src;
      let usedFallback = !!alreadyFallback;
      let primaryFailed = false;

      let ok = await loadImgElement(resolvedUrl);
      if (id !== reqId) return;

      if (!ok || !img.naturalWidth) {
        primaryFailed = true;
        brokenImages.add(resolvedUrl);
        const list = Array.isArray(fallbackSrcs) ? fallbackSrcs : (fallbackSrcs ? [fallbackSrcs] : []);
        for (const candidate of list) {
          if (!candidate || candidate === resolvedUrl) continue;
          const fbOk = await loadImgElement(candidate);
          if (id !== reqId) return;
          if (fbOk && img.naturalWidth) {
            resolvedFallbacks.set(src, candidate);
            resolvedUrl = candidate;
            forceCutout = false;
            ok = true;
            usedFallback = true;
            break;
          }
        }
      }

      if (primaryFailed) {
        ana("imageError", itemMeta || { category }, {
          context: onResolved ? "game" : "dev_preview",
          failedUrl: src,
          recoveredUrl: ok ? resolvedUrl : "",
        });
      }

      if (!ok || !img.naturalWidth) return;

      if (usedFallback) {
        forceCutout = false;
        if (typeof onFallback === "function") onFallback(resolvedUrl);
      }

      const canCutout = !NO_CUTOUT_CATS.has(category) && forceCutout !== false && !usedFallback;
      let isCutout = canCutout ? forceCutout : false;

      if (isCutout === null) {
        if (alphaCache.has(resolvedUrl)) {
          isCutout = alphaCache.get(resolvedUrl);
        } else {
          isCutout = hasTransparentBorder(img);
          alphaCache.set(resolvedUrl, isCutout);
        }
      }

      frame.classList.toggle("cutout", !!isCutout);
      fit();

      const updateMetrics = () => {
        const r = frame.getBoundingClientRect();
        lastResolved = {
          url: resolvedUrl,
          isCutout: !!isCutout,
          nw: img.naturalWidth || 0,
          nh: img.naturalHeight || 0,
          fw: Math.round(r.width || 0),
          fh: Math.round(r.height || 0)
        };
      };
      updateMetrics();
      if (typeof onResolved === "function") {
        onResolved({ hasCutout: !!isCutout, usedAiCutout: false, usedFallback });
      }

      if (!isCutout && canCutout && AI_CUTOUT_CATS.has(category)) {
        const aiUrl = await getAiCutout(resolvedUrl, itemMeta || { category });
        if (id !== reqId) return;
        if (aiUrl) {
          const aiOk = await loadImgElement(aiUrl);
          if (id !== reqId) return;
          if (aiOk && img.naturalWidth) {
            resolvedUrl = aiUrl;
            isCutout = true;
            alphaCache.set(aiUrl, true);
            frame.classList.add("cutout");
            fit();
            updateMetrics();
            if (typeof onResolved === "function") {
              onResolved({ hasCutout: true, usedAiCutout: true, usedFallback });
            }
          }
        }
      }
    },
    getMetrics() {
      const r = frame.getBoundingClientRect();
      return {
        ...lastResolved,
        nw: img.naturalWidth || lastResolved.nw,
        nh: img.naturalHeight || lastResolved.nh,
        fw: Math.round(r.width || lastResolved.fw),
        fh: Math.round(r.height || lastResolved.fh)
      };
    }
  };
}

function setPhoto(entry, category = "", itemMeta = null) {
  if (!photoFitter || !entry) return;
  photoFitter.load(
    entry.url,
    category,
    entry.forceCut,
    entry.fallbackUrls,
    (fallbackUrl) => {
      entry.url = fallbackUrl;
      entry.fallbackUrls = [];
      entry.forceCut = false;
      entry.isFallback = true;
    },
    entry.isFallback,
    itemMeta,
    (status) => ana("roundImageResolved", status)
  );
}

function renderTags(tags) {
  $("#tags").replaceChildren(...(tags || []).map((t, i) => {
    const s = document.createElement("span");
    s.textContent = t; s.style.animationDelay = `${i * 60}ms`;
    return s;
  }));
}

/* ---------- Infinite circular slider ---------- */
const lim = () => [MIN_CUM, MAX_CUM];
const val = () => {
  if (cum <= MIN_CUM + 1) return 0;
  if (cum >= MAX_CUM) return START_VAL * 10 ** MAX_TURNS;
  const raw = START_VAL * 10 ** (cum / DEG);
  if (raw >= 50) return Math.round(raw);
  if (raw >= 1) return Math.round(raw * 100) / 100;
  if (raw >= 0.01) return Math.round(raw * 1000) / 1000;
  if (raw >= 0.0001) return Math.round(raw * 10000) / 10000;
  return Math.max(MIN_POS, Math.round(raw * 100000) / 100000);
};

function updateDots() {
  if (!dotEls.length) return;
  const wrap = ((cum % 360) + 360) % 360;
  for (let i = 0; i < dotEls.length; i++) {
    let diff = Math.abs(wrap - i * DOT_STEP);
    if (diff > 180) diff = 360 - diff;
    dotEls[i].classList.toggle("lit", diff <= 9);
  }
}

function render() {
  const t = fmt(val());
  $("#num").textContent = t;
  $("#cur").textContent = sym(cur);
  if ($("#wheelCur")) $("#wheelCur").textContent = cur;

  const scale = Math.min(1, 6.8 / (t.length + 1.5));
  $("#readout").style.fontSize = `calc(var(--d) * ${(0.15 * scale).toFixed(4)})`;

  const rad = (cum * Math.PI) / 180;
  const hx = (TRACK_R * Math.sin(rad)).toFixed(2);
  const hy = (-TRACK_R * Math.cos(rad)).toFixed(2);
  const handle = $("#handle");
  if (handle) handle.setAttribute("transform", `translate(${hx}, ${hy})`);
  updateDots();
}

function rolledDigits(a, b) {
  const sa = String(Math.floor(a)), sb = String(Math.floor(b));
  if (sa.length !== sb.length) return Math.max(sa.length, sb.length);
  let diff = 0;
  for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) diff++;
  return Math.max(1, diff);
}

function setCum(c, silent = false) {
  const [a, b] = lim();
  const prev = cum;
  const prevVal = val();
  cum = Math.max(a, Math.min(b, c));
  const delta = cum - prev;
  const newVal = val();
  render();

  if (delta === 0) return;

  const hitMax = cum === b && prev < b;
  const hitMin = cum === a && prev > a;

  const curDot = Math.round(cum / DOT_STEP);
  if (curDot !== lastDot) {
    lastDot = curDot;
    if (!silent && !hitMax && !hitMin) sfx("tick", newVal);
  }

  if (newVal !== prevVal && !silent && !hitMax) {
    sfx("numRoll", { digits: rolledDigits(prevVal, newVal), dir: newVal > prevVal ? 1 : -1 });
    if (!reduce) $("#num").animate([{ transform: "translateY(-1px)" }, { transform: "translateY(0)" }], 65);
  }

  if (hitMax && !silent) {
    sfx("max");
    ana("dialLimit", { hitMax: true });
    if (!reduce) $("#handle .handle-glow").animate([{ opacity: 0.95 }, { opacity: 0.25 }], 320);
  }
  if (hitMin && !silent) {
    ana("dialLimit", { hitMin: true });
  }

  if (!silent) saveProgress(false);
}

function touched() { $("#helpText").style.opacity = 0; }

function initWheel() {
  const dial = $("#dial");
  const svg = dial.querySelector("svg");
  const svgNS = "http://www.w3.org/2000/svg";

  let dotsWrap = $("#trackDots");
  if (!dotsWrap && svg) {
    svg.querySelectorAll(".origin-dot, .cardinal-dot").forEach((el) => el.remove());
    dotsWrap = document.createElementNS(svgNS, "g");
    dotsWrap.id = "trackDots";
    const handleEl = $("#handle");
    if (handleEl) svg.insertBefore(dotsWrap, handleEl);
    else svg.appendChild(dotsWrap);
  }

  dotEls = [];
  if (dotsWrap) {
    dotsWrap.replaceChildren();
    for (let i = 0; i < NUM_DOTS; i++) {
      const rad = (i * DOT_STEP * Math.PI) / 180;
      const isOrigin = i === 0;
      const isCardinal = i % (NUM_DOTS / 4) === 0;
      const dot = document.createElementNS(svgNS, "circle");
      dot.setAttribute("cx", (TRACK_R * Math.sin(rad)).toFixed(2));
      dot.setAttribute("cy", (-TRACK_R * Math.cos(rad)).toFixed(2));
      dot.setAttribute("r", isOrigin ? "3.5" : isCardinal ? "2.6" : "2");
      dot.setAttribute("class", "track-dot" + (isOrigin ? " origin" : isCardinal ? " cardinal" : ""));
      dotsWrap.appendChild(dot);
      dotEls.push(dot);
    }
  }

  let drag = false, last = 0;
  const ang = (e) => {
    const b = dial.getBoundingClientRect();
    return (Math.atan2(e.clientX - (b.left + b.width / 2), -(e.clientY - (b.top + b.height / 2))) * 180) / Math.PI;
  };

  dial.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    drag = true;
    dial.classList.add("dragging");
    dial.setPointerCapture(e.pointerId);
    ana("dialInteract", "drag");

    const a = ang(e);
    const curMod = ((cum % 360) + 360) % 360;
    const targetMod = ((a % 360) + 360) % 360;
    let snap = targetMod - curMod;
    if (snap > 180) snap -= 360;
    if (snap < -180) snap += 360;

    last = a;
    touched();
    if (Math.abs(snap) > 18) setCum(cum + snap);
  });

  dial.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const a = ang(e);
    let d = a - last;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    last = a;
    setCum(cum + d);
  });

  const endDrag = () => { drag = false; dial.classList.remove("dragging"); };
  dial.addEventListener("pointerup", endDrag);
  dial.addEventListener("pointercancel", endDrag);

  let wheelAcc = 0;
  dial.addEventListener("wheel", (e) => {
    e.preventDefault();
    touched();
    const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 300 : e.deltaY;
    let ticks = 0;

    if (Math.abs(dy) >= 50) {
      ticks = Math.sign(dy) * Math.max(1, Math.round(Math.abs(dy) / 100));
      wheelAcc = 0;
    } else {
      wheelAcc += dy;
      if (Math.abs(wheelAcc) < 40) return;
      ticks = Math.trunc(wheelAcc / 40);
      wheelAcc -= ticks * 40;
    }

    const curTick = Math.round(cum / DOT_STEP);
    if (ticks !== 0) ana("dialInteract", "wheel");
    setCum((curTick - ticks) * DOT_STEP);
  }, { passive: false });

  dial.addEventListener("keydown", (e) => {
    const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (k) {
      e.preventDefault();
      touched();
      ana("dialInteract", "key");
      const curTick = Math.round(cum / DOT_STEP);
      setCum((curTick + k * (e.shiftKey ? 4 : 1)) * DOT_STEP);
    }
  });

  $("#toggleType").onclick = () => { setTyping(true); ana("toggleInput", true); saveProgress(false); };
  $("#toggleSlider").onclick = () => { setTyping(false); ana("toggleInput", false); saveProgress(false); };
  $("#typed").addEventListener("input", (e) => { fmtTyped(e.target); saveProgress(false); });
  $("#typed").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { lock("enter_key"); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Backspace" || e.key === "Delete") { sfx("type", "back"); ana("typeInteract", "back"); }
    else if (/^[0-9.]$/.test(e.key)) { sfx("type", "char"); ana("typeInteract", "char"); }
  });
}

function fmtTyped(el) {
  const before = el.value.slice(0, el.selectionStart).replace(/[^0-9.]/g, "").length;
  const s = el.value.replace(/[^0-9.]/g, ""), i = s.indexOf(".");
  let ip = i < 0 ? s : s.slice(0, i), dp = i < 0 ? null : s.slice(i + 1).replace(/\./g, "").slice(0, 5);
  ip = ip.replace(/^0+(?=\d)/, ""); if (ip === "" && dp !== null) ip = "0";
  if (Number(`${ip}${dp === null ? "" : `.${dp}`}`) > MAX_GUESS) {
    ip = String(MAX_GUESS);
    dp = null;
  }
  const out = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dp === null ? "" : "." + dp);
  el.value = out;
  let c = 0, p = 0; for (; p < out.length && c < before; p++) if (/[0-9.]/.test(out[p])) c++;
  el.setSelectionRange(p, p);
}
const typedVal = () => Math.min(MAX_GUESS, parseFloat($("#typed").value.replace(/,/g, "")) || 0);

function setTyping(on, preserveVal = false) {
  if (on === typing) return;
  if (!on && !preserveVal && $("#typed").value.trim() !== "") {
    const tv = typedVal();
    setCum(tv > 0 ? Math.max(MIN_CUM + DOT_STEP, Math.log10(tv / START_VAL) * DEG) : MIN_CUM, true);
  }
  typing = on;
  updateDialHint();
  $("#wheelWrap").classList.toggle("is-typing", on);
  $("#dialStage").inert = on;
  $("#dialStage").setAttribute("aria-hidden", String(on));
  $("#typeWrap").inert = !on;
  $("#typeWrap").setAttribute("aria-hidden", String(!on));
  $("#typeSym").textContent = sym(cur);
  $("#typedCur").textContent = cur;
  if (on && !preserveVal) {
    $("#typed").value = val() > 0 ? fmt(val()) : "";
    $("#typed").focus();
    $("#typed").select();
  } else if (!on && !preserveVal) {
    $("#toggleType").focus();
  }
}

function updateDialHint() {
  const helpText = $("#helpText");
  if (typing || rnd !== 0 || currentView !== "guess" || dialHintShownThisSession) {
    helpText.style.opacity = 0;
    return;
  }
  dialHintShownThisSession = true;
  try {
    if (sessionStorage.getItem(DIAL_HINT_SESSION_KEY) === "1") {
      helpText.style.opacity = 0;
      return;
    }
    sessionStorage.setItem(DIAL_HINT_SESSION_KEY, "1");
  } catch {}
  helpText.style.opacity = 1;
}

/* ---------- Flow & Resume ---------- */
function armLockBuffer() {
  const btn = $("#lock");
  if (!btn) return;
  lockReadyAt = performance.now() + LOCK_BUFFER_MS;
  btn.disabled = true;
  clearTimeout(lockBufferTimer);
  lockBufferTimer = setTimeout(() => {
    btn.disabled = false;
  }, LOCK_BUFFER_MS);
}

function getGuessVerdict(g, actualPrice) {
  const ratio = Math.max(g, actualPrice) / Math.min(g, actualPrice);
  const within = (errorPct) => ratio <= 1 + errorPct / 100;
  if (within(VERDICT_ERROR_PCT.perfect)) return { text: "PIXEL PERFECT!", effect: "perfect" };
  if (within(VERDICT_ERROR_PCT.tagged)) return { text: "TAG'D IT", effect: "tagged" };
  if (within(VERDICT_ERROR_PCT.solid)) return { text: "SOLID GUESS", effect: null };
  if (within(VERDICT_ERROR_PCT.ballpark)) return { text: g > actualPrice ? "HIGHBALL" : "LOWBALL", effect: null };
  if (within(VERDICT_ERROR_PCT.wayOff)) return { text: "WAY OFF", effect: "far" };
  return { text: "Bro?", effect: "far" };
}

function populateReveal(r) {
  const pts = r.pts, g = r.guess, actualPrice = r.price;
  const verdict = getGuessVerdict(g, actualPrice);
  const offInfo = formatOffset(g, actualPrice);
  $("#verdict").textContent = verdict.text;
  $("#off").textContent = offInfo.detail;
  $("#pts").textContent = `+${pts}`;
  $("#ptsMax").textContent = `/ ${cfg.pointsPerRound} PTS`;
  $("#youSaid").textContent = compactMoney(g, cur); $("#actual").textContent = money(actualPrice, cur);

  const logLo = Math.log(Math.max(MIN_POS, Math.min(g, actualPrice))) - Math.log(2.5);
  const logHi = Math.log(Math.max(MIN_POS, Math.max(g, actualPrice))) + Math.log(2.5);
  const pos = (v) => ((Math.log(Math.max(MIN_POS, v)) - logLo) / (logHi - logLo)) * 100;
  $("#mYou").style.left = pos(g) + "%"; $("#mAct").style.left = pos(actualPrice) + "%";
  $("#seg").style.left = Math.min(pos(g), pos(actualPrice)) + "%"; $("#seg").style.width = Math.abs(pos(g) - pos(actualPrice)) + "%";
  $("#next").textContent = rnd === items.length - 1 ? "See results" : "Next item";
  return verdict.effect;
}

function playGuessFeedback(effect) {
  const burst = $("#sparkBurst");
  burst.classList.remove("play", "tagged", "perfect");
  if (reduce) return;
  if (effect === "tagged" || effect === "perfect") {
    void burst.offsetWidth;
    burst.classList.add("play", effect);
    sfx("sparkle");
  } else if (effect === "far") {
    const app = $(".app");
    app.classList.remove("far-miss");
    void app.offsetWidth;
    app.classList.add("far-miss");
  }
}

function start_(m, forceFresh = false, customItems = null) {
  mode = m;
  const existingDailySave = m === "daily" ? getValidSave("daily") : null;
  const isReplay = Boolean(m === "daily" && forceFresh && !customItems && existingDailySave && existingDailySave.completed);
  isReplayRun = isReplay;
  const saved = (forceFresh || customItems) ? null : getValidSave(m);
  const todayStr = getLocalDateStr();
  activeDailyDate = todayStr;

  if (customItems) {
    items = customItems.map((it) => normalizeItem(it, it.id));
  } else if (m === "daily") {
    items = getDailyItemsForDate(todayStr);
    if (saved && saved.completed) {
      res = saved.res.slice();
      rnd = items.length - 1;
      results(true);
      return;
    }
  } else {
    if (saved && !saved.completed) {
      items = saved.items.map((it) => normalizeItem(it, it.id));
    } else {
      items = drawUnlimitedRound();
    }
  }

  const isResume = Boolean(saved && !saved.completed);
  if (isResume) {
    rnd = Math.min(saved.rnd, items.length - 1);
    res = saved.res.slice();
    shownScore = total();
    setOdometerStatic($("#liveScore"), shownScore);
    $("#liveMax").textContent = `/${items.length * cfg.pointsPerRound}`;
    $("#modeTag").textContent = m === "daily" ? "DAILY" : "UNLIMITED";
    ana("runStart", {
      mode: m,
      totalRounds: items.length,
      startRound: rnd,
      isResume: true,
      isReplay: false,
      priorRounds: res,
      priorActiveSec: saved.activeSec || 0,
      maxPtsPerRound: cfg.pointsPerRound,
      dailyDate: m === "daily" ? todayStr : ""
    });
    ana("screenView", "game", { mode: m, is_resume: true, is_replay: false });
    show("game");
    showRound(saved);
  } else {
    rnd = 0; res = [];
    shownScore = 0;
    setOdometerStatic($("#liveScore"), 0);
    $("#liveMax").textContent = `/${items.length * cfg.pointsPerRound}`;
    $("#modeTag").textContent = m === "daily" ? "DAILY" : m === "preview" ? "DEV PREVIEW" : "UNLIMITED";
    ana("runStart", {
      mode: m,
      totalRounds: items.length,
      startRound: 0,
      isResume: false,
      isReplay,
      priorRounds: [],
      priorActiveSec: 0,
      maxPtsPerRound: cfg.pointsPerRound,
      dailyDate: m === "daily" ? todayStr : ""
    });
    ana("screenView", "game", { mode: m, is_resume: false, is_replay: isReplay });
    show("game");
    showRound(null);
  }
}

function showRound(saved = null) {
  const it = normalizeItem(items[rnd], items[rnd].id), c = cfg.categories[it.category];
  cur = it.currency || "USD";
  cum = saved ? saved.cum : 0;
  lastDot = Math.round(cum / DOT_STEP);
  currentView = saved ? saved.view : "guess";

  const media = resolveItemMedia(it);
  setPhoto(media[0], it.category, it);
  $("#cat").textContent = c.label;
  $("#itemTitle").textContent = it.title || "";
  renderTags(it.tags);
  $("#segs").innerHTML = items.map((_, i) => `<i class="${i < rnd ? "done" : i === rnd ? "now" : ""}"></i>`).join("");
  $("#count").textContent = `${rnd + 1}/${items.length}`;

  typing = !(saved && saved.typing);
  setTyping(!!(saved && saved.typing), true);
  if (saved && saved.typing) $("#typed").value = saved.typedText || "";

  if (currentView === "reveal" && res[rnd]) {
    populateReveal(res[rnd]);
    $("#guessView").hidden = true;
    $("#revealView").hidden = false;
  } else {
    currentView = "guess";
    $("#guessView").hidden = false;
    $("#revealView").hidden = true;
    armLockBuffer();
  }

  ana("roundShown", rnd, it, {
    view: currentView,
    inputMode: typing ? "typed" : "dial",
    isResumedRound: Boolean(saved)
  });

  pulse($("#leftCol")); pulse($(currentView === "reveal" ? "#revealView" : "#guessView"));
  render();
  saveProgress(false);
}

function lock(submitMethod = "button") {
  if ($("#guessView").hidden || performance.now() < lockReadyAt || $("#lock").disabled) return;
  const method = typeof submitMethod === "string" ? submitMethod : "button";
  const inputMethod = typing ? "typed" : "dial";
  const it = normalizeItem(items[rnd], items[rnd].id), g = typing ? typedVal() : val();
  if (!(g > 0)) {
    ana("guessInvalidZero", inputMethod);
    const w = typing ? $("#typeWrap") : $("#dial");
    w.classList.remove("shake"); void w.offsetWidth; w.classList.add("shake");
    return;
  }
  const prevTotal = total();
  const pct = (Math.abs(g - it.price) / it.price) * 100;
  const pts = Math.max(0, score(g, it.price));
  const verdict = getGuessVerdict(g, it.price);
  const media = resolveItemMedia(it);
  const entry = {
    id: it.id,
    category: it.category,
    title: it.title || cfg.categories[it.category]?.label || "Item",
    image: media[0]?.url || "",
    fallbackImages: media[0]?.fallbackUrls || [],
    guess: g,
    price: it.price,
    currency: cur,
    pts,
    pct
  };
  res.push(entry);
  const newTotal = total();

  ana("guessLocked", {
    roundIndex: rnd,
    item: it,
    guess: g,
    actual: it.price,
    pct,
    pts,
    maxPts: cfg.pointsPerRound,
    inputMethod,
    submitMethod: method,
    verdictText: verdict.text
  });

  sfx("lock"); setTimeout(() => sfx(pct <= 10 ? "good" : pct <= 35 ? "ok" : "bad"), 240);

  const feedback = populateReveal(entry);
  currentView = "reveal";
  $("#guessView").hidden = true; $("#revealView").hidden = false; pulse($("#revealView"));
  playGuessFeedback(feedback);

  saveProgress(false);
  flyPointsToScore(pts, prevTotal, newTotal);
}

/* ---------- Final score windup locked in exact sync with final tick ---------- */
function animateFinalScore(el, target, max, withTicks = true, onDone = null) {
  const to = Math.max(0, Math.round(target));
  const finalRatio = max > 0 ? Math.min(1, Math.max(0, to / max)) : 1;

  const applyFrame = (val, sc = 1) => {
    el.textContent = String(Math.round(val));
    el.style.transform = sc === 1 ? "" : `scale(${sc.toFixed(4)})`;
    el.style.marginRight = sc === 1 ? "" : `${Math.round(el.offsetWidth * (sc - 1))}px`;
  };

  if (reduce || !withTicks || to === 0) {
    applyFrame(to, 1);
    if (withTicks && to === 0) sfx("jackpotHit", 0);
    if (onDone) onDone();
    return;
  }

  applyFrame(0, 0.88);

  const delay = 250;
  const duration = 1400 + 750 * finalRatio;
  let lastTickTs = 0;
  let lastShownInt = 0;
  let startTs = 0;

  function step(ts) {
    if (!startTs) startTs = ts;
    const elapsed = ts - startTs;
    if (elapsed < delay) {
      requestAnimationFrame(step);
      return;
    }

    const p = Math.min(1, (elapsed - delay) / duration);
    const eased = 1 - Math.pow(1 - p, 2.75);
    const curVal = to * eased;
    const curInt = Math.round(curVal);
    const windupScale = 0.88 + 0.12 * eased;

    if (p >= 1 || curInt >= to) {
      applyFrame(to, 1);
      sfx("jackpotHit", finalRatio);
      if (onDone) onDone();
      return;
    }

    applyFrame(curVal, windupScale);

    const minGap = 36 + Math.pow(p, 2.0) * 145;
    if (curInt > lastShownInt && ts - lastTickTs >= minGap) {
      lastTickTs = ts;
      lastShownInt = curInt;
      sfx("slotTick", {
        scoreNorm: max > 0 ? curVal / max : 0,
        stepNorm: p
      });
    }

    requestAnimationFrame(step);
  }

  requestAnimationFrame(step);
}

/* ---------- Interactable single-open dropdown tabs for each round ---------- */
function renderBreakdown(entries) {
  const list = $("#breakdownList");
  $("#breakdownSub").textContent = "CLICK ANY ROUND FOR DETAILS";

  list.replaceChildren(...entries.map((r, i) => {
    const it = items[i] ? normalizeItem(items[i], items[i].id) : null;
    const c = cfg.categories[r.category] || { label: r.category };
    const offInfo = formatOffset(r.guess, r.price);
    const title = (it && it.title) || r.title || c.label;
    const media = it ? resolveItemMedia(it) : [];
    const thumb = (media[0] && media[0].url) || r.image || "";
    const fallbackThumbs = (media[0] && media[0].fallbackUrls) || r.fallbackImages || [];

    const diff = r.guess - r.price;
    const diffPrefix = diff > 0 ? "+" : diff < 0 ? "-" : "";
    const diffFormatted = `${diffPrefix}${compactMoney(Math.abs(diff), r.currency)}`;

    const logLo = Math.log(Math.max(MIN_POS, Math.min(r.guess, r.price))) - Math.log(2.5);
    const logHi = Math.log(Math.max(MIN_POS, Math.max(r.guess, r.price))) + Math.log(2.5);
    const pos = (v) => ((Math.log(Math.max(MIN_POS, v)) - logLo) / (logHi - logLo)) * 100;
    const pYou = pos(r.guess);
    const pAct = pos(r.price);

    const item = document.createElement("div");
    item.className = `box rd-item ${offInfo.tone}`;
    item.style.setProperty("--i", i);

    item.innerHTML = `
      <button type="button" class="rd-head" aria-expanded="false">
        <div class="rd-head-left">
          <span class="rd-num">#${i + 1}</span>
          <span class="cat">${c.label}</span>
        </div>
        <div class="rd-head-mid">
          <span class="rd-kv"><small>YOU</small> <b>${compactMoney(r.guess, r.currency)}</b></span>
          <span class="rd-vs">VS</span>
          <span class="rd-kv actual"><small>ACTUAL</small> <b>${money(r.price, r.currency)}</b></span>
        </div>
        <div class="rd-head-right">
          <span class="pill bd-pill ${offInfo.tone}">${offInfo.short}</span>
          <span class="rd-pts">+${r.pts}</span>
          <span class="rd-chev" aria-hidden="true">▾</span>
        </div>
      </button>
      <div class="rd-body">
        <div class="rd-body-inner">
          <div class="rd-detail-grid">
            ${thumb ? `<div class="bd-thumb"><img src="${thumb}" alt="" loading="lazy"></div>` : ""}
            <div class="rd-detail-main">
              <h4 class="bd-title"></h4>
              <div class="bd-mini-track" aria-hidden="true">
                <i class="bd-seg" style="left:${Math.min(pYou, pAct)}%;width:${Math.abs(pYou - pAct)}%"></i>
                <i class="bd-dot you" style="left:${pYou}%" title="Your guess"></i>
                <i class="bd-dot act" style="left:${pAct}%" title="Actual price"></i>
              </div>
              <div class="rd-stats-row">
                <div class="rd-stat"><small>YOUR GUESS</small><b>${compactMoney(r.guess, r.currency)}</b></div>
                <div class="rd-stat actual"><small>ACTUAL PRICE</small><b>${money(r.price, r.currency)}</b></div>
                <div class="rd-stat"><small>DIFFERENCE</small><b>${diffFormatted} (${offInfo.detail})</b></div>
                <div class="rd-stat gold"><small>SCORE</small><b>+${r.pts} / ${cfg.pointsPerRound} PTS</b></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    const thumbEl = item.querySelector(".bd-thumb img");
    if (thumbEl && fallbackThumbs.length) {
      thumbEl.addEventListener("error", async () => {
        brokenImages.add(thumb);
        const found = await probeFirstValidUrl(fallbackThumbs);
        ana("imageError", it || r, {
          context: "breakdown",
          failedUrl: thumb,
          recoveredUrl: found || "",
        });
        if (found) {
          resolvedFallbacks.set(thumb, found);
          thumbEl.src = found;
        }
      }, { once: true });
    }

    item.querySelector(".bd-title").textContent = title;

    const headBtn = item.querySelector(".rd-head");
    headBtn.onclick = () => {
      const willOpen = !item.classList.contains("open");
      list.querySelectorAll(".rd-item.open").forEach((other) => {
        if (other !== item) {
          other.classList.remove("open");
          const otherBtn = other.querySelector(".rd-head");
          if (otherBtn) otherBtn.setAttribute("aria-expanded", "false");
        }
      });
      item.classList.toggle("open", willOpen);
      headBtn.setAttribute("aria-expanded", String(willOpen));
      ana("ui", "breakdown_toggle", {
        round: i + 1,
        category: r.category,
        item_id: r.id || "",
        expanded: willOpen,
      });
      sfx("click");
    };

    return item;
  }));
}

function revealBreakdownSection() {
  const sec = $("#breakdownSection");
  const cue = $("#scrollCue");
  sec.hidden = false;
  cue.hidden = false;
  sec.classList.remove("open");
  cue.classList.remove("show");
  void sec.offsetWidth;
  sec.classList.add("open");
  cue.classList.add("show");
}

function results(fromSaved = false) {
  if (breakdownTimer) { clearTimeout(breakdownTimer); breakdownTimer = null; }
  const max = cfg.pointsPerRound * res.length, t = total();
  saveProgress(true);
  if (!fromSaved && mode !== "preview") recordGame(t, max);
  show("results");

  $("#breakdownSection").hidden = true;
  $("#breakdownSection").classList.remove("open");
  $("#scrollCue").hidden = true;
  $("#scrollCue").classList.remove("show");
  renderBreakdown(res);

  $("#scoreLabel").textContent = mode === "daily" ? "TODAY'S SCORE" : mode === "preview" ? "PREVIEW SCORE" : "YOUR SCORE";
  $("#max").textContent = `/ ${max}`;

  const idx = Math.min(DIST.length - 1, Math.floor((t / max) * DIST.length)), sum = DIST.reduce((a, b) => a + b);
  const topPct = Math.max(1, Math.round((100 * (DIST.slice(idx + 1).reduce((a, b) => a + b, 0) + DIST[idx] / 2)) / sum));
  $("#bars").innerHTML = DIST.map((v, i) => `<i class="${i === idx ? "me" : ""}" style="height:${(v / 15) * 100}%;animation-delay:${i * 40}ms"></i>`).join("");
  $("#top").textContent = `YOU: TOP ${topPct}%`;

  const best = res.reduce((a, b) => (b.pct < a.pct ? b : a));
  $("#best").textContent = cfg.categories[best.category].short || best.category;

  let n = 0;
  try {
    n = +localStorage.getItem("pcd-streak") || 0;
    const todayId = getLocalDateStr();
    const lastStreakId = localStorage.getItem("pcd-streak-id");
    if (!fromSaved && mode === "daily" && lastStreakId !== todayId) {
      localStorage.setItem("pcd-streak", ++n);
      localStorage.setItem("pcd-streak-id", todayId);
    }
  } catch {}
  n = Math.max(n, 1);
  $("#streak").textContent = `${n} ${n === 1 ? "DAY" : "DAYS"}`;

  const lifetime = getLifetimeStats();
  if (!fromSaved) {
    ana("runComplete", {
      mode,
      isReplay: isReplayRun,
      score: t,
      maxScore: max,
      rounds: res,
      streak: mode === "daily" ? n : lifetime.streak,
      topPercentile: topPct,
      bestCategory: best.category,
      lifetime,
    });
  } else {
    ana("dailyResultsRevisit", {
      score: t,
      maxScore: max,
      streak: n,
      topPercentile: topPct,
      lifetime,
    });
  }
  ana("screenView", "results", { mode, from_saved: fromSaved });

  $("#replayDaily").hidden = mode !== "daily";
  $("#again").textContent = mode === "unlimited" ? "Play again" : "Play unlimited";

  animateFinalScore($("#total"), t, max, !fromSaved, () => {
    breakdownTimer = setTimeout(revealBreakdownSection, reduce ? 0 : 180);
  });
}

function menu() {
  if (breakdownTimer) { clearTimeout(breakdownTimer); breakdownTimer = null; }
  if (ana("hasActiveRun")) ana("runAbandon", rnd, "menu");
  show("menu");

  const todayItems = getDailyItemsForDate(getLocalDateStr());
  const savedDaily = getValidSave("daily");
  const menuBtns = $(".menu-btns");
  let dailyStatus = "new";
  if (savedDaily && !savedDaily.completed) {
    dailyStatus = "resume";
    $("#btn-daily").textContent = `Daily · Resume (${savedDaily.rnd + 1}/${todayItems.length})`;
    $("#btn-replay-menu").hidden = true;
    if (menuBtns) menuBtns.classList.remove("has-replay");
  } else if (savedDaily && savedDaily.completed) {
    dailyStatus = "completed";
    $("#btn-daily").textContent = "Daily · Results";
    $("#btn-replay-menu").hidden = false;
    if (menuBtns) menuBtns.classList.add("has-replay");
  } else {
    $("#btn-daily").textContent = "Play daily";
    $("#btn-replay-menu").hidden = true;
    if (menuBtns) menuBtns.classList.remove("has-replay");
  }

  const savedUnl = getValidSave("unlimited");
  if (savedUnl && !savedUnl.completed) {
    $("#btn-unl").textContent = `Unlimited · Resume (${savedUnl.rnd + 1}/${savedUnl.items.length})`;
  } else {
    $("#btn-unl").textContent = "Unlimited";
  }

  ana("screenView", "menu", {
    daily_status: dailyStatus,
    has_unlimited_save: Boolean(savedUnl && !savedUnl.completed),
  });
}

function updateHeaderDate() {
  const d = new Date(), f = (o) => d.toLocaleDateString("en-US", o).toUpperCase();
  $("#date").textContent = `${f({ weekday: "short" })} · ${d.getDate()} ${f({ month: "short" })}`;
}

function tick() {
  const n = new Date(), m = new Date(n); m.setHours(24, 0, 0, 0);
  const s = Math.floor((m - n) / 1000), p = (x) => String(x).padStart(2, "0");
  $("#clock").textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;

  const nowDate = getLocalDateStr(n);
  if (activeDailyDate && nowDate !== activeDailyDate) {
    activeDailyDate = nowDate;
    updateHeaderDate();
    if (!$("#menu").hidden) menu();
  }
}

function syncMuteUI() {
  const m = window.SFX && window.SFX.muted;
  $("#muteBtn").textContent = m ? "SFX OFF" : "SFX ON";
  $("#muteBtn").classList.toggle("muted", !!m);
}

/* ---------- Dev Mode Row Database Inspector & Full-Res Preview ---------- */
function renderDevFilters() {
  const wrap = $("#devFilters");
  const cats = ["all", ...UNL_CAT_ORDER, ...Object.keys(catPools).filter((c) => !UNL_CAT_ORDER.includes(c))];

  wrap.replaceChildren(...cats.map((cat) => {
    const count = cat === "all" ? allItems.length : (catPools[cat] || []).length;
    const label = cat === "all" ? "ALL" : (cfg.categories[cat]?.label || cat).toUpperCase();
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dev-filter" + (devFilterCat === cat ? " active" : "");
    btn.textContent = `${label} (${count})`;
    btn.onclick = () => {
      devFilterCat = cat;
      sfx("click");
      ana("ui", "dev_filter", { category: cat });
      renderDevFilters();
      renderDevRows();
    };
    return btn;
  }));
}

function renderDevRows() {
  const list = $("#devList");
  const q = ($("#devSearch").value || "").trim().toLowerCase();

  const filtered = allItems.filter((it) => {
    if (devFilterCat !== "all" && it.category !== devFilterCat) return false;
    if (!q) return true;
    const hay = [
      it.id,
      it.category,
      it.title,
      it.rawTitle,
      String(it.price),
      it.currency,
      it.image,
      it.raw_image,
      ...(it.images || []),
      ...(it.tags || [])
    ].join(" ").toLowerCase();
    return hay.includes(q);
  });

  $("#devMeta").textContent = `SHOWING ${filtered.length} OF ${allItems.length} UNIQUE ITEMS · TODAY'S SEED: ${getLocalDateStr()} · CLICK ANY ROW TO PREVIEW FULL-RES IMAGE`;

  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No items match your filter.";
    list.replaceChildren(empty);
    return;
  }

  list.replaceChildren(...filtered.map((it) => {
    const c = cfg.categories[it.category] || { label: it.category };
    const media = resolveItemMedia(it);
    const primary = media[0] || { url: "", fallbackUrls: [], forceCut: false, isFallback: false };
    const thumb = primary.url;
    const allowCut = !NO_CUTOUT_CATS.has(it.category) && !primary.isFallback;

    const row = document.createElement("article");
    row.className = "dev-row";
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `Preview full resolution image for ${it.title}`);

    row.innerHTML = `
      <div class="dev-row-thumb">
        ${thumb ? `<img src="${thumb}" alt="" loading="lazy">` : ""}
        <span class="dev-row-hint">PREVIEW FULL RES</span>
      </div>
      <div class="dev-row-info">
        <div class="dev-row-top">
          <span class="dev-badge-cat">${c.label}</span>
          <span class="dev-badge-id">KEY: ${it.id || "—"}</span>
          <span class="dev-badge-id">PHOTOS: ${media.length}</span>
        </div>
        <h4 class="dev-row-title"></h4>
        ${it.rawTitle && it.rawTitle !== it.title ? `<p class="dev-row-raw"></p>` : ""}
        <div class="dev-tags"></div>
        <div class="dev-row-meta">
          <span>IMAGE: <b class="dev-img-path"></b></span>
          ${it.url ? `<span>SOURCE: <a href="${it.url}" target="_blank" rel="noopener noreferrer">Open original listing</a></span>` : ""}
        </div>
      </div>
      <div class="dev-row-side">
        <span class="dev-row-price">${money(it.price, it.currency || "USD")} <small>${it.currency || "USD"}</small></span>
        <button type="button" class="btn alt dev-close dev-test-btn">Test in game</button>
      </div>
    `;

    if (thumb) {
      const thumbWrap = row.querySelector(".dev-row-thumb");
      const thumbImg = thumbWrap.querySelector("img");
      const pathEl = row.querySelector(".dev-img-path");
      let usingFallback = !!primary.isFallback;

      const applyCutoutStyle = () => {
        if (!allowCut || usingFallback) {
          thumbWrap.classList.remove("cutout");
          return;
        }
        const isCut = typeof primary.forceCut === "boolean" ? primary.forceCut : hasTransparentBorder(thumbImg);
        thumbWrap.classList.toggle("cutout", isCut);
      };

      thumbImg.addEventListener("error", async () => {
        brokenImages.add(thumb);
        usingFallback = true;
        thumbWrap.classList.remove("cutout");
        const found = await probeFirstValidUrl(primary.fallbackUrls);
        if (found) {
          resolvedFallbacks.set(thumb, found);
          thumbImg.src = found;
          if (pathEl) pathEl.textContent = found;
        }
      }, { once: true });

      if (allowCut && !usingFallback && aiCutoutCache.has(thumb)) {
        aiCutoutCache.get(thumb).then((aiUrl) => {
          if (aiUrl && thumbImg && !usingFallback) {
            thumbImg.src = aiUrl;
            thumbWrap.classList.add("cutout");
          } else {
            applyCutoutStyle();
          }
        });
      } else if (thumbImg.complete && thumbImg.naturalWidth) {
        applyCutoutStyle();
      } else {
        thumbImg.addEventListener("load", applyCutoutStyle, { once: true });
      }
    }

    row.querySelector(".dev-row-title").textContent = it.title;
    const rawEl = row.querySelector(".dev-row-raw");
    if (rawEl) rawEl.textContent = `Raw title: ${it.rawTitle}`;
    row.querySelector(".dev-img-path").textContent = thumb || "—";

    const tagsEl = row.querySelector(".dev-tags");
    if (it.tags && it.tags.length) {
      it.tags.forEach((t) => {
        const sp = document.createElement("span");
        sp.textContent = t;
        tagsEl.appendChild(sp);
      });
    } else {
      tagsEl.remove();
    }

    const linkEl = row.querySelector("a");
    if (linkEl) linkEl.addEventListener("click", (e) => e.stopPropagation());

    row.querySelector(".dev-test-btn").onclick = (e) => {
      e.stopPropagation();
      ana("ui", "dev_test_in_game", { item_id: it.id || "", category: it.category || "" });
      closeDevPreview();
      closeDevModal();
      go(() => start_("preview", true, [it]));
    };

    row.onclick = () => openDevPreview(it);
    row.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        openDevPreview(it);
      }
    };

    return row;
  }));
}

async function updateDevPreviewImage() {
  if (!devPrevItem) return;
  const itemSnapshot = devPrevItem;
  const media = resolveItemMedia(itemSnapshot);
  if (devPrevImgIdx >= media.length) devPrevImgIdx = 0;
  const currentMedia = media[devPrevImgIdx] || { url: "", fallbackUrls: [], forceCut: false, isFallback: false };

  const nativeFrame = $("#devNativeFrame");
  const nativeImg = $("#devPrevNativeImg");

  const cycleBtn = $("#devPrevCycleImg");
  if (media.length > 1) {
    cycleBtn.hidden = false;
    cycleBtn.textContent = `NEXT PHOTO (${devPrevImgIdx + 1}/${media.length})`;
  } else {
    cycleBtn.hidden = true;
  }

  const isIntended = devPrevMode === "intended";
  $("#devIntendedFrame").hidden = !isIntended;
  nativeFrame.hidden = isIntended;
  $("#devPrevModeIntended").classList.toggle("active", isIntended);
  $("#devPrevModeNative").classList.toggle("active", !isIntended);

  $("#devPrevDims").textContent = "LOADING FULL RESOLUTION...";
  await devFitter.load(
    currentMedia.url,
    itemSnapshot.category,
    currentMedia.forceCut,
    currentMedia.fallbackUrls,
    null,
    currentMedia.isFallback
  );
  if (devPrevItem !== itemSnapshot) return;

  const m = devFitter.getMetrics();
  nativeFrame.classList.toggle("cutout", m.isCutout);
  nativeImg.src = m.url || currentMedia.url;

  const updatedMedia = resolveItemMedia(itemSnapshot);
  const totalPhotos = Math.max(1, updatedMedia.length);
  if (devPrevImgIdx >= totalPhotos) devPrevImgIdx = 0;
  if (totalPhotos > 1) {
    cycleBtn.hidden = false;
    cycleBtn.textContent = `NEXT PHOTO (${devPrevImgIdx + 1}/${totalPhotos})`;
  } else {
    cycleBtn.hidden = true;
  }

  $("#devPrevDims").textContent = `NATIVE RESOLUTION: ${m.nw} × ${m.nh} PX · INTENDED GAME FRAME: ${m.fw} × ${m.fh} PX · PHOTO ${devPrevImgIdx + 1}/${totalPhotos}`;
}

function openDevPreview(it) {
  sfx("click");
  devPrevItem = it;
  devPrevImgIdx = 0;
  devPrevMode = "intended";

  const c = cfg.categories[it.category] || { label: it.category };
  $("#devPrevTitle").textContent = it.title;

  const detailsEl = $("#devPrevDetails");
  const parts = [
    `<span>CATEGORY: <b>${c.label}</b></span>`,
    `<span>PRICE: <b>${money(it.price, it.currency || "USD")}</b></span>`,
    `<span>KEY: <b>${it.id || "—"}</b></span>`
  ];
  if (it.tags && it.tags.length) {
    parts.push(`<span>SPECS: <b>${it.tags.join(" · ")}</b></span>`);
  }
  detailsEl.innerHTML = parts.join("");

  $("#devPreviewOverlay").hidden = false;
  ana("modalOpen", "dev_preview", { item_id: it.id || "", category: it.category || "" });
  updateDevPreviewImage();
}

function closeDevPreview() {
  if (!$("#devPreviewOverlay").hidden) ana("modalClose", "dev_preview");
  $("#devPreviewOverlay").hidden = true;
  devPrevItem = null;
}

function openDevModal() {
  sfx("click");
  $("#devOverlay").hidden = false;
  ana("modalOpen", "dev_inspector", { total_items: allItems.length });
  renderDevFilters();
  renderDevRows();
  $("#devSearch").focus();
}

function closeDevModal() {
  closeDevPreview();
  if (!$("#devOverlay").hidden) ana("modalClose", "dev_inspector");
  $("#devOverlay").hidden = true;
}

function initDevInspector() {
  $("#devTabCount").textContent = String(allItems.length);
  $("#devTab").onclick = openDevModal;
  $("#devClose").onclick = () => { sfx("click"); closeDevModal(); };
  $("#devOverlay").addEventListener("click", (e) => {
    if (e.target === $("#devOverlay")) closeDevModal();
  });
  $("#devSearch").addEventListener("input", renderDevRows);

  devFitter = makeFitter($("#devPrevImg"), $("#devPrevFrame"), $("#devIntendedFrame"));
  $("#devPrevClose").onclick = () => { sfx("click"); closeDevPreview(); };
  $("#devPreviewOverlay").addEventListener("click", (e) => {
    if (e.target === $("#devPreviewOverlay")) closeDevPreview();
  });
  $("#devPrevModeIntended").onclick = () => {
    sfx("click");
    devPrevMode = "intended";
    ana("ui", "dev_preview_mode", { mode: "intended" });
    updateDevPreviewImage();
  };
  $("#devPrevModeNative").onclick = () => {
    sfx("click");
    devPrevMode = "native";
    ana("ui", "dev_preview_mode", { mode: "native" });
    updateDevPreviewImage();
  };
  $("#devPrevCycleImg").onclick = () => {
    if (!devPrevItem) return;
    const media = resolveItemMedia(devPrevItem);
    sfx("click");
    devPrevImgIdx = (devPrevImgIdx + 1) % Math.max(1, media.length);
    ana("ui", "dev_preview_photo", { item_id: devPrevItem.id || "", photo_index: devPrevImgIdx + 1 });
    updateDevPreviewImage();
  };
  $("#devPrevTestBtn").onclick = () => {
    if (!devPrevItem) return;
    const target = devPrevItem;
    ana("ui", "dev_test_in_game", { item_id: target.id || "", category: target.category || "" });
    closeDevPreview();
    closeDevModal();
    go(() => start_("preview", true, [target]));
  };

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("#devPreviewOverlay").hidden) closeDevPreview();
      else if (!$("#devOverlay").hidden) closeDevModal();
    }
  });
}

/* ---------- Stats history ---------- */
const HIST_KEY = "tagd-history-v1";
function loadHistory() {
  try { const h = JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); return Array.isArray(h) ? h : []; } catch { return []; }
}
function recordGame(t, max) {
  const h = loadHistory();
  h.push({ t: Date.now(), date: getLocalDateStr(), mode, total: t, max, rounds: res.map((r) => ({ c: r.category, p: r.pts, pct: Math.round(r.pct) })) });
  try { localStorage.setItem(HIST_KEY, JSON.stringify(h.slice(-500))); } catch {}
}

function getLifetimeStats() {
  const h = loadHistory();
  let streak = 0;
  try { streak = +localStorage.getItem("pcd-streak") || 0; } catch {}
  if (!h.length) {
    return {
      games: 0,
      dailyGames: 0,
      unlimitedGames: 0,
      avgScore: 0,
      avgScorePct: 0,
      avgPtsPerRound: 0,
      bestScore: 0,
      dailyAvg: null,
      unlimitedAvg: null,
      streak,
    };
  }
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const daily = h.filter((g) => g.mode === "daily");
  const unl = h.filter((g) => g.mode === "unlimited");
  const allRoundPts = h.flatMap((g) => (Array.isArray(g.rounds) ? g.rounds.map((r) => r.p || 0) : []));
  return {
    games: h.length,
    dailyGames: daily.length,
    unlimitedGames: unl.length,
    avgScore: Math.round(avg(h.map((g) => g.total))),
    avgScorePct: Math.round(avg(h.map((g) => (g.max > 0 ? (g.total / g.max) * 100 : 0)))),
    avgPtsPerRound: allRoundPts.length ? Math.round(avg(allRoundPts) * 100) / 100 : 0,
    bestScore: Math.max(...h.map((g) => g.total)),
    dailyAvg: daily.length ? Math.round(avg(daily.map((g) => g.total))) : null,
    unlimitedAvg: unl.length ? Math.round(avg(unl.map((g) => g.total))) : null,
    streak,
  };
}

function renderStats() {
  const h = loadHistory(), body = $("#statsBody");
  if (!h.length) { body.innerHTML = `<p class="muted">No games yet. Finish a round of five and your averages show up here.</p>`; return; }
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
  const max = h[h.length - 1].max, daily = h.filter((g) => g.mode === "daily"), unl = h.filter((g) => g.mode === "unlimited");
  const card = (k, v) => `<div class="stat-card"><small>${k}</small><b>${v}</b></div>`;
  const ppr = cfg.pointsPerRound;
  const cats = UNL_CAT_ORDER.map((c) => {
    const rs = h.flatMap((g) => g.rounds.filter((r) => r.c === c));
    if (!rs.length) return "";
    const a = avg(rs.map((r) => r.p));
    return `<div class="cat-row"><span>${cfg.categories[c]?.label || c}</span><i class="cat-bar"><u style="width:${Math.min(100, (a / ppr) * 100)}%"></u></i><b>${a.toFixed(0)} / ${ppr}</b><small>typical miss ${med(rs.map((r) => r.pct))}%</small></div>`;
  }).join("");
  const recent = h.slice(-12).map((g) => `<i title="${g.total}/${g.max}" style="height:${Math.max(4, (g.total / g.max) * 100)}%"></i>`).join("");
  body.innerHTML = `
    <div class="stat-grid">
      ${card("AVERAGE SCORE", `${Math.round(avg(h.map((g) => g.total)))} / ${max}`)}
      ${card("AVERAGE", `${Math.round(avg(h.map((g) => (g.total / g.max) * 100)))}%`)}
      ${card("BEST", Math.max(...h.map((g) => g.total)))}
      ${card("GAMES", h.length)}
      ${card("DAILY AVG", daily.length ? Math.round(avg(daily.map((g) => g.total))) : "-")}
      ${card("UNLIMITED AVG", unl.length ? Math.round(avg(unl.map((g) => g.total))) : "-")}
    </div>
    <small class="muted">BY CATEGORY</small><div class="cat-list">${cats}</div>
    <small class="muted">LAST ${Math.min(12, h.length)} GAMES</small><div class="recent-bars">${recent}</div>`;
}

/* ---------- How to play ---------- */
function renderHow() {
  const labels = UNL_CAT_ORDER.map((c) => cfg.categories[c]?.label || c).join(", ");
  $("#howBody").innerHTML = `
    <ol class="how-list">
      <li><b>Five items, five categories.</b> ${labels}. Your goal is to guess each real price tag.</li>
      <li><b>Spin the slider.</b> Drag the handle, use your scroll wheel, or press the arrow keys. It never ends: every full turn multiplies the price by 10. Prefer numbers? Tap <i>Type an answer</i>.</li>
      <li><b>Use the specs.</b> The tags under the title are clues: beds and baths, size or volume, mileage, brand, grade.</li>
      <li><b>Lock in.</b> You see the real price and your points. Each round is worth up to ${cfg.pointsPerRound}, so a full game is ${cfg.pointsPerRound * 5}.</li>
      <li><b>Scoring is about how many times off you are, not dollars.</b> A $4 snack and a $400,000 house are judged fairly. Missing by ${cfg.tolerance}x or more scores zero.</li>
      <li><b>Daily and Unlimited.</b> The daily puzzle is the same for everyone and resets at midnight. Unlimited deals fresh random items any time. Both count toward your stats.</li>
    </ol>`;
}

function closeInfo() {
  if (!$("#howOverlay").hidden) ana("modalClose", "how_to_play");
  if (!$("#statsOverlay").hidden) ana("modalClose", "stats");
  document.querySelectorAll(".info-overlay").forEach((o) => (o.hidden = true));
}
function openInfo(id) {
  sfx("click");
  closeInfo();
  $(id).hidden = false;
  if (id === "#howOverlay") {
    ana("modalOpen", "how_to_play");
  } else if (id === "#statsOverlay") {
    const lt = getLifetimeStats();
    ana("modalOpen", "stats", {
      lifetime_games: lt.games,
      lifetime_avg_score: lt.avgScore,
      lifetime_avg_score_pct: lt.avgScorePct,
      lifetime_avg_pts_per_round: lt.avgPtsPerRound,
      lifetime_best_score: lt.bestScore,
    });
  }
}
function initInfo() {
  renderHow();
  $("#btn-how").onclick = () => openInfo("#howOverlay");
  $("#btn-stats").onclick = () => { renderStats(); openInfo("#statsOverlay"); };
  document.querySelectorAll("[data-close-info]").forEach((b) => (b.onclick = () => { sfx("click"); closeInfo(); }));
  document.querySelectorAll(".info-overlay").forEach((o) => o.addEventListener("click", (e) => { if (e.target === o) closeInfo(); }));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeInfo(); });
}

/* ---------- Dev: font picker (fonts live in site/fonts, listed in fonts/fonts.json) ---------- */
/* ---------- Dev: font picker (fonts live in site/fonts, listed in fonts/fonts.json) ---------- */
const FONT_KEY = "tagd-font";
const DEFAULT_FONT = "determination";

function applyFont(name) {
  const root = document.documentElement.style;
  if (name) root.setProperty("--font", `"${name}", "Space Grotesk", system-ui, sans-serif`);
  else root.removeProperty("--font");
  try {
    if (name && name.toLowerCase() !== DEFAULT_FONT) localStorage.setItem(FONT_KEY, name);
    else localStorage.removeItem(FONT_KEY);
  } catch {}
}

async function initFonts() {
  let list = [];
  try { list = await (await fetch("fonts/fonts.json")).json(); } catch {}
  const ok = [];
  await Promise.all(list.map(async (f) => {
    try {
      const ff = new FontFace(f.name, `url("fonts/${encodeURI(f.file)}")`, { weight: "100 900" });
      await ff.load();
      document.fonts.add(ff);
      ok.push(f);
    } catch {}
  }));
  ok.sort((a, b) => a.name.localeCompare(b.name));

  const defaultEntry = ok.find((f) => f.name.toLowerCase() === DEFAULT_FONT);
  const fallbackFont = defaultEntry ? defaultEntry.name : "";

  let saved = "";
  try { saved = localStorage.getItem(FONT_KEY) || ""; } catch {}
  if (saved && !ok.some((f) => f.name === saved)) saved = "";

  const activeFont = saved || fallbackFont;
  applyFont(activeFont);

  const draw = () => {
    const mk = (label, name) => {
      const isActive = name ? activeFont === name : activeFont === fallbackFont;
      const b = document.createElement("button");
      b.type = "button";
      b.className = "dev-filter" + (isActive ? " active" : "");
      b.textContent = label;
      if (name) b.style.fontFamily = `"${name}"`;
      b.onclick = () => {
        saved = name;
        const nextFont = saved || fallbackFont;
        applyFont(nextFont);
        sfx("click");
        ana("ui", "dev_font_change", { font: nextFont || "default" });
        initFonts();
      };
      return b;
    };
    $("#devFonts").replaceChildren(
      mk("DEFAULT", ""),
      ...ok.filter((f) => f.name.toLowerCase() !== DEFAULT_FONT).map((f) => mk(f.name, f.name)),
      ...(ok.length ? [] : [Object.assign(document.createElement("small"), { className: "muted", textContent: "Drop fonts into site/fonts and run pipeline/scan_fonts.py" })])
    );
  };
  draw();
}

async function main() {
  let rawItems;
  [cfg, rawItems] = await Promise.all([
    fetch("config.json").then((r) => r.json()),
    fetch("data/items.json").then((r) => r.json())
  ]);
  document.title = cfg.title;
  $("#title").setAttribute("aria-label", `${cfg.title} - Back to main menu`);
  $("#menuTitle img").alt = cfg.title;
  $("#tagline").textContent = cfg.tagline;
  activeDailyDate = getLocalDateStr();
  updateHeaderDate();

  buildCategoryPools(rawItems);
  initDevInspector();
  photoFitter = makeFitter($("#photo"), $("#photoFrame"), $("#photoStage"));
  initInfo();
  initFonts();
  initWheel();
  syncMuteUI();

  const savedDailyInit = getValidSave("daily");
  const savedUnlInit = getValidSave("unlimited");
  ana("appLoaded", {
    itemPoolSize: allItems.length,
    categoriesCount: Object.keys(catPools).filter((c) => catPools[c].length > 0).length,
    hasSavedDaily: Boolean(savedDailyInit && !savedDailyInit.completed),
    hasSavedUnlimited: Boolean(savedUnlInit && !savedUnlInit.completed),
    dailyCompletedToday: Boolean(savedDailyInit && savedDailyInit.completed),
    reducedMotion: reduce,
    lifetime: getLifetimeStats(),
  });

  $("#muteBtn").onclick = () => {
    if (window.SFX) {
      window.SFX.toggle();
      syncMuteUI();
      ana("ui", "mute_toggle", { muted: Boolean(window.SFX.muted) });
    }
  };
  $("#title").onclick = () => { if ($("#menu").hidden) go(menu); else pulse($("#menu")); };
  $("#btn-daily").onclick = () => go(() => start_("daily", false));
  $("#btn-replay-menu").onclick = () => go(() => start_("daily", true));
  $("#btn-unl").onclick = () => go(() => start_("unlimited", false));
  $("#replayDaily").onclick = () => go(() => start_("daily", true));
  $("#again").onclick = () => go(() => start_("unlimited", true));
  $("#home").onclick = () => go(menu);
  $("#scrollCue").onclick = () => {
    ana("ui", "scroll_cue_click", { mode });
    $("#breakdownSection").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  };
  $("#lock").onclick = () => lock("button");
  $("#next").onclick = () => {
    ana("roundNext", rnd, rnd + 1 >= items.length);
    sfx("next");
    if (++rnd >= items.length) go(() => results(false)); else showRound(null);
  };
  document.addEventListener("pointerdown", (e) => e.target.closest(".btn,.link,.logo,.scroll-cue,.dev-tab,.dev-filter") && sfx("click"));
  tick(); setInterval(tick, 1000);
  menu();
}
main();