# ClipSmith Architecture & Modularity Standards

ClipSmith follows a layered, single-responsibility modular architecture built for maintainability, clean dependency boundaries, and safe refactoring.

## Layer Map

### Backend (`server/`)

| Module / Directory | Responsibility |
|---|---|
| `server/index.js` | Process bootstrap & graceful `SIGINT`/`SIGTERM` shutdown (`server.close`, `abortAllRenders`, `abortActiveQueue`, `closeDb`). |
| `server/config.js` | Centralized runtime env parsing, clamping, and typed configuration (`getConfig`). |
| `server/paths.js` | Data directories (`CLIPSMITH_DATA_DIR`), `.env` file loading, and cached local binary resolution (`resolveBinaries`). |
| `server/app.js` | Node `http.Server` entrypoint, URL decoding guard, CORS/security middleware, route dispatch, and typed `HttpError` serialization. |
| `server/subtitles.js` | Synchronized `.ass` (karaoke/bold/clean) & `.srt` caption generation + FFmpeg filter-path escaping. |
| `server/infra/` | Pure OS/filesystem infrastructure (`process.js`, `fs-ops.js`, `fs-cache.js`). |
| `server/db.js` *(barrel)* | Backwards-compatible SQLite facade over `server/db/{connection,schema,constants,serializers,repositories}.js` and `repos/{jobs,clips,hermes}.js`. |
| `server/hermes.js` *(barrel)* | Facade over `server/hermes/{capabilities,memory,transcript,word-snap,heuristics,probe,preflight,calibration,json-extract,prompt,chapters,select,cli}.js`. |
| `server/pipeline.js` *(barrel)* | Facade over `server/pipeline/{queue,resources,framing,media,probe,progress,reconcile,reconcile-fs,seek-guard,signals.js,stages.js}` (`signals/*` & `stages/*`, including `stages/{score,render-clip}.js`). |
| `scripts/` | Python workers for multi-threaded Faster-Whisper (`transcribe.py`) and PyAV/NumPy dynamic subject framing (`analyze_framing.py`); backup/restore CLIs (`backup-data.mjs`, `restore-data.mjs`) over `server/infra/backup.js`; empirical benchmark harness (`benchmark.mjs`) over `server/infra/benchmark-metrics.js`. |
| `server/http/` | HTTP constants, typed errors (`errors.js`), input validators (`validators.js`), origin/token security (`security.js`), streaming/static I/O (`io.js`), interactive render coordinator, and domain routers (`routes/{jobs*,clips,storage,system}.js`). |

### Frontend (`src/`)

| Directory | Responsibility |
|---|---|
| `src/types/` | Split domain TypeScript modules (`hermes.ts`, `jobs.ts`, `storage.ts`, `system.ts`) re-exported from `src/types/domain.ts`. |
| `src/lib/` | Low-level HTTP/upload (`http.ts`), domain API modules (`jobsApi.ts`, `storageApi.ts`, `systemApi.ts`), pure selectors (`clipStats.ts`), formatting utilities (`format.ts`), and `api.ts` barrel. |
| `src/hooks/` | State/polling hooks (`usePolling.ts`, `useJobDetail.ts`). |
| `src/components/ui/` | Reusable display primitives (`Field`, `Primitives`, `ScoreRing`, `StatusBanner`). |
| `src/components/jobs/` | Job-specific components decomposed by sub-feature (`new/*` form steps, `card/*` clip panes & trim controls, `JobListRow`, `JobDetailHeader`, `JobStoragePanel`, timelines, filters, modals). |
| `src/pages/` | Thin route views (`Dashboard`, `NewJob`, `JobDetail`, `Hermes`, `Setup`) composing hooks + components. |

### Tests (`tests/`)

| Directory | Scope |
|---|---|
| `tests/helpers/` | Isolated app + DB + temp dir lifecycle fixtures (`test-env.js`, `media-fixture.js`). |
| `tests/unit/` | Fast domain unit suites (`config-errors`, `db`, `subtitles-media`, `hermes`, `signals`, `http-api`). |
| `tests/ui.test.js` | Headless Chrome DOM smoke test across built SPA routes. |
| `tests/e2e.test.js` | Windows Speech + FFmpeg + faster-whisper + Hermes + ZIP end-to-end pipeline verification. |

## Engineering & Modularity Rules

1. **Single-Responsibility & Size Target:** Keep non-barrel implementation files focused and concise (target **≤ 250 lines**; extract sub-modules or shared helpers before exceeding ~300 lines).
2. **Preserve Public Facades:** Public entry facades (`server/db.js`, `server/hermes.js`, `server/pipeline.js`, `server/db/repositories.js`, `server/hermes/cli.js`, `server/pipeline/signals.js`, `server/pipeline/stages.js`, `src/lib/api.ts`) re-export submodules cleanly so callers remain decoupled from internal file splits.
3. **Centralize Config & Errors:** Read environment variables through `server/config.js` (`getConfig`) and validate HTTP requests through `server/http/validators.js` throwing typed `HttpError` subclasses from `server/http/errors.js`.
4. **React Refresh Compliance:** Keep constants and API functions in `.ts` modules rather than exporting non-component symbols alongside React components in `.tsx` files.
5. **No Duplicated Logic or Dead Artifacts:** Extract shared UI grids, DB row bindings, signal summarizers, and test harness fixtures rather than copying blocks; delete obsolete starter assets or test scratch files rather than accumulating dead code.
