const $ = (s) => document.querySelector(s);
const sfx = (n, a) => { try { window.SFX && window.SFX[n] && window.SFX[n](a); } catch {} };
const DEG = 360; // 360° per x10 so powers of 10 align at the top
const START_VAL = 5; // slider starts at $5 at top center (0°)
const MIN_POS = 0.00001; // smallest non-zero decimal before snapping to $0
const MIN_TURNS = 6; // 6 full turns down = -2160° -> lands at exact top center (0°) for $0
const MIN_CUM = -MIN_TURNS * DEG;
const MAX_TURNS = 10; // 10 full turns up = 3600° -> lands at exact top center (0°) for $50B
const MAX_CUM = MAX_TURNS * DEG;
const TRACK_R = 96; // radius of the circular slider track in SVG units
const NUM_DOTS = 24; // interval dots around the track (every 15°)
const DOT_STEP = 360 / NUM_DOTS;
const DIST = [1, 2, 4, 7, 10, 13, 15, 14, 11, 8, 5, 3, 2, 1];
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

let cfg, puzzles = [], items = [], rnd = 0, res = [], mode = "daily", unlUsed = 0, cur = "USD", imgs = [], imgI = 0, hintUsed = false;
let cum = 0, typing = false, busy = false, shownScore = 0;
let angVel = 0, lastMoveTs = 0, lastDot = 0, dotEls = [];

const decs = (n) => (n === 0 || n >= 100 ? 0 : n >= 1 ? 2 : n >= 0.01 ? 3 : n >= 0.0001 ? 4 : 5);
const money = (n, c) => new Intl.NumberFormat(cfg.locale, { style: "currency", currency: c, maximumFractionDigits: decs(n) }).format(n);
const sym = (c) => (new Intl.NumberFormat(cfg.locale, { style: "currency", currency: c }).formatToParts(1).find((p) => p.type === "currency") || { value: c }).value;
const fmt = (v) => new Intl.NumberFormat("en-US", { maximumFractionDigits: decs(v) }).format(v);
const total = () => res.reduce((s, r) => s + r.pts, 0);
const unlLeft = () => Math.max(0, puzzles.length - 1 - unlUsed);
const score = (g, a) => Math.round(cfg.pointsPerRound * Math.max(0, 1 - Math.abs(Math.log(g / a)) / Math.log(cfg.tolerance)));
const pulse = (el) => { el.classList.remove("enter"); void el.offsetWidth; el.classList.add("enter"); };
const show = (id) => { ["menu", "game", "results"].forEach((x) => ($("#" + x).hidden = x !== id)); pulse($("#" + id)); };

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

/* ---------- Rolling mechanical odometer for score readouts ---------- */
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
    const maxTicks = Math.min(14, Math.max(4, Math.round((to - from) / 6)));
    const iv = setInterval(() => {
      sfx("odoTick");
      if (++tickCount >= maxTicks) clearInterval(iv);
    }, Math.max(55, Math.floor((duration * 0.72) / maxTicks)));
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
function trimWhiteBars(img) {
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
      $("#photoBlur").src = cleanUrl;
    }
  } catch {}
}

function setPhoto(src) {
  const img = $("#photo");
  img.dataset.trimmed = "0";
  img.src = src;
  $("#photoBlur").src = src;
}

/* ---------- Infinite circular slider: starts at $5, x10 per turn, down to 0.00001 -> 0 ---------- */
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

  // Dynamically scale text so width never exceeds ~55% of the dial (inner ring is 69%)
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

  // 1. Very subtle dial detent when crossing track dots
  const curDot = Math.round(cum / DOT_STEP);
  if (curDot !== lastDot) {
    lastDot = curDot;
    if (!silent && !hitMax) 
        sfx("tick", newVal);
    }
  // 2. Mechanical odometer wheel click whenever the displayed number changes
  if (newVal !== prevVal && !silent && !hitMax) {
    sfx("numRoll", { digits: rolledDigits(prevVal, newVal), dir: newVal > prevVal ? 1 : -1 });
    if (!reduce) $("#num").animate([{ transform: "translateY(-1.5px)" }, { transform: "translateY(0)" }], 70);
  }

  if (hitMax && !silent) {
    sfx("max");
    if (!reduce) $("#handle .handle-glow").animate([{ opacity: 0.95 }, { opacity: 0.25 }], 320);
  }
}

function touched() { $("#helpText").style.opacity = 0; }

