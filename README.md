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

Empirical quality baselines (opt-in, not part of CI):

```bash
npm run benchmark                                             # transcription WER/CER + scoring precision/recall + render QA
npm run benchmark -- --only scoring,render                  # skip the Windows speech-synthesis transcription section
npm run benchmark -- --only transcription --out bench.json  # persist machine-readable results
npm run benchmark -- --only transcription-cases --cases-dir ./bench-cases  # real audio + sibling .txt references
```

For `transcription-cases`, place audio files (`<name>.wav/.mp3/.m4a/.mp4`)
next to same-stem reference transcripts (`<name>.txt`) in the cases
directory; each case reports WER/CER, word-timing quality, and realtime
factor, plus aggregate means.

For `scoring-cases`, place `<name>.json` files in the cases directory
with `durationSec`, `segments`, `audioTimeline`, `visualTimeline`,
optional `heatmap`/`preset`/`targetCount`, and `goldenWindows`
(`[{start_sec, end_sec}]`); each case reports hotspot peak errors and
IoU precision/recall/F1 plus boundary errors, with aggregate means.
Invalid or unmeasurable cases are reported per file without aborting
the run.

`--only calibration` measures score calibration from your own review
history: latest approve/reject label per clip vs clip score, overall
and per preset, with expected calibration error. It reads
`CLIPSMITH_DATA_DIR` read-only and skips cleanly when no labeled
feedback exists yet. Add `--job <job-id>` to also compare current vs
calibrated scoring (score spread, timeline-bucket coverage, approved
top-half rate) for one job's clips.

Human-recorded corpora drop in unchanged via `--cases-dir` — see
`benchmarks/README.md` for layouts, manifest/provenance schema
(`source: "human"`, language, conditions such as `noisy`, `accented`,
`overlapping`, `multilingual`), and recording guidance. Validate any
corpus (synthetic or human) with `npm run validate-corpus`.

**Watch folder (opt-in scheduling):** point a directory at the local
server and finished recordings are submitted automatically once their
size/mtime stabilize:

```bash
npm run watch -- ./recordings --dry-run          # preview submissions
npm run watch -- ./recordings                    # submit + move to ./recordings/processed/
npm run watch -- ./recordings --once --dry-run   # single aged-file scan
```

Requires the ClipSmith server running; set `CLIPSMITH_TOKEN` in the
environment when the server enforces a mutating token. Uploads go
through the normal `/api/upload` + `/api/jobs` path, so quotas and
SSRF/source rules apply. Automated publishing is included: connect accounts through OAuth, build a
clip-to-account fan-out matrix, schedule posts, and track per-target status,
retries and metrics. Multi-user accounts and per-user data isolation are
**not** implemented — those need explicit product decisions rather than defaults.

A small labeled corpus ships under `benchmarks/` (regenerate with
`npm run corpus`; Windows speech synthesis + FFmpeg degradations for
transcription, hand-authored golden windows for scoring — synthetic
labels by construction, see `benchmarks/manifest.json`):

```bash
npm run benchmark -- --only transcription-cases --cases-dir benchmarks/transcription
npm run benchmark -- --only scoring-cases --cases-dir benchmarks/scoring
npm run tune-weights   # print-only grid search over signal-channel multipliers; never writes production weights
```

Current synthetic baselines: transcription WER/CER 0.0 across clean
and degraded (noise/tempo/lowpass) cases; scoring mean
precision/recall/F1 0.56/0.67/0.60 across the three corpus cases, with
the weight grid tying at baseline (no change applied).

The benchmark uses synthetic fixtures (Windows speech synthesis, crafted
multimodal timelines, generated FFmpeg sources), so results measure the
pipeline against known references on clean inputs — not real-world
accuracy on noisy, accented, overlapping, or multilingual speech.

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
paths to ClipSmith-managed directories, blocks VOD URLs that resolve to
private/loopback/reserved IPs by default (set
`CLIPSMITH_ALLOW_PRIVATE_URLS=1` only for trusted LAN sources; note
`yt-dlp` re-resolves hostnames and follows redirects internally, so this
is a mitigation, not a complete SSRF boundary), and validates all
job/clip/feedback inputs server-side. There is no user/multi-tenant
auth — don't expose this beyond your own machine without putting it
behind your own authenticated proxy (set `HOST` accordingly and keep
`CLIPSMITH_TOKEN` on).

## Backup & restore

```bash
npm run backup -- --out ../clipsmith-backups/2026-01-01   # consistent SQLite snapshot (VACUUM INTO) + data/jobs + data/uploads
npm run restore -- ../clipsmith-backups/2026-01-01        # dry-run validation only
npm run restore -- ../clipsmith-backups/2026-01-01 --force  # stop the server first; current data is moved aside to data.pre-restore-<timestamp>
```

Backups exclude the regenerable `.ytdlp-cache`. The forced restore stages the backup,
runs `PRAGMA integrity_check`, swaps it into `CLIPSMITH_DATA_DIR`, and preserves the
previous data directory next to it for manual rollback. Rendered clips carry a stored
SHA-256 (`render_checksum`); downloads and batch ZIPs verify it before serving, and
startup demotes rendered clips that fail probe/checksum re-verification.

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
  uploaded source file). Optionally set `CLIPSMITH_MAX_DATA_BYTES` to
  reject new jobs/uploads over a total data quota, and
  `CLIPSMITH_ARCHIVE_RETENTION_DAYS` / `CLIPSMITH_TEMP_RETENTION_HOURS`
  to prune `.archive` dirs and stale temp files at startup (both
  disabled by default).

## License

MIT — see [LICENSE](LICENSE).
