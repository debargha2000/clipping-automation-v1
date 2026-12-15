# Changelog

All notable changes to ClipSmith are documented in this file.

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
