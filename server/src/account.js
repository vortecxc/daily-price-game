/* Player accounts: sign in with Google, and keep a player's progress so it follows them between devices. */
import { merge } from "../../site/progress.js";

const MAX_BYTES = 400_000;
const DAY = 86_400_000, SESSION = 180 * DAY, RENEW_AFTER = 30 * DAY;
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";

const enc = new TextEncoder();
const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
const hash = async (text) => hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
const fromBase64Url = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const readPart = (s) => JSON.parse(new TextDecoder().decode(fromBase64Url(s)));

/* ---------- Google ---------- */
let keys = { list: [], until: 0, fetched: 0 };
async function googleKey(kid, url) {
  const find = () => keys.list.find((k) => k.kid === kid);
  const now = Date.now();
  // Google changes its keys now and then, so an unknown one means looking again, at most once a minute.
  if (now > keys.until || (!find() && now - keys.fetched > 60_000)) {
    const r = await fetch(url);
    if (!r.ok) throw new Error("Google's keys are unavailable");
    const age = Number(/max-age=(\d+)/.exec(r.headers.get("cache-control") || "")?.[1]) || 3600;
    keys = { list: (await r.json()).keys, until: now + age * 1000, fetched: now };
  }
  return find();
}

/* Returns Google's id for the person, or null when the token isn't a valid one made for this game. */
async function googleId(token, env) {
  let head, claims, signature, signed;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    [head, claims] = [readPart(parts[0]), readPart(parts[1])];
    signature = fromBase64Url(parts[2]);
    signed = enc.encode(`${parts[0]}.${parts[1]}`);
  } catch { return null; }
  if (!head || !claims || head.alg !== "RS256") return null;
  const jwk = await googleKey(head.kid, env.GOOGLE_CERTS_URL || GOOGLE_CERTS);
  if (!jwk) return null;
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e }, algorithm, false, ["verify"]);
  if (!(await crypto.subtle.verify(algorithm, key, signature, signed))) return null;
  const now = Date.now() / 1000;
  const good = claims.aud === env.GOOGLE_CLIENT_ID && ["https://accounts.google.com", "accounts.google.com"].includes(claims.iss)
    && claims.exp > now && claims.iat < now + 300 && typeof claims.sub === "string" && /^[\w-]{1,255}$/.test(claims.sub);
  return good ? claims.sub : null;
}

/* ---------- Sessions ---------- */
// The __Host- prefix makes browsers insist on https and on this exact address. It can't be used on http://localhost.
const cookieName = (local) => (local ? "tagd_session" : "__Host-tagd_session");
const cookie = (local, token, ms) => `${cookieName(local)}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ms / 1000)}${local ? "" : "; Secure"}`;

function sessionToken(request, local) {
  const found = (request.headers.get("cookie") || "").split(/;\s*/).find((c) => c.startsWith(`${cookieName(local)}=`));
  return found ? found.slice(found.indexOf("=") + 1) : "";
}

const shown = (a) => ({ id: a.id, nickname: a.nickname, created_at: a.created_at });

/* Letters and numbers of any language, single spaces, and _ - . inside. */
function cleanNickname(v) {
  const name = typeof v === "string" ? v.normalize("NFC").trim().replace(/\s+/g, " ") : "";
  return /^[\p{L}\p{N}](?:[\p{L}\p{M}\p{N} _.-]{0,18}[\p{L}\p{M}\p{N}])$/u.test(name) ? name : null;
}

/* Two names that differ only in capitals, spaces or punctuation count as the same one. */
const nameKey = (name) => name.normalize("NFKC").toLowerCase().replace(/[ _.-]/g, "");
const isTaken = (e) => /UNIQUE constraint failed: accounts\.name_key/.test(String(e && e.message));