function initWheel() {
  const dial = $("#dial");
  const svg = dial.querySelector("svg");
  const svgNS = "http://www.w3.org/2000/svg";

  // Ensure #trackDots exists even if index.html still has older static dots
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
    lastMoveTs = performance.now();
    angVel = 0;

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

  dial.addEventListener("wheel", (e) => { e.preventDefault(); touched(); setCum(cum - e.deltaY * 0.3); }, { passive: false });
  dial.addEventListener("keydown", (e) => {
    const k = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (k) { e.preventDefault(); touched(); setCum(cum + k * (e.shiftKey ? 20 : 4)); }
  });

  $("#toggleType").onclick = () => setTyping(!typing);
  $("#typed").addEventListener("input", (e) => fmtTyped(e.target));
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

function setTyping(on) {
  if (on === typing) return;
  if (!on && $("#typed").value.trim() !== "") {
    const tv = typedVal();
    setCum(tv > 0 ? Math.max(MIN_POS_CUM, Math.log10(tv / START_VAL) * DEG) : MIN_CUM, true);
  }
  typing = on;
  $("#dial").hidden = on; $("#typeWrap").hidden = !on;
  $("#typeSym").textContent = sym(cur);
  $("#toggleType").textContent = on ? "Use the slider" : "Type an answer";
  if (on) { $("#typed").value = ""; $("#typed").focus(); }
}

/* ---------- Flow ---------- */
function start_(m) {
  mode = m;
  items = (m === "daily" ? puzzles[0] : puzzles[1 + unlUsed++]).items;
  rnd = 0; res = [];
  shownScore = 0;
  setOdometerStatic($("#liveScore"), 0);
  $("#liveMax").textContent = `/${items.length * cfg.pointsPerRound}`;
  $("#modeTag").textContent = m === "daily" ? "DAILY" : `UNLIMITED DEMO, ${unlLeft()} LEFT AFTER THIS`;
  show("game"); showRound();
}

function showRound() {
  const it = items[rnd], c = cfg.categories[it.category];
  cur = it.currency || "USD";
  cum = 0; angVel = 0; lastMoveTs = 0; lastDot = 0; hintUsed = false;
  imgs = it.images || [it.image]; imgI = 0;
  setPhoto(imgs[0]);
  $("#swipe").textContent = imgs.length > 1 ? `CLICK PHOTO FOR MORE 1/${imgs.length}` : "";
  $("#cat").textContent = c.label; $("#itemTitle").textContent = it.title || "";
  $("#tags").replaceChildren(...(it.tags || []).map((t) => Object.assign(document.createElement("span"), { textContent: t })));
  $("#segs").innerHTML = items.map((_, i) => `<i class="${i < rnd ? "done" : i === rnd ? "now" : ""}"></i>`).join("");
  $("#count").textContent = `${rnd + 1}/${items.length}`;
  $("#hint").disabled = false; $("#hintTxt").hidden = true; $("#helpText").style.opacity = 1;
  typing = true; setTyping(false);
  $("#guessView").hidden = false; $("#revealView").hidden = true;
  pulse($("#leftCol")); pulse($("#guessView"));
  render();
}

function hint() {
  const a = items[rnd].price, f = 1.6 + Math.random() * 0.8, r = (x) => money(Number(x.toPrecision(2)), cur);
  hintUsed = true; sfx("click");
  $("#hintTxt").textContent = `It costs between ${r(a / f)} and ${r(a * f)}.`;
  $("#hintTxt").hidden = false; $("#hint").disabled = true;
}

function lock() {
  if ($("#guessView").hidden) return;
  const it = items[rnd], g = typing ? typedVal() : val();
  if (!(g > 0)) {
    const w = typing ? $("#typeWrap") : $("#dial");
    w.classList.remove("shake"); void w.offsetWidth; w.classList.add("shake");
    return;
  }
  const prevTotal = total();
  const pct = (Math.abs(g - it.price) / it.price) * 100;
  const pts = Math.max(0, score(g, it.price) - (hintUsed ? 10 : 0));
  res.push({ category: it.category, guess: g, price: it.price, currency: cur, pts, pct });
  const newTotal = total();

  sfx("lock"); setTimeout(() => sfx(pct <= 10 ? "good" : pct <= 35 ? "ok" : "bad"), 240);

  $("#verdict").textContent = pct <= 10 ? "SPOT ON!" : pct <= 35 ? "NICE ONE!" : pct <= 100 ? "NOT BAD" : "WAY OFF";
  $("#off").textContent = `OFF BY ${Math.round(pct)}%`;
  $("#pts").textContent = `+${pts}`;
  $("#ptsMax").textContent = `/ ${cfg.pointsPerRound} PTS`;
  $("#youSaid").textContent = money(g, cur); $("#actual").textContent = money(it.price, cur);

  const lo = Math.min(g, it.price) / 2.5, hi = Math.max(g, it.price) * 2.5;
  const pos = (v) => ((Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * 100;
  $("#mYou").style.left = pos(g) + "%"; $("#mAct").style.left = pos(it.price) + "%";
  $("#seg").style.left = Math.min(pos(g), pos(it.price)) + "%"; $("#seg").style.width = Math.abs(pos(g) - pos(it.price)) + "%";
  $("#next").textContent = rnd === items.length - 1 ? "See results" : "Next item";
  $("#guessView").hidden = true; $("#revealView").hidden = false; pulse($("#revealView"));

  flyPointsToScore(pts, prevTotal, newTotal);
}

function results() {
  const max = cfg.pointsPerRound * res.length, t = total();
  show("results"); sfx("win");
  $("#scoreLabel").textContent = mode === "daily" ? "TODAY'S SCORE" : "YOUR SCORE";
  rollOdometer($("#total"), 0, t, 1400, true); $("#max").textContent = `/ ${max}`;
  $("#tiles").replaceChildren(...res.map((r, i) => {
    const c = cfg.categories[r.category], d = document.createElement("div"), k = r.pct <= 10 ? "close" : r.pct <= 35 ? "near" : "far";
    d.className = "tile " + k; d.style.setProperty("--i", i);
    d.innerHTML = `<b>${c.short || c.label.slice(0, 4).toUpperCase()}</b>±${Math.round(r.pct)}%<br>${k.toUpperCase()}`;
    return d;
  }));
  const idx = Math.min(DIST.length - 1, Math.floor((t / max) * DIST.length)), sum = DIST.reduce((a, b) => a + b);
  $("#bars").innerHTML = DIST.map((v, i) => `<i class="${i === idx ? "me" : ""}" style="height:${(v / 15) * 100}%;animation-delay:${i * 40}ms"></i>`).join("");
  $("#top").textContent = `YOU: TOP ${Math.max(1, Math.round((100 * (DIST.slice(idx + 1).reduce((a, b) => a + b, 0) + DIST[idx] / 2)) / sum))}%`;
  const best = res.reduce((a, b) => (b.pct < a.pct ? b : a));
  $("#best").textContent = cfg.categories[best.category].short || best.category;
  let n = 0;
  try { n = +localStorage.getItem("pcd-streak") || 0; if (mode === "daily") localStorage.setItem("pcd-streak", ++n); } catch {}
  n = Math.max(n, 1); $("#streak").textContent = `${n} ${n === 1 ? "DAY" : "DAYS"}`;
  $("#again").textContent = unlLeft() ? `Unlimited, ${unlLeft()} left` : "Demo finished"; $("#again").disabled = !unlLeft();
  $("#share").textContent = "Share result";
  $("#share").onclick = () => {
    const sq = res.map((r) => (r.pct <= 10 ? "▓" : r.pct <= 35 ? "▒" : "░")).join("");
    navigator.clipboard.writeText(`${cfg.title}\n${t}/${max}\n${sq}\n${location.href}`);
    $("#share").textContent = "Copied!";
  };
}

function menu() {
  show("menu");
  $("#btn-unl").textContent = unlLeft() ? `Unlimited, ${unlLeft()} left (demo)` : "Unlimited, demo finished";
  $("#btn-unl").disabled = !unlLeft();
}

function tick() {
  const n = new Date(), m = new Date(n); m.setHours(24, 0, 0, 0);
  const s = Math.floor((m - n) / 1000), p = (x) => String(x).padStart(2, "0");
  $("#clock").textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor((s % 3600) / 60))}:${p(s % 60)}`;
}

function syncMuteUI() {
  const m = window.SFX && window.SFX.muted;
  $("#muteBtn").textContent = m ? "SFX OFF" : "SFX ON";
  $("#muteBtn").classList.toggle("muted", !!m);
}

async function main() {
  [cfg, puzzles] = await Promise.all([fetch("config.json").then((r) => r.json()), fetch("data/puzzles.json").then((r) => r.json())]);
  document.title = cfg.title;
  $("#title").textContent = cfg.title; $("#menuTitle").textContent = cfg.title; $("#tagline").textContent = cfg.tagline;
  const d = new Date(), f = (o) => d.toLocaleDateString("en-US", o).toUpperCase();
  $("#date").textContent = `${f({ weekday: "short" })} · ${d.getDate()} ${f({ month: "short" })}`;

  $("#photo").addEventListener("load", () => trimWhiteBars($("#photo")));
  initWheel();
  syncMuteUI();

  $("#muteBtn").onclick = () => { if (window.SFX) { window.SFX.toggle(); syncMuteUI(); } };
  $("#title").onclick = () => { if ($("#menu").hidden) go(menu); else pulse($("#menu")); };
  $("#btn-daily").onclick = () => go(() => start_("daily"));
  $("#btn-unl").onclick = () => go(() => start_("unlimited"));
  $("#again").onclick = () => go(() => start_("unlimited"));
  $("#home").onclick = () => go(menu);
  $("#lock").onclick = lock; $("#hint").onclick = hint;
  $("#next").onclick = () => { sfx("next"); if (++rnd >= items.length) go(results); else showRound(); };
  $("#photo").onclick = () => { if (imgs.length > 1) { imgI = (imgI + 1) % imgs.length; setPhoto(imgs[imgI]); $("#swipe").textContent = `CLICK PHOTO FOR MORE ${imgI + 1}/${imgs.length}`; } };
  document.addEventListener("pointerdown", (e) => e.target.closest(".btn,.link,.logo") && sfx("click"));
  tick(); setInterval(tick, 1000);
  menu();
}
main();