const $ = (s) => document.querySelector(s);
const sfx = (n, a) => { try { window.SFX && window.SFX[n] && window.SFX[n](a); } catch {} };
const DEG = 360;
const START_VAL = 5;
const MIN_POS = 0.00001;
const MIN_TURNS = 6;
const MIN_CUM = -MIN_TURNS * DEG;
const MAX_TURNS = 10;
const MAX_CUM = MAX_TURNS * DEG;
const TRACK_R = 96;
const NUM_DOTS = 24;
const DOT_STEP = 360 / NUM_DOTS;
const DIST = [1, 2, 4, 7, 10, 13, 15, 14, 11, 8, 5, 3, 2, 1];
const UNL_CAT_ORDER = ["property", "food", "selfcare", "cars", "auction"];
const SAVE_KEY = "tagd-saves-v3";
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

let cfg, puzzles = [], allItems = [], items = [], rnd = 0, res = [], mode = "daily", cur = "USD", imgs = [], imgI = 0;
let cum = 0, typing = false, busy = false, shownScore = 0;
let lastDot = 0, dotEls = [];
let catPools = {}, catDecks = {}, currentView = "guess", breakdownTimer = null;
let activeDailyDate = "", devFilterCat = "all", devPrevItem = null, devPrevImgIdx = 0, devPrevMode = "intended";

const decs = (n) => (n === 0 || n >= 100 ? 0 : n >= 1 ? 2 : n >= 0.01 ? 3 : n >= 0.0001 ? 4 : 5);
const money = (n, c) => new Intl.NumberFormat(cfg.locale, { style: "currency", currency: c, maximumFractionDigits: decs(n) }).format(n);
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

/* ---------- Title Normalization ---------- */
const BLOCKED_SOURCE_TAGS = new Set([
  "grocery", "amazon", "walmart", "target", "kohl's", "kohls", "sephora", "ulta",
  "ulta beauty", "best buy", "ebay", "stockx", "goat", "poshmark", "mercari",
  "chrono24", "tcgplayer", "zillow", "redfin", "realtor", "realtor.com",
  "carmax", "cars.com", "autotrader", "bring a trailer", "nordstrom", "macy's",
  "macys", "cvs", "walgreens", "costco", "sam's club", "instacart", "wayfair",
  "home depot", "lowe's", "lowes", "google", "google shopping", "open food facts"
]);

function isBlockedSourceTag(tag) {
  const low = String(tag || "").trim().toLowerCase();
  if (!low || BLOCKED_SOURCE_TAGS.has(low)) return true;
  if (/\.(com|org|net|io|co)\b/.test(low)) return true;
  return false;
}

