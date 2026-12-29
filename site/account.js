/* The account panel: sign in with Google, and keep this browser's progress in step with the account.
   Without an account nothing here contacts any server, and the game plays the same if the account server is down. */
import { clean, merge } from "./progress.js?v=20261229-1";

const KEY = "tagd-account"; // { id, nickname, created_at, expired }: who this browser's progress belongs to
const SYNC_AFTER_MS = 1500, RETRY_MS = 60_000, STALE_MS = 5 * 60_000;
const LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

const body = $("#accountBody"), button = $("#accountBtn");
let server = "", account = readAccount();
let running = null, timer = null, lastSync = 0, note = "", syncState = "idle", confirming = false, editing = false;

function readAccount() {
  try { return JSON.parse(localStorage.getItem(KEY) || "null"); } catch { return null; }
}
function setAccount(next) {
  account = next;
  try { if (next) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY); } catch {}
  drawButton();
}
const signedIn = () => Boolean(account && !account.expired);

/* ---------- Server ---------- */
const OFFLINE = LOCAL ? "Can't reach the account server. On this computer it starts with: npm run dev (in the server folder)." : "Can't reach the server. Check your connection and try again.";

async function post(action, data = {}) {
  try {
    const r = await fetch(`${server}/api/account/${action}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    return { status: r.status, ...(await r.json()) };
  } catch { return { status: 0 }; }
}
const problem = (r) => (r.status === 0 ? OFFLINE : r.status === 429 ? "Too many tries. Wait a minute and try again." : "Something went wrong. Please try again.");

/* ---------- Progress ---------- */
const local = () => ({ history: loadHistory(), streak: loadStreak(), daily: loadSaves().daily });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function store(next) {
  const now = clean(local());
  if (same(now, next)) return;
  try { localStorage.setItem(HIST_KEY, JSON.stringify(next.history)); } catch {}
  saveStreak(next.streak.n, next.streak.last);
  // Today's game may be open in this tab. It saves itself, so it isn't replaced underneath the player.
  const playing = mode === "daily" && ana("hasActiveRun");
  if (!playing && !same(now.daily, next.daily)) writeSaves({ ...loadSaves(), daily: next.daily });
  refresh();
}

function refresh() {
  if (!$("#menu").hidden) menu();
  if (!$("#statsOverlay").hidden) renderStats();
  if (!$("#results").hidden) { const n = currentStreak(); $("#streak").textContent = `${n} ${n === 1 ? "DAY" : "DAYS"}`; }
}

function clearLocal() {
  try { localStorage.removeItem(HIST_KEY); } catch {}
  saveStreak(0, "");
  writeSaves({ ...loadSaves(), daily: null });
}

/* Sends this browser's progress, gets both copies merged back. Resolves to true once everything here is saved. */
function sync() {
  clearTimeout(timer); timer = null;
  return (running ||= syncOnce().finally(() => { running = null; }));
}
async function syncOnce() {
  if (!signedIn()) return false;
  const id = account.id, sent = clean(local());
  syncState = "saving"; drawStatus();
  const r = await post("sync", { progress: sent });
  if (!signedIn() || account.id !== id) return false; // signed out or switched meanwhile
  if (r.status === 401) {
    setAccount({ ...account, expired: true }); note = "";
    draw();
    return false;
  }
  if (r.status !== 200) {
    syncState = "failed"; drawStatus();
    later(RETRY_MS);
    return false;
  }
  setAccount(r.account);
  const now = local(), more = !same(clean(now), sent); // a game finished while this was on its way
  store(merge(now, r.progress));
  lastSync = Date.now(); syncState = "saved";
  if (more) later();
  if (!$("#accountOverlay").hidden && !editing && !confirming) draw(); else drawStatus();
  return !more;
}
function later(ms = SYNC_AFTER_MS) {
  clearTimeout(timer);
  if (signedIn()) timer = setTimeout(sync, ms);
}

/* ---------- Signing in and out ---------- */
let googleReady = null;
function loadGoogle() {
  // Google's script is only loaded when someone opens this panel to sign in.
  return (googleReady ||= new Promise((done, fail) => {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.onload = () => {
      google.accounts.id.initialize({ client_id: cfg.googleClientId, callback: (r) => signIn(r.credential), ux_mode: "popup" });
      done();
    };
    s.onerror = () => { s.remove(); googleReady = null; fail(); };
    document.head.append(s);
  }));
}

async function signIn(credential) {
  note = "Signing in…"; draw();
  const r = await post("signin", { credential });
  if (r.status !== 200) { note = r.status === 401 ? "Google didn't confirm that sign-in. Please try again." : problem(r); draw(); return; }
  // This browser's progress joins the account, unless it belongs to somebody else's.
  if (account && account.id !== r.account.id && !r.is_new) { clearLocal(); refresh(); }
  note = ""; editing = r.is_new;
  setAccount(r.account);
  draw();
  if (running) await running;
  sync();
}

async function signOut() {
  note = "Saving your progress…"; draw();
  if (!(await sync()) && !(await sync())) {
    if (signedIn()) { note = "Your latest games aren't saved yet, so you're still signed in. Check your connection and try again."; draw(); }
    return;
  }
  const r = await post("signout");
  if (r.status !== 200) { note = problem(r); draw(); return; }
  clearLocal();
  setAccount(null);
  if (window.google) google.accounts.id.disableAutoSelect();
  if (!ana("hasActiveRun")) menu();
  note = "Signed out. Your progress is saved to your account.";
  draw();
}

async function deleteAccount() {
  note = "Deleting…"; draw();
  if (running) await running;
  const r = await post("delete");
  if (r.status !== 200 && r.status !== 401) { note = problem(r); draw(); return; }
  confirming = false;
  if (r.status === 401) { setAccount({ ...account, expired: true }); note = "Your account was not deleted: sign in again first."; draw(); return; }
  setAccount(null);
  note = "Your account has been deleted. The progress in this browser is still here.";
  draw();
}

async function saveNickname(value) {
  const r = await post("nickname", { nickname: value });
  if (r.status === 200) { setAccount(r.account); editing = false; note = ""; }
  else note = r.status === 400 ? "Use 2 to 20 letters, numbers, spaces, or _ - . and start with a letter or number." : r.status === 409 ? "That username is taken. Please try another." : problem(r);
  draw();
}

/* ---------- Panel ---------- */
function drawButton() {
  button.classList.toggle("on", signedIn());
  button.title = signedIn() ? `Account: ${account.nickname}` : "Account";
  button.setAttribute("aria-label", button.title);
}

function drawStatus() {
  const el = body.querySelector("[data-sync]");
  if (el) el.textContent = { idle: "", saving: "Saving…", saved: "Progress saved to your account", failed: "Not saved yet. Trying again soon." }[syncState];
}

function draw() {
  body.innerHTML = signedIn() ? (confirming ? DELETE_HTML : PROFILE_HTML) : GUEST_HTML;
  const on = (sel, fn) => { const el = body.querySelector(sel); if (el) el.onclick = fn; };
  const noteEl = body.querySelector("[data-note]");
  noteEl.textContent = note; noteEl.hidden = !note;
  if (!signedIn()) {
    if (account) body.querySelector("[data-lead]").textContent = "You've been signed out. Sign in again to keep saving your progress.";
    drawGoogle();
    return;
  }
  if (confirming) {
    on("[data-cancel]", () => { confirming = false; note = ""; draw(); });
    on("[data-delete]", deleteAccount);
    return;
  }
  const s = getLifetimeStats(), set = (k, v) => (body.querySelector(`[data-v="${k}"]`).textContent = v);
  set("name", account.nickname);
  set("since", `Player since ${new Date(account.created_at).toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", year: "numeric" }).replaceAll("/", "-")}`);
  set("streak", s.streak); set("games", s.games); set("avg", s.games ? `${s.avgScorePct}%` : "-"); set("best", s.games ? s.bestScore : "-");
  drawStatus();
  const form = body.querySelector("form"), input = form.querySelector("input");
  form.hidden = !editing;
  body.querySelector(".acct-name").hidden = editing;
  input.value = account.nickname;
  form.onsubmit = (e) => { e.preventDefault(); saveNickname(input.value); };
  on("[data-edit]", () => { editing = true; note = ""; draw(); const i = body.querySelector("form input"); i.focus(); i.select(); });
  on("[data-keep]", () => { editing = false; note = ""; draw(); });
  on("[data-stats]", () => { renderStats(); openInfo("#statsOverlay"); });
  on("[data-signout]", signOut);
  on("[data-confirm]", () => { confirming = true; note = ""; draw(); });
}

async function drawGoogle() {
  const slot = body.querySelector("[data-google]");
  slot.textContent = "Loading Google sign-in…";
  try { await loadGoogle(); } catch { slot.textContent = "Google sign-in couldn't load. A content blocker may be stopping it."; return; }
  if (!slot.isConnected) return;
  slot.textContent = "";
  google.accounts.id.renderButton(slot, { theme: "filled_black", size: "large", shape: "rectangular", text: "continue_with", width: Math.min(300, slot.clientWidth || 300) });
}

const GUEST_HTML = `
  <p class="acct-lead" data-lead>Sign in to keep your streak, stats and daily results safe, and to pick them up on any device.</p>
  <p class="acct-note" data-note role="status" hidden></p>
  <div class="acct-google" data-google></div>
  <ul class="acct-list">
    <li>What you've already played in this browser is added to your account.</li>
    <li>We keep Google's ID number for you and the username you pick. We don't keep your name, email or photo.</li>
    <li>An account is optional. Everything can be played without one.</li>
  </ul>`;
const PROFILE_HTML = `
  <div class="acct-head">
    <span class="acct-pic">${button.querySelector("svg").outerHTML}</span>
    <div class="acct-who">
      <div class="acct-name"><b data-v="name"></b><button class="link" type="button" data-edit>Change</button></div>
      <form class="acct-edit" hidden>
        <label for="acctNick">Pick a username</label>
        <div><input id="acctNick" maxlength="20" autocomplete="off" spellcheck="false"><button class="btn" type="submit">Save</button><button class="btn alt" type="button" data-keep>Cancel</button></div>
      </form>
      <span class="muted" data-v="since"></span>
    </div>
  </div>
  <p class="acct-note" data-note role="status" hidden></p>
  <div class="acct-stats">
    <div class="stat-card"><small>STREAK</small><b data-v="streak"></b></div>
    <div class="stat-card"><small>GAMES</small><b data-v="games"></b></div>
    <div class="stat-card"><small>AVERAGE</small><b data-v="avg"></b></div>
    <div class="stat-card"><small>BEST</small><b data-v="best"></b></div>
  </div>
  <p class="muted" data-sync role="status"></p>
  <div class="acct-btns"><button class="btn alt" type="button" data-stats>All stats</button><button class="btn alt" type="button" data-signout>Sign out</button></div>
  <button class="link acct-danger" type="button" data-confirm>Delete account</button>`;
const DELETE_HTML = `
  <p class="acct-lead">Delete your account?</p>
  <p>This permanently removes your username, streak, stats and history from our server and signs you out on every device. It can't be undone. Progress stored in this browser stays here.</p>
  <p class="acct-note" data-note role="status" hidden></p>
  <div class="acct-btns"><button class="btn alt" type="button" data-cancel>Keep my account</button><button class="btn" type="button" data-delete>Delete for good</button></div>`;

/* ---------- Start ---------- */
await started; // the game's own setup, in app.js
server = LOCAL ? (location.port === "8787" ? location.origin : `http://${location.hostname}:8787`) : cfg.accountUrl;
if (server && cfg.googleClientId) {
  button.hidden = false;
  drawButton();
  button.onclick = () => {
    note = ""; confirming = false; editing = false;
    openInfo("#accountOverlay");
    draw();
    if (signedIn()) sync();
  };
  document.addEventListener("tagd:progress", () => later());
  window.addEventListener("online", () => later());
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastSync > STALE_MS) later(); });
  // Another tab signed in or out.
  window.addEventListener("storage", (e) => { if (e.key === KEY) { account = readAccount(); drawButton(); if (!$("#accountOverlay").hidden) draw(); } });
  later(500);
}
