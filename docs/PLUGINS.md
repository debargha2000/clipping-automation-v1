# ClipSmith Plugin System Guide

ClipSmith discovers plugins from `CLIPSMITH_PLUGIN_DIR` (defaults to `<dataDir>/plugins`).

## Discovery Formats
1. **Single JS/ESM module:** `<pluginDir>/my-plugin.mjs` exporting `default { name, version, description, hooks }`.
2. **Directory + `plugin.json` manifest:**
```json
{
  "name": "tag-enrichment",
  "version": "1.0.0",
  "entry": "index.mjs",
  "capabilities": ["scoring"],
  "configSchema": {
    "tagBoost": { "type": "number", "default": 1.15 }
  }
}
```
3. **WebAssembly Sandbox (`"sandbox": "wasm"`):**
```json
{
  "name": "wasm-scorer",
  "version": "1.0.0",
  "sandbox": "wasm",
  "entry": "filter.wasm",
  "capabilities": ["wasm-sandbox"]
}
```

## Hook Points (5s timeout isolation)
- `pre_ingest(ctx, meta)` — before VOD download/local probe
- `post_transcribe(ctx, meta)` — after transcript + diarization commit
- `pre_score(ctx, meta)` — transform segments/audioPeaks before Hermes/heuristic scoring
- `post_render(ctx, meta)` — post-QA inspection after MP4 promotion
- `pre_publish(ctx, meta)` — inspect/modify target metadata right before provider upload

## WebAssembly Guest ABI
WASM modules run inside bounded `WebAssembly.Memory` (no filesystem/network access). Export either:
- Named hook function `hook(hookId)` or `on_hook(hookId)` returning `i32` status, **or**
- `memory`, `alloc(len) -> ptr`, and `hook(ptr, len) -> (outPtr << 16) | outLen` returning UTF-8 JSON patch objects.
