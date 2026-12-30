import { account } from "./account.js";
import { collect } from "./collect.js";
import { accounts, rows, setMine } from "./rows.js";
import dashboard from "./dashboard.html";
import figures from "./figures.client.js"; // as text: it runs in the dashboard page

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

const isLocal = (host) => host === "localhost" || host === "127.0.0.1";

async function limited(limiter, request, group = "") {
  return !(await limiter.limit({ key: group + (request.headers.get("cf-connecting-ip") || "local") })).success;
}

async function samePassword(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(x, y);
}

async function admin(request, env, url) {
  if (!env.ADMIN_PASSWORD || env.ADMIN_PASSWORD.length < 12) {
    return new Response("Set ADMIN_PASSWORD (12 characters or more) to open the dashboard.", { status: 503 });
  }
  if (await limited(env.ADMIN_LIMITER, request)) return new Response("Too many requests. Wait a minute.", { status: 429 });
  let given = "";
  const auth = request.headers.get("authorization") || "";
  if (auth.startsWith("Basic ")) {
    try { given = atob(auth.slice(6)).split(":").slice(1).join(":"); } catch {}
  }
  if (!(await samePassword(given, env.ADMIN_PASSWORD))) {
    return new Response("Password needed", { status: 401, headers: { "www-authenticate": 'Basic realm="TAGD data", charset="UTF-8"' } });
  }
  if (request.method === "POST" && url.pathname === "/admin/api/mine") {
    // The browser sends the password by itself, so make sure the request comes from the dashboard and not from another website.
    if (request.headers.get("sec-fetch-site") !== "same-origin") return json({ error: "not from the dashboard" }, 403);
    const done = await setMine(env.DB, await request.json().catch(() => null));
    return done ? json({ ok: true }) : json({ error: "unknown player" }, 404);
  }
  if (request.method !== "GET") return json({ error: "read only" }, 405);
  if (url.pathname === "/admin/api/rows") {
    const out = await rows(env.DB, url.searchParams);
    return out ? json(out) : json({ error: "unknown table" }, 400);
  }
  if (url.pathname === "/admin/api/accounts") return json(await accounts(env.DB, url.searchParams));
  if (url.pathname !== "/admin") return json({ error: "not found" }, 404);
  const nonce = crypto.randomUUID();
  return new Response(dashboard.replace("__NONCE__", nonce).replace("/*__FIGURES__*/", () => figures), {
    headers: {
      "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY", "referrer-policy": "no-referrer",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/admin" || url.pathname.startsWith("/admin/")) return admin(request, env, url);
    const action = url.pathname.startsWith("/api/account/") ? url.pathname.slice("/api/account/".length) : null;
    if (url.pathname !== "/api/collect" && action === null) return json({ error: "not found" }, 404);

    const origin = request.headers.get("origin") || "";
    let originHost = "";
    try { originHost = new URL(origin).hostname; } catch {}
    const test = isLocal(url.hostname) && isLocal(originHost);
    if (!test && !env.ALLOWED_ORIGINS.split(",").includes(origin)) return json({ error: "origin not allowed" }, 403);

    const cors = { "access-control-allow-origin": origin, vary: "Origin" };
    // Only account requests carry a cookie. The origin check above is what stops other websites from using it.
    if (action !== null) Object.assign(cors, { "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type" });
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...cors, "access-control-allow-methods": "POST" } });
    if (request.method !== "POST") return json({ error: "POST only" }, 405, cors);
    // The address is used for this check only and is never stored.
    if (await limited(env.LIMITER, request, action === null ? "" : "account:")) return json({ error: "slow down" }, 429, cors);

    if (action !== null) {
      try {
        const out = await account(request, env, action, test);
        return json(out.body, out.status, out.cookie ? { ...cors, "set-cookie": out.cookie } : cors);
      } catch (e) {
        console.error("account", action, e && e.message);
        return json({ error: "try again" }, 500, cors); // with the CORS headers, so the page can read it
      }
    }

    const { status, body } = await collect(request, env.DB, test ? "test" : "live");
    return json(body, status, cors);
  },
};
