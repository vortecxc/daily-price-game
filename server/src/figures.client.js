/* Works out the dashboard's figures. This runs in the dashboard page, not on the server: the database's free plan limits
   how many rows can be read a day, so each row is fetched once and changing a filter costs nothing.
   Medians are used for times and misses, because a few odd plays would drag an average far off. */
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
const share = (list, test) => (list.length ? (100 * list.filter(test).length) / list.length : null);
function median(list) {
  const s = list.filter((v) => v !== null).sort((a, b) => a - b), n = s.length;
  return n ? (s[Math.floor((n - 1) / 2)] + s[Math.floor(n / 2)]) / 2 : null;
}
function groupBy(list, key) {
  const out = new Map();
  for (const r of list) { const k = key(r); if (out.has(k)) out.get(k).push(r); else out.set(k, [r]); }
  return out;
}
const counts = (list, key, name) => [...groupBy(list, key)].map(([k, g]) => ({ [name]: k, games: g.length }));
const localDay = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function figures(data, { from = 0, mode = "", device = "", category = "", own = "" } = {}) {
  // `own`: "hide" leaves out the browsers marked as the owner's, "only" shows nothing else.
  const mine = new Set(data.players.filter((p) => p.mine).map((p) => p.id));
  const match = (r) => (!own || mine.has(r.player_id) === (own === "only")) && (!mode || r.mode === mode) && (!device || r.device === device);
  const games = data.games.filter((g) => g.started_at >= from && match(g));
  const guesses = data.guesses.filter((g) => g.at >= from && match(g) && (!category || g.category === category));
  const finished = games.filter((g) => g.status === "completed");
  const timed = groupBy(data.guesses.filter((g) => g.at >= from && match(g) && g.think_ms !== null), (g) => g.player_id);
  const byPlayer = groupBy(games, (g) => g.player_id);
  const players = data.players.filter((p) => byPlayer.has(p.id));
  const scores = (list) => list.filter((g) => g.status === "completed").map((g) => g.score);

  const summary = (list) => ({
    n: list.length, avg_pts: mean(list.map((g) => g.pts)), median_think_ms: median(list.map((g) => g.think_ms)), median_pct_off: median(list.map((g) => g.pct_off)),
    median_guess: median(list.map((g) => g.guess)), high: share(list, (g) => g.direction === "high"), low: share(list, (g) => g.direction === "low"), typed: share(list, (g) => g.input === "typed"),
  });

  return {
    overview: {
      players: byPlayer.size, new_players: players.filter((p) => p.first_seen >= from).length, games: games.length, completed: finished.length,
      avg_score_pct: mean(finished.map((g) => (100 * g.score) / g.max_score)), median_game_ms: median(finished.map((g) => g.active_ms)),
      guesses: guesses.length, avg_pts: mean(guesses.map((g) => g.pts)), median_think_ms: median(guesses.map((g) => g.think_ms)),
    },
    days: counts(games, (g) => localDay(g.started_at), "day").sort((a, b) => (a.day < b.day ? -1 : 1)),
    hours: counts(games.filter((g) => g.local_hour !== null), (g) => g.local_hour, "hour"),
    scores: counts(finished, (g) => Math.min(9, Math.floor((10 * g.score) / g.max_score)), "bin"),
    dropoff: counts(games, (g) => g.rounds_done, "done"),
    categories: [...groupBy(guesses, (g) => g.category)].map(([key, list]) => ({ key, ...summary(list) })).sort((a, b) => (a.key < b.key ? -1 : 1)),
    // An item whose price was corrected later counts as a separate line for each price.
    items: [...groupBy(guesses, (g) => `${g.item_id}|${g.price}`).values()]
      .map((list) => ({ item_id: list[0].item_id, title: list.at(-1).title, category: list[0].category, price: list[0].price, ...summary(list) })).sort((a, b) => b.n - a.n),
    daily: [...groupBy(games.filter((g) => g.daily_date), (g) => g.daily_date)].map(([date, list]) => {
      const s = scores(list);
      return { date, started: list.length, completed: s.length, avg_score: mean(s), low: s.length ? Math.min(...s) : null, high: s.length ? Math.max(...s) : null };
    }).sort((a, b) => (a.date < b.date ? 1 : -1)),
    players: players.sort((a, b) => b.last_seen - a.last_seen).slice(0, 200).map((p) => {
      const list = byPlayer.get(p.id), s = scores(list), all = timed.get(p.id) || [];
      // Most guesses made within 2 seconds: likely someone clicking through to test something.
      return { ...p, rushed: all.length >= 5 && share(all, (g) => g.think_ms < 2000) >= 50, games: list.length, completed: s.length, avg_score: mean(s), best: s.length ? Math.max(...s) : null };
    }),
  };
}
