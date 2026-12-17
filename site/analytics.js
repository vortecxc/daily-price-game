/* ---------- analytics.js (Umami Cloud comprehensive tracker) ---------- */
(function () {
  const MAX_QUEUE = 50;
  const MAX_FLUSH_WAIT_MS = 10000;
  const FLUSH_INTERVAL_MS = 150;

  const pendingQueue = [];
  let flushTimer = null;
  let flushStart = 0;

  /* Session & play-time state */
  const sessionWallStart = Date.now();
  let sessionActiveMs = 0;
  let sessionActiveSince = document.hidden ? 0 : sessionWallStart;
  let lastHeartbeatActiveMs = 0;
  let sessionEndSent = false;

  let sessionGamesStarted = 0;
  let sessionGamesCompleted = 0;
  let sessionDailyGames = 0;
  let sessionUnlimitedGames = 0;
  let sessionRoundsPlayed = 0;
  let sessionTotalPts = 0;
  let sessionMaxPts = 0;
  let lastScreen = "menu";

  /* Active run state */
  let currentMode = null;
  let currentIsReplay = false;
  let currentTotalRounds = 0;
  let currentDailyDate = "";
  let currentRoundIndex = -1;
  let currentRoundView = "guess";

  let runWallStart = 0;
  let runPriorActiveMs = 0;
  let runActiveMs = 0;
  let runActiveSince = 0;
  let currentRunScore = 0;
  let currentRunMax = 0;
  let currentRunRoundsPlayed = 0;
  let runRoundsData = [];

  /* Active round state */
  let roundWallStart = 0;
  let roundActiveMs = 0;
  let roundActiveSince = 0;
  let revealShownAt = 0;
  let firstInteractAt = 0;

  let dialDrags = 0;
  let dialWheels = 0;
  let dialKeys = 0;
  let dialHitMax = false;
  let dialHitMin = false;
  let typedChars = 0;
  let typedBackspaces = 0;
  let typeToggles = 0;
  let currentRoundImageStatus = {
    hasCutout: false,
    usedAiCutout: false,
    usedFallback: false,
  };

  /* Modal dwell tracking */
  const modalOpenTimes = {};

  function deviceType() {
    const w = window.innerWidth;
    if (w < 640) return "mobile";
    if (w < 1024) return "tablet";
    return "desktop";
  }

  function cleanEventName(name) {
    return String(name || "event").trim().slice(0, 50) || "event";
  }

  function cleanValue(val) {
    if (typeof val === "boolean") return val;
    if (typeof val === "number") {
      if (!Number.isFinite(val)) return undefined;
      return Math.round(val * 10000) / 10000;
    }
    if (typeof val === "string") {
      return val.slice(0, 160);
    }
    return undefined;
  }

  function cleanPayload(obj) {
    const out = {};
    if (!obj || typeof obj !== "object") return out;
    for (const [k, v] of Object.entries(obj)) {
      const cleaned = cleanValue(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }

  function baseContext() {
    let savedFont = "default";
    try { savedFont = localStorage.getItem("tagd-font") || "default"; } catch {}
    return {
      device: deviceType(),
      font: savedFont,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      sfx_muted: Boolean(window.SFX && window.SFX.muted),
    };
  }

  function umamiReady() {
    return Boolean(window.umami && typeof window.umami.track === "function");
  }

  function sendRaw(item) {
    if (!umamiReady()) return false;
    try {
      if (item.kind === "identify") {
        if (typeof window.umami.identify === "function") {
          window.umami.identify(item.data);
        }
      } else {
        window.umami.track(item.event, item.data);
      }
      return true;
    } catch {
      return false;
    }
  }

  function flushQueue() {
    if (!umamiReady()) return;
    while (pendingQueue.length) {
      const next = pendingQueue.shift();
      sendRaw(next);
    }
    if (flushTimer) {
      clearInterval(flushTimer);
      flushTimer = null;
    }
  }

  function ensureFlushTimer() {
    if (flushTimer) return;
    flushStart = Date.now();
    flushTimer = setInterval(() => {
      if (umamiReady()) {
        flushQueue();
      } else if (Date.now() - flushStart >= MAX_FLUSH_WAIT_MS) {
        clearInterval(flushTimer);
        flushTimer = null;
      }
    }, FLUSH_INTERVAL_MS);
  }

  window.addEventListener("load", flushQueue, { once: true });

  function track(event, data = {}) {
    const item = {
      kind: "track",
      event: cleanEventName(event),
      data: cleanPayload({ ...baseContext(), ...data }),
    };
    if (umamiReady()) {
      flushQueue();
      sendRaw(item);
      return;
    }
    if (pendingQueue.length >= MAX_QUEUE) pendingQueue.shift();
    pendingQueue.push(item);
    ensureFlushTimer();
  }

  function identify(data = {}) {
    const item = {
      kind: "identify",
      data: cleanPayload(data),
    };
    if (umamiReady()) {
      flushQueue();
      sendRaw(item);
      return;
    }
    if (pendingQueue.length >= MAX_QUEUE) pendingQueue.shift();
    pendingQueue.push(item);
    ensureFlushTimer();
  }

  /* ---------- Active play-time clocks ---------- */
  function pauseClocks(now = Date.now()) {
    if (sessionActiveSince) {
      sessionActiveMs += Math.max(0, now - sessionActiveSince);
      sessionActiveSince = 0;
    }
    if (runActiveSince) {
      runActiveMs += Math.max(0, now - runActiveSince);
      runActiveSince = 0;
    }
    if (roundActiveSince) {
      roundActiveMs += Math.max(0, now - roundActiveSince);
      roundActiveSince = 0;
    }
  }

  function resumeClocks(now = Date.now()) {
    if (document.hidden) return;
    if (!sessionActiveSince) sessionActiveSince = now;
    if (currentMode && !runActiveSince) runActiveSince = now;
    if (currentMode && currentRoundIndex >= 0 && currentRoundView === "guess" && !roundActiveSince) {
      roundActiveSince = now;
    }
  }

  function getSessionActiveMs(now = Date.now()) {
    return sessionActiveMs + (sessionActiveSince ? Math.max(0, now - sessionActiveSince) : 0);
  }

  function getRunActiveMs(now = Date.now()) {
    return runPriorActiveMs + runActiveMs + (runActiveSince ? Math.max(0, now - runActiveSince) : 0);
  }

  function getRoundActiveMs(now = Date.now()) {
    return roundActiveMs + (roundActiveSince ? Math.max(0, now - roundActiveSince) : 0);
  }

  function buildSessionStats(now = Date.now()) {
    const activeSec = Math.round(getSessionActiveMs(now) / 1000);
    const durationSec = Math.round(Math.max(0, now - sessionWallStart) / 1000);
    const avgPts = sessionRoundsPlayed > 0
      ? Math.round((sessionTotalPts / sessionRoundsPlayed) * 100) / 100
      : 0;
    return {
      session_duration_sec: durationSec,
      session_active_sec: activeSec,
      session_games_started: sessionGamesStarted,
      session_games_completed: sessionGamesCompleted,
      session_daily_games: sessionDailyGames,
      session_unlimited_games: sessionUnlimitedGames,
      session_rounds_played: sessionRoundsPlayed,
      session_total_pts: sessionTotalPts,
      session_max_pts: sessionMaxPts,
      session_avg_pts: avgPts,
      last_screen: lastScreen,
    };
  }

  document.addEventListener("visibilitychange", () => {
    const now = Date.now();
    if (document.hidden) {
      pauseClocks(now);
      if (sessionActiveMs - lastHeartbeatActiveMs >= 3000) {
        lastHeartbeatActiveMs = sessionActiveMs;
        track("session_heartbeat", {
          ...buildSessionStats(now),
          in_active_run: Boolean(currentMode),
          active_mode: currentMode || "none",
        });
      }
    } else {
      sessionEndSent = false;
      resumeClocks(now);
    }
  });

  window.addEventListener("pagehide", () => {
    const now = Date.now();
    pauseClocks(now);
    if (currentMode) {
      window.Analytics.runAbandon(Math.max(0, currentRoundIndex), "page_exit");
    }
    if (!sessionEndSent) {
      sessionEndSent = true;
      track("session_end", buildSessionStats(now));
    }
  });

  window.addEventListener("pageshow", (e) => {
    if (e.persisted) {
      sessionEndSent = false;
      resumeClocks(Date.now());
    }
  });

  /* ---------- Global error tracking ---------- */
  window.addEventListener("error", (e) => {
    track("js_error", {
      message: String(e.message || "unknown").slice(0, 120),
      source: String(e.filename || "").split("/").pop(),
      line: e.lineno || 0,
    });
  });

  window.addEventListener("unhandledrejection", (e) => {
    track("promise_rejection", {
      reason: String(e.reason || "unknown").slice(0, 120),
    });
  });

  function mapVerdictKey(text) {
    const t = String(text || "").toLowerCase();
    if (t.includes("pixel")) return "pixel_perfect";
    if (t.includes("tag")) return "tagd_it";
    if (t.includes("solid")) return "solid_guess";
    if (t.includes("highball")) return "highball";
    if (t.includes("lowball")) return "lowball";
    if (t.includes("way off")) return "way_off";
    if (t.includes("bro")) return "bro";
    return "unknown";
  }

  function buildLifetimePayload(lifetime) {
    if (!lifetime || typeof lifetime !== "object") return {};
    return {
      lifetime_games: lifetime.games || 0,
      lifetime_daily_games: lifetime.dailyGames || 0,
      lifetime_unlimited_games: lifetime.unlimitedGames || 0,
      lifetime_avg_score: lifetime.avgScore || 0,
      lifetime_avg_score_pct: lifetime.avgScorePct || 0,
      lifetime_avg_pts_per_round: lifetime.avgPtsPerRound || 0,
      lifetime_best_score: lifetime.bestScore || 0,
      ...(lifetime.dailyAvg !== null && lifetime.dailyAvg !== undefined ? { lifetime_daily_avg: lifetime.dailyAvg } : {}),
      ...(lifetime.unlimitedAvg !== null && lifetime.unlimitedAvg !== undefined ? { lifetime_unlimited_avg: lifetime.unlimitedAvg } : {}),
      ...(lifetime.streak !== null && lifetime.streak !== undefined ? { streak: lifetime.streak } : {}),
    };
  }

  function identifyPlayer(lifetime, extra = {}) {
    if (!lifetime && !Object.keys(extra).length) return;
    identify({
      device: deviceType(),
      font: baseContext().font,
      sfx_muted: baseContext().sfx_muted,
      is_returning_player: Boolean(lifetime && lifetime.games > 0),
      ...buildLifetimePayload(lifetime),
      ...extra,
    });
  }

  /* ---------- Public API attached to window.Analytics ---------- */
  window.Analytics = {
    track,
    identify,

    hasActiveRun() {
      return Boolean(currentMode);
    },

    getRunActiveSec() {
      if (!currentMode) return 0;
      return Math.round(getRunActiveMs() / 1000);
    },

    appLoaded({
      itemPoolSize = 0,
      categoriesCount = 0,
      hasSavedDaily = false,
      hasSavedUnlimited = false,
      dailyCompletedToday = false,
      reducedMotion = false,
      lifetime = null,
    } = {}) {
      let refHost = "direct";
      try {
        if (document.referrer) refHost = new URL(document.referrer).hostname || "referrer";
      } catch {}
      identifyPlayer(lifetime, {
        reduced_motion: reducedMotion,
        referrer_host: refHost,
      });
      track("app_loaded", {
        item_pool_size: itemPoolSize,
        categories_count: categoriesCount,
        has_saved_daily: hasSavedDaily,
        has_saved_unlimited: hasSavedUnlimited,
        daily_completed_today: dailyCompletedToday,
        reduced_motion: reducedMotion,
        is_returning_player: Boolean(lifetime && lifetime.games > 0),
        screen_res: `${window.screen.width}x${window.screen.height}`,
        dpr: window.devicePixelRatio || 1,
        referrer_host: refHost,
        ...buildLifetimePayload(lifetime),
      });
    },

    screenView(screen, extra = {}) {
      lastScreen = screen;
      track("screen_view", { screen, ...extra });
    },

    runStart({
      mode,
      totalRounds,
      startRound = 0,
      isResume = false,
      isReplay = false,
      priorRounds = [],
      priorActiveSec = 0,
      maxPtsPerRound = 100,
      dailyDate = "",
    }) {
      if (currentMode) {
        this.runAbandon(Math.max(0, currentRoundIndex), "mode_switch");
      }

      const now = Date.now();
      currentMode = mode;
      currentIsReplay = Boolean(isReplay);
      currentTotalRounds = totalRounds || 0;
      currentDailyDate = dailyDate || "";
      currentRoundIndex = startRound;
      currentRoundView = "guess";

      runWallStart = now;
      runPriorActiveMs = Math.max(0, Number(priorActiveSec) || 0) * 1000;
      runActiveMs = 0;
      runActiveSince = document.hidden ? 0 : now;

      const priorList = Array.isArray(priorRounds) ? priorRounds : [];
      currentRunScore = priorList.reduce((s, r) => s + (r.pts || 0), 0);
      currentRunMax = priorList.length * maxPtsPerRound;
      currentRunRoundsPlayed = priorList.length;
      runRoundsData = priorList.map((r) => ({
        category: r.category || "unknown",
        pts: r.pts || 0,
        pct: r.pct || 0,
        guess: r.guess || 0,
        actual: r.price || 0,
        inputMethod: "resumed",
        thinkSec: null,
      }));

      sessionGamesStarted += 1;
      if (mode === "daily") sessionDailyGames += 1;
      else if (mode === "unlimited") sessionUnlimitedGames += 1;

      const eventName = isResume ? "game_resume" : isReplay ? "game_replay" : "game_start";
      track(eventName, {
        mode,
        total_rounds: totalRounds,
        start_round: startRound + 1,
        prior_rounds_completed: priorList.length,
        prior_score: currentRunScore,
        prior_active_sec: Math.round(runPriorActiveMs / 1000),
        is_resume: isResume,
        is_replay: isReplay,
        ...(dailyDate ? { daily_date: dailyDate } : {}),
      });
    },

    runAbandon(roundIndex, reason = "menu") {
      if (!currentMode) return;
      const now = Date.now();
      const activeSec = Math.round(getRunActiveMs(now) / 1000);
      const elapsedSec = runWallStart ? Math.round(Math.max(0, now - runWallStart) / 1000) : activeSec;
      const avgPts = currentRunRoundsPlayed > 0
        ? Math.round((currentRunScore / currentRunRoundsPlayed) * 100) / 100
        : 0;

      track("game_abandon", {
        mode: currentMode,
        is_replay: currentIsReplay,
        round: roundIndex + 1,
        total_rounds: currentTotalRounds,
        rounds_completed: currentRunRoundsPlayed,
        score_so_far: currentRunScore,
        avg_pts_so_far: avgPts,
        active_sec: activeSec,
        elapsed_sec: elapsedSec,
        reason,
        current_view: currentRoundView,
        dial_moves: dialDrags + dialWheels + dialKeys,
        typed_chars: typedChars,
      });

      currentMode = null;
      currentRoundIndex = -1;
      runActiveSince = 0;
      roundActiveSince = 0;
    },

    roundShown(roundIndex, item, { view = "guess", inputMode = "dial", isResumedRound = false } = {}) {
      const now = Date.now();
      currentRoundIndex = roundIndex;
      currentRoundView = view;

      roundWallStart = now;
      roundActiveMs = 0;
      roundActiveSince = !document.hidden && view === "guess" ? now : 0;
      revealShownAt = view === "reveal" ? now : 0;
      firstInteractAt = 0;

      dialDrags = 0;
      dialWheels = 0;
      dialKeys = 0;
      dialHitMax = false;
      dialHitMin = false;
      typedChars = 0;
      typedBackspaces = 0;
      typeToggles = 0;
      currentRoundImageStatus = {
        hasCutout: false,
        usedAiCutout: false,
        usedFallback: false,
      };

      track("round_view", {
        mode: currentMode || "unknown",
        round: roundIndex + 1,
        total_rounds: currentTotalRounds,
        item_id: item.id || "",
        item_title: String(item.title || "").slice(0, 80),
        category: item.category || "unknown",
        currency: item.currency || "USD",
        has_cutout: Boolean(item.cutout),
        tag_count: Array.isArray(item.tags) ? item.tags.length : 0,
        view,
        input_mode: inputMode,
        is_resumed_round: isResumedRound,
      });
    },

    roundImageResolved({ hasCutout = false, usedAiCutout = false, usedFallback = false } = {}) {
      currentRoundImageStatus = {
        hasCutout: Boolean(hasCutout),
        usedAiCutout: Boolean(usedAiCutout),
        usedFallback: Boolean(usedFallback),
      };
    },

    dialInteract(kind = "drag") {
      if (!firstInteractAt) firstInteractAt = Date.now();
      if (kind === "wheel") dialWheels += 1;
      else if (kind === "key") dialKeys += 1;
      else dialDrags += 1;
    },

    dialLimit({ hitMax = false, hitMin = false } = {}) {
      if (hitMax) dialHitMax = true;
      if (hitMin) dialHitMin = true;
    },

    typeInteract(kind = "char") {
      if (!firstInteractAt) firstInteractAt = Date.now();
      if (kind === "back") typedBackspaces += 1;
      else typedChars += 1;
    },

    toggleInput(toTyping) {
      typeToggles += 1;
      track("input_mode_toggle", {
        mode: currentMode || "unknown",
        round: currentRoundIndex + 1,
        to: toTyping ? "typed" : "dial",
        toggle_count: typeToggles,
      });
    },

    guessInvalidZero(inputMethod) {
      track("guess_invalid_zero", {
        mode: currentMode || "unknown",
        round: currentRoundIndex + 1,
        input_method: inputMethod,
      });
    },

    guessLocked({
      roundIndex,
      item,
      guess,
      actual,
      pct,
      pts,
      maxPts,
      inputMethod,
      submitMethod = "button",
      verdictText = "",
    }) {
      const now = Date.now();
      const thinkSec = Math.max(0, Math.round(getRoundActiveMs(now) / 1000));
      const thinkElapsedSec = roundWallStart ? Math.max(0, Math.round((now - roundWallStart) / 1000)) : thinkSec;
      const firstInteractSec = firstInteractAt && roundWallStart
        ? Math.max(0, Math.round((firstInteractAt - roundWallStart) / 1000))
        : thinkSec;

      if (roundActiveSince) {
        roundActiveMs += Math.max(0, now - roundActiveSince);
        roundActiveSince = 0;
      }
      currentRoundView = "reveal";
      revealShownAt = now;

      currentRunScore += pts;
      currentRunMax += maxPts;
      currentRunRoundsPlayed += 1;

      sessionRoundsPlayed += 1;
      sessionTotalPts += pts;
      sessionMaxPts += maxPts;

      runRoundsData.push({
        category: item.category || "unknown",
        pts,
        pct,
        guess,
        actual,
        inputMethod,
        thinkSec,
      });

      const logError = guess > 0 && actual > 0 ? Math.abs(Math.log10(guess / actual)) : 0;
      const runningAvgPts = currentRunRoundsPlayed > 0
        ? Math.round((currentRunScore / currentRunRoundsPlayed) * 100) / 100
        : 0;
      const direction = guess > actual ? "high" : guess < actual ? "low" : "exact";
      const accuracyTier = pct <= 2 ? "pixel_perfect" : pct <= 10 ? "spot_on" : pct <= 35 ? "near" : "far";

      track("guess_locked", {
        mode: currentMode || "unknown",
        is_replay: currentIsReplay,
        round: roundIndex + 1,
        total_rounds: currentTotalRounds,
        item_id: item.id || "",
        item_title: String(item.title || "").slice(0, 80),
        category: item.category || "unknown",
        currency: item.currency || "USD",
        guess,
        actual,
        diff_abs: Math.abs(guess - actual),
        pct_off: Math.round(pct * 100) / 100,
        log_error: logError,
        direction,
        pts,
        max_pts: maxPts,
        pts_pct: maxPts > 0 ? Math.round((pts / maxPts) * 100) : 0,
        running_score: currentRunScore,
        running_max: currentRunMax,
        running_avg_pts: runningAvgPts,
        verdict: mapVerdictKey(verdictText),
        accuracy_tier: accuracyTier,
        input_method: inputMethod,
        submit_method: submitMethod,
        dial_drags: dialDrags,
        dial_wheels: dialWheels,
        dial_keys: dialKeys,
        dial_total_moves: dialDrags + dialWheels + dialKeys,
        hit_dial_max: dialHitMax,
        hit_dial_min: dialHitMin,
        typed_chars: typedChars,
        typed_backspaces: typedBackspaces,
        input_toggles: typeToggles,
        think_sec: thinkSec,
        think_elapsed_sec: thinkElapsedSec,
        first_interact_sec: firstInteractSec,
        has_cutout: currentRoundImageStatus.hasCutout,
        used_ai_cutout: currentRoundImageStatus.usedAiCutout,
        used_fallback: currentRoundImageStatus.usedFallback,
      });
    },

    roundNext(roundIndex, isLastRound) {
      const dwellSec = revealShownAt ? Math.max(0, Math.round((Date.now() - revealShownAt) / 1000)) : 0;
      track("round_next", {
        mode: currentMode || "unknown",
        round: roundIndex + 1,
        is_last_round: Boolean(isLastRound),
        reveal_dwell_sec: dwellSec,
      });
    },

    runComplete({
      mode,
      isReplay = false,
      score,
      maxScore,
      rounds = [],
      streak = null,
      topPercentile = null,
      bestCategory = null,
      lifetime = null,
    }) {
      const now = Date.now();
      const activeSec = Math.round(getRunActiveMs(now) / 1000);
      const durationSec = runWallStart ? Math.max(0, Math.round((now - runWallStart) / 1000)) : activeSec;
      const count = rounds.length;
      const maxPerRound = count > 0 ? Math.round(maxScore / count) : 100;
      const pctScore = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;
      const avgPtsPerRound = count > 0 ? Math.round((score / count) * 100) / 100 : 0;

      const ptsArr = rounds.map((r) => r.pts || 0);
      const pctArr = rounds.map((r) => r.pct || 0);
      const sortedPct = pctArr.slice().sort((a, b) => a - b);

      const avgPctOff = count > 0 ? Math.round((pctArr.reduce((a, b) => a + b, 0) / count) * 100) / 100 : 0;
      const medianPctOff = count > 0 ? Math.round(sortedPct[Math.floor(count / 2)] * 100) / 100 : 0;
      const logErrors = rounds
        .filter((r) => r.guess > 0 && r.price > 0)
        .map((r) => Math.abs(Math.log10(r.guess / r.price)));
      const avgLogError = logErrors.length
        ? logErrors.reduce((a, b) => a + b, 0) / logErrors.length
        : 0;

      let highGuesses = 0;
      let lowGuesses = 0;
      let exactGuesses = 0;
      let perfectRounds = 0;
      let spotOnRounds = 0;
      let zeroPtRounds = 0;
      const catStats = {};

      for (const r of rounds) {
        if (r.guess > r.price) highGuesses += 1;
        else if (r.guess < r.price) lowGuesses += 1;
        else exactGuesses += 1;

        if ((r.pct || 0) <= 2 || r.pts >= maxPerRound) perfectRounds += 1;
        if ((r.pct || 0) <= 10) spotOnRounds += 1;
        if (r.pts === 0) zeroPtRounds += 1;

        const c = r.category || "unknown";
        catStats[`pts_${c}`] = r.pts;
        catStats[`pct_${c}`] = Math.round((r.pct || 0) * 100) / 100;
      }

      const bestRound = count ? rounds.reduce((a, b) => ((b.pct || 0) < (a.pct || 0) ? b : a)) : null;
      const worstRound = count ? rounds.reduce((a, b) => ((b.pct || 0) > (a.pct || 0) ? b : a)) : null;
      const resolvedBestCat = bestCategory || bestRound?.category || null;
      const bestCatPts = bestRound ? bestRound.pts : null;
      const worstCat = worstRound?.category || null;
      const worstPts = worstRound ? worstRound.pts : null;

      const dialRounds = runRoundsData.filter((r) => r.inputMethod === "dial").length;
      const typedRounds = runRoundsData.filter((r) => r.inputMethod === "typed").length;
      const thinkSecs = runRoundsData.map((r) => r.thinkSec).filter((s) => typeof s === "number");
      const avgThinkSec = thinkSecs.length
        ? Math.round((thinkSecs.reduce((a, b) => a + b, 0) / thinkSecs.length) * 100) / 100
        : 0;

      sessionGamesCompleted += 1;
      identifyPlayer(lifetime);

      track("game_complete", {
        mode,
        is_replay: Boolean(isReplay),
        rounds_count: count,
        score,
        max_score: maxScore,
        score_pct: pctScore,
        avg_pts_per_round: avgPtsPerRound,
        min_pts: ptsArr.length ? Math.min(...ptsArr) : 0,
        max_pts_round: ptsArr.length ? Math.max(...ptsArr) : 0,
        perfect_rounds: perfectRounds,
        spot_on_rounds: spotOnRounds,
        zero_pt_rounds: zeroPtRounds,
        avg_pct_off: avgPctOff,
        median_pct_off: medianPctOff,
        avg_log_error: avgLogError,
        high_guesses: highGuesses,
        low_guesses: lowGuesses,
        exact_guesses: exactGuesses,
        dial_rounds: dialRounds,
        typed_rounds: typedRounds,
        duration_sec: durationSec,
        active_sec: activeSec,
        avg_think_sec: avgThinkSec,
        ...(resolvedBestCat ? { best_category: resolvedBestCat, best_category_pts: bestCatPts } : {}),
        ...(worstCat ? { worst_category: worstCat, worst_category_pts: worstPts } : {}),
        ...(topPercentile !== null ? { top_percentile: topPercentile } : {}),
        ...(streak !== null ? { streak } : {}),
        ...(currentDailyDate && mode === "daily" ? { daily_date: currentDailyDate } : {}),
        ...catStats,
        ...buildLifetimePayload(lifetime),
      });

      currentMode = null;
      currentRoundIndex = -1;
      runActiveSince = 0;
      roundActiveSince = 0;
    },

    dailyResultsRevisit({ score, maxScore, streak = null, topPercentile = null, lifetime = null } = {}) {
      track("daily_results_revisit", {
        score,
        max_score: maxScore,
        score_pct: maxScore > 0 ? Math.round((score / maxScore) * 100) : 0,
        ...(topPercentile !== null ? { top_percentile: topPercentile } : {}),
        ...(streak !== null ? { streak } : {}),
        ...buildLifetimePayload(lifetime),
      });
    },

    modalOpen(name, extra = {}) {
      modalOpenTimes[name] = Date.now();
      track("modal_open", { modal: name, ...extra });
    },

    modalClose(name, extra = {}) {
      const openedAt = modalOpenTimes[name];
      if (!openedAt) return;
      delete modalOpenTimes[name];
      const dwellSec = Math.max(0, Math.round((Date.now() - openedAt) / 1000));
      track("modal_close", { modal: name, dwell_sec: dwellSec, ...extra });
    },

    ui(action, extra = {}) {
      track("ui_interaction", { action, ...extra });
    },

    imageError(item, { context = "game", failedUrl = "", recoveredUrl = "" } = {}) {
      track("image_error", {
        item_id: item?.id || "",
        category: item?.category || "unknown",
        context,
        failed_url: String(failedUrl || item?.image || "").slice(0, 120),
        recovered_url: String(recoveredUrl || "").slice(0, 120),
        recovered: Boolean(recoveredUrl),
      });
    },

    aiCutout({ item, success, durationMs = 0 } = {}) {
      track("ai_cutout", {
        item_id: item?.id || "",
        category: item?.category || "unknown",
        success: Boolean(success),
        duration_ms: Math.round(durationMs),
      });
    },
  };
})();
