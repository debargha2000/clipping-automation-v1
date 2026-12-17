# Changelog

All notable changes to ClipSmith are documented in this file.

## [3.5.0] - 2026-12-18

### Added — Agent Platform, AI Media Intelligence & Enterprise Growth
- **Native MCP Server, CLI, & OpenAPI/SDK Tooling:**
  - Streamable HTTP (`/mcp`) and STDIO (`scripts/mcp-stdio.mjs` / `npm run mcp`) Model Context Protocol server (`server/mcp/`) with scoped tokens (`CLIPSMITH_TOKENS`) and RFC 7591 + PKCE OAuth 2.1 registration (`server/mcp/oauth21.js`).
  - Headless automation CLI (`scripts/cli.mjs` / `npm run cli`), OpenAPI 3.1 generator (`npm run openapi` → `docs/openapi.json`), and zero-dependency TypeScript/Python SDK builder (`npm run openapi:sdk`).
  - Watched creator channel feeds (`server/infra/watch-channels.js`, `WatchedChannels.tsx`), HMAC-SHA256 webhooks with dead-letter retries (`server/infra/webhooks.js`), local ESM & WebAssembly plugin sandbox (`server/plugins/`), Prometheus `/metrics`, OTLP trace span ring (`/api/traces`), SSE `/api/events`, and PWA web push (`public/{manifest.webmanifest,sw.js}`, `server/social/push.js`).
- **Speaker-Aware Framing, Studio Compositing & Multilingual Dubbing:**
  - Acoustic multi-speaker diarization (`scripts/diarize.py`, `server/pipeline/diarize.js`), PyAV/NumPy + YuNet ONNX face tracking (`scripts/{yunet_detector,speaker_tracks,speaker_crops,analyze_speaker_framing}.py`, `face_detection_yunet_2023mar.onnx`), 2/3/4-speaker vertical split layouts (`framing-split.js`), animated caption compositing (`scripts/render-hyperframes.mjs`, `8` caption styles including `animated`), perceptual-hash deduplication (`perceptual-hash*.js`, `CLIPSMITH_PHASH_DEDUPE`), and sports heuristic detector (`scripts/sports-detect.py`, `server/pipeline/sports.js`).
  - Creative Studio (`ClipStudioModal.tsx`, `DubbingPanel.tsx`): custom Brand Kits (`.ttf`/`.otf` fonts, logo overlays, intro/outro stitching), B-roll library with CLIP semantic matching (`clip_embed.py`, `broll*.js`, `media-compose.js`), AI voice-over (`voiceover.js`, `scripts/tts.py`), and multilingual dubbing + lip-sync (`translate.js`, `tts.js`, `lipsync.js`, `scripts/lipsync.py`).
- **Hermes Evolution & 8-Platform Social Expansion:**
  - Swiss-bracket pairwise reranking (`server/hermes/rerank.js`), episodic timeline chapters (`episodic.js`), creator profile extraction (`creator-profile.js`, `CreatorProfilePanel.tsx`), A/B calibration experiments, benchmark leaderboard, and anonymized weight sharing (`ab-leaderboard.js`, `HermesAbLeaderboardPanel.tsx`).
  - Expanded publishing connectors to **8 platforms** by adding **LinkedIn**, **Threads**, **Bluesky**, and **X** alongside YouTube Shorts, Instagram Reels, Facebook Reels, and TikTok, plus responsive multi-viewport layout refinements (`PublishMobileList.tsx`, `useSwipeGesture.ts`).
  - Optional multi-user team workspaces, RBAC roles, clip review comments, audit logs, compliance exports, OIDC/SAML SSO (`server/infra/{auth,sso}.js`, `TeamLibrary.tsx`, `TeamSettings.tsx`), and `Dockerfile` + Kubernetes/Helm manifests (`deploy/`).

### Changed & Cleaned Up
- **Lightweight Runtime:** Standardized face detection on `opencv-python-headless` + `face_detection_yunet_2023mar.onnx` (no Rust/Tauri, `nemo_toolkit`, or `ultralytics` bloat), keeping `server/`, `src/`, and `scripts/` modules strictly at `<= 250` lines and `0` production npm vulnerabilities.
- **Surgical Dead-Code Removal & CI Fix:** Removed dead/unwired helpers, `src/lib/api-generated.ts`, `scripts/fetch-hyperframes.mjs`, `scripts/dub.py`, redundant `export` modifiers, and unused REST endpoints (`GET /api/hermes/snapshots`, `GET /api/hermes/trends`, `GET /api/broll/stock`, `GET /api/auth/me`, `POST /api/auth/logout`); split cross-platform `py_compile` steps cleanly in `.github/workflows/ci.yml` and synced `docs/` & `GETTING_STARTED.md`.

## [3.1.0] - 2026-12-16

### Added & Hardened (Reliability Roadmap Phases 1–4)
- **Phase 1 — Recovery, Provenance & Render Transparency:**
  - `jobs.whisper_model` and `jobs.whisper_beam_size` provenance checks (`findReusableSourceJob`, `source-cache.js`, `transcribe.js`) preventing stale transcript reuse across model changes.
  - Paused/active job checkpoint protection in `pruneStaleTempFiles` and resilient `downloadVodWithRecovery` (`ingest-download.js`) handling format mismatches + network stalls with `.part` preservation.
  - Instagram `media_publish` ambiguous-outcome container reconciliation (`meta-instagram.js`, `social/queue.js`).
  - Hermes `hermes_weight_snapshots` automatic pre-update backups + `/api/hermes/rollback`, `source_kind` separation (`editorial` vs `platform_metrics`), and account-cohort median view normalization (`memory.js`).
  - Per-clip encoder telemetry (`encoderUsed`) and GPU → CPU fallback warnings surfaced in `render_check` and `ClipCard`.
- **Phase 2 — Approval Safety, Quota Provenance & Diagnostics:**
  - `clip_revision_hash` approval binding on `publish_targets` (`APPROVAL_STALE` pause guard on clip edits/rejection), persistent global banner when `CLIPSMITH_SOCIAL_PRIVACY_LOCK=0`, OAuth reconnect overwrite confirmation, and quota provenance labels in `/social`.
  - Redacted JSON diagnostics downloads (`/api/diagnostics`, `/api/jobs/:id/diagnostics`), post-probe resolved-URL SSRF validation (`assertPublicSourceUrl`) in `downloadVodWithRecovery`, `npm run audit`, and rotated multi-audio render edge-case test coverage.
- **Phase 3 — Custom Vocabulary, Language Hint & Diversity:**
  - Per-job `vocabulary_prompt` (`initial_prompt`) and `source_language` support from `/new` UI through `scripts/transcribe.py` + provenance cache keys.
  - Token-Jaccard near-duplicate topic suppression in `dedupeRankedWindows` and preset/language benchmark grouping (`summarizeScoringByGroup`).
- **Phase 4 — Cross-Platform Testing & CI:**
  - Cross-platform speech synthesis fallback (`win32` SAPI / `darwin` `say` / Linux `espeak-ng`) in `tests/helpers/media-fixture.js`.
  - Isolated child `SIGKILL` crash-injection recovery test (`phase234-hardening.test.js`), GitHub Actions CI workflow (`.github/workflows/ci.yml`), and `docs/RELEASE_CHECKLIST.md`.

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
