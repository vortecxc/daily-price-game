/* Hands stored rows to the dashboard, a page at a time. Games and guesses go in time order, which has an index,
   so only the rows in the chosen dates are read. */
const TIME = { games: "started_at", guesses: "at" };
const TABLES = ["games", "guesses", "players", "events"];
const SIZE = 1000;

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
