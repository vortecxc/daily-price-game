/* Player settings, kept as one record in this browser. Loaded before everything that reads them. */
window.Settings = (() => {
  const KEY = "tagd-settings-v1";
  const DEFAULTS = { volume: 100, muted: false, currency: "USD", reduceMotion: false, theme: "winter" };
  const listeners = [];

  function clean(raw) {
    const out = { ...DEFAULTS };
    for (const k of Object.keys(DEFAULTS)) {
      if (raw && typeof raw[k] === typeof DEFAULTS[k]) out[k] = raw[k];
    }
    out.volume = Number.isFinite(out.volume) ? Math.min(100, Math.max(0, Math.round(out.volume))) : DEFAULTS.volume;
    if (!["winter", "default"].includes(out.theme)) out.theme = DEFAULTS.theme;
    if (!/^[A-Z]{3}$/.test(out.currency)) out.currency = DEFAULTS.currency;
    return out;
  }

  let data = clean(null);
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || "null");
    data = clean(saved || { muted: localStorage.getItem("tagd-muted") === "1" });
  } catch {}

  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
  }

  function apply(next) {
    const before = data;
    data = clean(next);
    save();
    for (const k of Object.keys(DEFAULTS)) {
      if (before[k] !== data[k]) listeners.forEach((fn) => fn(k, data[k], before[k]));
    }
  }

  return {
    get: (k) => data[k],
    set: (k, v) => apply({ ...data, [k]: v }),
    onChange: (fn) => listeners.push(fn),
  };
})();
