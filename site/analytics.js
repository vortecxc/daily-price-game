/* Turns what happens in the game into records.
   Detail (every game and guess) goes to our own server through collect.js.
   Umami only counts games started and finished: its plan counts every property as an event, so more would use it up. */
window.Analytics = (() => {
  /* ---------- One clock for everything: it stops only while the tab is hidden ---------- */
  const panels = new Map();
  let banked = 0, runningSince = null;
  const activeMs = () => banked + (runningSince === null ? 0 : performance.now() - runningSince);
  function syncClock() {
    const run = !document.hidden;
    if (run && runningSince === null) runningSince = performance.now();
    if (!run && runningSince !== null) { banked = activeMs(); runningSince = null; }
  }
  syncClock();

  /* `t0` fields are the clock's reading at the start, moved back by any time already spent before a resume. */
  let run = null, round = null;
  const since = (t0) => Math.max(0, Math.round(activeMs() - t0));

  function deviceType() {
    const w = Math.min(window.innerWidth, window.screen.width);
    return w < 640 ? "mobile" : w < 1024 ? "tablet" : "desktop";
  }

  /* ---------- Umami ---------- */
  let waiting = [];
  function umami(name, data) {
    if (navigator.globalPrivacyControl) return;
    if (window.umami && window.umami.track) { try { window.umami.track(name, data); } catch {} }
    else if (waiting) waiting.push([name, data]);
  }
  window.addEventListener("load", () => { const list = waiting; waiting = null; list.forEach((x) => umami(...x)); }, { once: true });

  /* ---------- Records ---------- */
  const recording = () => Boolean(run && run.id);

  function sendGame(status) {
    if (!recording()) return;
    Collect.add({
      type: "game", id: run.id, mode: run.mode, daily_date: run.dailyDate, status, score: run.score, rounds_total: run.total, rounds_done: run.done,
      active_ms: since(run.t0), started_at: run.startedAt, local_hour: new Date(run.startedAt).getHours(), resumes: run.resumes,
    });
  }

  function touch() {
    if (round && round.touchMs === null) round.touchMs = since(round.t0);
  }

  document.addEventListener("visibilitychange", () => {
    syncClock();
    if (document.hidden) Collect.sendNow();
  });
  // The run is kept, because the browser may bring this page back; its next record then marks the game as in progress again.
  window.addEventListener("pagehide", () => { sendGame("abandoned"); Collect.sendNow(); });

  let errors = 0;
  function error(message, source, line = 0) {
    if (errors++ < 10) Collect.event("js_error", { message: String(message || "unknown").slice(0, 160), source: String(source || "").split("/").pop(), line });
  }
  window.addEventListener("error", (e) => error(e.message, e.filename, e.lineno));
  window.addEventListener("unhandledrejection", (e) => error(e.reason, "promise"));

  return {
    error,
    player: (p) => Collect.profile(p),

    appLoaded({ currency, lifetime, ...data }) {
      let referrer = "";
      try { referrer = new URL(document.referrer).hostname; } catch {}
      Collect.profile({ device: deviceType(), referrer, currency, streak: lifetime.streak, lifetime_games: lifetime.games });
      Collect.event("app_loaded", { ...data, viewport: `${window.innerWidth}x${window.innerHeight}`, volume: Settings.get("muted") ? 0 : Settings.get("volume") });
    },

    hasActiveRun: () => Boolean(run),

    /* Saved with the game, so a resumed one keeps its id and its clocks. */
    snapshot() {
      if (!run) return null;
      return {
        id: run.id, startedAt: run.startedAt, resumes: run.resumes, activeMs: since(run.t0),
        round: round && { ms: since(round.t0), touchMs: round.touchMs, imageMs: round.imageMs, moves: round.moves, typed: round.typed },
      };
    },

    /* `prior` is the saved snapshot. A saved game without one began unrecorded, and stays that way. */
    runStart({ mode, totalRounds, dailyDate = "", isResume = false, prior = null, priorRounds = [] }) {
      if (run) this.runAbandon();
      const preview = mode === "preview";
      const old = isResume ? prior || {} : null;
      run = {
        id: old ? old.id || null : !preview && Collect.allowed() ? Collect.newId() : null,
        mode, dailyDate, total: totalRounds, done: priorRounds.length, score: priorRounds.reduce((s, r) => s + r.pts, 0),
        startedAt: (old && old.startedAt) || Date.now(), resumes: old ? (old.resumes || 0) + 1 : 0, t0: activeMs() - ((old && old.activeMs) || 0),
      };
      round = null;
      if (!preview && !isResume) umami("game_start", { mode });
      sendGame("in_progress");
    },

    runAbandon() {
      sendGame("abandoned");
      run = round = null;
    },

    roundShown({ prior = null } = {}) {
      const p = prior || {};
      round = { t0: activeMs() - (p.ms || 0), touchMs: p.touchMs ?? null, imageMs: p.imageMs ?? null, moves: p.moves || 0, typed: p.typed || 0 };
    },

    imageReady() { if (round && round.imageMs === null) round.imageMs = since(round.t0); },
    dialInteract() { touch(); if (round) round.moves += 1; },
    typeInteract() { touch(); if (round) round.typed += 1; },

    guessLocked({ roundIndex, item, guess, pts, inputMethod, submitMethod, currency }) {
      if (!run || !round) return;
      run.done += 1;
      run.score += pts;
      if (recording()) {
        Collect.add({
          type: "guess", game: run.id, round: roundIndex + 1, mode: run.mode, category: item.category, item_id: item.id, title: item.title, guess, price: item.price,
          think_ms: since(round.t0), first_touch_ms: round.touchMs, image_ms: round.imageMs, input: inputMethod, submit: submitMethod, moves: round.moves, typed: round.typed, currency,
        });
      }
      sendGame("in_progress");
      round.t0 = activeMs(); // from here it times the reveal
    },

    roundNext(roundIndex) {
      if (recording() && round) Collect.add({ type: "reveal", game: run.id, round: roundIndex + 1, reveal_ms: since(round.t0) });
    },

    runComplete({ mode, score, maxScore, lifetime }) {
      Collect.profile({ streak: lifetime.streak, lifetime_games: lifetime.games });
      sendGame("completed");
      run = round = null;
      if (mode !== "preview") umami("game_complete", { mode, score_pct: Math.round((100 * score) / maxScore) });
    },

    modalOpen(name) { panels.set(name, Date.now()); },
    modalClose(name) {
      const opened = panels.get(name);
      if (!opened) return;
      panels.delete(name);
      if (!name.startsWith("dev_")) Collect.event("panel_viewed", { panel: name, open_ms: Date.now() - opened });
    },

    ui(action, data = {}) { Collect.event(action, data); },

    imageError(item, { context = "game", failedUrl = "", recoveredUrl = "" } = {}) {
      if (context !== "dev_preview") Collect.event("image_error", { item_id: (item && item.id) || "", context, failed_url: failedUrl, recovered: Boolean(recoveredUrl) });
    },
    aiCutout({ item, success, durationMs = 0 }) {
      Collect.event("ai_cutout", { item_id: (item && item.id) || "", success: Boolean(success), ms: Math.round(durationMs) });
    },
  };
})();
