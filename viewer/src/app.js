"use strict";
// Synchronized camera + telemetry viewer. No dependencies.
// Time inside the app is `rel`: milliseconds relative to the anchor
// (first detected impact, 2026-08-05T16:33:22.340Z).

(async function () {
  const [sync, tel, manifest] = await Promise.all(
    ["data/sync.json", "data/telemetry.json", "data/manifest.json"].map((u) => fetch(u).then((r) => r.json()))
  );
  const $ = (id) => document.getElementById(id);
  const anchorEpoch = Date.parse(sync.anchor.utc);
  const A = sync.anchor.videoTime;
  const KPH_PER_MPH = 1.609344; // the CSV records speed in km/h; the page shows mph
  const FRAME = 1 / 36;
  const END_GUARD = 0.05; // seconds before the clip end where playback stops // camera footage is 36 fps after the 25 fps title card
  const fileUrl = (rel) => (manifest.evidence.find((m) => m.path === rel) || {}).url;
  // Play the web playback copies when present (iPhone Safari can't decode the
  // 2896x1884 level-6.2 originals); fall back to the original file.
  const playbackUrl = (c) => {
    const pb = (manifest.playback || []).find((m) => m.path === `media/${c.id}.mp4`);
    return pb ? pb.url : fileUrl(c.file);
  };
  const cams = sync.cameras.map((c) => ({ ...c, url: playbackUrl(c), originalUrl: fileUrl(c.file) }));
  const camById = Object.fromEntries(cams.map((c) => [c.id, c]));

  const relFromVideo = (cam, tv) => (tv - cam.offset - A) * 1000;
  const videoFromRel = (cam, rel) => rel / 1000 + A + cam.offset;

  // ---------- telemetry index ----------
  const sigByCol = new Map(tel.signals.map((s) => [s.col, s]));
  const sigByKey = Object.fromEntries(tel.signals.map((s) => [s.key, s]));
  const series = new Map(); // col -> [[t, raw]]
  for (const [t, col, v] of tel.events) {
    if (!series.has(col)) series.set(col, []);
    series.get(col).push([t, v]);
  }
  function valueAt(key, t) {
    const s = sigByKey[key];
    if (!s) return null;
    const arr = series.get(s.col) || [];
    let lo = 0, hi = arr.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid][0] <= t) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return best < 0 ? null : { t: arr[best][0], v: arr[best][1] };
  }
  const stateName = (v) => (v == null ? "—" : String(v).split(",")[0]);

  // ---------- formatting ----------
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  function clock(rel, tzOffsetH = 0) {
    const d = new Date(anchorEpoch + rel + tzOffsetH * 3600e3);
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.${pad(d.getUTCMilliseconds(), 3)}`;
  }
  const utc = (rel) => clock(rel);
  const edt = (rel) => clock(rel, -4);
  function relText(rel) {
    const s = Math.abs(rel / 1000);
    const txt = s >= 60 ? `${Math.floor(s / 60)} min ${(s % 60).toFixed(1)} s` : `${s.toFixed(3)} s`;
    return rel < 0 ? `−${txt}` : rel === 0 ? "0.000 s" : `+${txt}`;
  }

  // ---------- video ----------
  const primary = $("primary");
  let primaryCam = camById.Main;
  let cursor = (sync.titleCardSeconds - A) * 1000; // start of Main footage
  let gridOn = false;
  const gridVideos = [];

  function buildCamTabs() {
    $("camTabs").innerHTML = "";
    for (const c of cams) {
      const b = document.createElement("button");
      b.textContent = c.label;
      b.className = c === primaryCam ? "on" : "";
      b.onclick = () => switchCam(c);
      $("camTabs").appendChild(b);
    }
  }
  function switchCam(c) {
    const wasPlaying = !primary.paused;
    primaryCam = c;
    primary.src = c.url;
    primary.addEventListener("loadedmetadata", () => { seekVideos(cursor); if (wasPlaying) play(); }, { once: true });
    buildCamTabs();
    buildGrid();
  }
  function buildGrid() {
    $("grid").innerHTML = "";
    gridVideos.length = 0;
    if (!gridOn) return;
    for (const c of cams.filter((c) => c !== primaryCam)) {
      const f = document.createElement("figure");
      const v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = c.url;
      v.addEventListener("loadedmetadata", () => { v.currentTime = clampV(v, videoFromRel(c, cursor)); }, { once: true });
      const cap = document.createElement("figcaption");
      cap.textContent = c.label;
      f.append(v, cap);
      f.onclick = () => switchCam(c);
      $("grid").appendChild(f);
      gridVideos.push({ v, c });
    }
  }
  const clampV = (v, tv) => Math.max(0, Math.min(tv, (v.duration || 1e9) - 0.001));
  function seekVideos(rel) {
    if (primary.readyState >= 1) primary.currentTime = clampV(primary, videoFromRel(primaryCam, rel));
    for (const g of gridVideos) if (g.v.readyState >= 1) g.v.currentTime = clampV(g.v, videoFromRel(g.c, rel));
  }
  // iPhone Safari won't paint a paused video's frame until it has played once
  // after a user gesture. Prime it on the first touch: play, pause, re-seek.
  let wantPlay = false, primed = false;
  document.addEventListener("pointerdown", (e) => {
    if (primed || e.target === $("play")) return;
    primed = true;
    const vids = [primary, ...gridVideos.map((g) => g.v)];
    for (const v of vids) {
      if (!v.paused) continue;
      const pr = v.play();
      if (pr) pr.then(() => { if (!wantPlay) { v.pause(); seekVideos(cursor); } }).catch(() => {});
    }
  }, { capture: true });
  function play() {
    wantPlay = true;
    primed = true;
    const start = () => {
      primary.play().catch(() => {});
      for (const g of gridVideos) g.v.play().catch(() => {});
    };
    // Replay from the end: iOS Safari keeps showing the last frame if play()
    // is called before the seek back has finished, so wait for "seeked".
    if (primary.ended || primary.currentTime >= primary.duration - END_GUARD) {
      primary.addEventListener("seeked", start, { once: true });
      seekVideos((sync.titleCardSeconds - primaryCam.offset - A) * 1000);
      return;
    }
    start();
  }
  function pause() {
    wantPlay = false;
    primary.pause();
    for (const g of gridVideos) g.v.pause();
  }
  primary.addEventListener("play", () => ($("play").textContent = "Pause"));
  primary.addEventListener("pause", () => { $("play").textContent = primary.currentTime >= primary.duration - END_GUARD ? "Replay" : "Play"; for (const g of gridVideos) g.v.pause(); });
  primary.addEventListener("ended", () => ($("play").textContent = "Replay"));
  primary.addEventListener("seeked", () => { if (primary.paused) setCursorFromVideo(); });
  $("play").onclick = () => (primary.paused ? play() : pause());
  $("stepBack").onclick = () => { pause(); primary.currentTime = Math.max(0, primary.currentTime - FRAME); };
  $("stepFwd").onclick = () => { pause(); primary.currentTime = Math.min(primary.duration, primary.currentTime + FRAME); };
  // Seek slider (like a normal video player). Works on the selected camera's clip time.
  const scrub = $("scrub");
  let scrubbing = false;
  const mmss = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(3).padStart(6, "0")}`;
  function layoutScrub() {
    const d = primary.duration || 20;
    scrub.max = d;
    $("scrubDur").textContent = mmss(d);
    // markers, positioned to match the range thumb's travel
    const thumb = 16, w = $("scrubTrack").clientWidth;
    const at = (tv) => `${thumb / 2 + (Math.max(0, Math.min(d, tv)) / d) * (w - thumb)}px`;
    $("scrubImpact").style.left = at(videoFromRel(primaryCam, 0));
    $("scrubFootage").style.left = at(sync.titleCardSeconds);
  }
  scrub.addEventListener("pointerdown", () => (scrubbing = true));
  scrub.addEventListener("input", () => {
    scrubbing = true;
    const tv = Number(scrub.value);
    primary.currentTime = tv;
    cursor = relFromVideo(primaryCam, tv);
    for (const g of gridVideos) if (g.v.readyState >= 1) g.v.currentTime = clampV(g.v, videoFromRel(g.c, cursor));
    render();
  });
  scrub.addEventListener("change", () => (scrubbing = false));
  window.addEventListener("pointerup", () => (scrubbing = false));
  primary.addEventListener("loadedmetadata", layoutScrub);
  window.addEventListener("resize", layoutScrub);
  function renderScrub() {
    const tv = primary.readyState >= 1 ? primary.currentTime : videoFromRel(primaryCam, cursor);
    if (!scrubbing) scrub.value = tv;
    $("scrubCur").textContent = mmss(tv);
  }

  $("toImpact").onclick = () => setCursor(0, true);
  $("toStart").onclick = () => setCursor((sync.titleCardSeconds - primaryCam.offset - A) * 1000, true);
  $("rate").onchange = (e) => {
    const r = Number(e.target.value);
    primary.playbackRate = r;
    for (const g of gridVideos) g.v.playbackRate = r;
  };
  $("gridToggle").onchange = (e) => { gridOn = e.target.checked; $("grid").classList.toggle("hidden", !gridOn); buildGrid(); };
  document.addEventListener("keydown", (e) => {
    if (e.target.tagName === "INPUT" || e.target.tagName === "SELECT") return;
    if (e.key === " ") { e.preventDefault(); primary.paused ? play() : pause(); }
    if (e.key === ",") $("stepBack").click();
    if (e.key === ".") $("stepFwd").click();
  });

  function setCursorFromVideo() {
    cursor = relFromVideo(primaryCam, primary.currentTime);
    render();
  }
  function setCursor(rel, seek) {
    cursor = rel;
    if (seek) seekVideos(rel);
    render();
  }

  // ---------- readout ----------
  function readoutRow(label, key, fmt) {
    const r = valueAt(key, cursor);
    if (!r) return `<dt>${label}</dt><dd>—</dd>`;
    const age = (cursor - r.t) / 1000;
    const ageTxt = age > 1.5 ? `<small>last recorded ${age.toFixed(1)} s earlier</small>` : "";
    return `<dt>${label}</dt><dd>${fmt ? fmt(r.v) : esc(stateName(r.v))}${ageTxt}</dd>`;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  function inFootage() {
    const tv = videoFromRel(primaryCam, cursor);
    return tv >= sync.titleCardSeconds && tv <= (primary.duration || 20);
  }
  function renderReadout() {
    const sp = valueAt("speed", cursor);
    const fsd = valueAt("fsd", cursor);
    const fsdName = fsd ? stateName(fsd.v) : "—";
    $("readout").innerHTML = `
      <div class="clock">${utc(cursor)} <small style="font-size:12px;color:var(--muted)">UTC</small></div>
      <div style="color:var(--muted)">${edt(cursor)} EDT</div>
      <div class="rel ${cursor >= 0 ? "post" : ""}">${relText(cursor)} ${cursor < 0 ? "before" : "after"} first detected impact</div>
      <dl>
        <dt>Vehicle speed</dt><dd>${sp && !isFinite(Number(sp.v)) ? `<span class="big">${esc(stateName(sp.v))}</span><small>signal not available</small>` : `<span class="big">${sp ? (Number(sp.v) / KPH_PER_MPH).toFixed(1) : "—"}</span> mph`}${sp && isFinite(Number(sp.v)) ? `<small>${Number(sp.v).toFixed(1)} km/h · recorded ${((cursor - sp.t) / 1000).toFixed(2)} s earlier</small>` : ""}</dd>
        <dt>Self-driving (FSD)</dt><dd><span class="tag ${fsdName.startsWith("ACTIVE") ? "fsd" : ""}">${esc(fsdName)}</span></dd>
        ${readoutRow("Cruise / TACC", "cruise")}
        ${readoutRow("Driver monitoring", "dms")}
        ${readoutRow("Accelerator pedal", "accel", (v) => `${Number(v).toFixed(1)} %`)}
        ${readoutRow("Brake pedal (manual)", "brakeManual")}
        ${readoutRow("Brake pressure", "brakePressure", (v) => `${v} bar`)}
        ${readoutRow("Steering angle", "steer", (v) => `${v}°`)}
        ${readoutRow("Turn signal right", "turnR")}
        ${readoutRow("Turn signal left", "turnL")}
        ${readoutRow("Gear", "gear")}
      </dl>
      <div class="note">${inFootage() ? `Camera: ${esc(primaryCam.label)}, clip time ${videoFromRel(primaryCam, cursor).toFixed(3)} s.` : "This moment is outside the camera footage; the video shows its nearest frame."} Alignment uncertainty ±${sync.anchor.uncertaintySeconds} s.</div>`;
    const tags = [`<span>${utc(cursor)} UTC</span>`, `<span class="${cursor >= 0 ? "impact" : ""}">${relText(cursor)}</span>`];
    if (sp && isFinite(Number(sp.v))) tags.push(`<span>${(Number(sp.v) / KPH_PER_MPH).toFixed(0)} mph</span>`);
    tags.push(`<span class="${fsdName.startsWith("ACTIVE") ? "fsdOn" : ""}">FSD: ${esc(fsdName)}</span>`);
    $("overlay").innerHTML = tags.join("");
  }

  // ---------- chart ----------
  const footageSpan = () => [
    (sync.titleCardSeconds - primaryCam.offset - A) * 1000,
    relFromVideo(primaryCam, primary.duration || 19.83),
  ];
  const WINDOWS = {
    video: () => [-15600, 2400],
    context: () => tel.windows.context,
    drive: () => tel.windows.drive,
  };
  let windowKey = "video";
  const NUM_PANELS = [
    { key: "speed", label: "Speed (mph)", h: 80, color: "#2456d6", min0: true, scale: 1 / KPH_PER_MPH, unit: "mph" },
    { key: "accel", label: "Accelerator pedal (%)", h: 56, color: "#c77700", fixed: [0, 100] },
    { key: "brakePressure", label: "Brake pressure (bar)", h: 50, color: "#b3261e" },
    { key: "steer", label: "Steering angle (°)", h: 56, color: "#2f8f5b" },
  ];
  const STATE_LANES = [
    ["fsd", "Self-driving (FSD)"], ["cruise", "Cruise / TACC"], ["dms", "Driver monitoring"],
    ["brakeManual", "Brake pedal (manual)"], ["turnR", "Turn signal right"], ["turnL", "Turn signal left"],
    ["abs", "ABS"], ["aeb", "AEB state"], ["gear", "Gear"],
  ];
  const STATE_COLORS = [
    [/^ACTIVE_FSD/, "#6a3fd1"], [/^AVAILABLE/, "#9fc9a9"], [/^UNAVAILABLE|^SNA|_UNAVAILABLE/, "#9aa3af"],
    [/CRS_STATE_ENABLED/, "#2456d6"], [/STANDBY/, "#8fb0f0"], [/FAULT/, "#d12c2c"],
    [/HANDS_ON_REQD_DETECTED/, "#2f8f5b"], [/NOT_DETECTED/, "#b9c0ca"], [/VISUAL/, "#e3a21a"], [/CHIME_1/, "#e07b00"], [/CHIME_2/, "#d12c2c"],
    [/Driver_applying/, "#b3261e"], [/Not_Applied/, "#cfd5dd"], [/LIGHT_ON/, "#e3a21a"], [/LIGHT_OFF/, "#e7eaee"],
    [/ABS_EVENT_ACTIVE/, "#b3261e"], [/NOT_ACTIVE/, "#e7eaee"], [/DI_GEAR_D/, "#2f8f5b"], [/DI_GEAR_P/, "#5b6472"],
  ];
  const stateColor = (v) => (STATE_COLORS.find(([re]) => re.test(v)) || [0, "#7d8796"])[1];
  const LEFT = 150, RIGHT = 14;
  let geom = null;

  function buildChart() {
    const el = $("chart");
    const W = el.clientWidth || 900;
    const [t0, t1] = WINDOWS[windowKey]();
    const x = (t) => LEFT + ((t - t0) / (t1 - t0)) * (W - LEFT - RIGHT);
    let y = 22;
    const parts = [];
    const laneH = 18, gap = 10;
    // axis ticks
    const span = t1 - t0;
    const step = span > 300000 ? 60000 : span > 60000 ? 10000 : span > 25000 ? 5000 : 1000;
    const ticks = [];
    for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) ticks.push(t);
    const top = 18;
    // footage band (drawn after height known)
    const bodyParts = [];
    for (const p of NUM_PANELS) {
      const s = sigByKey[p.key];
      const arr = s ? series.get(s.col) || [] : [];
      const vis = arr.filter((e, i) => e[0] >= t0 && e[0] <= t1 || (arr[i + 1] && arr[i + 1][0] >= t0 && e[0] < t0));
      let lo = Infinity, hi = -Infinity;
      for (const [, v] of vis) { const n = Number(v) * (p.scale || 1); if (!isFinite(n)) continue; lo = Math.min(lo, n); hi = Math.max(hi, n); }
      if (p.fixed) [lo, hi] = p.fixed;
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (p.min0) lo = Math.min(0, lo);
      if (hi === lo) { hi += 1; lo -= 1; }
      const padV = p.fixed ? 0 : (hi - lo) * 0.08; hi += padV; if (!p.min0 && !p.fixed) lo -= padV;
      const yy = (v) => y + p.h - ((v - lo) / (hi - lo)) * p.h;
      bodyParts.push(`<rect x="${LEFT}" y="${y}" width="${W - LEFT - RIGHT}" height="${p.h}" fill="#fafbfc" stroke="#e3e6eb"/>`);
      bodyParts.push(`<text class="lbl" x="6" y="${y + 13}">${p.label}</text>`);
      bodyParts.push(`<text x="${LEFT - 6}" y="${y + 9}" text-anchor="end">${fmtN(hi)}</text><text x="${LEFT - 6}" y="${y + p.h}" text-anchor="end">${fmtN(lo)}</text>`);
      if (lo < 0 && hi > 0) bodyParts.push(`<line x1="${LEFT}" x2="${W - RIGHT}" y1="${yy(0)}" y2="${yy(0)}" stroke="#d5d9df" stroke-dasharray="3 3"/>`);
      if (vis.length) {
        // Non-numeric records (e.g. "SNA" = signal not available) break the line.
        let d = "", pen = false;
        vis.forEach(([t, v]) => {
          const xx = Math.max(LEFT, x(t)), n = Number(v) * (p.scale || 1);
          if (!isFinite(n)) { if (pen) d += `H${xx}`; pen = false; return; }
          d += pen ? `H${xx}V${yy(n)}` : `M${xx},${yy(n)}`;
          pen = true;
        });
        if (pen) d += `H${x(Math.min(t1, vis[vis.length - 1][0] + 1500))}`;
        bodyParts.push(`<path d="${d}" fill="none" stroke="${p.color}" stroke-width="1.6"/>`);
        if (vis.length < 400) for (const [t, v] of vis) if (t >= t0 && isFinite(Number(v))) bodyParts.push(`<circle cx="${x(t)}" cy="${yy(Number(v) * (p.scale || 1))}" r="2" fill="${p.color}"><title>${utc(t)} UTC · ${p.scale ? `${(Number(v) * p.scale).toFixed(1)} ${p.unit} (recorded ${esc(v)} km/h)` : esc(v)}</title></circle>`);
      }
      y += p.h + gap;
    }
    for (const [key, label] of STATE_LANES) {
      const s = sigByKey[key];
      if (!s) continue;
      const arr = series.get(s.col) || [];
      bodyParts.push(`<text class="lbl" x="6" y="${y + 13}">${label}</text>`);
      bodyParts.push(`<rect x="${LEFT}" y="${y}" width="${W - LEFT - RIGHT}" height="${laneH}" fill="#f4f5f7"/>`);
      for (let i = 0; i < arr.length; i++) {
        const a = arr[i][0], b = i + 1 < arr.length ? arr[i + 1][0] : t1;
        if (b < t0 || a > t1) continue;
        const xa = Math.max(LEFT, x(a)), xb = Math.min(W - RIGHT, x(b));
        const name = stateName(arr[i][1]);
        bodyParts.push(`<rect x="${xa}" y="${y}" width="${Math.max(1, xb - xa)}" height="${laneH}" fill="${stateColor(arr[i][1])}"><title>${utc(a)} UTC · ${esc(arr[i][1])}</title></rect>`);
        const short = name.replace(/^(LC_HANDS_ON_REQD_|CRS_STATE_|DI_GEAR_|AEB_CAN_STATE_|ABS_EVENT_|LIGHT_)/, "");
        if (xb - xa > short.length * 6.2 + 6) bodyParts.push(`<text class="stateTxt" x="${xa + 4}" y="${y + 12.5}">${esc(short)}</text>`);
      }
      y += laneH + 4;
    }
    // alerts lane
    y += 4;
    bodyParts.push(`<text class="lbl" x="6" y="${y + 13}">Vehicle alerts</text>`);
    for (const s of tel.signals.filter((s) => s.kind === "alert")) {
      for (const [t, v] of series.get(s.col) || []) {
        if (t < t0 || t > t1) continue;
        bodyParts.push(`<line x1="${x(t)}" x2="${x(t)}" y1="${y}" y2="${y + laneH}" stroke="#c77700" stroke-width="2"><title>${utc(t)} UTC · ${esc(s.header)}</title></line>`);
      }
    }
    y += laneH + 8;
    const bottom = y;
    // footage band
    const [f0, f1] = footageSpan();
    if (f1 > t0 && f0 < t1) parts.push(`<rect x="${Math.max(LEFT, x(f0))}" y="${top}" width="${Math.max(0, Math.min(W - RIGHT, x(f1)) - Math.max(LEFT, x(f0)))}" height="${bottom - top}" fill="#2456d6" opacity="0.06"/>`);
    for (const t of ticks) {
      parts.push(`<line x1="${x(t)}" x2="${x(t)}" y1="${top}" y2="${bottom}" stroke="#eef0f3"/>`);
      parts.push(`<text x="${x(t)}" y="12" text-anchor="middle">${step >= 60000 ? edt(t).slice(0, 5) + " EDT" : relText(t).replace(/\.000/, "").replace(" s", "s")}</text>`);
    }
    parts.push(...bodyParts);
    // moments + impact
    for (const m of tel.moments) {
      if (m.t < t0 || m.t > t1 || m.t === 0) continue;
      parts.push(`<line x1="${x(m.t)}" x2="${x(m.t)}" y1="${top}" y2="${bottom}" stroke="#6a3fd1" stroke-dasharray="2 4" opacity="0.5"><title>${relText(m.t)} · ${esc(m.label)}</title></line>`);
    }
    if (0 >= t0 && 0 <= t1) parts.push(`<line x1="${x(0)}" x2="${x(0)}" y1="${top - 4}" y2="${bottom}" stroke="#d12c2c" stroke-width="1.5"/><text x="${x(0) + 4}" y="${bottom + 12}" style="fill:#d12c2c">first detected impact</text>`);
    parts.push(`<line id="playhead" x1="0" x2="0" y1="${top - 4}" y2="${bottom}" stroke="#14181f" stroke-width="1.5"/>`);
    el.innerHTML = `<svg viewBox="0 0 ${W} ${bottom + 18}" height="${bottom + 18}">${parts.join("")}</svg>`;
    geom = { t0, t1, W, x };
    const svg = el.querySelector("svg");
    let dragging = false;
    const toT = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      return t0 + ((px - LEFT) / (W - LEFT - RIGHT)) * (t1 - t0);
    };
    svg.addEventListener("pointerdown", (ev) => { dragging = true; svg.setPointerCapture(ev.pointerId); pause(); setCursor(clampT(toT(ev)), true); });
    svg.addEventListener("pointermove", (ev) => { if (dragging) setCursor(clampT(toT(ev)), true); });
    svg.addEventListener("pointerup", () => (dragging = false));
    renderPlayhead();
  }
  const clampT = (t) => Math.max(geom.t0, Math.min(geom.t1, t));
  const fmtN = (n) => (n === 0 ? "0" : Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : n.toFixed(2));
  function renderPlayhead() {
    const ph = document.getElementById("playhead");
    if (!ph || !geom) return;
    const xx = geom.x(Math.max(geom.t0, Math.min(geom.t1, cursor)));
    ph.setAttribute("x1", xx); ph.setAttribute("x2", xx);
  }
  for (const b of $("windowSeg").querySelectorAll("button")) {
    b.onclick = () => {
      windowKey = b.dataset.w;
      for (const o of $("windowSeg").querySelectorAll("button")) o.classList.toggle("on", o === b);
      buildChart();
    };
  }
  let rT;
  window.addEventListener("resize", () => { clearTimeout(rT); rT = setTimeout(buildChart, 120); });

  // ---------- tables ----------
  const mBody = $("momentsTbl").querySelector("tbody");
  for (const m of tel.moments) {
    const tr = document.createElement("tr");
    if (m.t >= 0) tr.className = "post";
    tr.innerHTML = `<td>${utc(m.t)}</td><td>${edt(m.t)}</td><td>${relText(m.t)}</td><td>${esc(m.label)}<br><small style="color:var(--muted)">${esc(sigByCol.get(m.col).header)}</small></td><td><code>${esc(m.value)}</code></td>`;
    tr.onclick = () => { pause(); if (m.t < tel.windows.context[0]) { windowKey = "drive"; syncSeg(); buildChart(); } setCursor(m.t, true); window.scrollTo({ top: 0, behavior: "smooth" }); };
    mBody.appendChild(tr);
  }
  function syncSeg() { for (const o of $("windowSeg").querySelectorAll("button")) o.classList.toggle("on", o.dataset.w === windowKey); }

  const logRows = tel.events.filter((e) => e[0] >= tel.windows.context[0] && e[0] <= tel.windows.context[1]);
  const keySignals = new Set(tel.signals.filter((s) => !/^c\d+$/.test(s.key) || s.kind === "alert").map((s) => s.col));
  let logTrs = [];
  function buildLog() {
    const q = $("logFilter").value.trim().toLowerCase();
    const keyOnly = $("logKeyOnly").checked;
    const body = $("logTbl").querySelector("tbody");
    body.innerHTML = "";
    logTrs = [];
    const frag = document.createDocumentFragment();
    for (const [t, col, v] of logRows) {
      const s = sigByCol.get(col);
      if (keyOnly && !keySignals.has(col)) continue;
      if (q && !(s.header.toLowerCase().includes(q) || v.toLowerCase().includes(q))) continue;
      const tr = document.createElement("tr");
      if (t >= 0) tr.className = "post";
      tr.innerHTML = `<td>${utc(t)}</td><td>${relText(t)}</td><td>${esc(s.header)}</td><td><code>${esc(v)}</code></td>`;
      tr.onclick = () => { pause(); setCursor(t, true); };
      frag.appendChild(tr);
      logTrs.push([t, tr]);
    }
    body.appendChild(frag);
    lastCur = null;
  }
  let lastCur = null;
  function renderLogCursor() {
    if (!logTrs.length) return;
    let idx = -1;
    for (let i = 0; i < logTrs.length; i++) { if (logTrs[i][0] <= cursor) idx = i; else break; }
    const tr = idx >= 0 ? logTrs[idx][1] : null;
    if (tr === lastCur) return;
    if (lastCur) lastCur.classList.remove("cur");
    if (tr) {
      tr.classList.add("cur");
      if ($("logFollow").checked) {
        const wrap = $("logWrap");
        wrap.scrollTop = tr.offsetTop - wrap.clientHeight / 2;
      }
    }
    lastCur = tr;
  }
  $("logFilter").oninput = buildLog;
  $("logKeyOnly").onchange = buildLog;

  const fBody = $("filesTbl").querySelector("tbody");
  const size = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : (b / 1e3).toFixed(1) + " KB");
  for (const f of manifest.evidence) {
    const tr = document.createElement("tr");
    tr.innerHTML = `<td><a href="${f.url}" target="_blank" rel="noopener">${esc(f.path)}</a></td><td>${size(f.bytes)}</td><td><code>${f.sha256}</code></td>`;
    fBody.appendChild(tr);
  }
  if (manifest.playback && manifest.playback.length) {
    const h = document.createElement("div");
    h.innerHTML = `<h2 style="margin-top:18px">Playback copies</h2><p class="hint">Lower-resolution copies the player uses so the footage plays on phones. Same frames and timestamps as the originals above; not original evidence.</p>` +
      `<table class="tbl"><tbody>${manifest.playback.map((f) => `<tr><td><a href="${f.url}" target="_blank" rel="noopener">${esc(f.path)}</a></td><td>${size(f.bytes)}</td><td><code>${f.sha256}</code></td></tr>`).join("")}</tbody></table>`;
    $("files").insertBefore(h, $("exhibits"));
  }
  if (manifest.exhibits && manifest.exhibits.length) {
    let h = `<h2 style="margin-top:18px">Derived exhibits</h2><p class="hint">Rendered from the files above for presentation. These are not original evidence: they combine the front camera with telemetry values using the alignment described below.</p>`;
    for (const e of manifest.exhibits) {
      if (/\.mp4$/i.test(e.path)) h += `<video controls preload="metadata" style="width:100%;max-width:960px;border-radius:8px;background:#000" src="${e.url}"></video>`;
      h += `<p><a href="${e.url}" download>${esc(e.path)}</a> · ${size(e.bytes)} · SHA-256 <code>${e.sha256}</code></p>`;
    }
    $("exhibits").innerHTML = h;
  }

  $("methodBody").innerHTML = `
    <p>The camera files carry no embedded clock, so the footage was aligned to the telemetry using the collision itself, which is visible in the video and timestamped in the data.</p>
    <ul>
      <li><b>Video reference:</b> ${esc(sync.anchor.videoBasis)}</li>
      <li><b>Telemetry reference:</b> ${esc(sync.anchor.telemetryBasis)}</li>
      <li><b>Result:</b> Main.mp4 clip time <i>t</i> seconds corresponds to ${utc(-A * 1000)} UTC + <i>t</i>. The first ${sync.titleCardSeconds.toFixed(1)} s of each clip is Tesla's title card (VIN, date, location); road footage starts at ${utc((sync.titleCardSeconds - A) * 1000)} UTC on the main camera.</li>
      <li><b>Other cameras:</b> ${esc(sync.cameraOffsetBasis)}</li>
      <li><b>Uncertainty:</b> about ±${sync.anchor.uncertaintySeconds} s. One video frame is 28 ms, and the impact spans 2–3 frames; the vehicle's sensors also log with their own delays.</li>
      <li><b>Independent check:</b> the recorded speed falls from about 47 mph (75 km/h) at the start of the footage to about 16 mph (25 km/h) a second before impact, which matches the vehicle slowing on approach to the intersection in the video.</li>
      <li><b>Units:</b> the CSV records vehicle speed in km/h. This page converts it to mph (1 mph = 1.609344 km/h) and shows km/h beside it; the event log keeps the recorded km/h values.</li>
      <li><b>Telemetry handling:</b> values are shown exactly as recorded in <code>${esc(tel.source)}</code> (SHA-256 <code>${tel.sourceSha256}</code>). Nothing is smoothed, resampled or interpolated; a value is held until the next record. Some signals are logged only on change, so a constant line can mean "no new record" rather than a confirmed steady value.</li>
      <li><b>Playback copies:</b> the original camera files are 2896×1884 H.264 at level 6.2, which iPhone Safari and some other browsers can't decode. The player uses copies re-encoded to 1920×1250 (in <code>viewer/media</code>) with every frame timestamp identical to the original (checked to within 0.01 ms). Only the resolution and compression differ. The original files are linked unchanged in Source files.</li>
      <li><b>Not used here:</b> the raw Event Data Recorder file (<code>.edr</code>) needs a dedicated decoder (for example Bosch CDR) and is linked above for an expert to examine.</li>
    </ul>
    <p>All alignment values live in <code>viewer/sync.json</code> and the extraction logic in <code>viewer/build.mjs</code>, so a reviewer can rebuild and audit every number on this page.</p>`;

  // ---------- main loop ----------
  function render() {
    renderReadout();
    renderScrub();
    renderPlayhead();
    renderLogCursor();
  }
  function tick() {
    // Stop just before the natural end so the video never enters the "ended"
    // state, which iOS Safari doesn't recover from cleanly on replay.
    if (!primary.paused && primary.duration && primary.currentTime >= primary.duration - END_GUARD) {
      pause();
      $("play").textContent = "Replay";
      setCursorFromVideo();
    }
    if (!primary.paused) {
      cursor = relFromVideo(primaryCam, primary.currentTime);
      for (const g of gridVideos) {
        const want = clampV(g.v, videoFromRel(g.c, cursor));
        if (Math.abs(g.v.currentTime - want) > 0.08) g.v.currentTime = want;
        if (g.v.paused && want < g.v.duration - 0.01) g.v.play().catch(() => {});
      }
      render();
    }
    requestAnimationFrame(tick);
  }

  buildCamTabs();
  primary.src = primaryCam.url;
  primary.addEventListener("loadedmetadata", () => { seekVideos(cursor); buildChart(); }, { once: true });
  buildChart();
  buildLog();
  render();
  requestAnimationFrame(tick);
})();
