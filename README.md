# ClipSmith

Turn a local recording or a finished VOD URL into a batch of vertical
(1080x1920) Shorts clips — locally, with no paid transcription APIs.

Pipeline: **ingest** (local file upload or strict continuous non-HLS `yt-dlp` VOD download + YouTube `heatmap`/chapters, with continuity guard + local source/transcript cache reuse) → **transcribe & signal profiling** (FFmpeg 16 kHz WAV + multi-threaded faster-whisper word timestamps + NumPy 1 Hz acoustic dynamics + parallel FFmpeg `scdet` visual scene/motion analysis) → **score** (bounded-parallel chaptered peak-anchored selection via Hermes CLI `medium` reasoning default with multimodal hotspots & learned heuristic weights, skipping filler chapters in `all_best` mode) → **cut/edit** (setup→climax→payoff + word/sentence breath snapping, karaoke/bold/clean ASS+SRT captions, manual timeline trimming) → **render** (time-stratified Top-N upfront + on-demand 9:16 `dynamic_crop` / `blur_fit` / `center_crop` / `split_screen` H.264 MP4 with auto `h264_nvenc` GPU acceleration & A/V sync verification) → **package** (inline/source segment previews, per-clip MP4/SRT downloads, batch ZIP with manifest).

Approving/rejecting clips and submitting post-publish metrics trains the
heuristic memory weights in SQLite; re-scoring re-ranks clips with the
updated weights. Clip identity (and its feedback history) is preserved
across re-scores of the same window.

## Requirements

- **Node ≥ 22.5** (uses `node:sqlite`; Node 24 recommended)
- **FFmpeg + FFprobe** on PATH
- **yt-dlp** on PATH (or `YTDLP_BIN`) — only needed for URL jobs
- **Python ≥ 3.10 + `uv`** — `npm run dev` bootstraps `.venv` from
  `requirements.txt` automatically (pinned faster-whisper)
- **Hermes Agent CLI** on PATH (optional — without it, clip selection uses
  the local heuristic fallback and says so in the run log)
- A cached faster-whisper model (downloaded once on first use if missing;
  `WHISPER_MODEL=base` by default)

## Run it

```bash
npm install
cp .env.example .env   # optional — sensible local defaults exist
npm run dev            # API (port 3001 or next free) + Vite UI
```

Production:

```bash
npm run build
npm start              # serves dist/ + API from server/index.js
```

State lives in `data/` (`clipsmith.db`, `jobs/<id>/…`, `uploads/`). Running or paused jobs support **Play / Pause** directly from the Dashboard and Job page — pausing or shutting down your PC saves progress across restarts (`.part` downloads via `yt-dlp --continue`, audio extraction, `faster-whisper` partial shards, Hermes chapter checkpoints, and already-rendered clip MP4s) until you click **Play / Resume**. Never-started queued jobs resume automatically. Running or paused jobs can also be cancelled from the job page. See [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
for the modular server/frontend/test structure and enterprise coding standards.

## Tests

```bash
npm test          # unit tests (SQLite, scoring, subtitles, signals, HTTP security)
npm run test:ui   # headless Chrome DOM smoke test across all routes
npm run test:e2e  # Windows-only end-to-end (PowerShell speech synthesis)
npm run test:all  # runs unit, UI, and E2E suites
npm run lint
npx tsc -b
```

## Configuration

See `.env.example` for every knob. Highlights:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` / `HOST` | `3001` / `127.0.0.1` | API bind (dev launcher auto-picks a free port) |
| `CLIPSMITH_TOKEN` | per-run in dev | Required on mutating API calls when set; `npm run dev` generates one and hands it to both server and Vite. For `npm start`, set it before serving — the server injects it into the served page, no rebuild needed |
| `CLIPSMITH_MAX_UPLOAD_BYTES` | 4 GiB | Upload size cap |
| `CLIPSMITH_DATA_DIR` | `./data` | DB + media storage |
| `WHISPER_MODEL` / `WHISPER_BEAM_SIZE` | `base` / `1` | faster-whisper settings |
| `HERMES_MODEL` / `HERMES_PROVIDER` / `HERMES_REASONING` | CLI defaults / `medium` | Hermes model, provider & dynamically matched reasoning level (`none`..`ultra`) |
| `HERMES_MODE` / `HERMES_CONCURRENCY` | `cli` / `4` | Selection mode (`cli` or `fast` local multimodal) & concurrent chapter workers (`1`–`12`) |
| `CLIPSMITH_ENCODER` / `CLIPSMITH_RESOURCE_MODE` | `auto` / `auto` | Auto `h264_nvenc`/`amf`/`libx264` & live CPU+GPU+RAM concurrency scaling (`auto`/`max`/`balanced`/`eco`) |
| `YTDLP_MAX_HEIGHT` / `npm run setup:cuda` | `1080` / opt-in | Max VOD download height (`360`/`480`/`720`/`1080`) and optional RTX CUDA wheels for faster `faster-whisper` |
| `HERMES_VISION` | `0` | Set `1` to attach 3×2 keyframe contact sheets via `--image` |
| `*_IDLE_TIMEOUT_MS` / `HERMES_TIMEOUT_MS` | `0` (disabled) | Optional subprocess idle/total timeouts (unset/0 = no timeouts) |
| `YTDLP_MAX_FILESIZE_MB` | unset | Optional download cap (a free-disk precheck always runs) |
| `FFMPEG_BIN` / `FFPROBE_BIN` / `YTDLP_BIN` / `PYTHON_BIN` / `HERMES_BIN` | auto-detected | Binary overrides |

## Security model

Local-first: the server binds `127.0.0.1` by default, rejects non-local
`Origin`/`Host` on API/media routes (anti-CSRF / DNS-rebinding), supports
the token above for mutating calls, confines uploads and file-job source
paths to ClipSmith-managed directories, and validates all job/clip/
feedback inputs server-side. There is no user/multi-tenant auth — don't
expose this beyond your own machine without putting it behind your own
authenticated proxy (set `HOST` accordingly and keep `CLIPSMITH_TOKEN` on).

## Troubleshooting

- **Whisper stage fails with ModuleNotFound** — delete `.venv` and rerun
  `npm run dev` (it reinstalls from `requirements.txt`), or check
  `/setup` diagnostics.
- **Hermes shows "fallback"** — run `hermes status`; the app degrades to
  the local heuristic scorer and records the reason per run.
- **yt-dlp download fails** — update yt-dlp (`yt-dlp -U`); YouTube
  extraction periodically requires a JS runtime (`--js-runtimes deno`).
- **"No speech detected"** — the source has no spoken dialogue; ClipSmith
  needs speech for selection and caption sync.
- **Disk growing** — each job keeps its source video and rendered clips
  in `data/jobs/<id>/`; deleting a job removes them (including its
  uploaded source file).
