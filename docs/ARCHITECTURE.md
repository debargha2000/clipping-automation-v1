# ClipSmith Architecture & Modularity Standards

ClipSmith follows a layered, single-responsibility modular architecture built for maintainability, clean dependency boundaries, and safe refactoring.

## Layer Map

### Backend (`server/`)

| Module / Directory | Responsibility |
|---|---|
| `server/index.js` | Process bootstrap, social scheduler/S3 TTL/metrics sync timers, & graceful `SIGINT`/`SIGTERM` shutdown (`server.close`, `abortAllRenders`, `abortActiveQueue`, `drainSocialQueueForShutdown`, `closeDb`). |
| `server/config.js` | Centralized runtime env parsing, clamping, and typed configuration (`getConfig`, including `social` sub-config from `server/social/config.js`). |
| `server/paths.js` | Data directories (`CLIPSMITH_DATA_DIR`), `.env` file loading, and cached local binary resolution (`resolveBinaries`). |
| `server/app.js` | Node `http.Server` entrypoint, URL decoding guard, CORS/security middleware, route dispatch, and typed `HttpError` serialization. |
| `server/subtitles.js` | Synchronized `.ass` (karaoke/bold/clean) & `.srt` caption generation + FFmpeg filter-path escaping. |
| `server/infra/` | Pure OS/filesystem, backup, benchmark, and quota-pruning infrastructure (`process.js`, `fs-ops.js`, `fs-cache.js`, `backup.js`, `storage-guard.js`, `scoring-benchmark.js`). |
| `server/db.js` *(barrel)* | Backwards-compatible SQLite facade over `server/db/{connection,schema,social-schema,constants,serializers,repositories}.js` and `repos/{jobs,source-cache,clips,hermes,social,publish}.js`. |
| `server/hermes.js` *(barrel)* | Facade over `server/hermes/{capabilities,memory,transcript,word-snap,heuristics,probe,preflight,calibration,json-extract,prompt,chapters,select,cli}.js`. |
| `server/pipeline.js` *(barrel)* | Facade over `server/pipeline/{queue,resources,framing,media,probe,progress,reconcile,reconcile-fs,render-qa-metrics,rendered-output-check,runner-errors,seek-guard,transcript-commit,signals.js,stages.js}` (`signals/*` & `stages/*`, including `stages/{ingest-download,whisper-pool,score,render-clip}.js`). |
| `server/social/` | Multi-account publishing vault (`vault.js`), PKCE OAuth (`oauth.js`, `oauth-providers.js`), SigV4 S3/R2 staging & TTL sweep (`upload.js`), templates (`templates.js`), rolling-quota planner (`scheduler.js`, `scheduler-quota.js`, `quota-retry.js`), queue & cancellation (`queue.js`, `cancel.js`, `publish-outcome.js`), metrics feedback (`feedback.js`), and connectors (`connectors/{index,youtube,meta-instagram,meta-facebook,tiktok}.js`). |
| `scripts/` | Python workers for multi-threaded Faster-Whisper (`transcribe.py`) and PyAV/NumPy dynamic subject framing (`analyze_framing.py`); backup/restore CLIs (`backup-data.mjs`, `restore-data.mjs`); empirical benchmark (`benchmark.mjs`), tuning (`tune-weights.mjs`), and watch-folder automation (`watch-folder.mjs`). |
| `server/http/` | HTTP constants, typed errors (`errors.js`), input validators (`validators.js`, `clip-validators.js`), origin/token security (`security.js`), streaming/static I/O (`io.js`), interactive render coordinator, and domain routers (`routes/{jobs*,clips,hermes,diagnostics,storage,system,social,social-publish}.js`). |

### Frontend (`src/`)

| Directory | Responsibility |
|---|---|
| `src/types/` | Split domain TypeScript modules (`hermes.ts`, `jobs.ts`, `social.ts`, `storage.ts`, `system.ts`) re-exported from `src/types/domain.ts`. |
| `src/lib/` | Low-level HTTP/upload (`http.ts`), domain API modules (`jobsApi.ts`, `socialApi.ts`, `storageApi.ts`, `systemApi.ts`), pure selectors (`clipStats.ts`), formatting utilities (`format.ts`), and `api.ts` barrel. |
| `src/hooks/` | State/polling hooks (`usePolling.ts`, `useJobDetail.ts`). |
| `src/components/ui/` | Reusable display primitives (`Field`, `Primitives`, `ScoreRing`, `StatusBanner`). |
| `src/components/jobs/` | Job-specific components decomposed by sub-feature (`new/*` form steps, `card/*` clip panes & trim controls, `ClipCard` crop focus/QA warnings, `JobListRow`, `JobDetailHeader`, `JobStoragePanel`, `PublishMatrixPanel`, timelines, filters, modals). |
| `src/components/social/` | Multi-account setup checklist (`SocialSetupGuide`), per-account template editor (`AccountTemplateModal`), and delivery/metrics audit inspector (`PublishAttemptModal`). |
| `src/pages/` | Thin route views (`Dashboard`, `NewJob`, `JobDetail`, `Hermes`, `Setup`, `SocialAccounts`, `PublishQueue`) composing hooks + components. |

### Tests (`tests/`)

| Directory | Scope |
|---|---|
| `tests/helpers/` | Isolated app + DB + temp dir lifecycle fixtures (`test-env.js`, `media-fixture.js`). |
| `tests/unit/` | Fast domain unit suites (`config-errors`, `db`, `subtitles-media`, `hermes`, `signals`, `http-api`, `rendered-output-check`, `download-progress`, `manual-framing`, `media-preview-integrity`, `pipeline-recovery`, `watch-folder-stream`, `weight-tuning`, `phase1-reliability`, `phase234-hardening`, and `social-{api-recovery,connectors,scheduler,templates-feedback,vault-oauth}`). |
| `tests/ui.test.js` | Headless Chrome DOM smoke test across built SPA routes. |
| `tests/e2e.test.js` | Cross-platform (`win32` SAPI / `darwin` say / Linux `espeak-ng`) + FFmpeg + faster-whisper + Hermes + ZIP end-to-end verification. |

## Engineering & Modularity Rules

1. **Single-Responsibility & Size Target:** Keep non-barrel implementation files focused and concise (target **≤ 250 lines**; extract sub-modules or shared helpers before exceeding ~300 lines).
2. **Preserve Public Facades:** Public entry facades (`server/db.js`, `server/hermes.js`, `server/pipeline.js`, `server/db/repositories.js`, `server/hermes/cli.js`, `server/pipeline/signals.js`, `server/pipeline/stages.js`, `src/lib/api.ts`) re-export submodules cleanly so callers remain decoupled from internal file splits.
3. **Centralize Config & Errors:** Read environment variables through `server/config.js` (`getConfig`) and validate HTTP requests through `server/http/validators.js` throwing typed `HttpError` subclasses from `server/http/errors.js`.
4. **React Refresh Compliance:** Keep constants and API functions in `.ts` modules rather than exporting non-component symbols alongside React components in `.tsx` files.
5. **No Duplicated Logic or Dead Artifacts:** Extract shared UI grids, DB row bindings, signal summarizers, and test harness fixtures rather than copying blocks; delete obsolete starter assets or test scratch files rather than accumulating dead code.
