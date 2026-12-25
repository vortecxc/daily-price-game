/* Sends anonymous gameplay records to our own server (see server/). The game never waits for it and works the same without it.
   Records wait in this browser until the server confirms them. Each has an id, so sending one twice is harmless. */
window.Collect = (() => {
  const QUEUE_KEY = "tagd-queue-v1", PLAYER_KEY = "tagd-player-id";
  const MAX_QUEUE = 300, MAX_BATCH = 40, SEND_AFTER_MS = 2500, MAX_EVENTS = 200;
  const session = newId();
  let url = "", timer = null, sending = false, failures = 0, events = 0, profile = {}, memory = [], memoryPlayer = "";

  function newId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    // Browsers leave randomUUID out on plain http pages, which the live site still is.
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  }

  const allowed = () => Boolean(url) && !navigator.globalPrivacyControl;

  function read() {
    try {
      const q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]");
      return Array.isArray(q) ? q : [];
    } catch { return memory; }
  }
  function write(q) {
    memory = q.slice(-MAX_QUEUE);
    try {
      if (memory.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(memory));
      else localStorage.removeItem(QUEUE_KEY);
    } catch {}
  }

  function playerId() {
    try {
      let id = localStorage.getItem(PLAYER_KEY);
      if (!id) localStorage.setItem(PLAYER_KEY, (id = newId()));
      return id;
    } catch { return (memoryPlayer = memoryPlayer || newId()); }
  }

  const message = (batch) => JSON.stringify({
    player: { id: playerId(), lang: navigator.language, ...profile },
    records: batch.map(({ q, ...record }) => record),
  });

  function schedule(ms = SEND_AFTER_MS) {
    if (!timer) timer = setTimeout(() => { timer = null; send(); }, ms);
  }

  async function send() {
    if (sending || !allowed()) return;
    const batch = read().slice(0, MAX_BATCH);
    if (!batch.length) return;
    sending = true;
    let done = false;
    try {
      // A plain-text body avoids an extra permission request before every send.
      const r = await fetch(url, { method: "POST", body: message(batch), credentials: "omit" });
      done = r.ok || r.status === 400 || r.status === 413; // refused as invalid: sending it again would not help
    } catch {}
    sending = false;
    if (done) {
      const sent = new Set(batch.map((r) => r.q));
      write(read().filter((r) => !sent.has(r.q)));
      failures = 0;
      if (read().length) schedule(200);
    } else {
      schedule(Math.min(300_000, 5000 * 2 ** failures++));
    }
  }

  function add(record) {
    if (!allowed()) return;
    write([...read(), { q: newId(), session, at: Date.now(), ...record }]);
    schedule();
  }

  window.addEventListener("online", () => { failures = 0; clearTimeout(timer); timer = null; send(); });

  return {
    newId,
    allowed,
    start(server) {
      if (server) url = new URL("/api/collect", server).href;
      if (allowed() && read().length) schedule(500);
    },
    get configured() { return Boolean(url); },
    profile(p) { Object.assign(profile, p); },
    add,
    event(name, data = {}) { if (events++ < MAX_EVENTS) add({ type: "event", id: newId(), name, data }); },
    // The page may be closing, so hand the queue to the browser now. It also stays queued, in case it doesn't arrive.
    sendNow() {
      const batch = allowed() ? read().slice(0, MAX_BATCH) : [];
      if (batch.length) { try { navigator.sendBeacon(url, message(batch)); } catch {} }
    },
  };
})();
