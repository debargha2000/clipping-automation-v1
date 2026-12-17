# ClipSmith Architecture & Modularity Standards

ClipSmith follows a layered, single-responsibility modular architecture built for maintainability, clean dependency boundaries, and safe refactoring.

## Layer Map

### Backend (`server/`)

| Module / Directory | Responsibility |
|---|---|
| `server/index.js` | Process bootstrap, social scheduler/S3 TTL/metrics sync timers, & graceful `SIGINT`/`SIGTERM` shutdown (`server.close`, `abortAllRenders`, `abortActiveQueue`, `drainSocialQueueForShutdown`, `closeDb`). |
| `server/config.js` + `config-extended.js` | Centralized runtime env parsing, clamping, and typed configuration (`getConfig`, including `social` sub-config from `server/social/config.js`). |
| `server/paths.js` | Data directories (`CLIPSMITH_DATA_DIR`), `.env` file loading, and cached local binary resolution (`resolveBinaries`). |
| `server/app.js` | Node `http.Server` entrypoint, W3C trace context (`traceparent`), CORS/security/rate-limit middleware, route dispatch, and typed `HttpError` serialization. |
| `server/subtitles.js` | Synchronized `.ass` (`karaoke`/`bold`/`clean`/`pop`/`glow`/`box`/`highlight`/`animated`) & `.srt` caption generation + speaker tinting + FFmpeg filter-path escaping. |
| `server/infra/` | Process/FS helpers, backup/restore, benchmark/corpus tooling, storage guard, SSRF guard (`url-guard.js`), auth/SSO (`auth.js`, `sso.js`), health, structured logging, Prometheus metrics, OTLP traces, SSE domain events, webhooks, and watched channel feeds (`watch-channels.js`). |
| `server/mcp/` & `server/plugins/` | Streamable HTTP/STDIO MCP server (`protocol.js`, `tools*.js`, `oauth21.js`), plugin registry/loader (`manager.js`, `registry.js`), and isolated WebAssembly hook sandbox (`wasm-sandbox.js`). |
| `server/db.js` *(barrel)* | Backwards-compatible SQLite facade over `server/db/{connection,schema,social-schema,studio-schema,growth-schema,enterprise-schema,social-migration,constants,serializers,repositories}.js` and `repos/{jobs,source-cache,clips,hermes,social,publish}.js`. |
| `server/hermes.js` *(barrel)* | Facade over `server/hermes/{capabilities,memory,transcript,word-snap,heuristics,probe,preflight,calibration,json-extract,prompt,chapters,episodic,rerank,creator-profile,ab-leaderboard,select,cli}.js`. |
| `server/pipeline.js` *(barrel)* | Facade over `server/pipeline/{queue,resources,framing*,media*,probe,progress,reconcile*,render-qa-metrics,rendered-output-check,runner-errors,seek-guard,transcript-commit,diarize,sports,perceptual-hash*,brand-kits,broll*,voiceover,translate,tts,lipsync,signals.js,stages.js}`. |
| `server/social/` | Multi-account AES-256-GCM vault (`vault.js`), PKCE OAuth (`oauth*.js`), SigV4 S3/R2 staging & TTL sweep (`upload.js`), templates (`templates.js`), quota planner (`scheduler*.js`, `quota-retry.js`), queue & cancellation (`queue.js`, `cancel.js`, `publish-outcome.js`), feedback (`feedback.js`), Web Push (`push.js`), and 8 platform connectors (`connectors/{index,youtube,meta-instagram,meta-facebook,tiktok,linkedin,threads,bluesky,x}.js`). |
| `scripts/` | Python workers (Faster-Whisper `transcribe.py`/`audio_decode.py`, `diarize.py`, `yunet_detector.py`, `speaker_tracks.py`, `speaker_crops.py`, `analyze_framing.py`, `analyze_speaker_framing.py`, `sports-detect.py`, `clip_embed.py`, `tts.py`, `lipsync.py`); CLI (`cli.mjs`), MCP STDIO (`mcp-stdio.mjs`), HyperFrames (`render-hyperframes.mjs`), OpenAPI/SDK (`generate-openapi.mjs`, `generate-sdk.mjs`), backup/restore, benchmark, tuning, and watch-folder automation. |
| `server/http/` | HTTP constants, typed errors, validators, upload/rate-limit/security guards, streaming I/O, render coordinator, and domain routers (`routes/{jobs*,clips,hermes,diagnostics,storage,system,social,social-publish,studio,watch-channels,webhooks,growth,workspaces,sso}.js`). |

