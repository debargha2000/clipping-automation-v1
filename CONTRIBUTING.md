# Contributing to ClipSmith

Thank you for contributing to ClipSmith!

## Local Setup
1. Node.js `>= 22.5`, Python `.venv` (`faster-whisper`, `numpy`, `opencv-python-headless`), `ffmpeg`/`ffprobe`, and `yt-dlp`.
2. `npm install`
3. Copy `.env.example` to `.env` if customizing Hermes model, social OAuth credentials, or GPU settings.
4. `npm run dev` to launch the API server and Vite frontend together.

## Engineering Rules
- **File size discipline:** Every module under `server/`, `src/`, and `scripts/` must stay at or under **250 lines** (enforced automatically by `tests/unit/config-errors.test.js`). Extract focused helpers/facades cleanly rather than monoliths.
- **No external runtime bloat:** Prefer Node built-ins (`node:sqlite`, `node:crypto`, `WebAssembly`) and keep `npm audit --omit=dev` at 0 vulnerabilities.
- **Security invariants:** Pass URL inputs through `assertPublicSourceUrl`, subprocess args as arrays (never `shell: true`), and keep private defaults intact.
- **Zero-login single-user default:** Optional multi-user features must stay gated behind `CLIPSMITH_MULTI_USER=1`.

## Required Verification Before Opening a PR
```bash
npm run lint
npm run build
npm test
npm run test:ui
npm run test:e2e
npm run audit
```
