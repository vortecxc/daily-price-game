window.SFX = (() => {
  let ctx = null;
  let master = null;
  let lastTick = 0;
  let lastNumTick = 0;
  let lastSlotTick = 0;

  const isMuted = () => window.Settings.get("muted") || window.Settings.get("volume") === 0;
  // Squared, because loudness is not heard in a straight line: 50 should sound like about half.
  const level = () => (isMuted() ? 0 : (window.Settings.get("volume") / 100) ** 2);
  window.Settings.onChange((k) => { if (master && (k === "volume" || k === "muted")) master.gain.value = level(); });

  function ensure() {
    if (isMuted()) return null;
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        ctx = new AC();
        master = ctx.createGain();
        master.gain.value = level();
        master.connect(ctx.destination);
      }
    }
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    return ctx;
  }

  function tone(freq, endFreq, dur, type = "sine", vol = 0.08, delay = 0) {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (endFreq && endFreq !== freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
    }
    const atk = Math.min(0.002, dur * 0.25);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(vol, t0 + atk);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.01);
  }

  function noise(dur, fStart, fEnd, vol = 0.06, q = 1.4, delay = 0) {
    const c = ensure();
    if (!c) return;
    const t0 = c.currentTime + delay;
    const len = Math.max(1, Math.floor(c.sampleRate * dur));
    const buf = c.createBuffer(1, len, c.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const env = Math.pow(1 - i / len, 2.2);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const src = c.createBufferSource();
    src.buffer = buf;

    const filter = c.createBiquadFilter();
    filter.type = "bandpass";
    filter.Q.value = q;
    filter.frequency.setValueAtTime(fStart, t0);
    if (fEnd !== fStart) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, fEnd), t0 + dur);
    }

    const gain = c.createGain();
    gain.gain.setValueAtTime(vol, t0);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t0);
  }

  return {
    get muted() { return isMuted(); },
    sample() { tone(520, 780, 0.07, "triangle", 0.08); },
    tick(price = 5) {
      const c = ensure();
      if (!c || c.currentTime - lastTick < 0.055) return;
      lastTick = c.currentTime;

      const t = price <= 0 ? 0 : Math.min(1, Math.max(0, (Math.log10(Math.max(1e-5, price)) + 5) / 15.7));
      const jitter = 0.993 + Math.random() * 0.014;
      const f = 1568.0 * Math.pow(1.68, t) * jitter;

      tone(f * 1.2, f, 0.012, "sine", 0.011, 0);
      tone(f, f, 0.085, "sine", 0.019, 0);
      tone(f * 1.5, f * 1.5, 0.055, "sine", 0.007, 0);
    },
    numRoll({ digits = 1, dir = 1 } = {}) {
      const c = ensure();
      if (!c || c.currentTime - lastNumTick < 0.058) return;
      lastNumTick = c.currentTime;

      const jitter = 0.96 + Math.random() * 0.08;
      const pitchShift = dir >= 0 ? 1.02 : 0.96;

      tone(250 * jitter * pitchShift, 110, 0.018, "sine", 0.02, 0);
      noise(0.008, 820 * jitter, 520, 0.009, 2.2, 0);

      if (digits >= 2) {
        tone(215 * jitter, 98, 0.018, "sine", 0.015, 0.016);
      }
    },
    odoTick() {
      this.numRoll({ digits: 2 });
    },
    slotTick({ scoreNorm = 0, stepNorm = 0 } = {}) {
      const c = ensure();
      if (!c || c.currentTime - lastSlotTick < 0.028) return;
      lastSlotTick = c.currentTime;

      const s = Math.min(1, Math.max(0, scoreNorm));
      const tail = Math.min(1, Math.max(0, stepNorm));
      const f = 587.33 * Math.pow(2.5, s);
      const ringDur = 0.09 + tail * 0.08;
      const vol = 0.075 + s * 0.025;

      noise(0.012, 2200, 1200, 0.055, 2.4, 0);
      tone(f * 1.12, f, 0.02, "triangle", vol * 0.65, 0);
      tone(f, f, ringDur, "sine", vol, 0);
      tone(f * 2, f * 2, ringDur * 0.7, "sine", vol * 0.25, 0);
    },
    jackpotHit(ratio = 0.5) {
      const r = Math.min(1, Math.max(0, ratio));
      noise(0.01, 2400, 1200, 0.05, 2.6, 0);

      if (r < 0.25) {
        const sadNotes = [
          { f: 622.25, end: 614.0,  d: 0.00, dur: 0.17 },
          { f: 587.33, end: 579.0,  d: 0.11, dur: 0.17 },
          { f: 523.25, end: 515.0,  d: 0.22, dur: 0.19 },
          { f: 369.99, end: 349.23, d: 0.34, dur: 0.46 }
        ];
        sadNotes.forEach(({ f, end, d, dur }) => {
          tone(f, end, dur, "triangle", 0.075, d);
          tone(f * 0.5, end * 0.5, dur, "sine", 0.045, d);
        });
      } else if (r < 0.50) {
        const minorChord = [440.0, 523.25, 659.25, 783.99];
        minorChord.forEach((f, i) => {
          const d = i * 0.052;
          tone(f, f * 0.994, 0.34, "triangle", 0.072, d);
          tone(f * 0.5, f * 0.5, 0.34, "sine", 0.036, d);
        });
      } else if (r < 0.75) {
        const majorChord = [783.99, 987.77, 1174.66, 1567.98];
        majorChord.forEach((f, i) => {
          const d = i * 0.045;
          tone(f, f, 0.32, "triangle", 0.08, d);
          tone(f * 2, f * 2, 0.16, "sine", 0.024, d);
        });
      } else {
        const happyChord = [1046.5, 1318.51, 1567.98, 1975.53, 2349.32, 3135.96];
        happyChord.forEach((f, i) => {
          const d = i * 0.042;
          tone(f, f, 0.36, "triangle", 0.085, d);
          tone(f * 2, f * 2, 0.20, "sine", 0.03, d);
        });
      }
    },
    type(kind = "char") {
      const jitter = 0.94 + Math.random() * 0.12;
      if (kind === "back") {
        tone(240 * jitter, 140, 0.03, "sine", 0.045);
      } else {
        tone(420 * jitter, 260, 0.025, "sine", 0.045);
      }
    },
    max() {
      tone(587.33, 587.33, 0.09, "sine", 0.065, 0);
      tone(880.00, 880.00, 0.11, "sine", 0.07, 0.055);
      tone(1174.66, 1174.66, 0.18, "sine", 0.065, 0.11);
      tone(1760.00, 1760.00, 0.14, "sine", 0.02, 0.11);
    },
    scoreAdd() {
      const notes = [987.77, 1244.51, 1479.98, 1975.53, 1479.98, 1975.53, 2489.02];
      notes.forEach((f, i) => {
        const d = i * 0.048;
        tone(f, f, 0.16, "sine", 0.042, d);
        tone(f * 2, f * 2, 0.09, "sine", 0.012, d);
      });
    },
    click()  { tone(480, 720, 0.045, "triangle", 0.07); },
    next()   { tone(440, 660, 0.08, "sine", 0.08); },
    whoosh() { noise(0.28, 220, 950, 0.055, 1.4); },
    lock()   {
      tone(150, 75, 0.12, "triangle", 0.14, 0);
      tone(587.33, 880, 0.14, "sine", 0.09, 0.04);
    },
    sparkle() {
      [1567.98, 2093.0, 2637.02, 3135.96].forEach((f, i) => {
        tone(f, f * 1.015, 0.11, "sine", 0.045, i * 0.03);
      });
    },
    good()   {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, f, 0.18, "triangle", 0.09, i * 0.065));
    },
    ok()     {
      [392.0, 493.88].forEach((f, i) => tone(f, f, 0.18, "triangle", 0.085, i * 0.09));
    },
    bad()    {
      tone(220, 145, 0.18, "sawtooth", 0.06, 0);
      tone(175, 110, 0.24, "sawtooth", 0.06, 0.14);
    },
    win()    {
      [523.25, 659.25, 783.99, 987.77, 1046.5].forEach((f, i) => tone(f, f, 0.24, "triangle", 0.09, i * 0.075));
    }
  };
})();