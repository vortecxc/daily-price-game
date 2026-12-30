/* Hands stored rows to the dashboard, a page at a time. Games and guesses go in time order, which has an index,
   so only the rows in the chosen dates are read. */
const TIME = { games: "started_at", guesses: "at" };
const TABLES = ["games", "guesses", "players", "events"];
const SIZE = 1000;

/* The players with accounts, most recently active first. Google's id stays out of it: the dashboard has no use for it. */
export async function accounts(db, q) {
  const from = Number(q.get("from")) || 0;
  const [totals, list] = await db.batch([
    db.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(created_at >= ?1), 0) AS joined, COALESCE(SUM(last_seen >= ?1), 0) AS active FROM accounts").bind(from),
    db.prepare(
      `SELECT id, nickname AS username, created_at, last_seen, COALESCE(json_array_length(progress, '$.history'), 0) AS games,
         COALESCE(json_extract(progress, '$.streak.n'), 0) AS streak, COALESCE(json_extract(progress, '$.streak.last'), '') AS streak_last
       FROM accounts ORDER BY last_seen DESC, id LIMIT 500`),
  ]);
  return { ...totals.results[0], list: list.results };
}

/* Marks a browser as the owner's own, or takes the mark off. False if there is no such player. */
export async function setMine(db, body) {
  if (!body || typeof body.player !== "string" || typeof body.mine !== "boolean") return false;
  return (await db.prepare("UPDATE players SET mine = ? WHERE id = ?").bind(body.mine ? 1 : 0, body.player).run()).meta.changes > 0;
}

export async function rows(db, q) {
  const table = q.get("table"), env = q.get("env") === "test" ? "test" : "live", from = Number(q.get("from")) || 0, after = q.get("after") || "";
  if (!TABLES.includes(table)) return null;
  const time = TIME[table];
  let query;
  if (time) {
    const cut = after.indexOf("|"), at = cut < 0 ? from : Number(after.slice(0, cut)) || 0, id = cut < 0 ? "" : after.slice(cut + 1);
    query = db.prepare(`SELECT * FROM ${table} WHERE (${time}, id) > (?, ?) AND env = ? ORDER BY ${time}, id LIMIT ${SIZE}`).bind(at, id, env);
  } else {
    query = db.prepare(`SELECT * FROM ${table} WHERE id > ? AND env = ? AND ${table === "players" ? "last_seen" : "at"} >= ? ORDER BY id LIMIT ${SIZE}`).bind(after, env, from);
  }
  const [columns, ...list] = await query.raw({ columnNames: true });
  const last = list.length === SIZE ? list[SIZE - 1] : null, value = (name) => last[columns.indexOf(name)];
  return { columns, rows: list, next: last ? (time ? `${value(time)}|${value("id")}` : value("id")) : "" };
}
