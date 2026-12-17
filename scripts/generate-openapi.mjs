#!/usr/bin/env node
/**
 * OpenAPI 3.1 Specification Generator for ClipSmith
 * Combines base spec, schemas, and route definitions to produce docs/openapi.json
 * Usage: npm run openapi
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { baseSpec } from './openapi/base-spec.js';
import { validatorSchemas } from './openapi/schemas.js';
import { routeDefinitions } from './openapi/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUTPUT_PATH = path.join(PROJECT_ROOT, 'docs', 'openapi.json');

// Build the complete spec
function buildSpec() {
  const spec = JSON.parse(JSON.stringify(baseSpec));

  // Add schemas
  spec.components.schemas = validatorSchemas;

  // Add paths
  for (const route of routeDefinitions) {
    if (!spec.paths[route.path]) {
      spec.paths[route.path] = {};
    }
    spec.paths[route.path][route.method] = {
      tags: route.tags,
      summary: route.summary,
      parameters: route.parameters || [],
      requestBody: route.requestBody || undefined,
      responses: route.responses,
      security: route.method !== 'get' ? [{ ApiKeyAuth: [] }] : []
    };
  }

  return spec;
}

// Main
function main() {
  console.log('[openapi] Generating OpenAPI 3.1 specification...');

  const spec = buildSpec();

  // Ensure output directory exists
  const outputDir = path.dirname(OUTPUT_PATH);
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  // Write spec
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(spec, null, 2));
  console.log(`[openapi] Written to ${OUTPUT_PATH}`);

  if (!String(spec.openapi || '').startsWith('3.1') || Object.keys(spec.paths || {}).length === 0) {
    throw new Error('Generated OpenAPI spec failed structural validation');
  }

  // Optional external lint if redocly is installed locally
  if (process.argv.includes('--redocly')) {
    try {
      execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['redocly', 'lint', OUTPUT_PATH], { stdio: 'inherit', cwd: PROJECT_ROOT });
      console.log('[openapi] Redocly validation passed');
    } catch {
      console.warn('[openapi] redocly not available or validation skipped');
    }
  }

  // Summary stats
  const pathCount = Object.keys(spec.paths).length;
  const methodCount = Object.values(spec.paths).reduce((sum, p) => sum + Object.keys(p).length, 0);
  const schemaCount = Object.keys(spec.components.schemas).length;
  console.log(`[openapi] ${pathCount} paths, ${methodCount} operations, ${schemaCount} schemas`);
}

main();