async function openAccount(google, now, db) {
  const known = await db.prepare("UPDATE accounts SET last_seen = ? WHERE google_id = ? RETURNING id, nickname, created_at").bind(now, google).first();
  if (known) return { account: known, isNew: false };
  const id = crypto.randomUUID();
  for (let tries = 0; ; tries++) {
    const nickname = `Player ${10_000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 990_000)}`;
    try {
      const account = await db.prepare(
        `INSERT INTO accounts (id, google_id, nickname, name_key, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT (google_id) DO UPDATE SET last_seen = ?5 RETURNING id, nickname, created_at`
      ).bind(id, google, nickname, nameKey(nickname), now).first();
      return { account, isNew: account.id === id };
    } catch (e) { if (!isTaken(e) || tries > 8) throw e; } // that number is in use: draw another
  }
}

async function signIn(msg, env, local) {
  const google = await googleId(String(msg.credential || ""), env);
  if (!google) return { status: 401, body: { error: "google sign-in not accepted" } };
  const now = Date.now(), { account, isNew } = await openAccount(google, now, env.DB);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(now),
    env.DB.prepare("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)").bind(await hash(token), account.id, now + SESSION),
  ]);
  return { status: 200, body: { account: shown(account), is_new: isNew }, cookie: cookie(local, token, SESSION) };
}

async function sync(msg, db, accountId) {
  // Another device may save at the same moment; the version number shows it, and then we merge again.
  for (let tries = 0; tries < 4; tries++) {
    const row = await db.prepare("SELECT id, nickname, created_at, progress, version FROM accounts WHERE id = ?").bind(accountId).first();
    if (!row) return { status: 401, body: { error: "signed out" } };
    const progress = merge(msg.progress, JSON.parse(row.progress)), text = JSON.stringify(progress);
    const done = { status: 200, body: { account: shown(row), progress } };
    if (text === row.progress) return done;
    const saved = await db.prepare("UPDATE accounts SET progress = ?, version = version + 1, last_seen = ? WHERE id = ? AND version = ?")
      .bind(text, Date.now(), accountId, row.version).run();
    if (saved.meta.changes) return done;
  }
  return { status: 503, body: { error: "busy" } };
}

export async function account(request, env, action, local) {
  const db = env.DB;
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return { status: 413, body: { error: "too large" } };
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return { status: 413, body: { error: "too large" } };
  let msg;
  try { msg = JSON.parse(raw || "{}"); } catch {}
  if (!msg || typeof msg !== "object") return { status: 400, body: { error: "not JSON" } };

  if (action === "signin") return signIn(msg, env, local);

  const token = sessionToken(request, local), now = Date.now();
  const tokenHash = token ? await hash(token) : "";
  const session = token ? await db.prepare("SELECT account_id, expires_at FROM sessions WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, now).first() : null;
  const gone = cookie(local, "", 0);
  if (action === "signout") {
    if (session) await db.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
    return { status: 200, body: { ok: true }, cookie: gone };
  }
  if (!session) return { status: 401, body: { error: "signed out" }, cookie: token ? gone : undefined };

  if (action === "sync") {
    const out = await sync(msg, db, session.account_id);
    if (out.status === 200 && session.expires_at - now < SESSION - RENEW_AFTER) {
      await db.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").bind(now + SESSION, tokenHash).run();
      out.cookie = cookie(local, token, SESSION);
    }
    return out;
  }
  if (action === "nickname") {
    const nickname = cleanNickname(msg.nickname);
    if (!nickname) return { status: 400, body: { error: "bad nickname" } };
    let row;
    try {
      row = await db.prepare("UPDATE accounts SET nickname = ?, name_key = ? WHERE id = ? RETURNING id, nickname, created_at").bind(nickname, nameKey(nickname), session.account_id).first();
    } catch (e) {
      if (isTaken(e)) return { status: 409, body: { error: "taken" } };
      throw e;
    }
    return row ? { status: 200, body: { account: shown(row) } } : { status: 401, body: { error: "signed out" }, cookie: gone };
  }
  if (action === "delete") {
    await db.batch([
      db.prepare("DELETE FROM sessions WHERE account_id = ?").bind(session.account_id),
      db.prepare("DELETE FROM accounts WHERE id = ?").bind(session.account_id),
    ]);
    return { status: 200, body: { ok: true }, cookie: gone };
  }
  return { status: 404, body: { error: "not found" } };
}
