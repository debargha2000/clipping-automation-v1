import fs from 'node:fs';

const HOOK_INDEX = { pre_ingest: 0, post_transcribe: 1, pre_score: 2, post_render: 3, pre_publish: 4 };

/**
 * Instantiates an untrusted .wasm plugin inside an isolated WebAssembly.Memory sandbox
 * with zero filesystem, network, process, or Node module globals exposed to guest code.
 */
export async function loadWasmPluginModule(wasmPath, manifest = {}) {
  const bytes = fs.readFileSync(wasmPath);
  const compiled = await WebAssembly.compile(bytes);
  const importedMem = WebAssembly.Module.imports(compiled).find(i => i.kind === 'memory');
  const sharedMem = importedMem ? new WebAssembly.Memory({ initial: 2, maximum: 64 }) : null;

  const instance = await WebAssembly.instantiate(compiled, {
    ...(importedMem ? { [importedMem.module]: { [importedMem.name]: sharedMem } } : {}),
    clipsmith: { noop: () => 0 },
  });

  const mem = instance.exports.memory || sharedMem;
  const hooks = {};
  const hookList = Array.isArray(manifest.hookNames) && manifest.hookNames.length > 0
    ? manifest.hookNames
    : Object.keys(HOOK_INDEX);

  const runInSandbox = (hookName, context) => {
    const fn = instance.exports[hookName] || instance.exports.on_hook;
    if (typeof fn !== 'function') return context;
    const hookId = HOOK_INDEX[hookName] ?? 0;

    if (mem && typeof instance.exports.alloc === 'function' && fn.length >= 2) {
      const payload = Buffer.from(JSON.stringify(context || {}), 'utf8');
      const inPtr = Number(instance.exports.alloc(payload.length));
      const view = new Uint8Array(mem.buffer);
      if (inPtr < 0 || inPtr + payload.length > view.length) throw new Error('WASM memory bounds exceeded');
      view.set(payload, inPtr);
      const res = Number(fn === instance.exports.on_hook ? fn(hookId, inPtr, payload.length) : fn(inPtr, payload.length));
      if (res > 0) {
        const outPtr = (res >>> 16) & 0xffff;
        const outLen = res & 0xffff;
        if (outLen > 0 && outPtr + outLen <= mem.buffer.byteLength) {
          const outText = Buffer.from(new Uint8Array(mem.buffer, outPtr, outLen)).toString('utf8');
          const parsed = JSON.parse(outText);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ...context, ...parsed };
        }
      }
      return context;
    }

    const code = Number(fn(hookId));
    return { ...context, wasmResult: { hook: hookName, code, isolated: true } };
  };

  for (const h of hookList) {
    if (h in HOOK_INDEX && (typeof instance.exports[h] === 'function' || typeof instance.exports.on_hook === 'function')) {
      hooks[h] = ctx => runInSandbox(h, ctx);
    }
  }
  return hooks;
}

