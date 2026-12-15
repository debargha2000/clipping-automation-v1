# Changelog

All notable changes to ClipSmith are documented in this file.

## [2.5.0] - 2026-12-10

### Added
- GPU-aware NVENC encoding: `selectNvencProfile` picks p2/p3/p4 presets from free VRAM, encoder utilization and active render load; capability probing verifies HQ tuning, lookahead and spatial/temporal AQA support on the installed encoder.
- Hardware probing now detects `scale_cuda` and shortens the cache TTL when a GPU name is present.

### Improved
- Framing/encoder resolution accepts a resource plan and render purpose (preview vs render), and can output decoded frames on the GPU when the pipeline supports it.
- `transcribe.py`, Hermes capabilities/preflight/probe/prompt/select, clip-preview and job-action routes, validators, render QA metrics, visual signal scoring, and job-detail UX updated; new unit tests for Hermes, the HTTP API and subtitles.

## [1.5.0] - 2026-12-08

### Added
- Chaptered scoring (`server/hermes/chapters.js`) with bounded chapter workers (`HERMES_CONCURRENCY`), plus `calibration.js` for heuristic weight tuning.
- Hermes capability detection (`capabilities.js`) and pipeline preflight classification (`preflight.js`).
- `scripts/analyze_framing.py` (PyAV/NumPy) for subject-framing analysis.
- File archival when clips are replaced, so re-scored jobs no longer leave orphan MP4/ASS/SRT files behind.

### Improved
- Job creation exposes `hermes_model` and `source_quality` (360/480/720/1080); weighted stage progress (ingest 15, transcribe 25, score 25, cut 5, edit 5, render 20, package 5) drives overall progress.
- New env options: `YTDLP_MAX_HEIGHT`, `CLIPSMITH_ENCODER`, `CLIPSMITH_RESOURCE_MODE`, render/framing/whisper/job concurrency, and `HERMES_MODE=fast`.

## [1.0.0] - 2026-12-05

### Added
- Initial ClipSmith release: ingest (upload or yt-dlp VOD download with continuity guard and resume), faster-whisper transcription with word timestamps, acoustic/visual signal profiling, Hermes-assisted peak-anchored scoring with heuristic weights, cut/edit with karaoke/bold/clean ASS+SRT, 9:16 dynamic crop rendering with NVENC auto-fallback and A/V plus silence/black/loudness QA, and SHA-256-verified media/package downloads with batch ZIP.
- React/Express single-server app with SQLite, a job queue, live progress, pause/resume, and a heuristic fallback when the Hermes CLI is absent.
- `README.md` and `docs/ARCHITECTURE.md`.

## [3.0.0] - 2026-12-16

### Added
- **Multi-Account Social Publishing & Batch Uploads (`/social`, `/publish`, `PublishMatrixPanel`):**
  - Encrypted AES-256-GCM token vault (`server/social/vault.js`, `CLIPSMITH_SOCIAL_KEY` or `%LOCALAPPDATA%\ClipSmith\social-vault.key`) with deduplicated token refreshes and secret redaction.
  - OAuth 2.0 PKCE onboarding (`server/social/oauth.js`, `oauth-providers.js`) for **YouTube Shorts**, **Meta** (**Facebook Reels** + **Instagram Business Reels** linked to a Facebook Page), and **TikTok Direct Post**.
  - S3/Cloudflare R2 SigV4 object staging (`server/social/upload.js`) with startup and 4-hour `ListObjectsV2` TTL cleanup (`pruneExpiredStagedObjects`, `CLIPSMITH_SOCIAL_S3_TTL_HOURS`).
  - Rolling-window and PT-midnight rate governor, priority-tiered fan-out scheduler, per-account caption/hashtag/spacing templates with duplicate-caption prevention, and `CLIPSMITH_SOCIAL_PRIVACY_LOCK` guard (`server/social/{scheduler,queue,templates}.js`).
  - Target delivery audit trail (`PublishAttemptModal`), crash recovery, pre-retry remote verification dedupe, and in-app **OAuth & .env Setup Checklist** (`SocialSetupGuide`) with copyable callback URLs.
  - Automated post-publish analytics sync (`syncPublishedTargetMetrics` + `POST /api/publish/sync-metrics` + **Sync stats** in `/publish`) polling views, likes, comments, and shares from YouTube, Instagram, and Facebook into `publish_metrics` (`source = 'api_sync'`) and updating `hermes_memory`.
- **Manual Horizontal Crop Focus & Render QA:**
  - Per-clip `framing_x` slider (`Left` / `Right` / `Auto`) in `ClipCard` (`src/components/jobs/ClipCard.tsx`) to override automatic speaker tracking cleanly on render/re-render.
  - Silence, black-frame, and loudness QA warnings (`render_check.qualityWarnings`) surfaced inline on clip cards (`render-qa-metrics.js`, `ClipCard.tsx`).
  - Live download byte progress + ETA formatting (`formatBytes`, `server/pipeline/progress.js`).
  - `--boundary-grid` search in `scripts/tune-weights.mjs` to sweep hotspot lead/tail window scaling alongside signal-channel multipliers.

### Improved
- `/media/jobs/...` routes now cache positive SHA-256 verification verdicts and reject/demote tampered outputs with HTTP `409` (`server/http/routes/system.js`).
- Unexpected pipeline worker failures and transcript payload commits extracted into dedicated cohesive modules (`server/pipeline/runner-errors.js`, `server/pipeline/transcript-commit.js`).
- `/setup` (`src/pages/Setup.tsx`) displays live Social Publishing & OAuth vault readiness alongside `.env.example` documentation for all social/S3 variables.
- Expanded unit, UI (headless Chrome), and end-to-end test suites across `tests/unit/social-*.test.js` and `tests/unit/{download-progress,manual-framing,media-preview-integrity,pipeline-recovery,watch-folder-stream,weight-tuning}.test.js`.

## [2.0.0] - 2026-12-08

- Modularized backend (`server/{db,hermes,pipeline,http,infra}`) and frontend (`src/{types,lib,hooks,components,pages}`) architecture with `<= 250`-line single-responsibility module bounds.
- Dynamic GPU (`h264_nvenc`, `scale_cuda`, batched CUDA Whisper) and multi-resource scaling.
- EPERM promotion recovery, DB-to-filesystem drift reconciliation, Hermes preflight classification, and empirical benchmark harness (`npm run benchmark`, `npm run tune-weights`, `npm run watch`).
