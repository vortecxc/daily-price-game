/* Checks and stores what the game sends. Nothing from the browser is trusted: every field is typed, limited and cut to size. */
const MAX_BYTES = 60_000;
const MAX_RECORDS = 40; // D1's free plan allows 50 queries per request
const POINTS = 100, TOLERANCE = 10; // same as site/config.json
const DAY = 86_400_000;

const MODES = ["daily", "unlimited"];
const STATUSES = ["in_progress", "abandoned", "completed"];
const CATEGORIES = ["property", "food", "selfcare", "cars", "auction"];
const DEVICES = ["mobile", "tablet", "desktop"];

const text = (v, max) => (typeof v === "string" && v ? v.slice(0, max) : null);
const id = (v) => (typeof v === "string" && /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : null);
const int = (v, lo, hi) => (Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null);
const pick = (v, list) => (list.includes(v) ? v : null);
const currency = (v) => (typeof v === "string" && /^[A-Z]{3}$/.test(v) ? v : null);

export function points(guess, price) {
  return Math.round(POINTS * Math.max(0, 1 - Math.abs(Math.log(guess / price)) / Math.log(TOLERANCE)));
}

function smallData(raw) {
  const out = {};
  for (const [k, v] of Object.entries(raw && typeof raw === "object" ? raw : {}).slice(0, 25)) {
    if (typeof v === "string") out[k.slice(0, 40)] = v.slice(0, 160);
    else if (typeof v === "boolean" || Number.isFinite(v)) out[k.slice(0, 40)] = v;
  }
  return JSON.stringify(out);
}

export async function collect(request, db, env) {
  const fail = (status, error) => ({ status, body: { error } });
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return fail(413, "too large");
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return fail(413, "too large");
  let msg;
  try { msg = JSON.parse(raw); } catch { return fail(400, "not JSON"); }

  const p = msg && msg.player, player = id(p && p.id);
  if (!player || !Array.isArray(msg.records) || !msg.records.length || msg.records.length > MAX_RECORDS) return fail(400, "bad message");

  const now = Date.now();
  const when = (v) => int(v, now - 60 * DAY, now + 5 * 60_000) ?? now; // a wrong device clock falls back to ours
  const country = text(request.cf && request.cf.country, 2), device = pick(p.device, DEVICES), money = currency(p.currency);

  const batch = [db.prepare(
    `INSERT INTO players (id, env, first_seen, last_seen, country, device, lang, referrer, currency, streak, lifetime_games)
     VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
     ON CONFLICT (id) DO UPDATE SET last_seen = ?3, country = ?4, device = ?5, lang = ?6, currency = ?8, streak = ?9, lifetime_games = ?10`
  ).bind(player, env, now, country, device, text(p.lang, 12), text(p.referrer, 80), money, int(p.streak, 0, 100_000), int(p.lifetime_games, 0, 1_000_000))];

  let rejected = 0;
  for (const r of msg.records) {
    const statement = r && typeof r === "object" ? build(r) : null;
    if (statement) batch.push(statement); else rejected++;
  }

  function build(r) {
    const key = id(r.id), at = when(r.at);
    if (r.type === "game") {
      const mode = pick(r.mode, MODES), status = pick(r.status, STATUSES);
      const total = int(r.rounds_total, 1, 20), done = int(r.rounds_done, 0, 20);
      if (!key || !mode || !status || total === null || done === null || done > total) return null;
      const score = int(r.score, 0, done * POINTS);
      if (score === null) return null;
      const daily = mode === "daily" && /^\d{4}-\d\d-\d\d$/.test(r.daily_date) ? r.daily_date : null;
      // Records can arrive late or twice, so an older one never overwrites a newer one, and nothing reopens a finished game.
      return db.prepare(
        `INSERT INTO games (id, player_id, env, session_id, mode, daily_date, status, score, max_score, rounds_total, rounds_done, active_ms, started_at, updated_at, local_hour, resumes, device, country, currency)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
         ON CONFLICT (id) DO UPDATE SET status = ?7, score = ?8, rounds_done = ?11, active_ms = ?12, updated_at = ?14, resumes = ?16
         WHERE games.player_id = ?2 AND ?14 > games.updated_at AND games.status <> 'completed'`
      ).bind(key, player, env, id(r.session), mode, daily, status, score, total * POINTS, total, done, int(r.active_ms, 0, DAY),
        when(r.started_at), at, int(r.local_hour, 0, 23), int(r.resumes, 0, 1000), device, country, money);
    }
    if (r.type === "guess") {
      const game = id(r.game), mode = pick(r.mode, MODES), category = pick(r.category, CATEGORIES), round = int(r.round, 1, 20), item = text(r.item_id, 60);
      const ok = (n) => typeof n === "number" && n > 0 && n < 1e13;
      if (!game || !mode || !category || !round || !item || !ok(r.guess) || !ok(r.price)) return null;
      const direction = Math.abs(r.guess / r.price - 1) < 1e-6 ? "exact" : r.guess > r.price ? "high" : "low";
      return db.prepare(
        `INSERT INTO guesses (id, game_id, player_id, env, mode, device, round, item_id, title, category, guess, price, pts, pct_off, direction, think_ms, first_touch_ms, image_ms, input, submit, moves, typed, currency, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24)
         ON CONFLICT (id) DO NOTHING`
      ).bind(`${game}:${round}`, game, player, env, mode, device, round, item, text(r.title, 100), category, r.guess, r.price, points(r.guess, r.price),
        Math.round(Math.abs(r.guess / r.price - 1) * 10_000) / 100, direction, int(r.think_ms, 0, DAY), int(r.first_touch_ms, 0, DAY), int(r.image_ms, 0, DAY),
        pick(r.input, ["dial", "typed"]), pick(r.submit, ["button", "enter_key"]), int(r.moves, 0, 1e6), int(r.typed, 0, 1e6), currency(r.currency), at);
    }
    if (r.type === "reveal") {
      const game = id(r.game), round = int(r.round, 1, 20), ms = int(r.reveal_ms, 0, DAY);
      if (!game || !round || ms === null) return null;
      return db.prepare("UPDATE guesses SET reveal_ms = ?1 WHERE id = ?2 AND player_id = ?3 AND reveal_ms IS NULL").bind(ms, `${game}:${round}`, player);
    }
    if (r.type === "event") {
      const name = typeof r.name === "string" && /^[a-z0-9_]{1,50}$/.test(r.name) ? r.name : null;
      if (!key || !name) return null;
      return db.prepare("INSERT INTO events (id, player_id, env, session_id, name, data, at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING")
        .bind(key, player, env, id(r.session), name, smallData(r.data), at);
    }
    return null;
  }

  if (batch.length === 1) return fail(400, "no valid records");
  await db.batch(batch);
  return { status: 200, body: { saved: batch.length - 1, rejected } };
}
