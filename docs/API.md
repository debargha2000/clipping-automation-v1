# ClipSmith HTTP & MCP API Reference

Base URL (default): `http://127.0.0.1:3001`

## Authentication & Security
- Static scoped tokens via `CLIPSMITH_TOKENS="tok_mcp:mcp,tok_ops:write|social"` (`Authorization: Bearer <token>` or `X-ClipSmith-Token`).
- Optional strict read gating via `CLIPSMITH_AUTH_READ_ROUTES=1`.
- Dynamic OAuth 2.1 tokens via RFC 7591 registration (`POST /oauth/register`) for `/mcp`.
- Multi-user cookie sessions & RBAC (`owner`, `editor`, `publisher`, `viewer`) via `CLIPSMITH_MULTI_USER=1`.

## Core Pipeline Routes
- `GET /api/health` — binaries, Hermes probe status, GPU/Whisper capabilities, DB counts
- `POST /api/upload` — binary octet-stream upload (`X-Filename`) with extension & magic-byte validation
- `GET /api/jobs` · `POST /api/jobs` · `GET /api/jobs/:id` · `DELETE /api/jobs/:id` (optional `?workspace_id=`)
- `POST /api/jobs/:id/retry` · `/pause` · `/resume` · `/cancel` · `/more-clips` · `/re-score`
- `GET /api/jobs/:id/batch?scope=all|approved` — integrity-verified ZIP export + `manifest.json` + `.srt`
- `GET /api/clips?job_id=...&speaker=...` · `PUT /api/clips` · `POST /api/clips/:id/render` · `GET /api/clips/:id/download` · `GET /api/clips/:id/subtitles`
- `POST /api/clips/:id/dub` (`{ target_language, dual_audio? }`)
- `PUT /api/jobs/:id/transcript/:segmentId` — caption correction with re-render archive invalidation

## Studio (Brand Kits, B-Roll, Voice-Over & Lip-Sync)
- `GET/POST/DELETE /api/brand-kits` · `POST /api/brand-kits/:id/upload?kind=logo|font|intro|outro` · `PATCH /api/jobs/:id/brand-kit`
- `GET /api/broll?q=...&semantic=1` · `POST /api/broll`
- `GET/POST /api/clips/:id/overlays` · `POST /api/clips/:id/overlays/auto` · `DELETE /api/clips/:id/overlays/:overlayId`
- `GET/POST/DELETE /api/clips/:id/voiceover` (`{ script_text?, language?, voice?, duck_db?, lipsync? }`)
- `POST /api/cloud/burst` — optional HTTP cloud-render burst dispatch

## Social Publishing (8 Platforms)
Platforms: `youtube`, `instagram`, `facebook`, `tiktok`, `linkedin`, `threads`, `bluesky`, `x`.
- `GET /api/social/accounts` · `POST /api/social/accounts/:platform/connect` · `POST /api/social/accounts/bluesky/connect`
- `PUT /api/social/accounts/:id/template` · `POST /api/social/accounts/:id/pause` · `DELETE /api/social/accounts/:id`
- `POST /api/jobs/:id/publish-plan` · `POST /api/jobs/:id/publish` · `GET /api/publish/targets`
- `POST /api/publish/targets/:id/retry` · `/cancel` · `/sync-metrics` · `POST /api/social/pause`

## Hermes Intelligence & Calibration
- `GET /api/hermes` · `POST /api/hermes/rollback`
- `GET/POST /api/hermes/experiments` · `GET/POST /api/hermes/leaderboard`
- `GET /api/hermes/weights/export` · `POST /api/hermes/weights/import`
- `GET /api/hermes/creator-profiles` · `PUT /api/hermes/creator-profiles/:key`

## Observability, Webhooks, Plugins, SSO & Push
- `GET /metrics` (Prometheus v0.0.4) · `GET /api/traces` (OTLP JSON spans) · `GET /api/events` (SSE / `?mode=json`)
- `GET/POST /api/webhooks` · `POST /api/webhooks/:id/test` · `GET /api/webhooks/:id/deliveries` · `DELETE /api/webhooks/:id`
- `GET /api/plugins` · `GET /api/plugins/registry` · `POST /api/plugins/install` · `POST /api/plugins/reload`
- `GET/POST /api/api-keys` · `DELETE /api/api-keys/:id`
- `GET/POST /api/watched-channels` · `POST /api/watched-channels/:id/poll` · `PATCH/DELETE /api/watched-channels/:id`
- `POST /api/auth/register|login` · `GET /api/auth/sso/providers` · `/oidc/login` · `/saml/login` · `POST /api/auth/sso/saml/acs`
- `GET/POST /api/workspaces` · `GET/POST/PATCH /api/workspaces/:id/members` · `GET /api/workspaces/:id/analytics` · `GET /api/workspaces/:id/compliance-export` · `POST/GET /api/clips/:id/comments`
- `GET /api/push/vapid` · `POST /api/push/subscribe` · `POST /api/push/test`

## MCP (Streamable HTTP + STDIO) & OAuth 2.1
- `POST /mcp` (or `npx clipsmith mcp` over STDIO) — tools: `process_video`, `get_job_status`, `list_jobs`, `export_job`, `list_clips`, `update_clip`, `recut_clip`, `add_subtitles`, `render_clip`, `list_accounts`, `publish_clip`, `suggest_broll`, `generate_voiceover`
- `GET /.well-known/oauth-protected-resource` · `GET /.well-known/oauth-authorization-server`
- `POST /oauth/register` · `GET/POST /oauth/authorize` · `POST /oauth/token`
