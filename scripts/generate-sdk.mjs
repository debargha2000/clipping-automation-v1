#!/usr/bin/env node
/**
 * Generate zero-dependency TypeScript and Python SDK clients from docs/openapi.json.
 * Usage: npm run openapi:sdk
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SPEC_PATH = path.join(ROOT, 'docs', 'openapi.json');

function sanitizeOpName(method, routePath) {
  const clean = routePath
    .replace(/^\/api\//, '')
    .replace(/\{([^}]+)\}/g, 'by_$1')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '');
  const parts = `${method.toLowerCase()}_${clean}`.split('_').filter(Boolean);
  return parts[0] + parts.slice(1).map(p => p[0].toUpperCase() + p.slice(1)).join('');
}

export function buildTypeScriptSdk(spec) {
  const lines = [
    '// Auto-generated from docs/openapi.json by scripts/generate-sdk.mjs',
    'export class ClipSmithClient {',
    '  baseUrl: string;',
    '  token?: string;',
    '  constructor(baseUrl = "http://127.0.0.1:3001", token?: string) {',
    '    this.baseUrl = baseUrl;',
    '    this.token = token;',
    '  }',
    '  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {',
    '    const headers: Record<string, string> = { "Content-Type": "application/json" };',
    '    if (this.token) headers.Authorization = `Bearer ${this.token}`;',
    '    const res = await fetch(`${this.baseUrl}${path}`, {',
    '      method, headers, body: body === undefined ? undefined : JSON.stringify(body),',
    '    });',
    '    if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);',
    '    return res.json() as Promise<T>;',
    '  }',
  ];
  for (const [routePath, methods] of Object.entries(spec.paths || {})) {
    for (const [method] of Object.entries(methods)) {
      const fn = sanitizeOpName(method, routePath);
      const paramNames = [...routePath.matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
      const args = [...paramNames.map(p => `${p}: string`), ...(method === 'get' || method === 'head' ? [] : ['body?: Record<string, unknown>'])];
      const urlExpr = '`' + routePath.replace(/\{([^}]+)\}/g, '${encodeURIComponent($1)}') + '`';
      const bodyArg = method === 'get' || method === 'head' ? '' : ', body';
      lines.push(`  ${fn}(${args.join(', ')}) { return this.request("${method.toUpperCase()}", ${urlExpr}${bodyArg}); }`);
    }
  }
  lines.push('}', '');
  return lines.join('\n');
}

export function buildPythonSdk(spec) {
  const lines = [
    '"""Auto-generated ClipSmith Python SDK from docs/openapi.json."""',
    'import json, urllib.parse, urllib.request',
    '',
    'class ClipSmithClient:',
    '    def __init__(self, base_url: str = "http://127.0.0.1:3001", token: str | None = None):',
    '        self.base_url = base_url.rstrip("/")',
    '        self.token = token',
    '    def request(self, method: str, path: str, body: dict | None = None):',
    '        headers = {"Content-Type": "application/json"}',
    '        if self.token:',
    '            headers["Authorization"] = f"Bearer {self.token}"',
    '        data = None if body is None else json.dumps(body).encode("utf-8")',
    '        req = urllib.request.Request(f"{self.base_url}{path}", data=data, headers=headers, method=method)',
    '        with urllib.request.urlopen(req, timeout=30) as resp:',
    '            return json.loads(resp.read().decode("utf-8"))',
  ];
  for (const [routePath, methods] of Object.entries(spec.paths || {})) {
    for (const [method] of Object.entries(methods)) {
      const snake = sanitizeOpName(method, routePath).replace(/[A-Z]/g, c => `_${c.toLowerCase()}`);
      const paramNames = [...routePath.matchAll(/\{([^}]+)\}/g)].map(m => m[1]);
      const args = ['self', ...paramNames.map(p => `${p}: str`), ...(method === 'get' ? [] : ['body: dict | None = None'])];
      let fmt = routePath;
      for (const p of paramNames) fmt = fmt.replace(`{${p}}`, `{urllib.parse.quote(${p})}`);
      lines.push(`    def ${snake}(${args.join(', ')}):`, `        return self.request("${method.toUpperCase()}", f"${fmt}"${method === 'get' ? '' : ', body'})`);
    }
  }
  lines.push('');
  return lines.join('\n');
}

function generateSdks(specPath = SPEC_PATH) {
  const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
  const tsOut = path.join(ROOT, 'dist', 'sdk', 'typescript', 'index.ts');
  const pyOut = path.join(ROOT, 'dist', 'sdk', 'python', 'clipsmith_client', '__init__.py');
  for (const p of [tsOut, pyOut]) fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(tsOut, buildTypeScriptSdk(spec), 'utf8');
  fs.writeFileSync(pyOut, buildPythonSdk(spec), 'utf8');
  return { tsOut, pyOut, operations: Object.values(spec.paths || {}).reduce((s, m) => s + Object.keys(m).length, 0) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const res = generateSdks();
  console.log(`[openapi:sdk] Generated TS (${res.tsOut}) & Python (${res.pyOut}) for ${res.operations} operations`);
}
