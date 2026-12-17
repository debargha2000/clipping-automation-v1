# ClipSmith

Turn a local recording or a finished VOD URL into a batch of vertical
(1080x1920) Shorts clips — locally, with no paid transcription APIs.

> **New here?** Read **[GETTING_STARTED.md](GETTING_STARTED.md)** for a plain-English, step-by-step walkthrough of setting up ClipSmith on your own PC, connecting all 8 social platforms, and enabling optional Studio & automation add-ons.

Pipeline: **ingest** (local file upload or strict continuous non-HLS `yt-dlp` VOD download + YouTube `heatmap`/chapters, live byte progress, continuity guard + optional parallel audio/Whisper overlap + local source/transcript cache reuse) → **transcribe & signal profiling** (FFmpeg 16 kHz WAV + multi-threaded faster-whisper word timestamps + multi-speaker diarization + NumPy 1 Hz acoustic dynamics + parallel FFmpeg `scdet` visual scene/motion analysis) → **score** (bounded-parallel chaptered peak-anchored or episodic selection via Hermes CLI `medium` reasoning default with multimodal hotspots, pairwise reranking & learned heuristic weights, skipping filler chapters in `all_best` mode) → **cut/edit** (setup→climax→payoff + word/sentence breath snapping, 8 ASS caption styles + SRT, Brand Kits, B-roll overlays, AI voice-over, multilingual dubbing & optional lip-sync, manual timeline trimming & horizontal crop focus) → **render** (time-stratified Top-N upfront + on-demand 9:16 `dynamic_crop` / `blur_fit` / `center_crop` / `split_screen` / `speaker_aware` H.264 MP4 with auto `h264_nvenc` GPU acceleration, YuNet/PyAV tracking, persistent framing cache, A/V sync verification, silence/black/loudness QA warnings) → **package & publish** (SHA-256 verified `/media` streaming, per-clip MP4/SRT downloads, batch ZIP with manifest, and multi-account OAuth batch publishing to YouTube Shorts, Instagram Reels, Facebook Reels, TikTok, LinkedIn, Threads, Bluesky, and X).

Approving/rejecting clips, editing trims/horizontal framing, and syncing or entering
post-publish metrics trains the heuristic memory weights in SQLite; re-scoring
re-ranks clips with the updated weights. Clip identity (and its feedback history)
is preserved across re-scores of the same window. See [CHANGELOG.md](CHANGELOG.md)
for release history (`v3.5`).

## Requirements

- **Node ≥ 22.5** (uses `node:sqlite`; Node 24 recommended)
- **FFmpeg + FFprobe** on PATH
- **yt-dlp** on PATH (or `YTDLP_BIN`) — only needed for URL jobs
- **Python ≥ 3.10 + `uv`** — `npm run dev` bootstraps `.venv` from
  `requirements.txt` automatically (`faster-whisper`, `numpy`, and `opencv-python-headless` with bundled YuNet ONNX)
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

## Social publishing

Connect platforms once, then publish clips from any job without manual exports.

- **Connect**: Social Accounts page → OAuth / app credentials for YouTube, Facebook Pages, Instagram Reels, TikTok, LinkedIn, Threads, Bluesky (app password), and X. Credentials are encrypted in a local AES-256-GCM vault; the master key lives outside the data directory or in `CLIPSMITH_SOCIAL_KEY` (with HKDF per-user isolation when `CLIPSMITH_MULTI_USER=1`).
- **Plan**: Job detail → Publish matrix — pick clips and accounts, set per-account templates (caption/title/hashtags/privacy/cover), choose schedule times, and preview the plan before queuing.
- **Publish**: the background scheduler drains due targets, stages media to S3/R2 (required for Instagram Reels, optional for Facebook/TikTok pull), respects per-account and platform caps, records every attempt, and pulls metrics back when available.
- **Safety**: `CLIPSMITH_SOCIAL_PRIVACY_LOCK=1` forces private/unlisted/UNPUBLISHED/SELF_ONLY uploads until you disable it. App-level caps default well below platform limits (YouTube 90 uploads/day and 9,000 units, Instagram 40 posts/300 containers, Facebook 25 Reels, TikTok 12 posts at 5 RPM).
- **Limits**: Single-user zero-login mode is the default (`CLIPSMITH_MULTI_USER=0`); set `CLIPSMITH_MULTI_USER=1` to enable multi-user RBAC (`owner`/`editor`/`publisher`/`viewer`), OIDC/SAML SSO, audit logs, and per-user data/vault isolation. The publishing queue needs the server running (`CLIPSMITH_SOCIAL_ENABLED=1`). See `.env.example` for every key.

