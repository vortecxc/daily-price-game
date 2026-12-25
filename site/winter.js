/* Winter look: falling pixel snow and colder colours, every year from December 1 through January 4 (the player's own date).
   To change the dates, edit START and END (month, day). Nothing here affects the game.
   Players can switch to the default theme in Settings, which offers the choice only between these dates. */
(() => {
  const START = [12, 1], END = [1, 4];
  const LAYERS = [ // far to near: size in pixels, fall speed in pixels per second, opacity
    { size: 3, speed: 22, alpha: 0.4 },
    { size: 5, speed: 38, alpha: 0.55 },
    { size: 9, speed: 58, alpha: 0.75 },
  ];
  const root = document.documentElement;

  function inSeason(d = new Date()) {
    const day = (d.getMonth() + 1) * 100 + d.getDate();
    return day >= START[0] * 100 + START[1] || day <= END[0] * 100 + END[1];
  }

  let canvas = null, ctx = null, flakes = [], scene = null, chimney = null, w = 0, h = 0, frame = 0, last = 0, clock = 0;

  function makeFlake() {
    const r = Math.random();
    return { ...LAYERS[r < 0.45 ? 0 : r < 0.8 ? 1 : 2], x: Math.random(), y: Math.random(), pace: 0.8 + Math.random() * 0.4, sway: 6 + Math.random() * 14, phase: Math.random() * 6.28 };
  }

  function resize() {
    if (!canvas) return;
    w = canvas.width = window.innerWidth;
    h = canvas.height = window.innerHeight;
    const count = Math.round(Math.min(260, Math.max(60, (w * h) / 5500)));
    while (flakes.length < count) flakes.push(makeFlake());
    flakes.length = count;
    paintScene();
    draw();
  }

  /* The scene along the bottom, painted once per window size: far hills, pines, a cabin and a snowman on drifts.
     It is kept dark, because on phones the game scrolls over it. */
  const PX = 3, SCENE_H = 32;
  const COLORS = { S: "#aab5ea", W: "#c9d1f7", R: "#5b3a66", B: "#3d2a55", D: "#241a3c", Y: "#f2c35b", K: "#1a1230", O: "#ee9a5a", P: "#d9708b", H: "#7d62b8" };
  const CABIN = [
    "...........CC....", ".......S...CC....", ".....SSSSS.CC....", "...SSSRRRSSSC....", ".SSSRRRRRRRSSSS..", "SSRRRRRRRRRRRRSS.",
    "..BBBBBBBBBBBB...", "..BYYBBDDDBYYB...", "..BYYBBDDDBYYB...", "..BBBBBDDDBBBB...", "..BBBBBDDDBBBB...",
  ];
  const SNOWMAN = ["..HHH..", "..HHH..", ".HHHHH.", "..KWK..", "..WOW..", ".PPPPP.", ".WWKWP.", "WWWWWPW", "WWWKWWW", "WWWWWWW", ".WWWWW."];

  function paintScene() {
    const n = Math.ceil(w / PX), H = SCENE_H;
    scene = document.createElement("canvas");
    scene.width = n;
    scene.height = H;
    const g = scene.getContext("2d");
    const box = (color, x, y, bw = 1, bh = 1) => { g.fillStyle = color; g.fillRect(x, y, bw, bh); };
    const hill = (x) => Math.round(11 + 4 * Math.sin(x / 41 + 1) + 2 * Math.sin(x / 17));
    const cabinX = Math.round(n * 0.13), manX = Math.round(n * 0.84);
    const wave = (x) => Math.round(6 + 2 * Math.sin(x / 26) + 1.3 * Math.sin(x / 9 + 2));
    // Level ground under the cabin and the snowman, so neither sinks into a slope.
    const drift = (x) => wave(x >= cabinX - 1 && x <= cabinX + 16 ? cabinX + 8 : x >= manX - 1 && x <= manX + 7 ? manX + 3 : x);
    const sprite = (rows, x, y) => rows.forEach((row, dy) => [...row].forEach((c, dx) => { if (c !== ".") box(COLORS[c] || "#6b4a78", x + dx, y + dy); }));
    const pine = (x, base, tiers, green, snow) => {
      let y = base - tiers * 3 - 2;
      for (let t = 0; t < tiers; t++) {
        for (let r = 0; r < 3; r++, y++) {
          const half = Math.min(t, 3) + r;
          box(green, x - half, y, half * 2 + 1);
          if (r === 1) { box(snow, x - half, y, Math.max(1, half - 1)); box(snow, x + half, y); }
        }
      }
      box("#2a1d40", x, y, 1, 3);
    };

    for (let x = 0; x < n; x++) {
      box("#222b5e", x, H - hill(x), 1, hill(x));
      box("#36417d", x, H - hill(x));
    }
    for (let x = 4, i = 0; x < n; x += 9 + ((i * 7) % 11), i++) pine(x, H - hill(x) + 2, 2 + (i % 2), "#1b2450", "#46528f");

    for (let x = 9, i = 0; x < n; x += 19 + ((i * 13) % 17), i++) {
      if (x > cabinX - 5 && x < cabinX + 21) continue; // room for the cabin
      if (x > manX - 5 && x < manX + 12) continue; // and the snowman
      pine(x, H - drift(x) + 1, 3 + ((i * 5) % 3), "#24406a", "#8f9cd6");
    }
    const cabinY = H - drift(cabinX + 8) - CABIN.length;
    sprite(CABIN, cabinX, cabinY);
    sprite(SNOWMAN, manX, H - drift(manX + 3) + 1 - SNOWMAN.length);
    chimney = { x: (cabinX + 11) * PX, y: cabinY };

    for (let x = 0; x < n; x++) {
      const top = drift(x);
      box("#404b8a", x, H - top, 1, top);
      box("#8d99d4", x, H - top);
      if ((x * 7) % 23 < 2) box("#5d69ab", x, H - top + 2 + ((x * 5) % 3)); // glints in the snow
    }
    for (let dx = 0; dx < 2; dx++) for (const wx of [3, 11]) box("#8a7a72", cabinX + wx + dx, H - drift(cabinX + wx) + 1); // window light on the snow
  }

  function draw() {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#dfe6ff";
    for (const f of flakes) {
      const x = Math.round(f.x * w + Math.sin(clock * 0.6 + f.phase) * f.sway), y = Math.round(f.y * (h + 18) - 9);
      ctx.globalAlpha = f.alpha;
      if (f.size < 9) ctx.fillRect(x, y, f.size, f.size);
      else { ctx.fillRect(x + 3, y, 3, 9); ctx.fillRect(x, y + 3, 3, 3); ctx.fillRect(x + 6, y + 3, 3, 3); } // a small plus
    }
    ctx.globalAlpha = 1;
    ctx.imageSmoothingEnabled = false;
    // Chimney smoke: puffs that rise, drift and fade.
    ctx.fillStyle = "#aeb8e8";
    for (let i = 0; i < 5; i++) {
      const t = (clock * 0.22 + i / 5) % 1, size = PX * (1 + Math.round(t * 2));
      ctx.globalAlpha = 0.5 * (1 - t);
      ctx.fillRect(chimney.x + PX * Math.round(t * 5 + Math.sin(t * 9 + i)), h - (SCENE_H - chimney.y) * PX - PX * Math.round(t * 13) - size, size, size);
    }
    ctx.globalAlpha = 1;
    ctx.drawImage(scene, 0, h - SCENE_H * PX, scene.width * PX, SCENE_H * PX);
  }

  function step(now) {
    frame = requestAnimationFrame(step);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    clock += dt;
    for (const f of flakes) {
      f.y += (f.speed * f.pace * dt) / h;
      if (f.y > 1) { f.y -= 1; f.x = Math.random(); }
    }
    draw();
  }

  function sync() {
    const on = inSeason() && Settings.get("theme") === "winter";
    root.classList.toggle("winter", on);
    if (on && !canvas) {
      canvas = document.createElement("canvas");
      canvas.id = "snow";
      canvas.setAttribute("aria-hidden", "true");
      ctx = canvas.getContext("2d");
      document.body.prepend(canvas);
      resize();
    } else if (!on && canvas) {
      canvas.remove();
      canvas = null;
    }
    // With reduced motion the snow stays, but still.
    const moving = Boolean(canvas) && !root.classList.contains("reduce-motion");
    if (moving && !frame) { last = performance.now(); frame = requestAnimationFrame(step); }
    if (!moving && frame) { cancelAnimationFrame(frame); frame = 0; }
  }

  window.Winter = { inSeason };
  sync();
  Settings.onChange((k) => { if (k === "theme") sync(); });
  window.addEventListener("resize", resize);
  new MutationObserver(sync).observe(root, { attributes: true, attributeFilter: ["class"] });
  setInterval(sync, 60_000); // a page left open past the last day
})();
