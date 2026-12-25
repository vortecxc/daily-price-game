/* Runs the real Worker on a throwaway local database: node test.mjs */
import { spawn, execFileSync } from "node:child_process";
import { rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { figures } from "./src/figures.client.js";

const here = dirname(fileURLToPath(import.meta.url));
const wrangler = join(here, "node_modules/wrangler/bin/wrangler.js");
const store = mkdtempSync(join(tmpdir(), "tagd-test-"));
const PORT = 8799, BASE = `http://127.0.0.1:${PORT}`, PASSWORD = "test-password-123", LIVE = "http://www.tagd.2bd.net";
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };

execFileSync(process.execPath, [wrangler, "d1", "migrations", "apply", "tagd", "--local", "--persist-to", store], { cwd: here, env, stdio: "pipe" });
const server = spawn(process.execPath, [wrangler, "dev", "--port", PORT, "--persist-to", store, "--var", `ADMIN_PASSWORD:${PASSWORD}`], { cwd: here, env, stdio: "pipe" });
let log = "";
server.stdout.on("data", (d) => (log += d)); server.stderr.on("data", (d) => (log += d));

const send = (body, origin = LIVE) => fetch(`${BASE}/api/collect`, { method: "POST", headers: { origin }, body: typeof body === "string" ? body : JSON.stringify(body) });
const admin = (path, password = PASSWORD) => fetch(`${BASE}${path}`, { headers: password ? { authorization: `Basic ${btoa(`me:${password}`)}` } : {} });
const rows = async (table, q = {}) => {
  let after = "", out = [];
  do { const p = await (await admin(`/admin/api/rows?${new URLSearchParams({ table, after, ...q })}`)).json(); out = out.concat(p.rows.map((r) => Object.fromEntries(p.columns.map((c, i) => [c, r[i]])))); after = p.next; } while (after);
  return out;
};
const median = (list) => { const s = list.toSorted((a, b) => a - b), n = s.length; return n ? (s[Math.floor((n - 1) / 2)] + s[Math.floor(n / 2)]) / 2 : null; };
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const load = async (env, from = 0) => ({ games: await rows("games", { env, from }), guesses: await rows("guesses", { env, from }), players: await rows("players", { env, from }) });
const near = (a, b, what) => assert.ok(a === b || Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${what}: got ${a}, expected ${b}`);

const checks = [];
const check = (name, fn) => checks.push([name, fn]);
const now = Date.now(), P1 = "player-one-0001", G1 = "game-one-000001";
const game = (o) => ({ type: "game", id: G1, mode: "daily", daily_date: "2026-12-25", status: "in_progress", score: 0, rounds_total: 5, rounds_done: 0, active_ms: 10, started_at: now - 5000, at: now - 5000, local_hour: 9, resumes: 0, ...o });
const guess = (o) => ({ type: "guess", game: G1, round: 1, mode: "daily", category: "cars", item_id: "car-1", title: "A car", guess: 20000, price: 10000, think_ms: 4321, first_touch_ms: 900, image_ms: 80, input: "dial", submit: "button", moves: 3, typed: 0, currency: "JPY", at: now - 4000, ...o });
const from = (id, records, extra = {}) => ({ player: { id, device: "mobile", currency: "JPY", streak: 2, lifetime_games: 4, lang: "en", referrer: "x.com", ...extra }, records });

check("a game, guess, reveal and event are saved, and points are worked out by the server", async () => {
  const r = await send(from(P1, [game(), guess({ pts: 100 }), { type: "reveal", game: G1, round: 1, reveal_ms: 777 }, { type: "event", id: "event-0001", name: "panel_viewed", data: { panel: "stats" }, at: now }]));
  assert.equal(r.status, 200); assert.equal(r.headers.get("access-control-allow-origin"), LIVE);
  const [g] = await rows("guesses");
  assert.deepEqual([g.pts, g.pct_off, g.direction, g.think_ms, g.reveal_ms, g.env, g.currency], [70, 100, "high", 4321, 777, "live", "JPY"]);
  assert.equal((await rows("events"))[0].data, '{"panel":"stats"}');
});
check("sending the same records again changes nothing", async () => {
  await send(from(P1, [game(), guess({ guess: 5 })]));
  const list = await rows("guesses");
  assert.equal(list.length, 1); assert.equal(list[0].guess, 20000);
});
check("older records don't overwrite newer ones, and a finished game stays finished", async () => {
  const state = async () => { const [g] = await rows("games"); return [g.status, g.score, g.rounds_done]; };
  await send(from(P1, [game({ status: "abandoned", score: 70, rounds_done: 1, at: now - 3000 })]));
  await send(from(P1, [game({ at: now - 4500 })]));
  assert.deepEqual(await state(), ["abandoned", 70, 1]);
  await send(from(P1, [game({ status: "completed", score: 300, rounds_done: 5, at: now - 1000 })]));
  await send(from(P1, [game({ status: "abandoned", score: 1, rounds_done: 1, at: now })]));
  assert.deepEqual(await state(), ["completed", 300, 5]);
});
check("one player can't change another's game", async () => {
  await send(from("player-two-0002", [game({ id: "game-two-000002" }), { type: "reveal", game: G1, round: 1, reveal_ms: 1 }]));
  await send(from(P1, [game({ id: "game-two-000002", score: 100, rounds_done: 1, at: now })]));
  assert.equal((await rows("games")).find((g) => g.player_id === "player-two-0002").score, 0);
  assert.equal((await rows("guesses"))[0].reveal_ms, 777);
});
check("bad, oversized and foreign messages are refused", async () => {
  assert.equal((await send("not json")).status, 400);
  assert.equal((await send(from("x", [game()]))).status, 400);
  assert.equal((await send(from(P1, []))).status, 400);
  assert.equal((await send(from(P1, Array(41).fill(guess())))).status, 400);
  assert.equal((await send(from(P1, [game({ title: "x".repeat(70_000) })]))).status, 413);
  assert.equal((await send(from(P1, [game()]), "https://elsewhere.example")).status, 403);
  assert.equal((await fetch(`${BASE}/api/collect`)).status, 403);
  const bad = [guess({ guess: -1 }), guess({ round: 99 }), guess({ category: "boats" }), guess({ price: "1" }), game({ score: 9999 }), game({ mode: "x" }), { type: "event", id: "event-0002", name: "<b>" }, null, 7];
  const r = await send(from(P1, [...bad, guess({ round: 2, title: "=1+1" })]));
  assert.deepEqual(await r.json(), { saved: 1, rejected: bad.length });
});
check("the dashboard needs the password", async () => {
  for (const path of ["/admin", "/admin/api/rows?table=guesses"]) {
    assert.equal((await admin(path, "")).status, 401); assert.equal((await admin(path, "wrong-password")).status, 401);
  }
  const page = await admin("/admin"), html = await page.text();
  assert.equal(page.status, 200); assert.ok(!html.includes("__NONCE__") && html.includes("function figures("));
  assert.equal((await admin("/admin/api/rows?table=sqlite_master")).status, 400);
});
check("dashboard figures match ones worked out separately from 300 made-up games", async () => {
  const CATS = ["property", "food", "selfcare", "cars", "auction"], pick = (l) => l[Math.floor(Math.random() * l.length)];
  const games = [], guesses = [], batches = [];
  for (let i = 0; i < 300; i++) {
    const player = `made-up-${String(i % 60).padStart(4, "0")}`, device = i % 60 % 3 ? "mobile" : "desktop", id = `made-game-${String(i).padStart(4, "0")}`;
    const mode = pick(["daily", "unlimited"]), done = Math.random() < 0.7 ? 5 : Math.floor(Math.random() * 5), started = now - Math.floor(Math.random() * 20 * 86_400_000), own = [];
    for (let r = 0; r < done; r++) {
      const n = Math.floor(Math.random() * 4), price = [250000, 5, 12.5, 40000, 900][r] * (n + 1), g = price * 10 ** (Math.random() * 2.4 - 1.2);
      own.push({ type: "guess", game: id, round: r + 1, mode, category: CATS[r], item_id: `${CATS[r]}-${n}`, title: `Item ${n}`, guess: g, price, think_ms: Math.floor(Math.random() * 60000), first_touch_ms: null, image_ms: 5, input: pick(["dial", "typed"]), submit: "button", moves: 1, typed: 0, currency: "USD", at: started + r * 1000 });
    }
    own.forEach((x) => (x.pts = Math.round(100 * Math.max(0, 1 - Math.abs(Math.log10(x.guess / x.price))))));
    const g = game({ id, mode, daily_date: mode === "daily" ? new Date(started).toISOString().slice(0, 10) : "", status: done === 5 ? "completed" : "abandoned", score: own.reduce((s, x) => s + x.pts, 0), rounds_done: done, active_ms: Math.floor(Math.random() * 300000), started_at: started, at: started + 9000, local_hour: i % 24 });
    games.push({ ...g, player, device }); guesses.push(...own.map((x) => ({ ...x, device })));
    batches.push([player, device, [g, ...own]]);
  }
  // As test data, which also shows it stays out of the live figures.
  // One message per player keeps the test inside the rate limit.
  for (let i = 0; i < 60; i++) {
    const own = batches.filter((_, n) => n % 60 === i);
    const r = await send(from(own[0][0], own.flatMap((x) => x[2]), { device: own[0][1] }), "http://localhost:8787");
    assert.deepEqual([r.status, (await r.json()).rejected], [200, 0]);
  }
  const all = await load("test");
  const compare = (q, G, U) => {
    const d = figures(all, q), o = d.overview, fin = G.filter((g) => g.status === "completed");
    assert.deepEqual([o.games, o.players, o.completed, o.guesses], [G.length, new Set(G.map((g) => g.player)).size, fin.length, U.length]);
    near(o.avg_score_pct, mean(fin.map((g) => g.score / 5)), "average score"); near(o.median_game_ms, median(fin.map((g) => g.active_ms)), "game time");
    near(o.avg_pts, mean(U.map((u) => u.pts)), "points"); near(o.median_think_ms, median(U.map((u) => u.think_ms)), "guess time");
    for (const c of d.categories) {
      const u = U.filter((x) => x.category === c.key);
      assert.equal(c.n, u.length); near(c.avg_pts, mean(u.map((x) => x.pts)), c.key); near(c.median_think_ms, median(u.map((x) => x.think_ms)), c.key);
      near(c.high, 100 * mean(u.map((x) => +(x.guess > x.price))), c.key); near(c.typed, 100 * mean(u.map((x) => +(x.input === "typed"))), c.key);
      near(c.median_pct_off, median(u.map((x) => Math.round(Math.abs(x.guess / x.price - 1) * 10000) / 100)), c.key);
    }
    for (const it of d.items) { const u = U.filter((x) => x.item_id === it.item_id); assert.equal(it.n, u.length); near(it.median_guess, median(u.map((x) => x.guess)), it.item_id); }
    const sum = (l) => l.reduce((s, x) => s + x.games, 0);
    assert.deepEqual([sum(d.days), sum(d.hours), sum(d.dropoff), sum(d.players), sum(d.scores)], [G.length, G.length, G.length, G.length, fin.length]);
    for (const s of d.scores) assert.equal(s.games, fin.filter((g) => Math.min(9, Math.floor(g.score / 50)) === s.bin).length);
    for (const x of d.dropoff) assert.equal(x.games, G.filter((g) => g.rounds_done === x.done).length);
    for (const x of d.days) assert.equal(x.games, G.filter((g) => new Date(g.started_at).toLocaleDateString("en-CA") === x.day).length);
    for (const x of d.daily) { const f = fin.filter((g) => g.daily_date === x.date); near(x.avg_score, mean(f.map((g) => g.score)), x.date); }
  };
  compare({}, games, guesses);
  compare({ mode: "daily", device: "mobile" }, games.filter((g) => g.mode === "daily" && g.device === "mobile"), guesses.filter((g) => g.mode === "daily" && g.device === "mobile"));
  compare({ category: "cars" }, games, guesses.filter((g) => g.category === "cars"));
  const week = now - 7 * 86_400_000;
  compare({ from: week }, games.filter((g) => g.started_at >= week), guesses.filter((g) => g.at >= week));
  // Asking the server for one week gives exactly that week, and test plays stay out of the live data.
  const part = await load("test", week);
  assert.deepEqual([part.games.length, part.guesses.length], [games.filter((g) => g.started_at >= week).length, guesses.filter((g) => g.at >= week).length]);
  assert.ok(guesses.length > 1000, "more than one page"); assert.equal(new Set(all.guesses.map((g) => g.id)).size, guesses.length);
  assert.equal(figures(await load("live")).overview.games, 2);
});
check("too many requests are slowed down", async () => {
  const codes = await Promise.all(Array.from({ length: 130 }, () => send("x").then((r) => r.status)));
  assert.ok(codes.includes(429));
});

let failed = 0;
try {
  for (let i = 0; ; i++) {
    try { await fetch(`${BASE}/nothing`); break; } catch { if (i > 120) throw new Error(`the server didn't start:\n${log}`); await new Promise((r) => setTimeout(r, 500)); }
  }
  for (const [name, fn] of checks) {
    try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n${e.stack}`); }
  }
} catch (e) { failed++; console.log(e.message); } finally {
  if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" }); } catch {} } else server.kill();
  await new Promise((r) => setTimeout(r, 1000));
  try { rmSync(store, { recursive: true, force: true }); } catch {}
}
if (failed) console.log(log.slice(-3000));
process.exit(failed ? 1 : 0);