function normalizeItem(raw, sourceDate = "") {
  const cat = raw.category || "auction";
  const origTitle = String(raw.title || "").trim();
  let title = origTitle;
  const extractedTags = [];

  const pushTag = (t) => {
    const clean = String(t || "").replace(/\s+/g, " ").trim();
    if (!clean || isBlockedSourceTag(clean)) return;
    if (!extractedTags.some((x) => x.toLowerCase() === clean.toLowerCase())) {
      extractedTags.push(clean);
    }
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
    const sizeRe = /\s*(?:\(|-\s*)(\d+(?:\.\d+)?\s*(?:fl\.?\s*oz|oz|ml|l|g|kg|lb|lbs|pack|ct|count))\s*\)?$/i;
    const sm = title.match(sizeRe);
    if (sm) {
      pushTag(sm[1]);
      title = title.slice(0, sm.index).trim();
    }
  } else if (cat === "cars") {
    const driveM = title.match(/\b(AWD|4WD|RWD|FWD)\b/);
    if (driveM) {
      pushTag(driveM[1]);
      title = title.replace(new RegExp(`\\s*\\b${driveM[1]}\\b\\s*`, "g"), " ").trim();
    }
  }

  for (const t of (raw.tags || [])) pushTag(t);

  const titleLower = title.toLowerCase();
  const finalTags = extractedTags.filter((t) => {
    const tl = t.toLowerCase();
    if (titleLower.includes(tl)) return false;
    const stem = tl.replace(/s$/, "");
    return !(stem.length >= 4 && titleLower.includes(stem));
  });

  return {
    ...raw,
    rawTitle: origTitle,
    title: title || origTitle,
    tags: finalTags,
    sourceDate: raw.sourceDate || sourceDate || ""
  };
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
  const fallbackPool = Object.values(catPools).flat();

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
  if (m >= 1e9) return `${Math.round(m / 1e9)}B`;
  if (m >= 1e6) return `${Math.round(m / 1e6)}M`;
  if (m >= 1e3) return `${Math.round(m / 1e3)}K`;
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

function buildCategoryPools() {
  const seen = new Set();
  catPools = {};
  allItems = [];
  for (const cat of UNL_CAT_ORDER) catPools[cat] = [];

  for (const p of puzzles) {
    for (const rawIt of (p.items || [])) {
      const it = normalizeItem(rawIt, p.date || "");
      const firstImg = (it.images && it.images[0]) || it.image || "";
      const sig = `${it.category}|${it.title}|${it.price}|${firstImg}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      if (!catPools[it.category]) catPools[it.category] = [];
      catPools[it.category].push(it);
      allItems.push(it);
    }
  }

  catDecks = {};
  for (const cat of Object.keys(catPools)) {
    catDecks[cat] = shuffleArray(catPools[cat]);
  }
}

function drawUnlimitedRound() {
  const roundItems = [];
  const fallbackPool = Object.values(catPools).flat();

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
    items: mode === "unlimited" ? items.map((it) => normalizeItem(it, it.sourceDate)) : undefined,
    rnd,
    res: res.slice(),
    cum,
    typing,
    typedText: $("#typed") ? $("#typed").value : "",
    view: currentView,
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

/* ---------- Automatic white-bar trimming for product photos ---------- */
function trimWhiteBars(img, blurEl = $("#photoBlur")) {
  if (img.dataset.trimmed === "1") return;
  img.dataset.trimmed = "1";
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, w, h).data;
    const isLight = (x, y) => {
      const i = (y * w + x) * 4;
      return data[i + 3] < 20 || (data[i] > 242 && data[i + 1] > 242 && data[i + 2] > 242);
    };
    let top = 0, bottom = h - 1, left = 0, right = w - 1;
    const rowEmpty = (y) => { for (let x = 0; x < w; x += 2) if (!isLight(x, y)) return false; return true; };
    const colEmpty = (x) => { for (let y = top; y <= bottom; y += 2) if (!isLight(x, y)) return false; return true; };
    while (top < bottom - 20 && rowEmpty(top)) top++;
    while (bottom > top + 20 && rowEmpty(bottom)) bottom--;
    while (left < right - 20 && colEmpty(left)) left++;
    while (right > left + 20 && colEmpty(right)) right--;

    const nw = right - left + 1, nh = bottom - top + 1;
    if (nw < w * 0.96 || nh < h * 0.96) {
      const out = document.createElement("canvas");
      out.width = nw; out.height = nh;
      out.getContext("2d").drawImage(c, left, top, nw, nh, 0, 0, nw, nh);
      const cleanUrl = out.toDataURL("image/jpeg", 0.92);
      img.src = cleanUrl;
      if (blurEl) blurEl.src = cleanUrl;
    }
  } catch {}
}

function setPhoto(src) {
  const img = $("#photo");
  img.dataset.trimmed = "0";
  img.src = src;
  $("#photoBlur").src = src;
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
  $("#num").textContent = t; $("#cur").textContent = sym(cur);

  const scale = Math.min(1, 6.8 / (t.length + 1.5));
  $("#readout").style.fontSize = `calc(var(--d) * ${(0.13 * scale).toFixed(4)})`;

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
    if (!reduce) $("#handle .handle-glow").animate([{ opacity: 0.95 }, { opacity: 0.25 }], 320);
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
    setCum((curTick - ticks) * DOT_STEP);
  }, { passive: false });

  dial.addEventListener("keydown", (e) => {
    const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (k) {
      e.preventDefault();
      touched();
      const curTick = Math.round(cum / DOT_STEP);
      setCum((curTick + k * (e.shiftKey ? 4 : 1)) * DOT_STEP);
    }
  });

  $("#toggleType").onclick = () => { setTyping(!typing); saveProgress(false); };
  $("#typed").addEventListener("input", (e) => { fmtTyped(e.target); saveProgress(false); });
  $("#typed").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { lock(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Backspace" || e.key === "Delete") sfx("type", "back");
    else if (/^[0-9.]$/.test(e.key)) sfx("type", "char");
  });
}

function fmtTyped(el) {
  const before = el.value.slice(0, el.selectionStart).replace(/[^0-9.]/g, "").length;
  const s = el.value.replace(/[^0-9.]/g, ""), i = s.indexOf(".");
  let ip = i < 0 ? s : s.slice(0, i), dp = i < 0 ? null : s.slice(i + 1).replace(/\./g, "").slice(0, 5);
  ip = ip.replace(/^0+(?=\d)/, ""); if (ip === "" && dp !== null) ip = "0";
  const out = ip.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dp === null ? "" : "." + dp);
  el.value = out;
  let c = 0, p = 0; for (; p < out.length && c < before; p++) if (/[0-9.]/.test(out[p])) c++;
  el.setSelectionRange(p, p);
}
const typedVal = () => parseFloat($("#typed").value.replace(/,/g, "")) || 0;

function setTyping(on, preserveVal = false) {
  if (on === typing) return;
  if (!on && !preserveVal && $("#typed").value.trim() !== "") {
    const tv = typedVal();
    setCum(tv > 0 ? Math.max(MIN_CUM + DOT_STEP, Math.log10(tv / START_VAL) * DEG) : MIN_CUM, true);
  }
  typing = on;
  $("#dial").hidden = on; $("#typeWrap").hidden = !on;
  $("#typeSym").textContent = sym(cur);
  $("#toggleType").textContent = on ? "Use the slider" : "Type an answer";
  if (on && !preserveVal) { $("#typed").value = ""; $("#typed").focus(); }
}

/* ---------- Flow & Resume ---------- */
function populateReveal(r) {
  const pct = r.pct, pts = r.pts, g = r.guess, actualPrice = r.price;
  const offInfo = formatOffset(g, actualPrice);
  $("#verdict").textContent = pct <= 10 ? "SPOT ON!" : pct <= 35 ? "NICE ONE!" : pct <= 100 ? "NOT BAD" : "WAY OFF";
  $("#off").textContent = offInfo.detail;
  $("#pts").textContent = `+${pts}`;
  $("#ptsMax").textContent = `/ ${cfg.pointsPerRound} PTS`;
  $("#youSaid").textContent = money(g, cur); $("#actual").textContent = money(actualPrice, cur);

  const lo = Math.min(g, actualPrice) / 2.5, hi = Math.max(g, actualPrice) * 2.5;
  const pos = (v) => ((Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * 100;
  $("#mYou").style.left = pos(g) + "%"; $("#mAct").style.left = pos(actualPrice) + "%";
  $("#seg").style.left = Math.min(pos(g), pos(actualPrice)) + "%"; $("#seg").style.width = Math.abs(pos(g) - pos(actualPrice)) + "%";
  $("#next").textContent = rnd === items.length - 1 ? "See results" : "Next item";
}

function start_(m, forceFresh = false, customItems = null) {
  mode = m;
  const saved = (forceFresh || customItems) ? null : getValidSave(m);
  const todayStr = getLocalDateStr();
  activeDailyDate = todayStr;

  if (customItems) {
    items = customItems.map((it) => normalizeItem(it, it.sourceDate));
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
      items = saved.items.map((it) => normalizeItem(it, it.sourceDate));
    } else {
      items = drawUnlimitedRound();
    }
  }

  if (saved && !saved.completed) {
    rnd = Math.min(saved.rnd, items.length - 1);
    res = saved.res.slice();
    shownScore = total();
    setOdometerStatic($("#liveScore"), shownScore);
    $("#liveMax").textContent = `/${items.length * cfg.pointsPerRound}`;
    $("#modeTag").textContent = m === "daily" ? "DAILY" : "UNLIMITED";
    show("game");
    showRound(saved);
  } else {
    rnd = 0; res = [];
    shownScore = 0;
    setOdometerStatic($("#liveScore"), 0);
    $("#liveMax").textContent = `/${items.length * cfg.pointsPerRound}`;
    $("#modeTag").textContent = m === "daily" ? "DAILY" : m === "preview" ? "DEV PREVIEW" : "UNLIMITED";
    show("game");
    showRound(null);
  }
}

function showRound(saved = null) {
  const it = normalizeItem(items[rnd], items[rnd].sourceDate), c = cfg.categories[it.category];
  cur = it.currency || "USD";
  cum = saved ? saved.cum : 0;
  lastDot = Math.round(cum / DOT_STEP);
  currentView = saved ? saved.view : "guess";

  imgs = it.images || [it.image]; imgI = 0;
  setPhoto(imgs[0]);
  $("#swipe").textContent = imgs.length > 1 ? `CLICK PHOTO FOR MORE 1/${imgs.length}` : "";
  $("#cat").textContent = c.label;
  $("#itemTitle").textContent = it.title || "";
  $("#segs").innerHTML = items.map((_, i) => `<i class="${i < rnd ? "done" : i === rnd ? "now" : ""}"></i>`).join("");
  $("#count").textContent = `${rnd + 1}/${items.length}`;

  $("#helpText").style.opacity = cum !== 0 ? 0 : 1;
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
  }

  pulse($("#leftCol")); pulse($(currentView === "reveal" ? "#revealView" : "#guessView"));
  render();
  saveProgress(false);
}

function lock() {
  if ($("#guessView").hidden) return;
  const it = normalizeItem(items[rnd], items[rnd].sourceDate), g = typing ? typedVal() : val();
  if (!(g > 0)) {
    const w = typing ? $("#typeWrap") : $("#dial");
    w.classList.remove("shake"); void w.offsetWidth; w.classList.add("shake");
    return;
  }
  const prevTotal = total();
  const pct = (Math.abs(g - it.price) / it.price) * 100;
  const pts = Math.max(0, score(g, it.price));
  const entry = {
    category: it.category,
    title: it.title || cfg.categories[it.category]?.label || "Item",
    image: (it.images && it.images[0]) || it.image || "",
    guess: g,
    price: it.price,
    currency: cur,
    pts,
    pct
  };
  res.push(entry);
  const newTotal = total();

  sfx("lock"); setTimeout(() => sfx(pct <= 10 ? "good" : pct <= 35 ? "ok" : "bad"), 240);

  populateReveal(entry);
  currentView = "reveal";
  $("#guessView").hidden = true; $("#revealView").hidden = false; pulse($("#revealView"));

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
    const it = items[i] ? normalizeItem(items[i], items[i].sourceDate) : {};
    const c = cfg.categories[r.category] || { label: r.category };
    const offInfo = formatOffset(r.guess, r.price);
    const title = it.title || r.title || c.label;
    const thumb = r.image || (it.images && it.images[0]) || it.image || "";

    const diff = r.guess - r.price;
    const diffPrefix = diff > 0 ? "+" : diff < 0 ? "-" : "";
    const diffFormatted = `${diffPrefix}${money(Math.abs(diff), r.currency)}`;

    const lo = Math.min(r.guess, r.price) / 2.5;
    const hi = Math.max(r.guess, r.price) * 2.5;
    const pos = (v) => ((Math.log(Math.max(1e-5, v)) - Math.log(Math.max(1e-5, lo))) / (Math.log(hi) - Math.log(lo))) * 100;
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
          <span class="rd-kv"><small>YOU</small> <b>${money(r.guess, r.currency)}</b></span>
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
                <div class="rd-stat"><small>YOUR GUESS</small><b>${money(r.guess, r.currency)}</b></div>
                <div class="rd-stat actual"><small>ACTUAL PRICE</small><b>${money(r.price, r.currency)}</b></div>
                <div class="rd-stat"><small>DIFFERENCE</small><b>${diffFormatted} (${offInfo.detail})</b></div>
                <div class="rd-stat gold"><small>SCORE</small><b>+${r.pts} / ${cfg.pointsPerRound} PTS</b></div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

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
  show("results");

  $("#breakdownSection").hidden = true;
  $("#breakdownSection").classList.remove("open");
  $("#scrollCue").hidden = true;
  $("#scrollCue").classList.remove("show");
  renderBreakdown(res);

  $("#scoreLabel").textContent = mode === "daily" ? "TODAY'S SCORE" : mode === "preview" ? "PREVIEW SCORE" : "YOUR SCORE";
  $("#max").textContent = `/ ${max}`;

  const idx = Math.min(DIST.length - 1, Math.floor((t / max) * DIST.length)), sum = DIST.reduce((a, b) => a + b);
  $("#bars").innerHTML = DIST.map((v, i) => `<i class="${i === idx ? "me" : ""}" style="height:${(v / 15) * 100}%;animation-delay:${i * 40}ms"></i>`).join("");
  $("#top").textContent = `YOU: TOP ${Math.max(1, Math.round((100 * (DIST.slice(idx + 1).reduce((a, b) => a + b, 0) + DIST[idx] / 2)) / sum))}%`;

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

  $("#replayDaily").hidden = mode !== "daily";
  $("#again").textContent = mode === "unlimited" ? "Play again" : "Play unlimited";

  animateFinalScore($("#total"), t, max, !fromSaved, () => {
    breakdownTimer = setTimeout(revealBreakdownSection, reduce ? 0 : 180);
  });
}

function menu() {
  if (breakdownTimer) { clearTimeout(breakdownTimer); breakdownTimer = null; }
  show("menu");

  const todayItems = getDailyItemsForDate(getLocalDateStr());
  const savedDaily = getValidSave("daily");
  if (savedDaily && !savedDaily.completed) {
    $("#btn-daily").textContent = `Daily · Resume (${savedDaily.rnd + 1}/${todayItems.length})`;
    $("#btn-replay-menu").hidden = true;
  } else if (savedDaily && savedDaily.completed) {
    $("#btn-daily").textContent = "Daily · Results";
    $("#btn-replay-menu").hidden = false;
  } else {
    $("#btn-daily").textContent = "Play daily";
    $("#btn-replay-menu").hidden = true;
  }

  const savedUnl = getValidSave("unlimited");
  if (savedUnl && !savedUnl.completed) {
    $("#btn-unl").textContent = `Unlimited · Resume (${savedUnl.rnd + 1}/${savedUnl.items.length})`;
  } else {
    $("#btn-unl").textContent = "Unlimited";
  }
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
      it.sourceDate,
      it.image,
      ...(it.images || []),
      ...(it.tags || [])
    ].join(" ").toLowerCase();
    return hay.includes(q);
  });

  $("#devMeta").textContent = `SHOWING ${filtered.length} OF ${allItems.length} ITEMS · ${puzzles.length} DAYS · TODAY'S SEED: ${getLocalDateStr()} · CLICK ANY ROW TO PREVIEW FULL-RES IMAGE`;

  if (!filtered.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No items match your filter.";
    list.replaceChildren(empty);
    return;
  }

  list.replaceChildren(...filtered.map((it) => {
    const c = cfg.categories[it.category] || { label: it.category };
    const allImgs = it.images && it.images.length ? it.images : it.image ? [it.image] : [];
    const thumb = allImgs[0] || "";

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
          <span class="dev-badge-id">ID: ${it.id || "—"}</span>
          <span class="dev-badge-id">DATE: ${it.sourceDate || "—"}</span>
          <span class="dev-badge-id">PHOTOS: ${allImgs.length}</span>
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

function updateDevPreviewImage() {
  if (!devPrevItem) return;
  const allImgs = devPrevItem.images && devPrevItem.images.length ? devPrevItem.images : devPrevItem.image ? [devPrevItem.image] : [];
  const src = allImgs[devPrevImgIdx] || "";

  const intendedImg = $("#devPrevImg");
  const intendedBlur = $("#devPrevBlur");
  const nativeImg = $("#devPrevNativeImg");

  intendedImg.dataset.trimmed = "0";
  intendedImg.src = src;
  intendedBlur.src = src;
  nativeImg.src = src;

  $("#devPrevDims").textContent = "LOADING FULL RESOLUTION...";
  nativeImg.onload = () => {
    const nw = nativeImg.naturalWidth;
    const nh = nativeImg.naturalHeight;
    const frameRect = $("#devIntendedFrame").getBoundingClientRect();
    const fw = Math.round(frameRect.width || 515);
    const fh = Math.round(frameRect.height || 445);
    $("#devPrevDims").textContent = `NATIVE RESOLUTION: ${nw} × ${nh} PX · INTENDED GAME FRAME: ${fw} × ${fh} PX · PHOTO ${devPrevImgIdx + 1}/${Math.max(1, allImgs.length)}`;
  };

  const cycleBtn = $("#devPrevCycleImg");
  if (allImgs.length > 1) {
    cycleBtn.hidden = false;
    cycleBtn.textContent = `NEXT PHOTO (${devPrevImgIdx + 1}/${allImgs.length})`;
  } else {
    cycleBtn.hidden = true;
  }

  const isIntended = devPrevMode === "intended";
  $("#devIntendedFrame").hidden = !isIntended;
  $("#devNativeFrame").hidden = isIntended;
  $("#devPrevModeIntended").classList.toggle("active", isIntended);
  $("#devPrevModeNative").classList.toggle("active", !isIntended);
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
    `<span>ID: <b>${it.id || "—"}</b></span>`,
    `<span>DATE: <b>${it.sourceDate || "—"}</b></span>`
  ];
  if (it.tags && it.tags.length) {
    parts.push(`<span>SPECS: <b>${it.tags.join(" · ")}</b></span>`);
  }
  detailsEl.innerHTML = parts.join("");

  $("#devPreviewOverlay").hidden = false;
  updateDevPreviewImage();
}

function closeDevPreview() {
  $("#devPreviewOverlay").hidden = true;
  devPrevItem = null;
}

function openDevModal() {
  sfx("click");
  $("#devOverlay").hidden = false;
  renderDevFilters();
  renderDevRows();
  $("#devSearch").focus();
}

function closeDevModal() {
  closeDevPreview();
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

  $("#devPrevImg").addEventListener("load", () => trimWhiteBars($("#devPrevImg"), $("#devPrevBlur")));
  $("#devPrevClose").onclick = () => { sfx("click"); closeDevPreview(); };
  $("#devPreviewOverlay").addEventListener("click", (e) => {
    if (e.target === $("#devPreviewOverlay")) closeDevPreview();
  });
  $("#devPrevModeIntended").onclick = () => {
    sfx("click");
    devPrevMode = "intended";
    updateDevPreviewImage();
  };
  $("#devPrevModeNative").onclick = () => {
    sfx("click");
    devPrevMode = "native";
    updateDevPreviewImage();
  };
  $("#devPrevCycleImg").onclick = () => {
    if (!devPrevItem) return;
    const allImgs = devPrevItem.images && devPrevItem.images.length ? devPrevItem.images : [devPrevItem.image];
    sfx("click");
    devPrevImgIdx = (devPrevImgIdx + 1) % allImgs.length;
    updateDevPreviewImage();
  };
  $("#devPrevTestBtn").onclick = () => {
    if (!devPrevItem) return;
    const target = devPrevItem;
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

async function main() {
  [cfg, puzzles] = await Promise.all([fetch("config.json").then((r) => r.json()), fetch("data/puzzles.json").then((r) => r.json())]);
  document.title = cfg.title;
  $("#title").textContent = cfg.title; $("#menuTitle").textContent = cfg.title; $("#tagline").textContent = cfg.tagline;
  activeDailyDate = getLocalDateStr();
  updateHeaderDate();

  buildCategoryPools();
  initDevInspector();
  $("#photo").addEventListener("load", () => trimWhiteBars($("#photo")));
  initWheel();
  syncMuteUI();

  $("#muteBtn").onclick = () => { if (window.SFX) { window.SFX.toggle(); syncMuteUI(); } };
  $("#title").onclick = () => { if ($("#menu").hidden) go(menu); else pulse($("#menu")); };
  $("#btn-daily").onclick = () => go(() => start_("daily", false));
  $("#btn-replay-menu").onclick = () => go(() => start_("daily", true));
  $("#btn-unl").onclick = () => go(() => start_("unlimited", false));
  $("#replayDaily").onclick = () => go(() => start_("daily", true));
  $("#again").onclick = () => go(() => start_("unlimited", true));
  $("#home").onclick = () => go(menu);
  $("#scrollCue").onclick = () => $("#breakdownSection").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  $("#lock").onclick = lock;
  $("#next").onclick = () => { sfx("next"); if (++rnd >= items.length) go(() => results(false)); else showRound(null); };
  $("#photo").onclick = () => { if (imgs.length > 1) { imgI = (imgI + 1) % imgs.length; setPhoto(imgs[imgI]); $("#swipe").textContent = `CLICK PHOTO FOR MORE ${imgI + 1}/${imgs.length}`; } };
  document.addEventListener("pointerdown", (e) => e.target.closest(".btn,.link,.logo,.scroll-cue,.dev-tab,.dev-filter") && sfx("click"));
  tick(); setInterval(tick, 1000);
  menu();
}
main();