# Collision review viewer

A static web page that plays the 5 August 2026 camera recordings in sync with the vehicle telemetry, for the legal team.

- **Synced player:** all six cameras, frame stepping, 0.1×–1× speed, live telemetry readout (speed, self-driving state, cruise, driver monitoring, pedals, steering, turn signals, gear).
- **Animated timeline:** speed, accelerator, brake pressure and steering charts plus state lanes, with a playhead that follows the video. Click or drag to scrub. Three zoom levels: the video span, ±1 minute, and the whole drive.
- **Key moments and full event log:** every CSV record around the collision, clickable to jump the video there.
- **Source files:** unmodified copies of the crash-relevant files with SHA-256 hashes.
- **Exhibit video:** `exhibits/collision-exhibit-front-camera-telemetry.mp4`, the front camera with a telemetry panel, then a quarter-speed replay of the final 5 seconds. Derived, not original evidence.

## How the clocks are aligned

The MP4 files have no embedded timestamps, so the impact is used as the common reference:

| | Value |
|---|---|
| Video | `Main.mp4` frame at 17.667 s is the first showing contact with the vehicle ahead |
| Telemetry | Crash Algorithm Wake-Up at 2026-08-05 16:33:22.340 UTC (Tesla's own "time of first detected impact") |
| Mapping | `Main.mp4` time *t* = 16:33:04.673 UTC + *t* |
| Uncertainty | about ±0.1 s |

The other five cameras end at the same moment as `Main.mp4`, so each is offset by the difference in clip length. The impact shows up within 0.03 s of the expected time on the Fisheye, LeftPillar and RightRepeater clips. Every value is in `sync.json`.

## Build and run locally

```bash
node viewer/build.mjs                  # writes viewer/dist (needs Node 18+, no npm install)
npx http-server viewer/dist -p 8080    # any static server that supports range requests
python3 viewer/tools/render_exhibit.py # optional: re-render the exhibit (needs ffmpeg + Pillow)
```

The build only reads the original files. It copies them byte for byte into `dist/evidence/` and fails if any copy's SHA-256 differs from the original.

## Deploy to Vercel

`vercel.json` at the repo root sets the build command and output folder. From the repo root:

```bash
vercel deploy          # preview
vercel deploy --prod   # production
```

Before sharing a link, turn on **Deployment Protection** in the Vercel project (Settings → Deployment Protection). Vercel Authentication or Password Protection keeps the footage limited to the people you invite. The page also sends `noindex` headers, but those only keep search engines out. They don't stop anyone who has the link.

`.vercelignore` keeps the account, payment, message, invoice and service-history folders off Vercel when you deploy from the CLI.