### Frontend (`src/`)

| Directory | Responsibility |
|---|---|
| `src/types/` | Split domain TypeScript modules (`hermes.ts`, `jobs.ts`, `social.ts`, `storage.ts`, `system.ts`) re-exported from `src/types/domain.ts`. |
| `src/lib/` | Low-level HTTP/upload (`http.ts`), domain API modules (`jobsApi.ts`, `socialApi.ts`, `storageApi.ts`, `systemApi.ts`, `studioApi.ts`, `platformApi.ts`), pure selectors (`clipStats.ts`), formatting utilities (`format.ts`), and `api.ts` barrel. |
| `src/hooks/` | State, polling, and touch swipe gesture hooks (`usePolling.ts`, `useJobDetail.ts`, `useSwipeGesture.ts`). |
| `src/components/ui/` | Reusable display primitives (`Field`, `Primitives`, `ScoreRing`, `StatusBanner`). |
| `src/components/jobs/` | Job-specific components (`new/*`, `card/*`, `ClipCard`, `ClipStudioModal`, `DubbingPanel`, `JobListRow`, `JobDetailHeader`, `JobStoragePanel`, `PublishMatrixPanel`, timelines, filters, modals). |
| `src/components/hermes/` | Hermes weight tuning, creator profile learning (`CreatorProfilePanel`), and A/B benchmark leaderboard (`HermesAbLeaderboardPanel`). |
| `src/components/social/` | Multi-account setup checklist (`SocialSetupGuide`), template editor (`AccountTemplateModal`), mobile publish list (`PublishMobileList`), and delivery audit inspector (`PublishAttemptModal`). |
| `src/components/system/` | Integrations (`IntegrationsPanel` — webhooks, plugins, browser push) and system settings panels. |
| `src/pages/` | Route views (`Dashboard`, `NewJob`, `JobDetail`, `Hermes`, `Setup`, `SocialAccounts`, `PublishQueue`, `WatchedChannels`, `TeamLibrary`, `TeamSettings`) composing hooks + components. |

### Tests & Deploy (`tests/`, `deploy/`)

| Directory | Scope |
|---|---|
| `tests/helpers/` | Isolated app + DB + temp dir lifecycle fixtures (`test-env.js`, `media-fixture.js`). |
| `tests/unit/` | Comprehensive domain unit suites covering DB/recovery, subtitles/GPU media, framing/diarization, perceptual hash, Hermes/rerank/profiles, MCP/CLI, webhooks/OTLP/plugins, RBAC/OIDC/SAML/K8s, SSRF/security hardening, and all 8 social connectors. |
| `tests/ui.test.js` | Multi-viewport headless Chrome DOM smoke test across built SPA routes. |
| `tests/e2e.test.js` | Cross-platform (`win32` SAPI / `darwin` say / Linux `espeak-ng`) + FFmpeg + faster-whisper + Hermes + ZIP end-to-end verification. |
| `deploy/` & `Dockerfile` | Container image build (`Dockerfile`), Kubernetes manifests (`deploy/k8s/clipsmith.yaml`), and Helm chart (`deploy/helm/clipsmith`). |

## Engineering & Modularity Rules

1. **Single-Responsibility & Size Target:** Keep non-barrel implementation files focused and concise (target **≤ 250 lines**; extract sub-modules or shared helpers before exceeding ~300 lines).
2. **Preserve Public Facades:** Public entry facades (`server/db.js`, `server/hermes.js`, `server/pipeline.js`, `server/db/repositories.js`, `server/hermes/cli.js`, `server/pipeline/signals.js`, `server/pipeline/stages.js`, `src/lib/api.ts`) re-export submodules cleanly so callers remain decoupled from internal file splits.
3. **Centralize Config & Errors:** Read environment variables through `server/config.js` (`getConfig`) and validate HTTP requests through `server/http/validators.js` throwing typed `HttpError` subclasses from `server/http/errors.js`.
4. **React Refresh Compliance:** Keep constants and API functions in `.ts` modules rather than exporting non-component symbols alongside React components in `.tsx` files.
5. **No Duplicated Logic or Dead Artifacts:** Extract shared UI grids, DB row bindings, signal summarizers, and test harness fixtures rather than copying blocks; delete obsolete starter assets or test scratch files rather than accumulating dead code.