## Tests

```bash
npm test          # unit tests (SQLite, scoring, subtitles, signals, HTTP security)
npm run test:ui   # headless Chrome DOM smoke test across all routes
npm run test:e2e  # cross-platform speech synthesis + full pipeline (Windows SAPI / macOS say / Linux espeak-ng)
npm run test:all  # runs unit, UI, and E2E suites
npm run lint
npm run audit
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
SSRF/source rules apply.

## Multi-Account Social Publishing (`/social` & `/publish`)

ClipSmith v3.5 includes an automated batch publisher for distributing rendered clips across connected creator accounts:

- **Supported platforms (8):** **YouTube Shorts** (`youtube.upload`, `youtube.readonly`), **Instagram Reels** (Instagram Professional account linked to a Facebook Page, requires public HTTPS S3/R2 staging), **Facebook Reels** (Pages), **TikTok Direct Post** (`FILE_UPLOAD` chunked transfer or `PULL_FROM_URL`), **LinkedIn**, **Threads** (requires public HTTPS S3/R2 staging), **Bluesky** (app password), and **X**.
- **Encrypted Credential Vault:** OAuth 2.0 PKCE tokens are encrypted with AES-256-GCM (`CLIPSMITH_SOCIAL_KEY` or `%LOCALAPPDATA%\ClipSmith\social-vault.key` on Windows), refreshed with in-flight deduplication, and redacted from error logs and API responses.
- **In-App OAuth Checklist & Fan-Out Matrix:** `/social` displays per-platform credential status, exact copyable callback URLs, quota meters, and per-account caption/hashtag/spacing templates (enforcing distinct normalized captions per clip across accounts). `/jobs/:id` provides a clip-by-account **Publish Matrix** with dry-run scheduling before queueing.
- **Safety Lock & Rate Governance:** `CLIPSMITH_SOCIAL_ENABLED=1` activates the queue dispatcher; `CLIPSMITH_SOCIAL_PRIVACY_LOCK=1` (default) clamps uploads to `private` / `unlisted` / `UNPUBLISHED` / `SELF_ONLY` until explicitly set to `0` (triggering a persistent warning banner across pages). Every queued target binds `clip_revision_hash` so rejected or edited clips pause as `APPROVAL_STALE`, distinguishes configured safety caps from live provider probes in `/social`, verifies remote container state before retrying IG publishes, and enforces 24h/PT-midnight spacing + 4-hour S3/R2 TTL pruning (`CLIPSMITH_SOCIAL_S3_TTL_HOURS`).
- **Diagnostics & Release Gate:** `/setup` and `/jobs/:id` offer one-click redacted JSON diagnostic exports (`/api/diagnostics`, `/api/jobs/:id/diagnostics`); see [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) before unlocking public publishing.
- **Post-Publish Analytics Sync:** Click **Sync stats** in `/publish` (or wait for the 4-hour periodic sync / enter metrics manually in the target inspector) to pull views, likes, comments, and shares from YouTube, Instagram, and Facebook into `publish_metrics` (`source = 'api_sync'`) and feed them back into `hermes_memory`. *(TikTok remains manual unless `video.list` scope is added and approved.)*

Single-user zero-login mode is the default; enable `CLIPSMITH_MULTI_USER=1` (plus `CLIPSMITH_OIDC_*` / `CLIPSMITH_SAML_*`) for multi-user workspaces, RBAC roles, audit logs, and per-user HKDF/directory isolation. Native automation interfaces include the built-in MCP server (`/mcp` with Bearer scopes or OAuth 2.1 DCR+PKCE + `scripts/mcp-stdio.mjs`), headless CLI (`clipsmith` / `scripts/cli.mjs`), event webhooks, local/WASM plugins, Prometheus `/metrics`, and OTLP traces (`/api/traces`). See [docs/API.md](docs/API.md), [docs/PLUGINS.md](docs/PLUGINS.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and [CONTRIBUTING.md](CONTRIBUTING.md).

A small labeled corpus ships under `benchmarks/` (regenerate with
`npm run corpus`; Windows speech synthesis + FFmpeg degradations for
transcription, hand-authored golden windows for scoring — synthetic
labels by construction, see `benchmarks/manifest.json`):

```bash
npm run benchmark -- --only transcription-cases --cases-dir benchmarks/transcription
npm run benchmark -- --only scoring-cases --cases-dir benchmarks/scoring
npm run tune-weights   # print-only grid search over signal-channel multipliers & --boundary-grid window scales; never writes production weights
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
| `CLIPSMITH_SOCIAL_ENABLED` / `CLIPSMITH_SOCIAL_PRIVACY_LOCK` | `0` / `1` (`1` / `1` in `.env.example`) | Enable queue scheduler and enforce private/unlisted/unpublished safety lock until `0` |
| `CLIPSMITH_SOCIAL_KEY` / `CLIPSMITH_SOCIAL_KEY_FILE` | auto keyfile | Optional 64-hex / base64 32-byte AES-256-GCM vault key (`%LOCALAPPDATA%\ClipSmith\social-vault.key` default) |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | unset | Google OAuth Web App credentials + `YOUTUBE_DAILY_UPLOAD_CAP` (`90`) / `YOUTUBE_DAILY_UNIT_CAP` (`9000`) |
| `META_APP_ID` / `META_APP_SECRET` | unset | Meta app credentials for FB + linked IG Business Reels (`IG_DAILY_POST_CAP=40`, `FB_DAILY_REEL_CAP=25`) |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` / `TIKTOK_TRANSFER_MODE` | unset / `FILE_UPLOAD` | TikTok Direct Post OAuth credentials (`TIKTOK_DAILY_POST_CAP=12`, `TIKTOK_RPM_CAP=5`) |
| `CLIPSMITH_S3_*` / `CLIPSMITH_SOCIAL_S3_TTL_HOURS` | unset / `12` | Public HTTPS S3/R2 bucket (`ENDPOINT`, `REGION`, `BUCKET`, `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `PUBLIC_BASE_URL`) + orphan TTL sweep hours |

