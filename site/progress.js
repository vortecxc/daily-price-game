/* What an account saves, and how two copies of it become one. The page and the server both use this file, so they always agree.
   Progress is { history, streak: { n, last }, daily }: finished games, the daily streak, and the saved daily game. */
const DATE = /^\d{4}-\d\d-\d\d$/;
const MAX_GAMES = 500, MAX_DAILY_CHARS = 40_000;
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo);
const dayOf = (date) => Math.round(Date.parse(date) / 86_400_000);
// A device with its clock set ahead must not save a day that hasn't begun anywhere yet: the latest day wins, so it would stay.
const isDate = (v) => typeof v === "string" && DATE.test(v) && dayOf(v) <= Math.floor((Date.now() + 14 * 3_600_000) / 86_400_000);

function cleanGame(g) {
  if (!g || !["daily", "unlimited"].includes(g.mode) || !isDate(g.date) || !(g.t > 0) || !Number.isFinite(g.t) || !(g.max > 0)) return null;
  const max = Math.round(num(g.max, 1, 10_000));
  const rounds = (Array.isArray(g.rounds) ? g.rounds : []).slice(0, 20).map((r) => ({
    c: String((r && r.c) || "").replace(/[^a-z]/g, "").slice(0, 20), p: Math.round(num(r && r.p, 0, 1000)), pct: Math.round(num(r && r.pct, 0, 1e12)),
  }));
  return { t: Math.round(g.t), date: g.date, mode: g.mode, total: Math.round(num(g.total, 0, max)), max, rounds };
}

function cleanDaily(d) {
  if (!d || typeof d !== "object" || !isDate(d.puzzleKey) || !Array.isArray(d.res) || d.res.length > 20 || !(d.rnd >= 0 && d.rnd < 20)) return null;
  // `run` holds the id of the anonymous gameplay record. It stays in the browser, so an account can't be matched to those records.
  const { run, ...rest } = d;
  const out = { ...rest, completed: d.completed === true };
  return JSON.stringify(out).length <= MAX_DAILY_CHARS ? out : null;
}

const byTime = (a, b) => a.t - b.t;

/* Only the first result of each daily counts, whichever device it was played on. */
function games(list) {
  const seen = new Set();
  return list.map(cleanGame).filter(Boolean).sort(byTime).filter((g) => {
    const key = g.mode === "daily" ? g.date : `${g.t}:${g.total}`;
    return !seen.has(key) && seen.add(key);
  }).slice(-MAX_GAMES);
}

export function clean(raw) {
  const p = raw && typeof raw === "object" ? raw : {}, s = p.streak || {};
  const n = isDate(s.last) ? Math.round(num(s.n, 0, 5000)) : 0;
  return { history: games(Array.isArray(p.history) ? p.history : []), streak: n ? { n, last: s.last } : { n: 0, last: "" }, daily: cleanDaily(p.daily) };
}

/* A streak is a run of days, so two that touch or overlap are one longer streak. Days played on either device also count. */
function mergeStreaks(a, b, history) {
  const [late, early] = !b.n || (a.n && a.last >= b.last) ? [a, b] : [b, a];
  if (!late.n) return { n: 0, last: "" };
  const played = new Set(history.filter((g) => g.mode === "daily").map((g) => dayOf(g.date)));
  const last = dayOf(late.last);
  let first = last - late.n + 1;
  if (early.n && dayOf(early.last) >= first - 1) first = Math.min(first, dayOf(early.last) - early.n + 1);
  while (played.has(first - 1)) first--;
  return { n: last - first + 1, last: late.last };
}

function mergeDaily(a, b, history) {
  if (!a || !b) return a || b;
  if (a.puzzleKey !== b.puzzleKey) return a.puzzleKey > b.puzzleKey ? a : b;
  if (a.completed && b.completed) {
    const counted = history.find((g) => g.mode === "daily" && g.date === a.puzzleKey);
    const total = (d) => d.res.reduce((sum, r) => sum + ((r && r.pts) || 0), 0);
    return counted && total(a) !== counted.total && total(b) === counted.total ? b : a;
  }
  const done = (d) => (d.completed ? 1000 : 0) + d.res.length * 20 + d.rnd;
  return done(b) > done(a) ? b : a;
}

/* When both are equally far along, `a` wins. */
export function merge(a, b) {
  a = clean(a); b = clean(b);
  const history = games([...a.history, ...b.history]);
  return { history, streak: mergeStreaks(a.streak, b.streak, history), daily: mergeDaily(a.daily, b.daily, history) };
}
