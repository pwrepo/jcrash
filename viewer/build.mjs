#!/usr/bin/env node
// Builds the static crash-review site into viewer/dist.
//
// - Copies the evidence files listed in viewer/sync.json byte-for-byte into
//   dist/evidence/ and verifies each copy against the SHA-256 of the original.
// - Extracts the telemetry around the collision from the Vehicle Data CSV into
//   dist/data/telemetry.json. Values are passed through as recorded (no
//   smoothing, resampling or interpolation).
// - Writes dist/data/manifest.json with file sizes and SHA-256 hashes.
//
// The original files in the repository are only ever read, never modified.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "..");
const dist = path.join(here, "dist");
const sync = JSON.parse(fs.readFileSync(path.join(here, "sync.json"), "utf8"));

const sha256 = (file) =>
  new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("end", () => resolve(h.digest("hex"))).on("error", reject);
  });

// ---------- CSV ----------
function parseCsv(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const parseUtc = (s) => Date.parse(s.trim().replace(" ", "T") + "Z");

// Short display names for the signals the viewer charts. Everything else
// keeps the column header from the CSV as its name.
const SHORT = [
  [/^Vehicle Speed/, "speed", "Vehicle speed (km/h)"],
  [/^Accelerator Pedal Position/, "accel", "Accelerator pedal (%)"],
  [/^Maximum Accelerator Pedal Position Sensor A/, "accelMaxA", "Max accelerator pedal sensor A (%)"],
  [/^Brake Master Cylinder Pressure/, "brakePressure", "Brake master cylinder pressure (bar)"],
  [/^Primary Steering Angle/, "steer", "Steering angle (deg, + = right)"],
  [/^Primary Steering Torque/, "steerTorque", "Steering torque (Nm, + = clockwise)"],
  [/^Longitudinal Acceleration/, "longAcc", "Longitudinal accel (m/s², + = forward)"],
  [/^Lateral Acceleration/, "latAcc", "Lateral accel (m/s², + = left)"],
  [/^State of Self-Driving features/, "fsd", "Self-driving (FSD) state"],
  [/^Cruise Control State/, "cruise", "Cruise / TACC state"],
  [/^Cruise Control Set Speed/, "cruiseSet", "Cruise set speed (mph)"],
  [/^Driver Monitoring Detection/, "dms", "Driver monitoring (hands-on)"],
  [/^Brake Pedal Manual Application/, "brakeManual", "Brake pedal manual application"],
  [/^Automatic Emergency Braking State/, "aeb", "Automatic Emergency Braking state"],
  [/^ABS Brake Event/, "abs", "ABS brake event"],
  [/^Front Turn Indicator Left/, "turnL", "Turn indicator left (front)"],
  [/^Front Turn Indicator Right/, "turnR", "Turn indicator right (front)"],
  [/^Lane assist system state/, "lane", "Lane assist state"],
  [/^Gear Selection/, "gear", "Gear"],
  [/^Crash Algorithm Wake-Up/, "crashWake", "Crash algorithm wake-up"],
  [/^Frontal Collision Detected/, "frontal", "Frontal collision detected"],
  [/^Deployment Type/, "deploy", "Restraint deployment type"],
  [/^Vehicle Power State/, "power", "Vehicle power state"],
  [/^Seatbelt Buckle Status - Driver/, "beltDriver", "Driver seatbelt"],
];

// Signals kept over the whole drive (for the drive overview), the rest only
// inside the context window around the collision.
const DRIVE_SIGNALS = new Set(["speed", "fsd", "cruise", "dms", "cruiseSet", "power", "gear"]);

function numericOrNull(v) {
  return /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : null;
}

async function main() {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(path.join(dist, "data"), { recursive: true });
  fs.mkdirSync(path.join(dist, "evidence"), { recursive: true });

  // ---------- evidence copies + manifest ----------
  const manifest = [];
  for (const rel of sync.evidence) {
    const src = path.join(repo, rel);
    const dest = path.join(dist, "evidence", rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    const [a, b] = await Promise.all([sha256(src), sha256(dest)]);
    if (a !== b) throw new Error(`Copy of ${rel} does not match the original`);
    manifest.push({ path: rel, url: "evidence/" + rel.split("/").map(encodeURIComponent).join("/"), bytes: fs.statSync(src).size, sha256: a });
  }
  // Playback copies (viewer/media): re-encoded so phones, especially iPhone
  // Safari, can decode them. Same frames and timestamps as the originals;
  // the original files above remain the evidence.
  const mediaDir = path.join(here, "media");
  const playback = [];
  if (fs.existsSync(mediaDir)) {
    fs.mkdirSync(path.join(dist, "media"), { recursive: true });
    for (const f of fs.readdirSync(mediaDir).filter((f) => f.endsWith(".mp4"))) {
      fs.copyFileSync(path.join(mediaDir, f), path.join(dist, "media", f));
      playback.push({ path: "media/" + f, url: "media/" + encodeURIComponent(f), bytes: fs.statSync(path.join(mediaDir, f)).size, sha256: await sha256(path.join(mediaDir, f)) });
    }
  }
  // Optional derived exhibits (rendered locally with viewer/tools/render_exhibit.py).
  const exhibitsDir = path.join(here, "exhibits");
  const exhibits = [];
  if (fs.existsSync(exhibitsDir)) {
    fs.mkdirSync(path.join(dist, "exhibits"), { recursive: true });
    for (const f of fs.readdirSync(exhibitsDir).filter((f) => !f.startsWith("."))) {
      fs.copyFileSync(path.join(exhibitsDir, f), path.join(dist, "exhibits", f));
      exhibits.push({ path: "exhibits/" + f, url: "exhibits/" + encodeURIComponent(f), bytes: fs.statSync(path.join(exhibitsDir, f)).size, sha256: await sha256(path.join(exhibitsDir, f)) });
    }
  }

  // ---------- telemetry ----------
  const csvText = fs.readFileSync(path.join(repo, sync.telemetryFile), "utf8").replace(/^\uFEFF/, "");
  const rows = parseCsv(csvText).filter((r) => r.length > 2);
  const header = rows.shift();
  const anchorMs = Date.parse(sync.anchor.utc);
  const [ctxStart, ctxEnd] = sync.windows.context.map(Date.parse);
  const [drvStart, drvEnd] = sync.windows.drive.map(Date.parse);

  const signals = header.map((name, i) => {
    const hit = SHORT.find(([re]) => re.test(name));
    return { col: i, key: hit ? hit[1] : null, name: hit ? hit[2] : name, header: name, alert: name.startsWith("(Alert)") };
  });
  // Several columns share a header (e.g. two "Brake Pedal Application" columns):
  // keep each one, keyed by column number.
  const seenKeys = new Set();
  for (const s of signals) {
    if (!s.key) s.key = "c" + s.col;
    else if (seenKeys.has(s.key)) s.key = s.key + "_c" + s.col;
    seenKeys.add(s.key);
  }

  const used = new Map(); // col -> signal
  const events = []; // [msFromAnchor, col, raw]
  const lastBefore = new Map(); // col -> [ms, raw] last value before context window
  for (const r of rows) {
    const t = parseUtc(r[1]);
    if (Number.isNaN(t)) continue;
    for (let c = 2; c < r.length; c++) {
      const v = r[c].trim();
      if (!v) continue;
      const sig = signals[c];
      if (t >= ctxStart && t <= ctxEnd) {
        events.push([t - anchorMs, c, v]);
        used.set(c, sig);
      } else if (t >= drvStart && t <= drvEnd && DRIVE_SIGNALS.has(sig.key)) {
        events.push([t - anchorMs, c, v]);
        used.set(c, sig);
      } else if (t < ctxStart) {
        lastBefore.set(c, [t - anchorMs, v]);
      }
    }
  }
  // Seed each signal's value at the start of the context window with its last
  // recorded value before it (flagged so the viewer can label it).
  const seeds = [];
  for (const [c, [t, v]] of lastBefore) {
    if (t < drvStart - anchorMs) continue;
    seeds.push([t, c, v]);
    used.set(c, signals[c]);
  }
  const allEvents = [...seeds, ...events].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  // de-duplicate (a seed for a DRIVE signal is already in events)
  const dedup = [];
  const seen = new Set();
  for (const e of allEvents) {
    const k = e.join("|");
    if (!seen.has(k)) { seen.add(k); dedup.push(e); }
  }

  const sigList = [...used.values()].sort((a, b) => a.col - b.col).map((s) => {
    const vals = dedup.filter((e) => e[1] === s.col).map((e) => e[2]);
    const numeric = vals.length > 0 && vals.every((v) => numericOrNull(v) !== null);
    return { col: s.col, key: s.key, name: s.name, header: s.header, kind: s.alert ? "alert" : numeric ? "num" : "state" };
  });

  // ---------- key moments (found from the data, not typed in) ----------
  const byKey = Object.fromEntries(sigList.map((s) => [s.key, s]));
  const ev = (key) => dedup.filter((e) => byKey[key] && e[1] === byKey[key].col);
  const moments = [];
  const add = (label, e, note) => e && moments.push({ t: e[0], label, col: e[1], value: e[2], note: note || "" });
  const fsd = ev("fsd");
  add("Self-driving state changes to ACTIVE_FSD (start of FSD engagement)", fsd.find((e) => e[2].startsWith("ACTIVE_FSD")));
  const lastActive = [...fsd].reverse().find((e) => e[2].startsWith("ACTIVE_FSD") && e[0] < 0);
  if (lastActive) add("Self-driving state leaves ACTIVE_FSD (last change before impact)", fsd.find((e) => e[0] > lastActive[0]));
  for (const e of fsd) if (e[0] > -5000 && e[0] < 1000) add("Self-driving state change", e);
  const lastCruiseEnabled = [...ev("cruise")].reverse().find((e) => e[2].startsWith("CRS_STATE_ENABLED") && e[0] < 0);
  if (lastCruiseEnabled) add("Cruise / TACC leaves ENABLED", ev("cruise").find((e) => e[0] > lastCruiseEnabled[0]));
  add("Turn indicator (right) starts flashing again", ev("turnR").find((e) => e[0] > -6000 && e[2].startsWith("LIGHT_ON")));
  for (const s of sigList.filter((s) => s.kind === "alert")) {
    const first = dedup.find((e) => e[1] === s.col && e[0] > -10000 && e[0] < 2000);
    if (first && /pmm|secondaryCollision|aebFault|crashDetected/.test(first[2])) add("Alert: " + s.header.replace(/^\(Alert\)\s*/, ""), first);
  }
  const accel = ev("accel").filter((e) => e[0] > -5000 && e[0] < 2000);
  add("Accelerator pedal first recorded above 0% in final 5 s", accel.find((e) => Number(e[2]) > 0));
  const maxAccel = accel.reduce((m, e) => (!m || Number(e[2]) > Number(m[2]) ? e : m), null);
  add("Accelerator pedal reaches its maximum recorded value", maxAccel);
  add("Crash algorithm wake-up (Tesla's time of first detected impact)", ev("crashWake")[0]);
  add("Frontal collision detected (restraint control module)", ev("frontal").find((e) => e[2].includes("ACTIVE, 1")));
  for (const e of ev("deploy")) add("Restraint deployment type recorded", e);
  add("Brake pedal manual application recorded", ev("brakeManual").find((e) => e[0] > -5000 && e[2].startsWith("Driver_applying")));
  add("ABS brake event", ev("abs").find((e) => e[0] > -5000 && !e[2].startsWith("ABS_EVENT_NOT")));
  add("Gear changes to P", ev("gear").find((e) => e[0] > 0 && e[2].includes("_P")));
  add("Vehicle power state OFF", ev("power").find((e) => e[0] > 0 && e[2].includes("OFF")));
  moments.sort((a, b) => a.t - b.t);
  // remove duplicates by time+col
  const mKeys = new Set();
  const momentsOut = moments.filter((m) => { const k = m.t + "|" + m.col; if (mKeys.has(k)) return false; mKeys.add(k); return true; });

  const telemetry = {
    source: sync.telemetryFile,
    sourceSha256: manifest.find((m) => m.path === sync.telemetryFile).sha256,
    anchorUtc: sync.anchor.utc,
    windows: { context: [ctxStart - anchorMs, ctxEnd - anchorMs], drive: [drvStart - anchorMs, drvEnd - anchorMs] },
    note: "t = milliseconds relative to the anchor (crash algorithm wake-up). Values are copied verbatim from the CSV, which records a signal only when it is sampled or changes.",
    signals: sigList,
    events: dedup,
    moments: momentsOut,
  };
  fs.writeFileSync(path.join(dist, "data", "telemetry.json"), JSON.stringify(telemetry));
  fs.writeFileSync(path.join(dist, "data", "sync.json"), JSON.stringify(sync, null, 2));
  fs.writeFileSync(
    path.join(dist, "data", "manifest.json"),
    JSON.stringify({ generatedAt: new Date().toISOString(), evidence: manifest, playback, exhibits }, null, 2)
  );

  for (const f of fs.readdirSync(path.join(here, "src"))) fs.copyFileSync(path.join(here, "src", f), path.join(dist, f));

  console.log(`Built ${path.relative(repo, dist)}: ${manifest.length} evidence files, ${exhibits.length} exhibits, ${sigList.length} signals, ${dedup.length} telemetry events, ${momentsOut.length} key moments.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