## Security model

Local-first: the server binds `127.0.0.1` by default, rejects non-local
`Origin`/`Host` on API/media routes (anti-CSRF / DNS-rebinding), supports
the token above for mutating calls, confines uploads and file-job source
paths to ClipSmith-managed directories, blocks VOD URLs that resolve to
private/loopback/reserved IPs by default (set
`CLIPSMITH_ALLOW_PRIVATE_URLS=1` only for trusted LAN sources; note
`yt-dlp` re-resolves hostnames and follows redirects internally, so this
is a mitigation, not a complete SSRF boundary), and validates all
job/clip/feedback inputs server-side. Single-user zero-login mode is the default
(`CLIPSMITH_MULTI_USER=0`); set `CLIPSMITH_MULTI_USER=1` for workspace RBAC,
sessions, audit logs, and OIDC/SAML SSO, and don't expose this beyond your own
machine without putting it behind an authenticated proxy or setting
`CLIPSMITH_TOKEN` / `CLIPSMITH_TOKENS`.

## Backup & restore

```bash
npm run backup -- --out ../clipsmith-backups/2026-01-01   # consistent SQLite snapshot (VACUUM INTO) + data/jobs + data/uploads
npm run restore -- ../clipsmith-backups/2026-01-01        # dry-run validation only
npm run restore -- ../clipsmith-backups/2026-01-01 --force  # stop the server first; current data is moved aside to data.pre-restore-<timestamp>
```

Backups exclude the regenerable `.ytdlp-cache`. The forced restore stages the backup,
runs `PRAGMA integrity_check`, swaps it into `CLIPSMITH_DATA_DIR`, and preserves the
previous data directory next to it for manual rollback. Rendered clips carry a stored SHA-256 (`render_checksum`); downloads,
`/media` streaming, and batch ZIPs verify it before serving, and startup
demotes rendered clips that fail probe/checksum re-verification. If you
connect social accounts, back up `%LOCALAPPDATA%\ClipSmith\social-vault.key`
(or store `CLIPSMITH_SOCIAL_KEY` safely outside git) alongside your DB snapshot
so encrypted tokens remain decryptable on another machine.

## Troubleshooting

- **Social Connect buttons show `setup env`** — add your platform client ID/secret pairs to `.env`, set `PORT=3001` so callback URLs match `http://127.0.0.1:3001/api/social/accounts/<platform>/callback`, and restart `npm run dev` (check `/social` → *OAuth & .env Setup Checklist* to copy exact callback URLs).
- **Instagram OAuth finds no accounts** — Instagram Graph publishing requires an Instagram Professional (Business/Creator) account linked to a Facebook Page you manage, plus public HTTPS `CLIPSMITH_S3_*` staging.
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
